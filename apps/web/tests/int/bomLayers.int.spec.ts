// @vitest-environment node
import ExcelJS from 'exceljs'
import type { Job } from 'bullmq'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { GET as getV1Bom } from '@/app/api/v1/boms/[id]/route'
import type { User } from '@/payload-types'
import config from '@/payload.config'
import { translate } from '@/i18n/dictionaries'
import { getDbPool } from '@/lib/db/pool'
import { resetMemoryRateLimits } from '@/lib/security/rateLimit'
import { deleteObject, getObjectBuffer } from '@/lib/storage/objectStorage'
import { loadBomDetail } from '@/modules/bom'
import { ensureDefaultRuleVersion } from '@/modules/matching'
import { createApiKey } from '@/modules/platform'
import { processExportJob, type ExportJobData } from '@/worker/exportWorker'
import { roleId } from '../helpers/roles'
import { cleanupQuotableBom, seedQuotableBom, type QuotableSeed, type QuotableTrack } from '../helpers/seedQuotableBom'

type Account = User & { collection: 'users' }

const PASSWORD = 'TestPassword123!'

// PCB 贴装层（清单第 193 节，真实数据库、空库自给自足）。层号不落库，按行上「层」一栏的文字现算（认法在核心包），所以这里直接造带层的行：
//   1. BOM 详情：整份文件各层的行数、有层与没有层的行数；按层筛选（与状态筛选叠加）；按层分组（层号小的在前、没有层的在最后、
//      组头标在哪一行、页上第一行接着上一页的同一组）；认不出的层号按没给；定位到某一行时层筛选与分组都不带；
//   2. 导出：只导出某一层时文件另存一份（文件名带层）、不顶替这份 BOM 的「转化结果」（运行统计不变）、审计里记下是哪一层；
//      整份导出照旧写回运行统计。行与候选不再只读前 2000 条（2,100 行、2,100 个候选的 BOM 整份导出，行与候选都在）；
//   3. 开放接口 GET /api/v1/boms/{id}：行带 layer 与 layerNos，?layer= 按层筛，认不出的回 422。
// 夹具的四行来自 helpers/seedQuotableBom，其余的行、大 BOM 与导出的文件都是这里加的，全部按 ID 清理
describe('PCB 贴装层：详情的筛选与分组、按层导出、开放接口（清单第 193 节）', () => {
  let payload: Payload
  let engineer: Account
  let seed: QuotableSeed
  let bomFileId: string
  let customerId: string
  let runId: string
  let ruleVersionId = ''
  const marker = `layers-${Date.now().toString(36)}`
  const track: QuotableTrack = { users: [], roles: [], customers: [], stored: [], materials: [], priceLists: [], priceItems: [], bomFiles: [], rows: [], runs: [], candidates: [], reviews: [], quotations: [], quotationRuns: [], exchangeRates: [], profiles: [] }
  // 导出生成的文件（记录与对象存储里的对象）
  const exportFiles: Array<{ id: string; bucket: string; storageKey: string }> = []
  let apiKeyId = ''
  // 第 10 行：定位用
  let lastRowId = ''
  let jobCounter = 0

  const doc = async (id: string) =>
    ({ ...(await payload.findByID({ collection: 'users', id, depth: 0, overrideAccess: true })), collection: 'users' as const }) as Account

  const addRow = async (rowNo: number, layer: string) => {
    const created = await payload.create({
      collection: 'bom-rows',
      data: { bomFile: bomFileId, customer: customerId, rowNo, rawData: { rowNo, 数量: 1 }, description: `层用例第 ${rowNo} 行`, qty: 1, refdes: `L${rowNo}`, layer, currentStatus: 'matched' },
      overrideAccess: true,
    })
    track.rows.push(String(created.id))
    return String(created.id)
  }

  const detail = (query: Record<string, string | number> = {}) => loadBomDetail(bomFileId, engineer, query)
  const rowNos = async (query: Record<string, string | number> = {}) => (await detail(query)).rows.map((row) => row.rowNo)

  const runExport = async (data: Partial<ExportJobData> = {}) =>
    processExportJob({
      data: { bomFileId, customerId, matchingRunId: runId, triggeredBy: String(engineer.id), locale: 'zh', exportTemplateId: 'legacy', ...data },
      id: `${marker}-${(jobCounter += 1)}`,
    } as unknown as Job<ExportJobData>)

  // 读导出的「BOM转化结果」页：每一行在页上有几条记录（行本身、标记、每个候选一条），都带着行号；
  // 物料编码等于给定编码的记录是候选那一条
  const readLegacy = async (storedFileId: string, materialCode?: string) => {
    const file = await payload.findByID({ collection: 'stored-files', id: storedFileId, depth: 0, overrideAccess: true })
    exportFiles.push({ id: String(file.id), bucket: String(file.bucket), storageKey: String(file.storageKey) })
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(await getObjectBuffer(String(file.bucket), String(file.storageKey)))
    const sheet = workbook.getWorksheet(translate('zh', 'exp.conversionName'))
    if (!sheet) throw new Error('导出里没有「BOM转化结果」页')
    // 表头那一行的值是从 1 开始编号的（0 位空着），下标就是列号
    const headers = (sheet.getRow(1).values as unknown[]).map((value) => String(value ?? ''))
    const columnOf = (name: string) => {
      const index = headers.indexOf(name)
      if (index < 1) throw new Error(`导出里没有「${name}」这一列`)
      return index
    }
    const noColumn = columnOf(translate('zh', 'exp.col.no'))
    const codeColumn = columnOf(translate('zh', 'exp.col.materialCode'))
    const rowNumbers = new Set<number>()
    let codedRows = 0
    for (let index = 2; index <= sheet.rowCount; index += 1) {
      const row = sheet.getRow(index)
      const rowNo = Number(row.getCell(noColumn).value)
      if (!rowNo) continue
      rowNumbers.add(rowNo)
      if (materialCode && String(row.getCell(codeColumn).value ?? '') === materialCode) codedRows += 1
    }
    return { filename: String(file.originalFilename), rowNumbers: [...rowNumbers].sort((a, b) => a - b), codedRows }
  }

  const runStats = async () => {
    const run = await payload.findByID({ collection: 'matching-runs', id: runId, depth: 0, overrideAccess: true })
    return (run.stats && typeof run.stats === 'object' ? run.stats : {}) as Record<string, unknown>
  }

  const lastAudit = async (targetId: string) => {
    const { docs } = await payload.find({
      collection: 'audit-logs',
      where: { and: [{ targetId: { equals: targetId } }, { action: { equals: 'export_bom_result' } }] },
      sort: '-createdAt',
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    return (docs[0]?.afterData && typeof docs[0].afterData === 'object' ? docs[0].afterData : {}) as Record<string, unknown>
  }

  beforeAll(async () => {
    payload = await getPayload({ config })
    const user = await payload.create({
      collection: 'users',
      data: { email: `layers-${marker}@autobom.test`, password: PASSWORD, role: await roleId(payload, 'engineer'), status: 'active', _verified: true },
      overrideAccess: true,
    })
    track.users.push(String(user.id))
    engineer = await doc(String(user.id))
    ruleVersionId = String((await ensureDefaultRuleVersion(payload)).id)
    const seeded = await seedQuotableBom(payload, { marker, reviewedBy: String(engineer.id), ruleVersionId })
    seed = seeded.seed
    for (const key of Object.keys(track) as Array<keyof QuotableTrack>) track[key].push(...seeded.track[key])
    bomFileId = seed.bomFileId
    customerId = seed.customerId
    runId = seed.runId

    // 十行：层写在顶面的（顶层 / Top / 两面都有）、底面的（B / Bottom）、第 3 层、认不出的（SMD）、没有写的
    await payload.update({ collection: 'bom-rows', id: seed.rowIds.priced, data: { layer: '顶层' }, overrideAccess: true })
    await payload.update({ collection: 'bom-rows', id: seed.rowIds.unpriced, data: { layer: 'B' }, overrideAccess: true })
    await addRow(5, 'Top')
    await addRow(6, 'Bottom')
    await addRow(7, 'T/B')
    await addRow(8, '3')
    await addRow(9, 'SMD')
    lastRowId = await addRow(10, '')
  }, 60_000)

  afterAll(async () => {
    const pool = getDbPool()
    // 整份导出完成时给发起人的通知：先删掉（它记着 BOM）
    await pool.query('DELETE FROM notifications WHERE target_id::text = ANY($1::text[])', [[...track.bomFiles]]).catch(() => undefined)
    for (const file of exportFiles) {
      await deleteObject(file.bucket, file.storageKey).catch(() => undefined)
      await pool.query('DELETE FROM stored_files WHERE id = $1', [file.id]).catch(() => undefined)
    }
    if (apiKeyId) {
      await pool.query('DELETE FROM api_usage_daily WHERE key_id = $1', [apiKeyId]).catch(() => undefined)
      await pool.query('DELETE FROM api_keys WHERE id = $1', [apiKeyId]).catch(() => undefined)
    }
    resetMemoryRateLimits()
    await cleanupQuotableBom(pool, track)
  }, 60_000)

  it('不筛不分组：整份文件各层的行数、有层与没有层的行数，每一行带着归出来的层号', async () => {
    const result = await detail()
    expect(result.layers).toEqual({ counts: [{ layerNo: 1, count: 3 }, { layerNo: 2, count: 3 }, { layerNo: 3, count: 1 }], labelled: 6, unlabelled: 4, groups: [] })
    // 两面都有的行在两个层里各算一次，所以各层之和比有层的行数多
    expect(result.layers.counts.reduce((sum, item) => sum + item.count, 0)).toBe(7)
    expect(result.pagination).toMatchObject({ layer: '', group: '', totalDocs: 10, totalPages: 1 })
    expect(result.stats.totalRows).toBe(10)
    expect(result.rows.map((row) => [row.rowNo, row.layer, row.layerNos, row.groupStart, row.groupContinues])).toEqual([
      [1, '顶层', [1], false, false],
      [2, 'B', [2], false, false],
      [3, '', [], false, false],
      [4, '', [], false, false],
      [5, 'Top', [1], false, false],
      [6, 'Bottom', [2], false, false],
      [7, 'T/B', [1, 2], false, false],
      [8, '3', [3], false, false],
      [9, 'SMD', [], false, false],
      [10, '', [], false, false],
    ])
  })

  it('按层筛选：层号或 none；各层的行数仍按整份文件算；认不出的层号按没给；和状态筛选叠加', async () => {
    expect(await rowNos({ layer: 1 })).toEqual([1, 5, 7])
    expect(await rowNos({ layer: '2' })).toEqual([2, 6, 7])
    expect(await rowNos({ layer: 3 })).toEqual([8])
    expect(await rowNos({ layer: 'none' })).toEqual([3, 4, 9, 10])
    const scoped = await detail({ layer: 1 })
    expect(scoped.pagination).toMatchObject({ layer: '1', totalDocs: 3, totalPages: 1, page: 1 })
    expect(scoped.layers).toMatchObject({ counts: [{ layerNo: 1, count: 3 }, { layerNo: 2, count: 3 }, { layerNo: 3, count: 1 }], labelled: 6, unlabelled: 4 })
    expect(scoped.layers.groups).toEqual([])
    expect(scoped.stats.totalRows).toBe(10)
    // 叠加状态：第 1 层里已确认的只有第 1 行，已匹配待确认的是第 5、7 行
    expect(await rowNos({ layer: 1, status: 'confirmed' })).toEqual([1])
    expect(await rowNos({ layer: 1, status: 'matched' })).toEqual([5, 7])
    // 认不出的层号：空、0、负数、小数、写的是 Top、太长——都按没给处理，整份照常分页
    for (const value of ['abc', 'top', '0', '-1', '1.5', '10000']) expect(await rowNos({ layer: value }), String(value)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    // 没有这一层：一行都没有，总页数至少是 1；请求的页码超了落在最后一页上
    const empty = await detail({ layer: 99, page: 5 })
    expect(empty.rows).toEqual([])
    expect(empty.pagination).toMatchObject({ page: 1, totalDocs: 0, totalPages: 1 })
  })

  it('按层分组：层号小的在前、没有层的在最后，先后相同保持行号先后；组头标在每组的第一行', async () => {
    const grouped = await detail({ group: 'layer' })
    expect(grouped.pagination).toMatchObject({ group: 'layer', layer: '', totalDocs: 10 })
    expect(grouped.rows.map((row) => row.rowNo)).toEqual([1, 5, 7, 2, 6, 8, 3, 4, 9, 10])
    expect(grouped.rows.filter((row) => row.groupStart).map((row) => row.rowNo)).toEqual([1, 2, 8, 3])
    expect(grouped.rows.some((row) => row.groupContinues)).toBe(false)
    // 各组的行数：取行排在最前面的那个层号——两面都有的第 7 行归在第 1 层，所以第 2 层是 2 行
    expect(grouped.layers.groups).toEqual([
      { layerNo: 1, count: 3 },
      { layerNo: 2, count: 2 },
      { layerNo: 3, count: 1 },
      { layerNo: null, count: 4 },
    ])
    // 按层筛选之后再分组：第 7 行归在第 1 层，第 2 行是第 2 层的头一行
    const scoped = await detail({ group: 'layer', layer: 2 })
    expect(scoped.rows.map((row) => [row.rowNo, row.groupStart])).toEqual([[7, true], [2, true], [6, false]])
    expect(scoped.layers.groups).toEqual([
      { layerNo: 1, count: 1 },
      { layerNo: 2, count: 2 },
    ])
  })

  it('按层分组时翻页：页上第一行接着上一页的同一组时标出来，组头照常标在页上各组的第一行', async () => {
    // 每页 4 行：第二页是第 6、8、3、4 行——第 6 行接着上一页的第 2 行（同一组），页上第一行照常带组头、写「续」；第 8 行与第 3 行各是一组的头一行
    const second = await detail({ group: 'layer', limit: 4, page: 2 })
    expect(second.rows.map((row) => [row.rowNo, row.groupStart, row.groupContinues])).toEqual([
      [6, true, true],
      [8, true, false],
      [3, true, false],
      [4, false, false],
    ])
    expect(second.pagination).toMatchObject({ page: 2, totalPages: 3 })
    const third = await detail({ group: 'layer', limit: 4, page: 3 })
    expect(third.rows.map((row) => [row.rowNo, row.groupStart, row.groupContinues])).toEqual([
      [9, true, true],
      [10, false, false],
    ])
    // 第一页的 first row 永远不写「续」
    const first = await detail({ group: 'layer', limit: 4, page: 1 })
    expect(first.rows[0]).toMatchObject({ rowNo: 1, groupStart: true, groupContinues: false })
  })

  it('定位到某一行：层筛选与分组都不带，页码按它在整份里的位置算', async () => {
    const focused = await detail({ layer: 1, group: 'layer', focusRowId: lastRowId, limit: 4 })
    expect(focused.focusRowId).toBe(lastRowId)
    expect(focused.pagination).toMatchObject({ layer: '', group: '', page: 3 })
    expect(focused.rows.map((row) => row.rowNo)).toEqual([9, 10])
  })

  it('只导出某一层：文件另存一份（文件名带层）、只有这一层的行，运行统计不变，审计里记下是哪一层', async () => {
    const before = await runStats()
    const result = await runExport({ layer: 1 })
    expect(result).toMatchObject({ matchingRunId: runId, layer: 1 })
    const file = await readLegacy(result.storedFileId)
    expect(file.filename.endsWith('-第 1 层.xlsx')).toBe(true)
    expect(file.rowNumbers).toEqual([1, 5, 7])
    // 这份 BOM 的「转化结果」没有被顶替
    expect(await runStats()).toEqual(before)
    const audit = await lastAudit(bomFileId)
    expect(audit).toMatchObject({ storedFile: result.storedFileId, rows: 3, layer: '1', filename: file.filename })
    // 没有层的行也能单独导出
    const none = await runExport({ layer: 'none' })
    const noneFile = await readLegacy(none.storedFileId)
    expect(noneFile.filename.endsWith('-未标层.xlsx')).toBe(true)
    expect(noneFile.rowNumbers).toEqual([3, 4, 9, 10])
    expect(await runStats()).toEqual(before)
    expect((await lastAudit(bomFileId)).layer).toBe('none')
  }, 60_000)

  it('整份导出：全部的行都在，运行统计写回这份文件，审计里层是空的', async () => {
    const result = await runExport()
    expect(result).toMatchObject({ matchingRunId: runId, layer: null })
    const file = await readLegacy(result.storedFileId)
    expect(file.filename.endsWith('-第 1 层.xlsx')).toBe(false)
    expect(file.rowNumbers).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    expect(await runStats()).toMatchObject({ conversionFile: result.storedFileId, conversionFilename: file.filename, exportLocale: 'zh' })
    expect(await lastAudit(bomFileId)).toMatchObject({ storedFile: result.storedFileId, rows: 10, layer: null })
  }, 60_000)

  it('行与候选超过 2000 条时全部读出来：2,100 行、2,100 个候选的 BOM，整份导出与按层导出都不缺', async () => {
    const pool = getDbPool()
    const stored = await payload.create({
      collection: 'stored-files',
      data: { filename: `${marker}-big.xlsx`, originalFilename: `${marker}-big.xlsx`, size: 128, sha256: `${marker}-big`, storageKey: `int/${marker}-big.xlsx`, bucket: 'autobom', sourceType: 'bom' },
      overrideAccess: true,
    })
    track.stored.push(String(stored.id))
    const bomFile = await payload.create({
      collection: 'bom-files',
      data: { file: String(stored.id), customer: customerId, versionLabel: `${marker}-big`, hash: `${marker}-big`, parseStatus: 'completed' },
      overrideAccess: true,
    })
    track.bomFiles.push(String(bomFile.id))
    const run = await payload.create({
      collection: 'matching-runs',
      data: { bomFile: String(bomFile.id), customer: customerId, ruleVersion: ruleVersionId, status: 'completed' },
      overrideAccess: true,
    })
    track.runs.push(String(run.id))
    // 行直接写进表（逐条建 2,100 行太慢）：行号除以 3 余 1 的是 Top、余 2 的是 Bottom、余 0 的没有写层；每行一个首选候选
    await pool.query(
      `INSERT INTO bom_rows (bom_file_id, customer_id, row_no, raw_data, manufacturer_p_n, description, qty, layer, current_status)
       SELECT $1, $2, n, jsonb_build_object('rowNo', n), $3, '贴片电阻', 1,
              CASE WHEN n % 3 = 1 THEN 'Top' WHEN n % 3 = 2 THEN 'Bottom' ELSE '' END, 'matched'
         FROM generate_series(1, $4::int) n`,
      [bomFile.id, customerId, `${marker}-10K`, 2100],
    )
    await pool.query(
      `INSERT INTO matching_candidates (matching_run_id, bom_row_id, customer_id, material_id, rank, score, is_selected)
       SELECT $1, r.id, $2, $3, 1, 95, true FROM bom_rows r WHERE r.bom_file_id = $4`,
      [run.id, customerId, seed.pricedMaterialId, bomFile.id],
    )
    for (const row of (await pool.query<{ id: string }>('SELECT id FROM bom_rows WHERE bom_file_id = $1', [bomFile.id])).rows) track.rows.push(row.id)
    for (const candidate of (await pool.query<{ id: string }>('SELECT id FROM matching_candidates WHERE matching_run_id = $1', [run.id])).rows) track.candidates.push(candidate.id)

    const materialCode = `${marker}-A`
    const whole = await processExportJob({
      data: { bomFileId: String(bomFile.id), customerId, matchingRunId: String(run.id), triggeredBy: String(engineer.id), locale: 'zh', exportTemplateId: 'legacy' },
      id: `${marker}-${(jobCounter += 1)}`,
    } as unknown as Job<ExportJobData>)
    const wholeFile = await readLegacy(whole.storedFileId, materialCode)
    expect(wholeFile.rowNumbers).toHaveLength(2100)
    expect(wholeFile.rowNumbers[0]).toBe(1)
    expect(wholeFile.rowNumbers[2099]).toBe(2100)
    // 每一行都有带着物料编码的候选那一条（此前只读前 2000 个候选，最后 100 行的候选不进导出）
    expect(wholeFile.codedRows).toBe(2100)

    const scoped = await processExportJob({
      data: { bomFileId: String(bomFile.id), customerId, matchingRunId: String(run.id), triggeredBy: String(engineer.id), locale: 'zh', exportTemplateId: 'legacy', layer: 2 },
      id: `${marker}-${(jobCounter += 1)}`,
    } as unknown as Job<ExportJobData>)
    const scopedFile = await readLegacy(scoped.storedFileId, materialCode)
    expect(scopedFile.filename.endsWith('-第 2 层.xlsx')).toBe(true)
    expect(scopedFile.rowNumbers).toHaveLength(700)
    expect(scopedFile.rowNumbers.every((rowNo) => rowNo % 3 === 2)).toBe(true)
    expect(scopedFile.codedRows).toBe(700)
    expect(await lastAudit(String(bomFile.id))).toMatchObject({ rows: 700, layer: '2' })
    // 详情页上这份大 BOM 的层筛选条：各层 700 行、没有层的 700 行
    const view = await loadBomDetail(String(bomFile.id), engineer, { layer: 3, limit: 200 })
    expect(view.layers).toEqual({ counts: [{ layerNo: 1, count: 700 }, { layerNo: 2, count: 700 }], labelled: 1400, unlabelled: 700, groups: [] })
    expect(view.pagination).toMatchObject({ totalDocs: 0, totalPages: 1 })
  }, 180_000)

  it('开放接口 GET /api/v1/boms/{id}：行带 layer 与 layerNos，?layer= 按层筛、分页按筛出来的行算，认不出的回 422', async () => {
    // 建密钥要「角色：管理」权限点：由一个管理员账号来建，密钥绑在工程师账号上（接口按绑定账号的权限点与范围判）
    const admin = await payload.create({
      collection: 'users',
      data: { email: `layers-${marker}-admin@autobom.test`, password: PASSWORD, role: await roleId(payload, 'admin'), status: 'active', _verified: true },
      overrideAccess: true,
    })
    track.users.push(String(admin.id))
    const actor = await payload.findByID({ collection: 'users', id: String(admin.id), depth: 1, overrideAccess: true })
    const key = await createApiKey(payload, { name: `${marker}-key`, scopes: ['boms:read'], ownerId: String(engineer.id), rateLimitPerMinute: 10_000, actor: actor as never })
    apiKeyId = key.id
    type Body = { data: { rows: Array<{ rowNo: number; layer: string; layerNos: number[] }> }; pagination: { totalDocs: number; totalPages: number; page: number } }
    const call = async (query: string) => {
      const response = await getV1Bom(new Request(`http://localhost/api/v1/boms/${bomFileId}${query}`, { headers: { Authorization: `Bearer ${key.plainTextKey}` } }), {
        params: Promise.resolve({ id: bomFileId }),
      })
      return { status: response.status, body: (await response.json()) as Body & { message?: string } }
    }
    const all = await call('')
    expect(all.status).toBe(200)
    expect(all.body.data.rows.map((row) => [row.rowNo, row.layer, row.layerNos])).toEqual([
      [1, '顶层', [1]],
      [2, 'B', [2]],
      [3, '', []],
      [4, '', []],
      [5, 'Top', [1]],
      [6, 'Bottom', [2]],
      [7, 'T/B', [1, 2]],
      [8, '3', [3]],
      [9, 'SMD', []],
      [10, '', []],
    ])
    expect(all.body.pagination.totalDocs).toBe(10)
    const first = await call('?layer=1&limit=2')
    expect(first.status).toBe(200)
    expect(first.body.data.rows.map((row) => row.rowNo)).toEqual([1, 5])
    expect(first.body.pagination).toMatchObject({ totalDocs: 3, totalPages: 2, page: 1 })
    expect((await call('?layer=1&limit=2&page=2')).body.data.rows.map((row) => row.rowNo)).toEqual([7])
    expect((await call('?layer=none')).body.data.rows.map((row) => row.rowNo)).toEqual([3, 4, 9, 10])
    expect((await call('?layer=9')).body.data.rows).toEqual([])
    for (const query of ['?layer=top', '?layer=0', '?layer=1.5', '?layer=']) {
      const bad = await call(query)
      expect(bad.status, query).toBe(422)
    }
  })
})
