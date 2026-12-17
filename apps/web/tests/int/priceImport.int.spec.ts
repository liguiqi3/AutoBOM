// @vitest-environment node
import type { Job } from 'bullmq'
import { getPayload, type Payload } from 'payload'
import ExcelJS from 'exceljs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { PRICE_HEADERS, priceDataImporter } from '@autobom/importers'

import config from '@/payload.config'
import { can, deniedMessage } from '@/lib/access/policy'
import type { Permission } from '@/lib/access/permissions'
import { getDbPool } from '@/lib/db/pool'
import { getImportQueue } from '@/lib/queue/queues'
import { dataImportPermission, getImportTemplate, isTemplateImportType, processPriceImport, requestDataImport, requestRetry } from '@/modules/conversion'
import type { AdminImportJobData } from '@/modules/conversion/services/imports/rules'
import { BASE_CURRENCY, CURRENCIES } from '@/modules/quotation'
import type { User } from '@/payload-types'

// 价格数据批量导入（v0.44.0，真实数据库 + 环境变量配置的对象存储）：上传受理、Worker 的导入流程、只新增不改动的口径、
// 模板下载、重试的权限。上传走模块服务（与接口同一层），任务数据取自事务外箱——那就是 Worker 实际拿到的那份。
// 用例自建的记录全部按 ID 清理；入队后没有 Worker 处理的队列任务在收尾时从队列里移除

type Account = User & { collection: 'users' }
type Summary = {
  total: number
  committed: number
  skipped: number
  invalid: number
  sheets: Record<'priceLists' | 'priceItems' | 'exchangeRates', { rows: number; total: number; committed: number; skipped: number; invalid: number }>
  issues: { rowNo: number; field?: string; message: string }[]
  warnings: { sheet: string; rowNo: number; message: string }[]
}

const PASSWORD = 'TestPassword123!'
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const statusError = (status: number) => ({ status })

