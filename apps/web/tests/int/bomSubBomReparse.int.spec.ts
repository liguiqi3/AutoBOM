// @vitest-environment node
import type { Job } from 'bullmq'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { roleId } from '../helpers/roles'
import { lockTeardown } from '../helpers/teardownLock'
import config from '@/payload.config'
import { withAdvisoryLock } from '@/lib/db/advisoryLock'
import { getDbPool } from '@/lib/db/pool'
import { deleteObject, putObject } from '@/lib/storage/objectStorage'
import {
  carryOverSubBomReferencesOnReparse,
  loadBomSubBoms,
  SUB_BOM_GRAPH_LOCK_CLASS_ID,
  SUB_BOM_GRAPH_LOCK_KEY,
  transitionBomLifecycle,
} from '@/modules/bom'
import { JSON_BOM_SOURCE_MIME, loadImportJobDetail } from '@/modules/conversion'
import type { User } from '@/payload-types'
import { processBomImport, type BomImportJobData } from '@/worker/importWorker'

// 重新解析带上子 BOM 的引用（清单第 170 节，真实数据库）。重新解析生成的是一份新的 BOM：原 BOM 行上的引用按「工作表 + 行号」
// 找到新 BOM 里的同一行，带过去之前逐行重新核对（与手工设置是同一道关）；对不上的、核对不过的列进没带过去的行，不影响其余的行。
// 前两条走真实的导入任务（来源是一份 JSON，直接拿任务数据调 Worker 的处理函数），其余的直接调服务；
// 第三条（清单第 192 节）也走真实的导入任务：上传时沿用旧版结论，被沿用那一行的引用跟着带过去。
// 用例自建的记录全部按 ID 清理；绕过钩子直接改引用的一处（别的客户的子 BOM）在同一个用例里改回去

