// @vitest-environment node
import type { Job } from 'bullmq'
import { getPayload, type Payload } from 'payload'
import ExcelJS from 'exceljs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { roleId } from '../helpers/roles'
import { cleanupQuotableBom, emptyQuotableTrack, seedQuotableBom, type QuotableSeed, type QuotableTrack } from '../helpers/seedQuotableBom'
import config from '@/payload.config'
import { deniedMessage } from '@/lib/access/policy'
import type { DataScope, Permission } from '@/lib/access/permissions'
import { getDbPool } from '@/lib/db/pool'
import { getQuotationQueue } from '@/lib/queue/queues'
import { getObjectBuffer } from '@/lib/storage/objectStorage'
import { ensureDefaultRuleVersion } from '@/modules/matching'
import { decideRows } from '@/modules/review'
import { createQuotation, listQuotationRevisions, loadQuotationCompare, processQuotationExport, repriceQuotation, requestQuotationExport } from '@/modules/quotation'
import type { User } from '@/payload-types'

// 计价记录与两次计价之间的差异（清单第 163 节，真实数据库）：生成与重新计价各留一份快照，只追加；
// 加上计价记录之前生成的报价单在第一次重新计价时先补记基线；对比的两端怎么定、报什么原因；权限与数据范围；导出差异。
// 夹具与「成本与报价」那份用例相同（见 helpers/seedQuotableBom）：第一行已确认、有价；第二行已确认、缺价；第三行已匹配待确认；第四行已忽略。
// 用例自建的记录全部按 ID 清理；入队的导出任务在收尾时从队列里移除

type Account = User & { collection: 'users' }

const PASSWORD = 'TestPassword123!'

const statusError = (status: number) => ({ status })
const rowOf = (compare: Awaited<ReturnType<typeof loadQuotationCompare>>, bomRow: string) => compare.diff?.rows.find((row) => row.key === bomRow)