describe('价格数据批量导入', () => {
  let payload: Payload
  const marker = `pi-${Date.now().toString(36)}`
  const track = { roles: [] as string[], users: [] as string[], jobs: [] as string[], stored: [] as string[], lists: [] as string[], items: [] as string[], rates: [] as string[] }
  const queueJobs = new Set<string>()
  let importer: Account
  let customerId: string
  let materialId: string
  let manualListId: string
  let counter = 0

  const LIST_A = `PL-${marker}-A`
  const LIST_B = `PL-${marker}-B`
  const LIST_MANUAL = `PL-${marker}-M`
  const LIST_BAD = `PL-${marker}-BAD`
  const LIST_NONE = `PL-${marker}-NONE`
  const MATERIAL = `MAT-${marker}`
  const PART_NUMBER = `PN-${marker}`
  const CUSTOMER = `CUST-${marker}`
  // 汇率按「币种 + 生效日」认重：取两个很久以后的日子，别的用例与演示数据都不会往这两天写
  const RATE_DAY = '2033-04-11'
  const MANUAL_RATE_DAY = '2033-04-12'

  const doc = async (id: string) =>
    ({ ...(await payload.findByID({ collection: 'users', id, depth: 0, overrideAccess: true })), collection: 'users' as const }) as Account

  // 自定义角色 + 账号：角色只有给定的权限点
  const account = async (permissions: Permission[]) => {
    counter += 1
    const role = await payload.create({
      collection: 'roles',
      data: { name: `价格导入用例 ${counter}`, code: `${marker}-${counter}`, permissions, dataScope: 'all', isSystem: false, status: 'active' },
      overrideAccess: true,
    })
    track.roles.push(String(role.id))
    const user = await payload.create({
      collection: 'users',
      data: { email: `pi-${marker}-${counter}@autobom.test`, password: PASSWORD, role: role.id, status: 'active', _verified: true },
      overrideAccess: true,
    })
    track.users.push(String(user.id))
    return doc(String(user.id))
  }

  const build = async (sheets: Record<string, unknown[][]>): Promise<Buffer> => {
    const workbook = new ExcelJS.Workbook()
    for (const [name, rows] of Object.entries(sheets)) {
      const worksheet = workbook.addWorksheet(name)
      rows.forEach((row) => worksheet.addRow(row))
    }
    return Buffer.from((await workbook.xlsx.writeBuffer()) as unknown as ArrayBuffer)
  }

  // 主夹具：三张表，把「新增 / 已存在跳过 / 无效 / 提醒」四种结果都摆出来。
  // 同一个备注只写一次，之后复用同一份字节：工作簿每写出一次，都会把当时的时间写进压缩包条目（精确到 2 秒），
  // 现写现比的两份字节只有落在同一个 2 秒里才相同。2026-12-06 机器负载高，中间那次导入跨过了 2 秒的边界，
  // 「同一个文件再传一次」就成了另一个哈希（实测：隔 2.3 秒写两次，同一份内容的哈希不同）
  const fixtures = new Map<string, Promise<Buffer>>()
  const fixture = (note = '') => {
    if (!fixtures.has(note)) {
      fixtures.set(
        note,
        build({
          价格表: [
            PRICE_HEADERS.priceLists,
            [LIST_A, '导入的供应商价', '供应商价', '示例供应商', '', 'USD', '2026-01-01', '', '启用', note],
            [LIST_B, '导入的客户协议价', '客户价', '', CUSTOMER, 'CNY', '2026-01-01', '2026-12-31', '启用', ''],
            [LIST_MANUAL, '库里已经有这张表', '供应商价', '', '', 'CNY', '2026-01-01', '', '启用', ''],
            [LIST_BAD, '客户编码不存在', '客户价', '', `${CUSTOMER}-NOPE`, 'CNY', '2026-01-01', '', '启用', ''],
          ],
          价格条目: [
            PRICE_HEADERS.priceItems,
            // 同一个物料占两行：阶梯价
            [LIST_A, MATERIAL, '', 'PCS', 100, 7, '2026-01-01', '', 1, 0.12, ''],
            ['', '', '', '', '', '', '', '', 1000, 0.09, ''],
            // 只按制造商 PN 计价
            [LIST_A, '', PART_NUMBER, 'PCS', '', '', '', '', 1, 0.02, ''],
            // 物料编码在物料库里找不到：照样写入，记一句提醒
            [LIST_A, `${MATERIAL}-NOPE`, '', 'PCS', '', '', '', '', 1, 5, ''],
            // 同一个物料两档的最低数量相同：重复
            [LIST_B, MATERIAL, '', 'PCS', '', '', '', '', 1, 0.5, ''],
            [LIST_B, MATERIAL, '', 'PCS', '', '', '', '', 1, 0.6, ''],
            // 库里已有的条目
            [LIST_MANUAL, MATERIAL, '', 'PCS', '', '', '', '', 1, 0.3, ''],
            // 挂在没导进去的价格表上
            [LIST_BAD, MATERIAL, '', 'PCS', '', '', '', '', 1, 0.3, ''],
            // 挂在文件里没有、库里也没有的价格表上
            [LIST_NONE, MATERIAL, '', 'PCS', '', '', '', '', 1, 0.3, ''],
            [LIST_B, '', `${PART_NUMBER}-2`, 'PCS', '', '', '', '', 1, -3, ''],
          ],
          汇率: [
            PRICE_HEADERS.exchangeRates,
            ['EUR', 7.81, RATE_DAY, ''],
            ['USD', 7.13, RATE_DAY, ''],
            ['EUR', 7.99, MANUAL_RATE_DAY, ''],
            [BASE_CURRENCY, 1, RATE_DAY, ''],
          ],
        }),
      )
    }
    return fixtures.get(note)!
  }

  const upload = async (buffer: Promise<Buffer>, user: Account, name = `prices-${marker}.xlsx`) =>
    requestDataImport(payload, {
      jobType: 'price_import',
      file: new File([await buffer], name, { type: XLSX_MIME }),
      user,
    })

  // 事务外箱里的任务数据就是 Worker 实际拿到的那份：直接拿它调处理函数
  const run = async (importJobId: string) => {
    const outbox = await getDbPool().query<{ job_id: string; payload_data: AdminImportJobData }>(
      'SELECT job_id, payload_data FROM job_outbox WHERE payload_data->>\'importJobId\' = $1 ORDER BY created_at DESC LIMIT 1',
      [importJobId],
    )
    const row = outbox.rows[0]
    if (!row) throw new Error(`外箱里没有任务 ${importJobId}`)
    queueJobs.add(row.job_id)
    await processPriceImport({ data: row.payload_data, attemptsMade: 0 } as unknown as Job<AdminImportJobData>)
    return row.job_id
  }

  const job = async (id: string) => payload.findByID({ collection: 'import-jobs', id, depth: 0, overrideAccess: true })
  const summaryOf = async (id: string) => (await job(id)).finalStats as unknown as Summary
  const lists = async () => (await payload.find({ collection: 'price-lists', where: { code: { like: `${marker}%` } }, pagination: false, depth: 0, overrideAccess: true })).docs
  const itemsOf = async (listId: string) =>
    (await payload.find({ collection: 'price-items', where: { priceList: { equals: listId } }, pagination: false, depth: 0, overrideAccess: true })).docs
  const ratesOn = async (day: string) =>
    getDbPool().query<{ id: string; currency: string; day: string }>(
      "SELECT id, currency::text, to_char(effective_on AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day FROM exchange_rates WHERE effective_on >= $1::date AND effective_on < ($1::date + interval '1 day') AND currency::text IN ('EUR', 'USD')",
      [day],
    )
  const staging = async (importJobId: string) =>
    getDbPool().query<{ status: string; n: string }>(
      'SELECT validation_status::text AS status, count(*)::text AS n FROM staging_price_records WHERE import_job_id = $1::uuid GROUP BY 1 ORDER BY 1',
      [importJobId],
    )
  const audits = async (targetId: string) =>
    (
      await payload.find({ collection: 'audit-logs', where: { targetId: { equals: targetId } }, limit: 100, depth: 0, overrideAccess: true, sort: 'createdAt' })
    ).docs.map((entry) => ({ module: entry.module, action: entry.action, after: entry.afterData as Record<string, unknown> | null | undefined }))

  beforeAll(async () => {
    payload = await getPayload({ config })
    importer = await account(['jobs.import', 'jobs.read', 'jobs.retry', 'prices.manage'])
    const customer = await payload.create({ collection: 'customers', data: { name: `价格导入用例 ${marker}`, code: CUSTOMER, status: 'active' }, overrideAccess: true })
    customerId = String(customer.id)
    const material = await payload.create({
      collection: 'materials',
      data: { materialCode: MATERIAL, normalizedName: `贴片电阻 10kΩ 1% 0603 ${marker}`, category: '贴片电阻', manufacturer: 'Yageo' },
      overrideAccess: true,
    })
    materialId = String(material.id)

    // 库里已有的：一张价格表、它下面的一条条目、一天的汇率——导入都不改动它们
    const manualList = await payload.create({
      collection: 'price-lists',
      data: { code: LIST_MANUAL, name: '库里已经有这张表', kind: 'supplier', currency: 'CNY', effectiveFrom: '2026-01-01', status: 'active', notes: '手工维护' },
      overrideAccess: true,
    })
    manualListId = String(manualList.id)
    const manualItem = await payload.create({ collection: 'price-items', data: { priceList: manualListId, material: materialId, materialCode: MATERIAL, unit: 'PCS', tiers: [{ minQty: 1, unitPrice: 9.99 }] }, overrideAccess: true })
    const manualRate = await payload.create({ collection: 'exchange-rates', data: { currency: 'EUR', rate: 7.77, effectiveOn: MANUAL_RATE_DAY, notes: '手工维护' }, overrideAccess: true })
    track.items.push(String(manualItem.id))
    track.rates.push(String(manualRate.id))
  }, 120_000)

  afterAll(async () => {
    const pool = getDbPool()
    // 队列里没有人处理的任务（上传、重试入的队）移除；外箱里对应的行按 ID 删
    const queue = getImportQueue()
    for (const id of queueJobs) await queue.remove(id).catch(() => undefined)
    if (queueJobs.size > 0) {
      const outbox = await pool.query<{ id: string }>('SELECT id FROM job_outbox WHERE job_id = ANY($1::text[])', [[...queueJobs]])
      if (outbox.rows.length > 0) await pool.query('DELETE FROM job_outbox WHERE id = ANY($1::uuid[])', [outbox.rows.map((row) => row.id)])
    }
    // 暂存记录挂在任务上，先删它们任务才删得掉（删除守卫）
    if (track.jobs.length > 0) {
      await payload.delete({ collection: 'staging-price-records', where: { importJob: { in: track.jobs } }, overrideAccess: true })
      await payload.delete({ collection: 'import-jobs', where: { id: { in: track.jobs } }, overrideAccess: true })
    }
    // 价格条目挂在价格表上：先删条目。导入建的条目不逐个记 ID，按「导入建的价格表」取
    const imported = await lists()
    const listIds = [...imported.map((list) => String(list.id)), manualListId].filter(Boolean)
    const items = await payload.find({ collection: 'price-items', where: { priceList: { in: listIds } }, pagination: false, depth: 0, overrideAccess: true, select: { priceList: true } })
    const itemIds = [...new Set([...items.docs.map((item) => String(item.id)), ...track.items])]
    if (itemIds.length > 0) await pool.query('DELETE FROM price_items WHERE id = ANY($1::uuid[])', [itemIds])
    const listIdsAll = [...new Set([...listIds, ...track.lists])]
    if (listIdsAll.length > 0) await pool.query('DELETE FROM price_lists WHERE id = ANY($1::uuid[])', [listIdsAll])
    // 这两天用例导入的汇率：先按币种与日期取 ID，再按 ID 删
    const rateIds = [...track.rates]
    for (const day of [RATE_DAY, MANUAL_RATE_DAY]) for (const row of (await ratesOn(day)).rows) rateIds.push(row.id)
    if (rateIds.length > 0) await pool.query('DELETE FROM exchange_rates WHERE id = ANY($1::uuid[])', [[...new Set(rateIds)]])
    if (track.stored.length > 0) await payload.delete({ collection: 'stored-files', where: { id: { in: track.stored } }, overrideAccess: true })
    if (customerId) await pool.query('DELETE FROM customers WHERE id = $1::uuid', [customerId])
    if (materialId) await pool.query('DELETE FROM materials WHERE id = $1::uuid', [materialId])
    if (track.users.length > 0) await payload.delete({ collection: 'users', where: { id: { in: track.users } }, overrideAccess: true })
    if (track.roles.length > 0) await pool.query('DELETE FROM roles WHERE id = ANY($1::uuid[])', [track.roles])
  }, 120_000)

  it('模板：按导入器的表头与示例行生成，示例行能通过校验；没有模板的类型返回空', async () => {
    expect(isTemplateImportType('price_import')).toBe(true)
    expect(isTemplateImportType('rule_import')).toBe(false)
    expect(await getImportTemplate('rule_import')).toBeNull()
    expect(await getImportTemplate("x'; DROP TABLE")).toBeNull()

    const buffer = await getImportTemplate('price_import')
    expect(buffer?.subarray(0, 2)).toEqual(Buffer.from([0x50, 0x4b]))

    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(buffer as Buffer)
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(['价格表', '价格条目', '汇率', '说明'])
    const records = priceDataImporter.validate(priceDataImporter.normalize(priceDataImporter.readSheets(workbook)), { currencies: CURRENCIES, baseCurrency: BASE_CURRENCY })
    // 模板里的示例行 themselves 不能带着校验错误：否则照着模板填的人第一步就挨报错
    expect(records.priceLists.length + records.priceItems.length + records.exchangeRates.length).toBeGreaterThan(3)
    const errors = [...records.priceLists, ...records.priceItems, ...records.exchangeRates].flatMap((record) => record.validationErrors)
    expect(errors).toEqual([])
  }, 30_000)

  it('上传受理：要「导入任务」与「价格：维护」两个权限点；类型、文件名与空文件的核对照旧', async () => {
    const jobsOnly = await account(['jobs.import'])
    const pricesOnly = await account(['prices.manage'])
    const buffer = fixture()
    expect(can(jobsOnly, 'jobs.import')).toBe(true)
    expect(can(jobsOnly, 'prices.manage')).toBe(false)
    await expect(upload(buffer, jobsOnly)).rejects.toMatchObject({ ...statusError(403), message: expect.stringContaining(deniedMessage('prices.manage')) })
    await expect(upload(buffer, pricesOnly)).rejects.toMatchObject({ ...statusError(403), message: expect.stringContaining(deniedMessage('jobs.import')) })
    expect(dataImportPermission('price_import')).toBe('prices.manage')
    expect(dataImportPermission('truth_import')).toBeNull()

    await expect(requestDataImport(payload, { jobType: 'price_import', file: null, user: importer })).rejects.toMatchObject(statusError(422))
    await expect(requestDataImport(payload, { jobType: 'price_import', file: new File([], 'empty.xlsx'), user: importer })).rejects.toMatchObject(statusError(422))
    await expect(
      requestDataImport(payload, { jobType: 'price_import', file: new File([await buffer], 'prices.json'), user: importer }),
    ).rejects.toMatchObject(statusError(422))
    await expect(
      requestDataImport(payload, { jobType: 'price_imports', file: new File([await buffer], 'prices.xlsx', { type: XLSX_MIME }), user: importer }),
    ).rejects.toMatchObject(statusError(422))
  }, 60_000)

  it('导入：新增 7 条、跳过 3 条、无效 6 条，逐行落暂存，任务一条审计；再跑同一个任务不产生重复数据', async () => {
    const accepted = await upload(fixture(), importer)
    expect(accepted.duplicate).toBe(false)
    expect(accepted.status).toBe('queued')
    track.jobs.push(accepted.importJobId)
    track.stored.push(accepted.storedFileId)
    const stored = await payload.findByID({ collection: 'stored-files', id: accepted.storedFileId, depth: 0, overrideAccess: true })
    expect(stored.sourceType).toBe('prices')
    expect(stored.originalFilename).toBe(`prices-${marker}.xlsx`)

    await run(accepted.importJobId)
    const completed = await job(accepted.importJobId)
    expect(completed.status).toBe('completed')
    expect(completed.jobType).toBe('price_import')
    expect(completed.rollbackable).toBe(false)

    // 价格表：两张新建的带着来源「导入」，客户协议价挂上了客户；库里已有的那张没被改动；客户编码找不到的那张没有建
    const allLists = await lists()
    expect(allLists.map((list) => list.code).sort()).toEqual([LIST_A, LIST_B, LIST_MANUAL].sort())
    const listA = allLists.find((list) => list.code === LIST_A)!
    expect(listA).toMatchObject({ name: '导入的供应商价', kind: 'supplier', supplier: '示例供应商', currency: 'USD', status: 'active', source: 'import' })
    const listB = allLists.find((list) => list.code === LIST_B)!
    expect(listB).toMatchObject({ kind: 'customer', currency: 'CNY', status: 'active', source: 'import' })
    expect(String(listB.customer)).toBe(customerId)
    const manual = await payload.findByID({ collection: 'price-lists', id: manualListId, depth: 0, overrideAccess: true })
    expect(manual.notes).toBe('手工维护')
    expect(manual.source).not.toBe('import')

    // 条目：阶梯价按最低数量排序；只按 PN 的那条没有物料；物料编码找不到的那条照样写入
    const itemsA = (await itemsOf(String(listA.id))).sort((a, b) => Number(a.materialCode || 0) - Number(b.materialCode || 0))
    expect(itemsA).toHaveLength(3)
    const tiered = itemsA.find((item) => item.materialCode === MATERIAL)!
    expect(String(tiered.material)).toBe(materialId)
    expect((tiered.tiers as unknown[]).length).toBeGreaterThanOrEqual(2)
    expect((tiered.tiers as Array<{ minQty: number; unitPrice: number }>).map((tier) => tier.minQty)).toEqual([1, 1000])
    expect(tiered.moq).toBe(100)
    expect(tiered.leadTimeDays).toBe(7)
    const byPartNumber = itemsA.find((item) => item.manufacturerPN === PART_NUMBER)!
    expect(byPartNumber.materialCode || '').toBe('')
    expect(byPartNumber.material).toBeFalsy()
    const unknownMaterial = itemsA.find((item) => item.materialCode === `${MATERIAL}-NOPE`)!
    expect(unknownMaterial.material).toBeFalsy()
    expect(await itemsOf(String(listB.id))).toHaveLength(0)
    expect(await itemsOf(manualListId)).toHaveLength(1)

    // 汇率：两个币种的一天各一条；手工那条没被改动；人民币不存汇率
    expect((await ratesOn(RATE_DAY)).rows.map((row) => row.currency).sort()).toEqual(['EUR', 'USD'])
    expect((await ratesOn(MANUAL_RATE_DAY)).rows).toHaveLength(1)
    const kept = await payload.findByID({ collection: 'exchange-rates', id: track.rates[0]!, depth: 0, overrideAccess: true })
    expect(kept.rate).toBe(7.77)
    expect(kept.notes).toBe('手工维护')

    // 任务结果：三张表各自的行数与结果，问题带着「表名.字段」的前缀，物料找不到记在提醒里
    const summary = await summaryOf(accepted.importJobId)
    expect(summary).toMatchObject({ total: 16, committed: 7, skipped: 3, invalid: 6 })
    expect(summary.sheets).toEqual({
      priceLists: { rows: 4, total: 4, committed: 2, skipped: 1, invalid: 1 },
      priceItems: { rows: 10, total: 8, committed: 3, skipped: 1, invalid: 4 },
      exchangeRates: { rows: 4, total: 4, committed: 2, skipped: 1, invalid: 1 },
    })
    const messages = summary.issues.map((issue) => `${issue.rowNo}:${issue.field ?? ''}:${issue.message}`).join('\n')
    expect(messages).toMatch(/^\d+:价格表\.:价格表 .* 已存在，未改动$/m)
    expect(messages).toMatch(/客户编码 .* 在客户管理里找不到/)
    expect(messages).toMatch(/没有导入成功（见价格表第 \d+ 行）/)
    expect(messages).toMatch(/不存在：既不在文件的价格表里，库里也没有/)
    expect(messages).toMatch(/价格条目\./)
    expect(summary.warnings).toEqual([expect.objectContaining({ sheet: 'priceItems', message: expect.stringContaining('在物料库里找不到') })])

    // 暂存：每一行一条（阶梯价那一条占两行），结果跟着行；原始行与规范化行都在
    expect((await staging(accepted.importJobId)).rows).toEqual([
      { status: 'committed', n: '8' },
      { status: 'invalid', n: '7' },
      { status: 'skipped', n: '3' },
    ])
    const staged = await payload.find({ collection: 'staging-price-records', where: { importJob: { equals: accepted.importJobId } }, limit: 1, depth: 0, overrideAccess: true })
    expect((staged.docs[0]!.normalizedPayload as Record<string, unknown>).sheet).toBeDefined()
    expect(staged.docs[0]!.rawPayload).toBeDefined()
    // 最低数量重复的那一条占「价格条目」第 6、7 两行，校验错误挂在第 7 行：第 6 行的结果也是无效，并指出错在哪一行。
    // 这个夹具里第 6 行只出现在「价格条目」（另两张表各到第 5 行）
    const firstOfBroken = await payload.find({
      collection: 'staging-price-records',
      where: { importJob: { equals: accepted.importJobId }, rowNo: { equals: 6 } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    expect(firstOfBroken.docs[0]!.validationStatus).toBe('invalid')
    expect(JSON.stringify(firstOfBroken.docs[0]!.validationErrors)).toContain('同一条价格的第 7 行没有通过校验')

    // 审计只记任务一条：逐行的钩子关掉了，导入建的价格表、条目、汇率都没有自己的审计记录
    const jobAudits = await audits(accepted.importJobId)
    expect(jobAudits.filter((entry) => entry.action === 'import_price_data')).toEqual([
      { module: 'quotation', action: 'import_price_data', after: { priceLists: 2, priceItems: 3, exchangeRates: 2, skipped: 3, invalid: 6 } },
    ])
    const createdTargets = [
      ...[listA, listB].map((list) => String(list.id)),
      ...itemsA.map((item) => String(item.id)),
      ...(await ratesOn(RATE_DAY)).rows.map((row) => row.id),
    ]
    const rowAudits = await payload.count({ collection: 'audit-logs', where: { targetId: { in: createdTargets } }, overrideAccess: true })
    expect(rowAudits.totalDocs).toBe(0)

    // 同一个任务再跑一遍：正式记录一条不多，原来新增的 7 条全部成了「已存在」（连同原来就跳过的 3 条）
    await run(accepted.importJobId)
    expect(await summaryOf(accepted.importJobId)).toMatchObject({ committed: 0, skipped: 10, invalid: 6 })
    expect(await lists()).toHaveLength(3)
    expect(await itemsOf(String(listA.id))).toHaveLength(3)
    expect((await ratesOn(RATE_DAY)).rows).toHaveLength(2)
    expect((await staging(accepted.importJobId)).rows).toEqual([
      { status: 'invalid', n: '7' },
      { status: 'skipped', n: '11' },
    ])
    expect((await audits(accepted.importJobId)).filter((entry) => entry.action === 'import_price_data')).toHaveLength(2)  }, 120_000)

  it('同一批数据换个文件再导一遍：没有一条新增；队列里同一个文件只受理一次', async () => {
    const before = await lists()
    const second = await upload(fixture('备注不同，文件哈希就不同'), importer)
    expect(second.duplicate).toBe(false)
    track.jobs.push(second.importJobId)
    track.stored.push(second.storedFileId)
    await run(second.importJobId)
    expect(await summaryOf(second.importJobId)).toMatchObject({ total: 16, committed: 0, skipped: 10, invalid: 6 })
    expect(await lists()).toEqual(before)

    // 同一个文件在队列里还在时再传：不新建任务，返回上一条。
    // 先登记再断言：没判重时这一次上传新建了任务与文件，它们引用着上传的账号——不登记就删不掉，
    // 账号与角色也跟着留在库里（2026-12-06 断言失败时收尾就报了角色那条非空约束）
    const again = await upload(fixture('备注不同，文件哈希就不同'), importer)
    if (!again.duplicate) {
      track.jobs.push(again.importJobId)
      track.stored.push(again.storedFileId)
    }
    expect(again.duplicate).toBe(true)
    expect(again.importJobId).toBe(second.importJobId)
    expect(again.status).toBe('completed')
  }, 120_000)

  it('一张表都认不出来：任务失败，原因写在任务上，不留下任何记录', async () => {
    const blank = await upload(build({ 随便: [['a'], [1]] }), importer)
    track.jobs.push(blank.importJobId)
    track.stored.push(blank.storedFileId)
    await expect(run(blank.importJobId)).rejects.toThrow(/没有认识的工作表/)
    const failed = await job(blank.importJobId)
    expect(failed.status).toBe('failed')
    expect(JSON.stringify(failed.errorDetails)).toMatch(/没有认识的工作表[\s\S]*价格表[\s\S]*价格条目[\s\S]*汇率/)
    expect((await staging(blank.importJobId)).rows).toEqual([])
    expect(await lists()).toHaveLength(3)
  }, 60_000)

  it('重试：与上传同一个口径，只有重试权限、没有「价格：维护」的账号重试不了价格导入', async () => {
    const failedJob = track.jobs[track.jobs.length - 1]!
    const retrier = await account(['jobs.retry', 'jobs.read'])
    await expect(requestRetry(payload, { id: failedJob, user: retrier })).rejects.toMatchObject({ ...statusError(403), message: expect.stringContaining(deniedMessage('prices.manage')) })
    // 已完成的任务不能重试
    const completedJob = track.jobs[0]!
    await expect(requestRetry(payload, { id: completedJob, user: importer })).rejects.toMatchObject(statusError(422))

    const retry = await requestRetry(payload, { id: failedJob, user: importer })
    expect(retry).toEqual({ status: 'queued' })
    const outbox = await getDbPool().query<{ job_id: string; payload_data: AdminImportJobData }>(
      'SELECT job_id, payload_data FROM job_outbox WHERE payload_data->>\'importJobId\' = $1 ORDER BY created_at DESC LIMIT 1',
      [failedJob],
    )
    expect(outbox.rows[0]!.job_id).toMatch(new RegExp(`^price-import-retry-${failedJob}-\\d+$`))
    queueJobs.add(outbox.rows[0]!.job_id)
    expect((await job(failedJob)).retryCount).toBe(1)
  }, 60_000)

  it('删除守卫：还有暂存记录的任务删不掉，提示里点出「价格暂存记录」', async () => {
    const id = track.jobs[0]!
    // 按条件删除时单条失败不抛错，失败原因在返回值里
    const deleted = await payload.delete({ collection: 'import-jobs', where: { id: { equals: id } }, overrideAccess: true })
    expect(deleted.docs).toHaveLength(0)
    expect(JSON.stringify(deleted.errors)).toContain('价格暂存记录')
    expect(await job(id)).toBeTruthy()
  }, 30_000)
})