describe('重新解析带上子 BOM 的引用', () => {
  let payload: Payload
  const marker = `sbrep-${Date.now().toString(36)}`
  const track = { users: [] as string[], customers: [] as string[], stored: [] as string[], jobs: [] as string[], bomFiles: [] as string[] }
  const objects: Array<{ bucket: string; storageKey: string }> = []
  let customerId = ''
  let foreignCustomerId = ''
  let userId = ''
  let user: User
  let counter = 0
  // 走真实导入的那一组：来源文件、设过引用的那一份 BOM、两份子 BOM
  let storedFileId = ''
  let withRefs = ''
  let power = ''
  let io = ''

  // 一份轻量 BOM（只有来源文件的记录，没有对象、没有行）：当子 BOM、当沿用两头的 BOM 都用它
  const lightBom = async (owner: string, suffix: string) => {
    counter += 1
    const stored = await payload.create({
      collection: 'stored-files',
      data: { filename: `${marker}-${counter}.xlsx`, originalFilename: `${marker}-${counter}.xlsx`, size: 128, sha256: `${marker}-${counter}`, storageKey: `int/${marker}-${counter}.xlsx`, bucket: 'autobom', sourceType: 'bom' },
      overrideAccess: true,
    })
    track.stored.push(String(stored.id))
    const bomFile = await payload.create({
      collection: 'bom-files',
      data: { file: String(stored.id), customer: owner, versionLabel: `${marker}-${suffix}`, hash: `${marker}-${counter}`, parseStatus: 'completed' },
      overrideAccess: true,
    })
    track.bomFiles.push(String(bomFile.id))
    return String(bomFile.id)
  }
  const row = async (bomFileId: string, owner: string, rowNo: number, data: Record<string, unknown> = {}) => {
    const created = await payload.create({
      collection: 'bom-rows',
      data: { bomFile: bomFileId, customer: owner, rowNo, rawData: { rowNo, 数量: 1 }, description: `行 ${rowNo}`, qty: 1, refdes: `X${rowNo}`, currentStatus: 'confirmed', ...data },
      overrideAccess: true,
    })
    return String(created.id)
  }
  const setRef = (rowId: string, subBomId: string | null) => payload.update({ collection: 'bom-rows', id: rowId, data: { subBom: subBomId }, overrideAccess: true })
  // 绕过钩子直接改引用：别的客户的子 BOM 只有这样才能造出来（保存时拦得下）
  const linkSql = (rowId: string, subBomId: string | null) => getDbPool().query('UPDATE bom_rows SET sub_bom_id = $2::uuid WHERE id = $1::uuid', [rowId, subBomId])
  const sheetOf = (row: { normalizedData?: { sourceSheet?: unknown } | null }) => (typeof row.normalizedData?.sourceSheet === 'string' ? row.normalizedData.sourceSheet : '')
  // 一份 BOM 的行：[工作表, 行号, 引用的子 BOM]
  const rowsOf = async (bomFileId: string) => {
    const found = await payload.find({ collection: 'bom-rows', where: { bomFile: { equals: bomFileId } }, sort: 'rowNo', limit: 500, depth: 0, overrideAccess: true })
    return found.docs.map((item) => {
      const doc = item as unknown as { rowNo: number; subBom?: { id?: string } | string | null; normalizedData?: { sourceSheet?: unknown } | null }
      const subBom = typeof doc.subBom === 'string' ? doc.subBom : String(doc.subBom?.id ?? '')
      return [sheetOf(doc), doc.rowNo, subBom || null] as [string, number, string | null]
    })
  }
  // 某一份 BOM 里某个键上的行（同一个键有两行以上时按先后的次序）
  const rowIdsAt = async (bomFileId: string, rowNo: number, sheet = '') => {
    const found = await payload.find({ collection: 'bom-rows', where: { and: [{ bomFile: { equals: bomFileId } }, { rowNo: { equals: rowNo } }] }, sort: 'id', limit: 50, depth: 0, overrideAccess: true })
    return found.docs.filter((item) => sheetOf(item as unknown as { normalizedData?: { sourceSheet?: unknown } | null }) === sheet).map((item) => String(item.id))
  }
  const carryAudits = async (bomFileId: string) =>
    payload.find({
      collection: 'audit-logs',
      where: { and: [{ targetId: { equals: bomFileId } }, { action: { equals: 'bom_sub_bom_carry_over' } }] },
      limit: 20,
      depth: 0,
      overrideAccess: true,
      sort: 'createdAt',
    })
  const carry = (baseBomId: string, targetBomId: string) => carryOverSubBomReferencesOnReparse(payload, { baseBomId, targetBomId, actorId: userId })
  // 某一份 BOM 最近的一次匹配运行：沿用结论读的是基准 BOM 这次运行下的结论
  const latestRunId = async (bomFileId: string) => String((await payload.find({ collection: 'matching-runs', where: { bomFile: { equals: bomFileId } }, sort: '-createdAt', limit: 1, depth: 0, overrideAccess: true })).docs[0].id)

  // 真实的导入：来源是一份 JSON（与 Headless API 落库的一样）。重新解析的任务与 BOM 详情页那条路由一样，指向同一份来源文件，
  // 只在受理时写下的参数里多一个 reparseOf；直接拿任务数据调 Worker 的处理函数
  const storeJson = async (rows: Array<Record<string, unknown>>) => {
    const object = await putObject({ type: 'bom', originalFilename: `${marker}.json`, buffer: Buffer.from(JSON.stringify({ rows })), contentType: JSON_BOM_SOURCE_MIME })
    objects.push(object)
    const stored = await payload.create({
      collection: 'stored-files',
      data: { filename: object.filename, originalFilename: `${marker}.json`, mimeType: JSON_BOM_SOURCE_MIME, size: object.size, sha256: object.sha256, storageKey: object.storageKey, bucket: object.bucket, uploadedBy: userId, sourceType: 'bom' },
      overrideAccess: true,
    })
    track.stored.push(String(stored.id))
    return String(stored.id)
  }
  // 上传时沿用旧版结论的任务换一份来源文件（同一份文件、同一个客户只留一份 BOM），任务数据里带 carryOverFromBomId
  const runImport = async (options: { versionLabel: string; reparseOf?: string; sourceFile?: string; carryOverFromBomId?: string }) => {
    const sourceFile = options.sourceFile ?? storedFileId
    const job = await payload.create({
      collection: 'import-jobs',
      data: {
        jobType: 'bom_import',
        sourceFile,
        sourceHash: `${marker}-rows`,
        status: 'queued',
        retryCount: 0,
        rollbackable: true,
        triggeredBy: userId,
        stagingStats: { customerId, ...(options.reparseOf ? { reparseOf: options.reparseOf } : {}) },
      },
      overrideAccess: true,
    })
    track.jobs.push(String(job.id))
    const result = await processBomImport({
      data: { importJobId: String(job.id), storedFileId: sourceFile, customerId, uploadedBy: userId, versionLabel: options.versionLabel, bomSource: 'api-json', ...(options.carryOverFromBomId ? { carryOverFromBomId: options.carryOverFromBomId } : {}) },
      updateProgress: async () => undefined,
    } as unknown as Job<BomImportJobData>)
    const bomFileId = String(result.bomFileId)
    track.bomFiles.push(bomFileId)
    const after = await payload.findByID({ collection: 'import-jobs', id: job.id, depth: 0, overrideAccess: true })
    // 导入完成后的自动导出留下一份结果文件：记录与对象都要清
    const conversionFile = (after.finalStats as { conversionFile?: unknown } | null)?.conversionFile
    if (typeof conversionFile === 'string') {
      track.stored.push(conversionFile)
      const exportFile = (await payload.findByID({ collection: 'stored-files', id: conversionFile, depth: 0, overrideAccess: true })) as { bucket: string; storageKey: string }
      objects.push({ bucket: exportFile.bucket, storageKey: exportFile.storageKey })
    }
    return { bomFileId, job: after, jobId: String(job.id) }
  }
  const statsOf = (job: { finalStats?: unknown }) => (job.finalStats ?? {}) as Record<string, unknown>

  beforeAll(async () => {
    payload = await getPayload({ config })
    const created = await payload.create({
      collection: 'users',
      data: { email: `sbrep-${marker}@autobom.test`, password: 'TestPassword123!', role: await roleId(payload, 'engineer'), status: 'active', _verified: true },
      overrideAccess: true,
    })
    track.users.push(String(created.id))
    userId = String(created.id)
    user = created as unknown as User
    for (const name of ['Customer', 'Other']) {
      const customer = await payload.create({ collection: 'customers', data: { name: `${marker}-${name}`, code: `${marker}-${name}`, status: 'active' }, overrideAccess: true })
      track.customers.push(String(customer.id))
      if (!customerId) customerId = String(customer.id)
      else foreignCustomerId = String(customer.id)
    }
  }, 120_000)

  afterAll(async () => {
    // 先查出 ID 再按 ID 删，放进一个事务。指向 BOM、任务与文件的外键都是删目标即置空，所以挂在它们上面的行要自己先删
    const client = await getDbPool().connect()
    try {
      await client.query('BEGIN')
      // 与其它并行用例文件的收尾事务排队执行，不让两边互相等对方锁住的通知行（成因见 helpers/teardownLock.ts）
      await lockTeardown(client)
      const ids = async (sql: string, values: unknown[]) => (await client.query(sql, values)).rows.map((row: { id: string }) => row.id)
      const rows = await ids('SELECT id FROM bom_rows WHERE bom_file_id = ANY($1::uuid[])', [track.bomFiles])
      const runs = await ids('SELECT id FROM matching_runs WHERE bom_file_id = ANY($1::uuid[])', [track.bomFiles])
      const reviews = await ids('SELECT id FROM bom_row_reviews WHERE bom_row_id = ANY($1::uuid[])', [rows])
      const comments = await ids('SELECT id FROM bom_row_comments WHERE bom_row_id = ANY($1::uuid[])', [rows])
      const candidates = await ids('SELECT id FROM matching_candidates WHERE bom_row_id = ANY($1::uuid[])', [rows])
      // 冻结与解冻在 BOM 上留下状态流转记录：先于 BOM 删
      const transitions = await ids('SELECT id FROM bom_status_transitions WHERE bom_file_id = ANY($1::uuid[])', [track.bomFiles])
      await client.query('DELETE FROM bom_status_transitions WHERE id = ANY($1::uuid[])', [transitions])
      await client.query('DELETE FROM notifications WHERE recipient_id = ANY($1::uuid[]) OR target_id::text = ANY($2::text[])', [
        track.users,
        [...track.bomFiles, ...track.jobs],
      ])
      await client.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [
        track.users,
        [...track.bomFiles, ...rows, ...runs, ...track.jobs, ...track.stored],
      ])
      await client.query('DELETE FROM bom_row_comments WHERE id = ANY($1::uuid[])', [comments])
      await client.query('DELETE FROM bom_row_reviews WHERE id = ANY($1::uuid[])', [reviews])
      await client.query('DELETE FROM matching_candidates WHERE id = ANY($1::uuid[])', [candidates])
      await client.query('DELETE FROM staging_bom_rows WHERE import_job_id = ANY($1::uuid[])', [track.jobs])
      await client.query("DELETE FROM job_outbox WHERE payload_data->>'importJobId' = ANY($1::text[])", [track.jobs])
      await client.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [rows])
      await client.query('DELETE FROM matching_runs WHERE id = ANY($1::uuid[])', [runs])
      await client.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [track.bomFiles])
      await client.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [track.jobs])
      await client.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [track.stored])
      await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [track.users])
      await client.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [track.customers])
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
    for (const object of objects) await deleteObject(object.bucket, object.storageKey).catch(() => undefined)
  })

  it('任务记着重新解析的来源：新 BOM 的行按行号带上引用，完成统计、审计与任务详情里都有结果；不是重新解析的任务没有这一项', async () => {
    storedFileId = await storeJson([
      { refdes: 'U1', manufacturerPN: `${marker}-U1`, description: '主控', qty: 1 },
      { refdes: 'U2', manufacturerPN: `${marker}-U2`, description: '电源板组件', qty: 2 },
      { refdes: 'R1', manufacturerPN: `${marker}-R1`, description: '电阻', qty: 10 },
      { refdes: 'U3', manufacturerPN: `${marker}-U3`, description: '接口板组件', qty: 1 },
    ])
    const first = await runImport({ versionLabel: `${marker}-v1` })
    expect(first.job.status).toBe('completed')
    expect(statsOf(first.job).subBomCarryOver).toBeUndefined()

    // 原 BOM 上还没有引用：照常完成，两样都是空的，不写审计；任务详情里说「没有要带过来的」
    const empty = await runImport({ versionLabel: `${marker}-v2`, reparseOf: first.bomFileId })
    expect(empty.job.status).toBe('completed')
    expect(statsOf(empty.job).subBomCarryOver).toEqual({ baseBomId: first.bomFileId, carried: [], notCarried: [], failed: false })
    expect((await carryAudits(empty.bomFileId)).docs).toHaveLength(0)
    withRefs = empty.bomFileId
    const detail = await loadImportJobDetail(empty.jobId, user)
    expect(detail?.subBomCarryOver).toEqual({ baseBom: { id: first.bomFileId, versionLabel: `${marker}-v1` }, carried: [], notCarried: [], failed: false })

    // 在这份 BOM 上设两处引用，再重新解析一次
    power = await lightBom(customerId, 'power')
    io = await lightBom(customerId, 'io')
    const baseRow2 = (await rowIdsAt(withRefs, 2))[0]
    const baseRow4 = (await rowIdsAt(withRefs, 4))[0]
    await setRef(baseRow2, power)
    await setRef(baseRow4, io)
    const third = await runImport({ versionLabel: `${marker}-v3`, reparseOf: withRefs })
    expect(third.job.status).toBe('completed')
    const newRow2 = (await rowIdsAt(third.bomFileId, 2))[0]
    const newRow4 = (await rowIdsAt(third.bomFileId, 4))[0]
    expect(await rowsOf(third.bomFileId)).toEqual([
      ['', 1, null],
      ['', 2, power],
      ['', 3, null],
      ['', 4, io],
    ])
    expect(statsOf(third.job).subBomCarryOver).toEqual({
      baseBomId: withRefs,
      carried: [
        { rowId: newRow2, rowNo: 2, sheet: '', subBomId: power },
        { rowId: newRow4, rowNo: 4, sheet: '', subBomId: io },
      ],
      notCarried: [],
      failed: false,
    })
    const audits = await carryAudits(third.bomFileId)
    expect(audits.docs).toHaveLength(1)
    expect(audits.docs[0]).toMatchObject({
      module: 'bom',
      targetType: 'bom-files',
      beforeData: { baseBomId: withRefs },
      afterData: { source: 'reparse', carriedCount: 2, notCarriedCount: 0, carried: [{ rowId: newRow2, rowNo: 2, subBomId: power }, { rowId: newRow4, rowNo: 4, subBomId: io }], notCarried: [] },
    })
    // 操作人是触发这次重新解析的账号
    expect(String(audits.docs[0].actor)).toBe(userId)
    // 原 BOM 上的引用原样留着；新 BOM 的详情页那一栏读得到
    expect(await rowsOf(withRefs)).toEqual([
      ['', 1, null],
      ['', 2, power],
      ['', 3, null],
      ['', 4, io],
    ])
    const view = await loadBomSubBoms(payload, { bomFileId: third.bomFileId, user })
    expect(view.rows.map((entry) => [entry.rowNo, entry.subBom?.id])).toEqual([
      [2, power],
      [4, io],
    ])
    const carried = await loadImportJobDetail(third.jobId, user)
    expect(carried?.subBomCarryOver).toMatchObject({ baseBom: { id: withRefs, versionLabel: `${marker}-v2` }, carried: [{ rowNo: 2 }, { rowNo: 4 }], notCarried: [], failed: false })
  }, 180_000)

  it('带不过去的行只影响这一行：原 BOM 上有一处引用是别的客户的 BOM，其余的照常带过去，这一行连原因一起列出来', async () => {
    const foreignBom = await lightBom(foreignCustomerId, 'foreign')
    const baseRow3 = (await rowIdsAt(withRefs, 3))[0]
    await linkSql(baseRow3, foreignBom)
    try {
      const fourth = await runImport({ versionLabel: `${marker}-v4`, reparseOf: withRefs })
      expect(fourth.job.status).toBe('completed')
      expect(await rowsOf(fourth.bomFileId)).toEqual([
        ['', 1, null],
        ['', 2, power],
        ['', 3, null],
        ['', 4, io],
      ])
      const stats = statsOf(fourth.job).subBomCarryOver as { carried: unknown[]; notCarried: Array<Record<string, unknown>>; failed: boolean }
      expect(stats.carried.map((item) => (item as { rowNo: number }).rowNo)).toEqual([2, 4])
      expect(stats.notCarried).toEqual([{ rowId: baseRow3, rowNo: 3, sheet: '', subBomId: foreignBom, reason: 'customer' }])
      expect(stats.failed).toBe(false)
      const audits = await carryAudits(fourth.bomFileId)
      expect(audits.docs[0]).toMatchObject({ afterData: { carriedCount: 2, notCarriedCount: 1, notCarried: [{ rowNo: 3, reason: 'customer' }] } })
      const detail = await loadImportJobDetail(fourth.jobId, user)
      expect(detail?.subBomCarryOver?.notCarried).toEqual([{ rowId: baseRow3, rowNo: 3, sheet: '', reason: 'customer' }])
    } finally {
      await linkSql(baseRow3, null)
    }
  }, 120_000)

  it('上传时沿用旧版结论（任务带 carryOverFromBomId）：被沿用那一行在旧版上的引用带到新 BOM 的同一行，任务统计、任务详情与审计里都有；结论没有沿用的行不带', async () => {
    // 旧版三行：第 1、2 行上有子 BOM 的引用，两行都有一个结论（忽略）；第 3 行没有结论
    const oldSource = await storeJson([
      { refdes: 'C1', manufacturerPN: `${marker}-C1`, description: '电容', qty: 4 },
      { refdes: 'C2', manufacturerPN: `${marker}-C2`, description: '电阻', qty: 2 },
      { refdes: 'C3', manufacturerPN: `${marker}-C3`, description: '电感', qty: 1 },
    ])
    const base = await runImport({ versionLabel: `${marker}-old`, sourceFile: oldSource })
    expect(base.job.status).toBe('completed')
    const boardA = await lightBom(customerId, 'board-a')
    const boardB = await lightBom(customerId, 'board-b')
    const baseRow1 = (await rowIdsAt(base.bomFileId, 1))[0]
    const baseRow2 = (await rowIdsAt(base.bomFileId, 2))[0]
    await setRef(baseRow1, boardA)
    await setRef(baseRow2, boardB)
    const baseRunId = await latestRunId(base.bomFileId)
    for (const rowId of [baseRow1, baseRow2]) {
      await payload.create({
        collection: 'bom-row-reviews',
        data: { bomRow: rowId, matchingRun: baseRunId, customer: customerId, action: 'ignore_row', reviewedBy: userId, reviewedAt: new Date().toISOString() },
        overrideAccess: true,
      })
      await payload.update({ collection: 'bom-rows', id: rowId, data: { currentStatus: 'ignored' }, overrideAccess: true })
    }
    // 新版：第 2 行换了料号（变了），第 1、3 行没变。上传时勾了「换版自动沿用」，以旧版为基准
    const newSource = await storeJson([
      { refdes: 'C1', manufacturerPN: `${marker}-C1`, description: '电容', qty: 4 },
      { refdes: 'C2', manufacturerPN: `${marker}-C2B`, description: '电阻', qty: 2 },
      { refdes: 'C3', manufacturerPN: `${marker}-C3`, description: '电感', qty: 1 },
    ])
    const target = await runImport({ versionLabel: `${marker}-new`, sourceFile: newSource, carryOverFromBomId: base.bomFileId })
    expect(target.job.status).toBe('completed')
    const newRow1 = (await rowIdsAt(target.bomFileId, 1))[0]
    const newRow2 = (await rowIdsAt(target.bomFileId, 2))[0]
    const statusOf = async (rowId: string) => String((await payload.findByID({ collection: 'bom-rows', id: rowId, depth: 0, overrideAccess: true })).currentStatus)
    // 第 1 行没变、结论沿用过来了，引用跟着过来；第 2 行变了、结论不沿用，引用也不带；第 3 行没有结论，什么都不发生
    expect(await rowsOf(target.bomFileId)).toEqual([
      ['', 1, boardA],
      ['', 2, null],
      ['', 3, null],
    ])
    expect(await statusOf(newRow1)).toBe('ignored')
    expect(await statusOf(newRow2)).not.toBe('ignored')
    expect(statsOf(target.job).subBomCarryOver).toEqual({ baseBomId: base.bomFileId, carried: [{ rowId: newRow1, rowNo: 1, sheet: '', subBomId: boardA }], notCarried: [], failed: false })
    // 审计记的是换版沿用（与重新解析那一条分得开），基准是旧版
    const audits = await carryAudits(target.bomFileId)
    expect(audits.docs).toHaveLength(1)
    expect(audits.docs[0]).toMatchObject({
      targetType: 'bom-files',
      beforeData: { baseBomId: base.bomFileId },
      afterData: { source: 'compare', carriedCount: 1, notCarriedCount: 0, carried: [{ rowId: newRow1, rowNo: 1, subBomId: boardA }], notCarried: [] },
    })
    expect(String(audits.docs[0].actor)).toBe(userId)
    // 旧版上的引用与结论原样留着；任务详情页那个面板列得出这一行，链接指向旧版
    expect(await rowsOf(base.bomFileId)).toEqual([
      ['', 1, boardA],
      ['', 2, boardB],
      ['', 3, null],
    ])
    const detail = await loadImportJobDetail(target.jobId, user)
    expect(detail?.subBomCarryOver).toEqual({ baseBom: { id: base.bomFileId, versionLabel: `${marker}-old` }, carried: [{ rowId: newRow1, rowNo: 1, sheet: '' }], notCarried: [], failed: false })
    // 既没有重新解析、也没有沿用结论的任务照旧没有这一项（第一条用例里的那一次）
    expect(statsOf(base.job).subBomCarryOver).toBeUndefined()
  }, 180_000)

  it('多工作表：行号相同、工作表不同的两行不是同一行', async () => {
    const base = await lightBom(customerId, 'sheet-base')
    const target = await lightBom(customerId, 'sheet-target')
    const sub = await lightBom(customerId, 'sheet-sub')
    const powerRow = await row(base, customerId, 2, { normalizedData: { sourceSheet: '电源' } })
    const ioRow = await row(base, customerId, 2, { normalizedData: { sourceSheet: '接口' } })
    await setRef(powerRow, sub)
    await setRef(ioRow, sub)
    const targetIo = await row(target, customerId, 2, { normalizedData: { sourceSheet: '接口' } })

    const result = await carry(base, target)
    expect(result.carried).toEqual([{ rowId: targetIo, rowNo: 2, sheet: '接口', subBomId: sub }])
    expect(result.notCarried).toEqual([{ rowId: powerRow, rowNo: 2, sheet: '电源', subBomId: sub, reason: 'noRow' }])
    expect(await rowsOf(target)).toEqual([['接口', 2, sub]])
  })

  it('新 BOM 里没有的行、对不上是哪一行的、这一行上已经设了别的引用的，都不猜；已经带着同一份引用的算带过来了', async () => {
    const base = await lightBom(customerId, 'mix-base')
    const target = await lightBom(customerId, 'mix-target')
    const sub = await lightBom(customerId, 'mix-sub')
    const other = await lightBom(customerId, 'mix-other')
    const base1 = await row(base, customerId, 1)
    const base2 = await row(base, customerId, 2)
    const base7 = await row(base, customerId, 7)
    const base8 = await row(base, customerId, 8)
    await setRef(base1, sub)
    await setRef(base2, sub)
    await setRef(base7, other)
    await setRef(base8, sub)
    const target1 = await row(target, customerId, 1)
    const target2 = await row(target, customerId, 2)
    // 新 BOM 的第 2 行上已经设了别的引用；第 8 行有两行
    await setRef(target2, other)
    await row(target, customerId, 8)
    await row(target, customerId, 8)

    const result = await carry(base, target)
    expect(result.carried).toEqual([{ rowId: target1, rowNo: 1, sheet: '', subBomId: sub }])
    expect(result.notCarried.map((item) => [item.rowId, item.rowNo, item.reason])).toEqual([
      [base2, 2, 'alreadySet'],
      [base7, 7, 'noRow'],
      [base8, 8, 'ambiguous'],
    ])
    expect((await rowsOf(target)).map(([sheet, rowNo, subBomId]) => [sheet, rowNo, subBomId])).toEqual([
      ['', 1, sub],
      ['', 2, other],
      ['', 8, null],
      ['', 8, null],
    ])
    const audits = await carryAudits(target)
    expect(audits.docs).toHaveLength(1)
    expect(audits.docs[0]).toMatchObject({ beforeData: { baseBomId: base }, afterData: { source: 'reparse', carriedCount: 1, notCarriedCount: 3 } })

    // 同一个任务再跑一遍：第 1 行已经带着同一份引用，算带过来了，不去覆盖也没有再写
    const spy = vi.spyOn(payload, 'update')
    try {
      expect((await carry(base, target)).carried).toEqual([{ rowId: target1, rowNo: 1, sheet: '', subBomId: sub }])
      expect(spy).not.toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
    // 原 BOM 上没有引用时什么都不做，也不写审计
    const plain = await lightBom(customerId, 'plain')
    expect(await carry(plain, target)).toEqual({ carried: [], notCarried: [] })
    expect((await carryAudits(target)).docs).toHaveLength(1)
  })

  it('带过去之前逐行重新核对：会成环的、层数会超限的都不带，原因各记各的', async () => {
    const customer = customerId
    const base = await lightBom(customer, 'check-base')
    const target = await lightBom(customer, 'check-target')
    // 成环：base 的第 1 行引用 x，x 的第 1 行引用 target——带到 target 上就成了环
    const x = await lightBom(customer, 'x')
    const xRow = await row(x, customer, 1)
    await row(target, customer, 1)
    await row(target, customer, 2)
    await setRef(xRow, target)
    const base1 = await row(base, customer, 1)
    await setRef(base1, x)
    // 层数：base 的第 2 行引用 c1 时 c1 → … → c9，连同 base 一共 10 层，存得下；
    // 之后 c9 又引用了 c10，base → … → c10 就是 11 层。带过去时按现在的图核对
    const chain: string[] = []
    for (let index = 9; index >= 1; index -= 1) {
      chain[index] = await lightBom(customer, `c${index}`)
      await row(chain[index], customer, 1, index < 9 ? { subBom: chain[index + 1] } : {})
    }
    const base2 = await row(base, customer, 2)
    await setRef(base2, chain[1])
    const c10 = await lightBom(customer, 'c10')
    await setRef((await rowIdsAt(chain[9], 1))[0], c10)

    const result = await carry(base, target)
    expect(result.carried).toEqual([])
    expect(result.notCarried.map((item) => [item.rowNo, item.reason])).toEqual([
      [1, 'cycle'],
      [2, 'tooDeep'],
    ])
    expect(await rowsOf(target)).toEqual([
      ['', 1, null],
      ['', 2, null],
    ])
    // 一行都没有写：不记审计（没带过去的行在任务统计里列着）
    expect((await carryAudits(target)).docs).toHaveLength(0)
  })

  it('新 BOM 冻结的时候一行都不带，原因记成冻结；解冻之后能带', async () => {
    const base = await lightBom(customerId, 'lock-base')
    const target = await lightBom(customerId, 'lock-target')
    const sub = await lightBom(customerId, 'lock-sub')
    const baseRow = await row(base, customerId, 1)
    await row(target, customerId, 1)
    await setRef(baseRow, sub)

    await transitionBomLifecycle(payload, { bomFileId: target, user, action: 'freeze', note: '等客户确认' })
    try {
      expect((await carry(base, target)).notCarried).toEqual([{ rowId: baseRow, rowNo: 1, sheet: '', subBomId: sub, reason: 'locked' }])
      expect(await rowsOf(target)).toEqual([['', 1, null]])
    } finally {
      await transitionBomLifecycle(payload, { bomFileId: target, user, action: 'unfreeze' })
    }
    expect((await carry(base, target)).carried).toHaveLength(1)
    expect(await rowsOf(target)).toEqual([['', 1, sub]])
  })

  it('整次沿用从读第一行起就握着引用图上的锁、握到提交：读完还没核对的时候，以及写入之后、提交之前，别的连接都拿不到这把锁', async () => {
    const base = await lightBom(customerId, 'hold-base')
    const target = await lightBom(customerId, 'hold-target')
    const sub = await lightBom(customerId, 'hold-sub')
    await setRef(await row(base, customerId, 1), sub)
    await row(target, customerId, 1)

    // 先确认锁是空的：别的用例文件可能正好在设置引用
    const client = await getDbPool().connect()
    const tryLock = async () =>
      ((await client.query('SELECT pg_try_advisory_lock($1::int, hashtext($2::text)) AS ok', [SUB_BOM_GRAPH_LOCK_CLASS_ID, SUB_BOM_GRAPH_LOCK_KEY])).rows[0].ok as boolean)
    // 锁是不是被别人握着。探到锁是空的就马上放开，不让这一次探测挡住后面还在跑的沿用
    const heldElsewhere = async () => {
      const free = await tryLock()
      if (free) await client.query('SELECT pg_advisory_unlock_all()')
      return !free
    }
    const realFind = payload.db.find.bind(payload.db) as (args: never) => Promise<unknown>
    const realUpdateOne = payload.db.updateOne.bind(payload.db) as (args: never) => Promise<unknown>
    // 一个停靠点：第一次走到时停住（至多 1.5 秒），之后放行
    const park = () => {
      let parked = false
      let resume: () => void = () => undefined
      let announce: () => void = () => undefined
      const resumed = new Promise<void>((resolve) => {
        resume = resolve
      })
      const started = new Promise<void>((resolve) => {
        announce = resolve
      })
      return {
        arrive: () => {
          if (!parked) {
            parked = true
            announce()
            return Promise.race([resumed, new Promise<void>((resolve) => setTimeout(resolve, 1500))])
          }
          return Promise.resolve()
        },
        wait: () => Promise.race([started.then(() => 'parked'), new Promise<string>((resolve) => setTimeout(() => resolve('timeout'), 5000))]),
        go: () => resume(),
      }
    }
    // 两个停靠点：事务里第一次读行之后（还没核对、没写）、第一次写之后（还没提交）。
    // 只看写入那一段不够：写入时变更钩子会在同一个事务上再取一次这把锁，看不出沿用自己有没有先取
    const reading = park()
    const writing = park()
    const findSpy = vi.spyOn(payload.db, 'find').mockImplementation((async (args: never) => {
      const result = await realFind(args)
      const call = args as { collection?: string; req?: { transactionID?: string } }
      if (call.collection === 'bom-rows' && call.req?.transactionID) await reading.arrive()
      return result
    }) as never)
    const updateSpy = vi.spyOn(payload.db, 'updateOne').mockImplementation((async (args: never) => {
      const result = await realUpdateOne(args)
      await writing.arrive()
      return result
    }) as never)
    try {
      let free = false
      for (const until = Date.now() + 5000; !free && Date.now() < until; ) {
        free = await tryLock()
        if (free) await client.query('SELECT pg_advisory_unlock_all()')
        else await new Promise((resolve) => setTimeout(resolve, 50))
      }
      expect(free).toBe(true)

      const carrying = carry(base, target)
      // 事务里第一次读行之后：还没核对、没写，锁已经握着
      expect(await reading.wait()).toBe('parked')
      expect(await heldElsewhere()).toBe(true)
      reading.go()
      // 写入之后、提交之前：仍然握着；停着的这一段里，另一条连接上的会话锁也拿不到（同一把锁）
      expect(await writing.wait()).toBe('parked')
      expect(await tryLock()).toBe(false)
      const session = await Promise.race([
        withAdvisoryLock(SUB_BOM_GRAPH_LOCK_CLASS_ID, SUB_BOM_GRAPH_LOCK_KEY, async () => 'got').catch((error: unknown) => `error: ${String(error)}`),
        new Promise<string>((resolve) => setTimeout(() => resolve('waiting'), 400)),
      ])
      expect(session).toBe('waiting')
      writing.go()
      expect((await carrying).carried).toHaveLength(1)
      // 提交之后这一次沿用不再握着锁。别的用例文件可能正好在设置引用、上面那个等锁的会话也可能正好接上，
      // 所以等到锁空出来为止（至多 5 秒）；真漏了放开就一直等不到
      let released = false
      for (const until = Date.now() + 5000; !released && Date.now() < until; ) {
        released = await tryLock()
        if (released) await client.query('SELECT pg_advisory_unlock_all()')
        else await new Promise((resolve) => setTimeout(resolve, 50))
      }
      expect(released).toBe(true)
    } finally {
      reading.go()
      writing.go()
      findSpy.mockRestore()
      updateSpy.mockRestore()
      await client.query('SELECT pg_advisory_unlock_all()').catch(() => undefined)
      client.release()
    }
    expect(await rowsOf(target)).toEqual([['', 1, sub]])
  })
})