describe('计价记录与两次计价之间的差异', () => {
  let payload: Payload
  const marker = `qr-${Date.now().toString(36)}`
  const track: QuotableTrack = emptyQuotableTrack()
  const queuedJobs: string[] = []
  let engineer: Account
  let seed: QuotableSeed
  // 另一个客户的另一份 BOM：只有一次计价的报价单、数据范围都用它
  let other: QuotableSeed
  let quotationId = ''
  let singleId = ''
  let counter = 0

  const doc = async (id: string) =>
    ({ ...(await payload.findByID({ collection: 'users', id, depth: 0, overrideAccess: true })), collection: 'users' as const }) as Account

  // 自定义角色 + 账号：角色只有给定的权限点与数据范围
  const account = async (permissions: Permission[], dataScope: DataScope = 'all', accessibleCustomers: string[] = []) => {
    counter += 1
    const role = await payload.create({
      collection: 'roles',
      data: { name: `计价记录用例 ${counter}`, code: `${marker}-${counter}`, permissions, dataScope, isSystem: false, status: 'active' },
      overrideAccess: true,
    })
    track.roles.push(String(role.id))
    const user = await payload.create({
      collection: 'users',
      data: { email: `qr-${marker}-${counter}@autobom.test`, password: PASSWORD, role: role.id, status: 'active', _verified: true, accessibleCustomers },
      overrideAccess: true,
    })
    track.users.push(String(user.id))
    return doc(String(user.id))
  }

  const quotation = async (id: string) => payload.findByID({ collection: 'quotations', id, depth: 0, overrideAccess: true })
  const revisions = (id: string) => listQuotationRevisions(payload, { id, user: engineer })
  const compare = (id: string, ends: { from?: number; to?: number } = {}) => loadQuotationCompare(payload, { id, user: engineer, ...ends })
  const origins = async (id: string) => (await revisions(id)).map((revision) => [revision.revisionNo, revision.origin])
  const priceItem = async (data: { priceList: string; material: string; materialCode?: string; manufacturerPN: string; unit: string; moq?: number; leadTimeDays?: number; tiers: Array<{ minQty: number; unitPrice: number }> }) => {
    const item = await payload.create({ collection: 'price-items', data, overrideAccess: true })
    track.priceItems.push(String(item.id))
  }
  const fakeJob = <T extends object>(data: T) => ({ data, updateProgress: async () => undefined }) as unknown as Job<T>

  beforeAll(async () => {
    payload = await getPayload({ config })
    const user = await payload.create({
      collection: 'users',
      data: { email: `qr-${marker}-engineer@autobom.test`, password: PASSWORD, role: await roleId(payload, 'engineer'), status: 'active', _verified: true },
      overrideAccess: true,
    })
    track.users.push(String(user.id))
    engineer = await doc(String(user.id))
    const ruleVersionId = String((await ensureDefaultRuleVersion(payload)).id)
    const first = await seedQuotableBom(payload, { marker, reviewedBy: String(engineer.id), ruleVersionId })
    const second = await seedQuotableBom(payload, { marker: `${marker}-other`, reviewedBy: String(engineer.id), ruleVersionId })
    seed = first.seed
    other = second.seed
    for (const key of Object.keys(track) as Array<keyof QuotableTrack>) track[key].push(...first.track[key], ...second.track[key])
  }, 120_000)

  afterAll(async () => {
    await cleanupQuotableBom(getDbPool(), track)
    try {
      const queue = getQuotationQueue()
      for (const jobId of queuedJobs) await queue.remove(jobId).catch(() => undefined)
      await queue.close()
    } catch {
      // 队列不可用时没有任务可移除
    }
  })

  it('生成报价单留下第 1 次计价：记着当时的明细与合计、谁算的；同一份 BOM 再点一次生成不另留', async () => {
    const created = await createQuotation(payload, { bomFileId: seed.bomFileId, user: engineer, notes: '首批试产报价' })
    track.quotations.push(created.id)
    quotationId = created.id

    const first = (await revisions(quotationId))[0]
    const draft = await quotation(quotationId)
    expect(await origins(quotationId)).toEqual([[1, 'create']])
    expect(first).toMatchObject({
      revisionNo: 1,
      origin: 'create',
      currency: 'CNY',
      markupPct: 15,
      taxRatePct: 13,
      pricedBy: String(engineer.id),
      pricedByName: engineer.username || engineer.email,
      totals: { materialCost: 100, subtotal: 115, taxAmount: 14.95, total: 129.95, itemCount: 3, noPriceCount: 2, unmatchedCount: 0 },
    })
    // 计价时间与报价单上的那一份是同一个时刻（重新计价时凭它核对「报价单现在这一份记过没有」）
    expect(draft.pricedAt).toBeTruthy()
    expect(draft.rateDate).toBeTruthy()
    expect(new Date(first.pricedAt).getTime()).toBe(new Date(draft.pricedAt as string).getTime())
    expect(first.rateDate).toBe(new Date(draft.rateDate as string).toISOString().slice(0, 10))

    // 库里的记录带着逐行的明细（报价单上那些列），挂在报价单与客户上
    const stored = await payload.find({ collection: 'quotation-revisions', where: { quotation: { equals: quotationId } }, depth: 0, overrideAccess: true })
    expect(stored.totalDocs).toBe(1)
    expect(stored.docs[0]).toMatchObject({ revisionNo: 1, origin: 'create', quotation: quotationId, customer: seed.customerId, currency: 'CNY' })
    expect(stored.docs[0].exchangeRates).not.toBeNull()
    const items = stored.docs[0].items as Array<Record<string, unknown>>
    expect(items.map((item) => [item.lineNo, item.pricingStatus, item.qty, item.unitCost, item.unitPrice, item.extendedPrice])).toEqual([
      [1, 'priced', 10, 10, 11.5, 115],
      [2, 'no_price', 5, null, null, null],
      [3, 'no_price', 3, null, null, null],
    ])
    // 明细只留对比与导出用得到的列：不带降本建议与其它来源
    expect(items[0]).not.toHaveProperty('substitutes')
    expect(items[0]).not.toHaveProperty('alternatives')
    expect(items[0].bomRow).toBe(seed.rowIds.priced)

    const again = await createQuotation(payload, { bomFileId: seed.bomFileId, user: engineer })
    expect(again).toMatchObject({ id: quotationId, created: false })
    expect(await origins(quotationId)).toEqual([[1, 'create']])
  })

  it('价格变了再重新计价留下第 2 次：逐行列出价格来源、计价结果、单价与行金额的变化，小计的差与逐行之和一致', async () => {
    // 客户有了协议价，并在报价条款里指定按它走：第一行按协议卖价、不加价。原先缺价的物料在供应商价表上有了价：第二行（已确认）与第三行（待确认，按当前候选先算）都有了价
    const agreed = await payload.create({
      collection: 'price-lists',
      data: { code: `${marker}-CUS`, name: `协议价 ${marker}`, kind: 'customer', customer: seed.customerId, currency: 'CNY', effectiveFrom: '2020-01-01T00:00:00.000Z', status: 'active', source: 'manual' },
      overrideAccess: true,
    })
    track.priceLists.push(String(agreed.id))
    await priceItem({ priceList: String(agreed.id), material: seed.pricedMaterialId, manufacturerPN: `${marker}-10K`, unit: 'PCS', tiers: [{ minQty: 1, unitPrice: 9.6 }] })
    const profile = await payload.create({
      collection: 'quotation-profiles',
      data: { customer: seed.customerId, currency: 'CNY', markupPct: 15, taxRatePct: 13, validityDays: 30, priceList: String(agreed.id) },
      overrideAccess: true,
    })
    track.profiles.push(String(profile.id))
    await priceItem({
      priceList: seed.priceListId,
      material: seed.unpricedMaterialId,
      materialCode: `${marker}-B`,
      manufacturerPN: `${marker}-10K-B`,
      unit: 'PCS',
      moq: 100,
      leadTimeDays: 7,
      tiers: [{ minQty: 1, unitPrice: 7 }],
    })
    await repriceQuotation(payload, { id: quotationId, user: engineer })

    expect(await origins(quotationId)).toEqual([
      [1, 'create'],
      [2, 'reprice'],
    ])
    const result = await compare(quotationId)
    expect([result.from?.revisionNo, result.to?.revisionNo]).toEqual([1, 2])
    expect(result.diff?.comparable).toBe(true)

    // 第一行换了价格表；第二、三行从缺价变成有价（从没有来源变成有来源不算「来源变了」）
    expect(result.diff?.rows.map((row) => [row.key === seed.rowIds.priced ? 1 : row.key === seed.rowIds.unpriced ? 2 : 3, row.kind, row.changes, row.amountDelta])).toEqual([
      [1, 'changed', ['status', 'source', 'cost', 'price', 'amount'], -1900],
      [2, 'changed', ['status'], 4025],
      [3, 'changed', ['status'], 2415],
    ])
    expect(result.diff?.summary).toMatchObject({
      unchanged: 0,
      changed: 3,
      added: 0,
      removed: 0,
      materialChanged: 0,
      qtyChanged: 0,
      statusChanged: 3,
      sourceChanged: 1,
      priceChanged: 1,
      costChanged: 1,
      statusMoves: [
        { from: 'no_price', to: 'priced', count: 2 },
        { from: 'priced', to: 'customer_priced', count: 1 },
      ],
      priced: 2,
      unpriced: 0,
      materialCost: { before: 100, after: 152, delta: 5200 },
      subtotal: { before: 115, after: 160.4, delta: 4540 },
      rowSum: 4540,
      balanced: true,
    })
    expect(result.to?.totals).toMatchObject({ materialCost: 152, subtotal: 160.4, noPriceCount: 0 })
    // 第 1 次记下的还是生成时的那一份，没有跟着变（记录只追加）
    expect(result.from?.totals).toMatchObject({ materialCost: 100, subtotal: 115, noPriceCount: 2 })
  })

  it('BOM 行变了（数量改了、一行忽略掉）之后再计价留下第 3 次：数量的变化与移除的行', async () => {
    await payload.update({ collection: 'bom-rows', id: seed.rowIds.priced, data: { qty: 20 }, overrideAccess: true })
    await decideRows(payload, { bomFileId: seed.bomFileId, user: engineer, action: 'ignore_row', rowIds: [seed.rowIds.unpriced] })
    await repriceQuotation(payload, { id: quotationId, user: engineer })

    expect(await origins(quotationId)).toEqual([
      [1, 'create'],
      [2, 'reprice'],
      [3, 'reprice'],
    ])
    const result = await compare(quotationId)
    expect([result.from?.revisionNo, result.to?.revisionNo]).toEqual([2, 3])
    // 序号是行在报价单里的位置：第二行不进报价之后，原来第三行的那一行排到第二
    expect(result.diff?.rows.map((row) => [row.lineNo, row.kind, row.changes, row.amountDelta])).toEqual([
      [1, 'changed', ['qty', 'amount'], 9600],
      [2, 'removed', [], -4025],
      [2, 'unchanged', [], 0],
    ])
    expect(result.diff?.summary).toMatchObject({
      unchanged: 1,
      changed: 1,
      removed: 1,
      qtyChanged: 1,
      priced: 0,
      unpriced: 0,
      subtotal: { before: 160.4, after: 216.15, delta: 5575 },
      rowSum: 5575,
      balanced: true,
    })
    // 移除的行：旧版有、新版没有
    expect(rowOf(result, seed.rowIds.unpriced)).toMatchObject({ before: { qty: 5, pricingStatus: 'priced' }, after: null })
  })

  it('对比的两端：默认最近的一次对它上一次；指定两次时早的对晚的；没有的、同一次的都报出原因', async () => {
    // 给反了也是早的对晚的，与顺着给是同一份
    const swapped = await compare(quotationId, { from: 3, to: 1 })
    const straight = await compare(quotationId, { from: 1, to: 3 })
    expect([swapped.from?.revisionNo, swapped.to?.revisionNo]).toEqual([1, 3])
    expect(swapped.diff).toEqual(straight.diff)
    // 跨过中间那一次：合计的差是第 1 次到第 3 次
    expect(straight.diff?.summary).toMatchObject({ subtotal: { before: 115, after: 216.15, delta: 10115 }, rowSum: 10115, balanced: true })
    expect(rowOf(straight, seed.rowIds.unpriced)?.kind).toBe('removed')
    // 只给一端：另一端取最近的一次
    const earlier = await compare(quotationId, { from: 1 })
    expect([earlier.from?.revisionNo, earlier.to?.revisionNo]).toEqual([1, 3])

    await expect(compare(quotationId, { from: 99 })).rejects.toMatchObject({ ...statusError(404), message: '没有第 99 次计价记录。' })
    await expect(compare(quotationId, { to: 99 })).rejects.toMatchObject({ ...statusError(404), message: '没有第 99 次计价记录。' })
    await expect(compare(quotationId, { from: 2, to: 2 })).rejects.toMatchObject({ ...statusError(422), message: '要对比的两次计价不能是同一次。' })
    // 只要最早的那一次：它前面没有更早的
    await expect(compare(quotationId, { to: 1 })).rejects.toMatchObject({ ...statusError(422), message: '这一次计价之前没有更早的计价，不能对比。' })
  })

  it('只有一次计价：没有可对比的两端，给出哪一端都是空值、不报错', async () => {
    const created = await createQuotation(payload, { bomFileId: other.bomFileId, user: engineer })
    track.quotations.push(created.id)
    singleId = created.id

    expect((await revisions(singleId)).map((revision) => revision.revisionNo)).toEqual([1])
    for (const ends of [{}, { to: 1 }, { from: 1 }]) expect(await compare(singleId, ends)).toMatchObject({ from: null, to: null, diff: null })
  })

  it('加上计价记录之前生成的报价单：第一次重新计价时先把当时那一份补记成基线，只补一次', async () => {
    // 那时的报价单没有任何计价记录：把记录删掉，当成那一代的报价单
    await getDbPool().query('DELETE FROM quotation_revisions WHERE quotation_id = $1::uuid', [singleId])
    expect(await revisions(singleId)).toEqual([])

    await repriceQuotation(payload, { id: singleId, user: engineer })
    const backfilled = await revisions(singleId)
    expect(backfilled.map((revision) => [revision.revisionNo, revision.origin])).toEqual([
      [1, 'baseline'],
      [2, 'reprice'],
    ])
    // 基线记的是重新计价之前的那一份：合计与生成时相同，操作人是生成报价单的人
    expect(backfilled[0]).toMatchObject({ origin: 'baseline', pricedBy: String(engineer.id), totals: { materialCost: 100, subtotal: 115, total: 129.95, itemCount: 3, noPriceCount: 2 } })
    expect(backfilled[1]).toMatchObject({ origin: 'reprice', pricedBy: String(engineer.id), totals: { materialCost: 100, subtotal: 115 } })
    // 价格没动过：两次之间逐行都一样，合计的差是 0
    const bridged = await compare(singleId)
    expect([bridged.from?.revisionNo, bridged.to?.revisionNo]).toEqual([1, 2])
    expect(bridged.diff?.summary).toMatchObject({ unchanged: 3, changed: 0, added: 0, removed: 0, subtotal: { before: 115, after: 115, delta: 0 }, rowSum: 0, balanced: true })

    // 再重新计价只多一条，不会又补一次基线
    await repriceQuotation(payload, { id: singleId, user: engineer })
    expect(await origins(singleId)).toEqual([
      [1, 'baseline'],
      [2, 'reprice'],
      [3, 'reprice'],
    ])
  })

  it('旧报价单上几次重新计价同时到达：排成队，基线只补一次、第几次不重号', async () => {
    // 再造一份「那一代」的报价单；三次重新计价同时发出
    await getDbPool().query('DELETE FROM quotation_revisions WHERE quotation_id = $1::uuid', [singleId])
    await Promise.all([
      repriceQuotation(payload, { id: singleId, user: engineer }),
      repriceQuotation(payload, { id: singleId, user: engineer }),
      repriceQuotation(payload, { id: singleId, user: engineer }),
    ])
    // 不排队的话：第二次读到的还是重新计价之前的报价单，会把同一份明细再补记成基线，第几次也会重号
    expect(await origins(singleId)).toEqual([
      [1, 'baseline'],
      [2, 'reprice'],
      [3, 'reprice'],
      [4, 'reprice'],
    ])
    const snapshots = await payload.find({ collection: 'quotation-revisions', where: { quotation: { equals: singleId } }, sort: 'revisionNo', depth: 0, overrideAccess: true })
    expect(new Set(snapshots.docs.map((record) => record.revisionNo)).size).toBe(4)
  })

  it('权限与数据范围：读不到报价单的读不到计价记录与对比；只看得到授权客户范围内的；记录不能经后台或 REST 新建、修改、删除', async () => {
    const stranger = await account(['materials.read'])
    const scoped = await account(['quotes.read'], 'customers', [other.customerId])

    await expect(listQuotationRevisions(payload, { id: quotationId, user: stranger })).rejects.toMatchObject({ ...statusError(403), message: expect.stringContaining(deniedMessage('quotes.read')) })
    await expect(loadQuotationCompare(payload, { id: quotationId, user: stranger })).rejects.toMatchObject(statusError(403))
    // 范围外的与不存在一样是 404
    await expect(listQuotationRevisions(payload, { id: quotationId, user: scoped })).rejects.toMatchObject(statusError(404))
    await expect(loadQuotationCompare(payload, { id: quotationId, user: scoped })).rejects.toMatchObject(statusError(404))
    // 范围内的照常读（上一条用例之后这份报价单有 4 次计价）
    expect((await listQuotationRevisions(payload, { id: singleId, user: scoped })).map((revision) => revision.revisionNo)).toEqual([1, 2, 3, 4])
    expect((await loadQuotationCompare(payload, { id: singleId, user: scoped })).diff?.rows).toHaveLength(3)

    // 集合层面的访问控制跟着报价单的权限点与客户范围走
    const visible = await payload.find({ collection: 'quotation-revisions', where: { quotation: { equals: singleId } }, sort: 'revisionNo', depth: 0, user: scoped, overrideAccess: false })
    expect(visible.docs.map((record) => record.revisionNo)).toEqual([1, 2, 3, 4])
    const hidden = await payload.find({ collection: 'quotation-revisions', where: { quotation: { equals: quotationId } }, limit: 10, depth: 0, user: scoped, overrideAccess: false })
    expect(hidden.totalDocs).toBe(0)
    await expect(payload.find({ collection: 'quotation-revisions', limit: 1, depth: 0, user: stranger, overrideAccess: false })).rejects.toMatchObject(statusError(403))

    // 记录只追加：谁都不能经后台或 REST 新建、修改、删除
    const first = (await revisions(singleId))[0]
    await expect(payload.update({ collection: 'quotation-revisions', id: first.id, data: { revisionNo: 9 } as never, user: engineer, overrideAccess: false })).rejects.toMatchObject(statusError(403))
    await expect(payload.delete({ collection: 'quotation-revisions', id: first.id, user: engineer, overrideAccess: false })).rejects.toMatchObject(statusError(403))
    await expect(
      payload.create({
        collection: 'quotation-revisions',
        data: { quotation: quotationId, customer: seed.customerId, revisionNo: 99, origin: 'reprice', pricedAt: new Date().toISOString(), currency: 'CNY', markupPct: 15, taxRatePct: 13 } as never,
        user: engineer,
        overrideAccess: false,
      }),
    ).rejects.toMatchObject(statusError(403))
    expect(await origins(singleId)).toEqual([
      [1, 'baseline'],
      [2, 'reprice'],
      [3, 'reprice'],
      [4, 'reprice'],
    ])
  })

  it('导出差异：只能导出内部版的 Excel；任务带着对比的两次；文件是差异汇总与逐行差异两页；历次导出与审计记下是哪两次', async () => {
    const ends = { from: 1, to: 3 }
    await expect(requestQuotationExport(payload, { id: quotationId, user: engineer, audience: 'customer', compare: ends })).rejects.toMatchObject({
      ...statusError(422),
      message: '计价差异带着成本，只能导出内部版的 Excel。',
    })
    await expect(requestQuotationExport(payload, { id: quotationId, user: engineer, audience: 'internal', format: 'pdf', compare: ends })).rejects.toMatchObject({
      ...statusError(422),
      message: 'PDF 只能导出客户版。',
    })
    await expect(requestQuotationExport(payload, { id: quotationId, user: engineer, audience: 'internal', compare: { from: 2, to: 2 } })).rejects.toMatchObject({
      ...statusError(422),
      message: '要对比的两次计价不能是同一次。',
    })
    const stranger = await account(['materials.read'])
    await expect(requestQuotationExport(payload, { id: quotationId, user: stranger, audience: 'internal', compare: ends })).rejects.toMatchObject({
      ...statusError(403),
      message: expect.stringContaining(deniedMessage('quotes.read')),
    })

    const queued = await requestQuotationExport(payload, { id: quotationId, user: engineer, audience: 'internal', compare: ends })
    queuedJobs.push(queued.jobId)
    expect((await getQuotationQueue().getJob(queued.jobId))?.data).toMatchObject({ quotationId, audience: 'internal', format: 'xlsx', compare: ends })

    const exported = await processQuotationExport(payload, fakeJob({ quotationId, triggeredBy: String(engineer.id), audience: 'internal', compare: ends }))
    track.stored.push(exported.storedFileId)
    const quoteNo = (await quotation(quotationId)).quoteNo
    expect(exported.filename).toBe(`${quoteNo}-计价差异-1-3.xlsx`)
    const storedFile = await payload.findByID({ collection: 'stored-files', id: exported.storedFileId, depth: 0, overrideAccess: true })
    expect(storedFile.mimeType).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(await getObjectBuffer(storedFile.bucket, storedFile.storageKey))
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(['差异汇总', '逐行差异'])
    const lines = workbook.getWorksheet('逐行差异') as ExcelJS.Worksheet
    // 第 1 次到第 3 次：数量改了的第一行（10 个卖 11.5 → 20 个按协议价 9.6）、被忽略掉的第二行（第 1 次时它还没有价，差额是 0）、没变的第三行
    expect(lines.rowCount).toBe(4)
    // 加工费两列（两版各一列加一列差）插在单位成本之后、行金额之前：数量在第 8/9 列，行金额移到第 21/22 列、差在第 23 列
    expect([lines.getRow(2).getCell(8).value, lines.getRow(2).getCell(9).value, lines.getRow(2).getCell(21).value, lines.getRow(2).getCell(22).value, lines.getRow(2).getCell(23).value]).toEqual([10, 20, 115, 192, 77])
    expect(String(lines.getRow(3).getCell(24).value)).toBe('移除')
    expect([21, 22].map((column) => Boolean(lines.getRow(3).getCell(column).value))).toEqual([false, false])
    expect(lines.getRow(3).getCell(23).value).toBe(0)
    // 第三行（现在排在第二）在第 2 次时有了价：从第 1 次看过来是计价结果变了
    expect(String(lines.getRow(4).getCell(24).value)).toBe('计价结果')

    // 历次导出与审计都记下对比的是哪两次；不是差异的导出没有这两个字段
    expect((await quotation(quotationId)).exportHistory?.at(-1)).toMatchObject({ audience: 'internal', format: 'xlsx', exportLocale: 'zh', compareFrom: 1, compareTo: 3 })
    const audits = await payload.find({
      collection: 'audit-logs',
      where: { and: [{ targetId: { equals: quotationId } }, { action: { equals: 'quote_export' } }] },
      limit: 100,
      depth: 0,
      overrideAccess: true,
      sort: '-createdAt',
    })
    expect((audits.docs[0].afterData as Record<string, unknown> | null)).toMatchObject({ audience: 'internal', format: 'xlsx', filename: exported.filename, compareFrom: 1, compareTo: 3 })

    const plain = await processQuotationExport(payload, fakeJob({ quotationId, triggeredBy: String(engineer.id), audience: 'customer' }))
    track.stored.push(plain.storedFileId)
    const last = (await quotation(quotationId)).exportHistory?.at(-1)
    // 不是差异的导出没有这两个字段（读回来是空值）
    expect(last).toMatchObject({ audience: 'customer', format: 'xlsx' })
    expect([last?.compareFrom, last?.compareTo]).toEqual([null, null])
  })

  it('报价单现在这一份没有对应的记录时（记录缺了一截），重新计价先把现在这一份补记成基线，再记新的', async () => {
    // 把最近的一条记录（第 3 次）删掉：报价单上现在是第 3 次的结果，记录里只到第 2 次
    await getDbPool().query('DELETE FROM quotation_revisions WHERE quotation_id = $1::uuid AND revision_no = 3', [quotationId])
    const current = await quotation(quotationId)
    expect(current.pricedAt).toBeTruthy()
    await repriceQuotation(payload, { id: quotationId, user: engineer })

    const after = await revisions(quotationId)
    expect(after.map((revision) => [revision.revisionNo, revision.origin])).toEqual([
      [1, 'create'],
      [2, 'reprice'],
      [3, 'baseline'],
      [4, 'reprice'],
    ])
    // 补记的基线是重新计价之前报价单上的那一份（计价时间与它相同），不是更早的第 2 次
    expect(new Date(after[2].pricedAt).getTime()).toBe(new Date(current.pricedAt as string).getTime())
    expect(after[2].totals).toMatchObject({ subtotal: 216.15 })
    // 新的一次与补记的基线逐行相同（价格没有动过）
    const result = await compare(quotationId)
    expect([result.from?.revisionNo, result.to?.revisionNo]).toEqual([3, 4])
    expect(result.diff?.summary).toMatchObject({ unchanged: 2, changed: 0, balanced: true })
  })
})
