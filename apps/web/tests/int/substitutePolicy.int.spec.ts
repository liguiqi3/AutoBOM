// @vitest-environment node
import type { Job } from 'bullmq'
import ExcelJS from 'exceljs'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { lockTeardown } from '../helpers/teardownLock'
import { roleId } from '../helpers/roles'
import { publishRuleVersionQuietly } from '../helpers/ruleVersions'
import type { User } from '@/payload-types'
import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { deleteObject, putObject } from '@/lib/storage/objectStorage'
import { createImportProfile } from '@/modules/bom'
import { updateCustomerPreferences } from '@/modules/customers'
import { loadMatchingRunDetail, runMatchingForBomFile } from '@/modules/matching'
import { decideRow, decideRows, loadReviewQueue, loadReviewWorkbench } from '@/modules/review'
import { processBomImport, type BomImportJobData } from '@/worker/importWorker'

type Account = User & { collection: 'users' }

// 操作被拒绝时返回状态码（抛出来的 APIError），成功返回 ok
const status = async (work: () => Promise<unknown>) => {
  try {
    await work()
    return 'ok'
  } catch (error) {
    return (error as { status?: number }).status ?? String(error)
  }
}

type RunStats = {
  matchingProfileId?: string | null
  matchingPolicy?: { candidateLimit?: number; disabled?: string[]; pnFuzzyEnabled?: boolean }
  substituteRows?: number
  substituteSourceCounts?: Record<string, number>
  customerPreferences?: { substitutePolicy?: string }
}

// 客户偏好里的「首选匹配方案」与「替代料策略」（真实数据库、真实对象存储，空库自给自足）。
// 这份用例回答三个问题，都有对照：
// 1. 上传或重跑时没有显式选匹配方案，真实匹配运行（含导入 Worker 那条链路）是不是真的用了客户的首选匹配方案；
// 2. 导入 Worker 那条链路上，显式给的单项（系统默认、某个方案）与上传页的「不用方案」是不是都被如实执行；
// 3. 运行有没有给替代料行做标记；「严格按原厂料号」是不是真的只认真值表与原厂料号；「替代料需重点复核」在确认结论时是不是真的拦了
describe('客户偏好：首选匹配方案与替代料策略', () => {
  let payload: Payload
  const marker = `int-sub-${Date.now().toString(36)}`
  const ids = {
    customerA: '',
    customerB: '',
    stored: '',
    ruleVersion: '',
    importProfile: '',
    mpPref: '',
    mpDefault: '',
    bom: '',
    rowX: '',
    rowP: '',
    rowD: '',
    rowF: '',
  }
  const materialIds: string[] = []
  const userIds: string[] = []
  const bomIds: string[] = []
  const runIds: string[] = []
  const workerJobs: string[] = []
  const workerBoms: string[] = []
  const workerStored: string[] = []
  const accounts = {} as Record<'engineer', Account>

  beforeAll(async () => {
    payload = await getPayload({ config })
    ids.customerA = String((await payload.create({ collection: 'customers', data: { name: `${marker}-A`, code: `${marker}-A`, status: 'active' }, overrideAccess: true })).id)
    ids.customerB = String((await payload.create({ collection: 'customers', data: { name: `${marker}-B`, code: `${marker}-B`, status: 'active' }, overrideAccess: true })).id)
    const createdUser = await payload.create({
      collection: 'users',
      data: { email: `${marker}-eng@autobom.test`, username: `${marker}-eng`, password: 'TestPassword123!', role: await roleId(payload, 'engineer'), status: 'active', _verified: true },
      overrideAccess: true,
    })
    userIds.push(String(createdUser.id))
    accounts.engineer = { ...(await payload.findByID({ collection: 'users', id: createdUser.id, depth: 0, overrideAccess: true })), collection: 'users' } as Account

    ids.stored = String(
      (
        await payload.create({
          collection: 'stored-files',
          data: { filename: `${marker}.xlsx`, originalFilename: `${marker}.xlsx`, size: 64, sha256: marker, storageKey: `int/${marker}.xlsx`, bucket: 'autobom', sourceType: 'bom' },
          overrideAccess: true,
        })
      ).id,
    )

    // 规则版本：本用例的匹配都显式传它。发布但不让它成为别的用例采样到的默认版本（发布要有分类规则，补一条用不上的）
    ids.ruleVersion = String((await payload.create({ collection: 'rule-versions', data: { versionCode: `${marker}-v1`, status: 'draft', hash: `${marker}-rv` }, overrideAccess: true })).id)
    await payload.create({
      collection: 'classification-rules',
      data: { ruleVersion: ids.ruleVersion, name: `分立 ${marker}`, priority: 10, conditions: { keyword: '分立占位' }, outputs: { category: '分立' }, enabled: true },
      overrideAccess: true,
    })
    await payload.create({
      collection: 'package-rules',
      data: { ruleVersion: ids.ruleVersion, normalizedPackage: '0603', aliases: [{ value: 'C0603' }], priority: 100, enabled: true },
      overrideAccess: true,
    })
    await payload.create({
      collection: 'regex-patterns',
      data: { ruleVersion: ids.ruleVersion, name: `cap ${marker}`, targetField: '容值标准化', pattern: '(\\d+nF)', flags: 'i', extractType: 'regex', priority: 100, enabled: true },
      overrideAccess: true,
    })
    await publishRuleVersionQuietly(payload, ids.ruleVersion)

    // 物料：三个同一料号的（原厂料号精确命中有三个候选，用来区分候选上限）；两个同参数的电容（参数匹配的替代料；
    // 参数取 314nF / 61V——另一组独特的组合，projectsAndPreferences 用例用的是 473nF / 73V，并行时会互相进对方的参数候选）；
    // 一个肖特基二极管 SOD-323（描述关键词回退能找到的替代料）
    const makeMaterial = async (data: Record<string, unknown>) => {
      const id = String((await payload.create({ collection: 'materials', data: { lifecycleStatus: 'active', isActive: true, ...data } as never, overrideAccess: true })).id)
      materialIds.push(id)
      return id
    }
    for (const suffix of ['1', '2', '3']) {
      await makeMaterial({ materialCode: `${marker}-M-X${suffix}`, normalizedName: `贴片电阻 ${suffix}`, manufacturerPN: `${marker}-PN-X`, category: '电阻', defaultPackage: '0603' })
    }
    for (const [suffix, brand] of [['1', 'YAGEO'], ['2', 'TDK']] as const) {
      const id = await makeMaterial({ materialCode: `${marker}-M-P${suffix}`, normalizedName: `贴片电容 314nF 61V 0603 ${suffix}`, manufacturerPN: `${marker}-PN-P${suffix}`, manufacturer: brand, category: '电容', defaultPackage: '0603' })
      await payload.create({ collection: 'material-parameters', data: { material: id, category: '电容', package: '0603', capacitance: '314nF', voltage: '61V' }, overrideAccess: true })
    }
    await makeMaterial({ materialCode: `${marker}-M-S1`, normalizedName: '肖特基二极管 30V 200mA SOD-323', manufacturerPN: `${marker}-PN-S`, category: '肖特基二极管', defaultPackage: 'SOD-323' })

    // 两个匹配方案都属于客户 A：首选方案把候选上限设成 2，默认方案（isDefault）设成 1——候选数一眼能看出用的是哪一个
    ids.mpPref = String(
      (await payload.create({ collection: 'matching-profiles', data: { name: `${marker}-mp-pref`, code: `${marker}-mp-pref`, customer: ids.customerA, status: 'active', policy: { version: 1, candidateLimit: 2 } }, overrideAccess: true })).id,
    )
    ids.mpDefault = String(
      (await payload.create({ collection: 'matching-profiles', data: { name: `${marker}-mp-default`, code: `${marker}-mp-default`, customer: ids.customerA, status: 'active', isDefault: true, policy: { version: 1, candidateLimit: 1 } }, overrideAccess: true })).id,
    )

    // 一份四行的 BOM：原厂料号精确命中、参数匹配、描述关键词、料号模糊各一行
    const bom = await payload.create({
      collection: 'bom-files',
      data: { file: ids.stored, customer: ids.customerA, versionLabel: `${marker}-bom.xlsx`, hash: marker, parseStatus: 'parsed', rowCount: 4 },
      overrideAccess: true,
    })
    ids.bom = String(bom.id)
    bomIds.push(ids.bom)
    const makeRow = async (rowNo: number, data: Record<string, unknown>) =>
      String(
        (
          await payload.create({
            collection: 'bom-rows',
            data: { bomFile: ids.bom, customer: ids.customerA, rowNo, rawData: data, currentStatus: 'parsed', ...data } as never,
            overrideAccess: true,
          })
        ).id,
      )
    ids.rowX = await makeRow(1, { refdes: 'R1', manufacturerPN: `${marker}-PN-X`, description: '贴片电阻' })
    ids.rowP = await makeRow(2, {
      refdes: 'C1',
      packageRaw: 'C0603',
      description: '贴片电容 314nF 61V 0603',
      normalizedData: { parameterHints: { category: '电容', package: '0603', capacitance: '314nF', voltage: '61V' } },
    })
    ids.rowD = await makeRow(3, { refdes: 'D1', description: 'DIODE, Signal-Schottky, 30V 200mA SOD-323' })
    // 与库里三个物料的料号只差最后一位：精确查不到，模糊命中
    ids.rowF = await makeRow(4, { refdes: 'R2', manufacturerPN: `${marker}-PN-X9`, description: '贴片电阻' })
  })

  afterAll(async () => {
    const pool = getDbPool()
    const client = await pool.connect()
    // 存储对象在事务之外删（网络调用不放进事务里）
    let objects: Array<{ bucket: string; storage_key: string }> = []
    try {
      await client.query('BEGIN')
      // 与其它并行用例文件的收尾事务排队执行，不让两边互相等对方锁住的通知行（成因见 helpers/teardownLock.ts）
      await lockTeardown(client)
      const allBoms = [ids.bom, ...workerBoms].filter(Boolean)
      const allStored = [ids.stored, ...workerStored].filter(Boolean)
      objects = allStored.length > 0 ? (await client.query<{ bucket: string; storage_key: string }>('SELECT bucket, storage_key FROM stored_files WHERE id = ANY($1::uuid[])', [allStored])).rows : []
      // 只删本用例自建的记录，一律按查出来的 ID
      if (allBoms.length > 0) {
        const rows = (await client.query<{ id: string }>('SELECT id FROM bom_rows WHERE bom_file_id = ANY($1::uuid[])', [allBoms])).rows.map((row) => row.id)
        const runs = (await client.query<{ id: string }>('SELECT id FROM matching_runs WHERE bom_file_id = ANY($1::uuid[])', [allBoms])).rows.map((row) => row.id)
        if (runs.length > 0) await client.query('DELETE FROM matching_candidates WHERE matching_run_id = ANY($1::uuid[])', [runs])
        if (rows.length > 0) {
          await client.query('DELETE FROM matching_candidates WHERE bom_row_id = ANY($1::uuid[])', [rows])
          await client.query('DELETE FROM bom_row_reviews WHERE bom_row_id = ANY($1::uuid[])', [rows])
          await client.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [rows])
        }
        if (runs.length > 0) await client.query('DELETE FROM matching_runs WHERE id = ANY($1::uuid[])', [runs])
        await client.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [allBoms])
      }
      if (runIds.length > 0) {
        await client.query('DELETE FROM matching_candidates WHERE matching_run_id = ANY($1::uuid[])', [runIds])
        await client.query('DELETE FROM matching_runs WHERE id = ANY($1::uuid[])', [runIds])
      }
      if (workerJobs.length > 0) {
        await client.query('DELETE FROM staging_bom_rows WHERE import_job_id = ANY($1::uuid[])', [workerJobs])
        await client.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [workerJobs])
      }
      if (allStored.length > 0) await client.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [allStored])
      const targets = [...userIds, ids.customerA, ids.customerB, ...allBoms, ...workerJobs, ...materialIds, ids.importProfile, ids.mpPref, ids.mpDefault, ids.ruleVersion].filter(Boolean)
      await client.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [userIds, targets])
      await client.query('DELETE FROM notifications WHERE recipient_id = ANY($1::uuid[])', [userIds])
      await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
      if (ids.importProfile) await client.query('DELETE FROM bom_import_profiles WHERE id = $1::uuid', [ids.importProfile])
      if (materialIds.length > 0) {
        await client.query('DELETE FROM material_parameters WHERE material_id = ANY($1::uuid[])', [materialIds])
        await client.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [materialIds])
      }
      if (ids.ruleVersion) {
        await client.query('DELETE FROM classification_rules WHERE rule_version_id = $1::uuid', [ids.ruleVersion])
        await client.query('DELETE FROM package_rules WHERE rule_version_id = $1::uuid', [ids.ruleVersion])
        await client.query('DELETE FROM regex_patterns WHERE rule_version_id = $1::uuid', [ids.ruleVersion])
        await client.query('DELETE FROM rule_versions WHERE id = $1::uuid', [ids.ruleVersion])
      }
      for (const id of [ids.customerA, ids.customerB].filter(Boolean)) {
        await client.query('UPDATE customers SET preferred_matching_profile_id = NULL WHERE id = $1', [id])
      }
      await client.query('DELETE FROM matching_profiles WHERE id = ANY($1::uuid[])', [[ids.mpPref, ids.mpDefault].filter(Boolean)])
      await client.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [[ids.customerA, ids.customerB].filter(Boolean)])
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw error
    } finally {
      client.release()
    }
    for (const object of objects) await deleteObject(object.bucket, object.storage_key).catch(() => undefined)
  })

  // 按系统默认策略跑一遍（不套任何匹配方案，只叠客户偏好）；调用方自己登记运行 ID
  const runDefault = async (bomFileId = ids.bom, customerId = ids.customerA) => {
    const result = await runMatchingForBomFile(payload, { bomFileId, customerId, ruleVersionId: ids.ruleVersion, matchingProfileId: 'default' })
    runIds.push(result.matchingRunId)
    return result
  }
  const statsOf = async (matchingRunId: string): Promise<RunStats> => {
    const run = await payload.findByID({ collection: 'matching-runs', id: matchingRunId, depth: 0, overrideAccess: true })
    return ((run.stats ?? null) as RunStats | null) ?? {}
  }
  const sourcesOf = (result: Awaited<ReturnType<typeof runMatchingForBomFile>>, rowId: string) => (result.candidatesByRow.get(rowId) ?? []).map((candidate) => candidate.matchSource)

  // 每条用例都跑真实的导入或匹配（一次导入任务连匹配要几秒）；默认的 5 秒在缓存冷或机器负载高时会超时（反向验证的对照那一处就超时过一次），统一给 60 秒
  it('没有显式选匹配方案时，真实匹配运行采用客户的首选匹配方案（高于客户默认），并记在运行快照上', async () => {
    const run = async (customerId: string, matchingProfileId?: string) => {
      const result = await runMatchingForBomFile(payload, { bomFileId: ids.bom, customerId, ruleVersionId: ids.ruleVersion, ...(matchingProfileId ? { matchingProfileId } : {}) })
      runIds.push(result.matchingRunId)
      return { result, stats: await statsOf(result.matchingRunId) }
    }
    // 原厂料号那一行在库里有三个物料：候选上限 2 → 2 个，上限 1 → 1 个，不套方案 → 3 个
    await updateCustomerPreferences(payload, ids.customerA, accounts.engineer, { preferredMatchingProfileId: ids.mpPref, substitutePolicy: 'allow', preferredManufacturers: [] })
    const preferred = await run(ids.customerA)
    expect(preferred.result.matchingProfile?.id).toBe(ids.mpPref)
    expect(preferred.stats.matchingProfileId).toBe(ids.mpPref)
    expect(preferred.stats.matchingPolicy?.candidateLimit).toBe(2)
    expect(sourcesOf(preferred.result, ids.rowX)).toHaveLength(2)

    // 上传或重跑时显式选「系统默认」→ 不用首选方案，候选回到 3 个
    const forced = await run(ids.customerA, 'default')
    expect(forced.result.matchingProfile).toBeNull()
    expect(forced.stats.matchingProfileId).toBeNull()
    expect(sourcesOf(forced.result, ids.rowX)).toHaveLength(3)

    // 清掉首选方案 → 落到客户的默认方案（isDefault，上限 1）
    await updateCustomerPreferences(payload, ids.customerA, accounts.engineer, { preferredMatchingProfileId: null })
    const fallback = await run(ids.customerA)
    expect(fallback.result.matchingProfile?.id).toBe(ids.mpDefault)
    expect(sourcesOf(fallback.result, ids.rowX)).toHaveLength(1)

    // 客户 B 没有偏好也没有默认方案 → 轮不到客户 A 的方案
    const other = await run(ids.customerB)
    expect([ids.mpPref, ids.mpDefault]).not.toContain(other.result.matchingProfile?.id ?? '')
    expect(sourcesOf(other.result, ids.rowX)).toHaveLength(3)
  }, 60_000)

  // 真实调用导入 Worker 跑一次导入（真实对象存储）。每次用不同的内容：ExcelJS 现写的工作簿字节只到 2 秒精度，
  // 两次紧挨着写出来可能一模一样，存储键按内容哈希去重之后第二个 stored-files 记录会撞唯一约束。
  // 失败时不抛：把任务状态与错误摘要原样带回来，一次断言里看得到每一种任务的实际结果
  const importOnce = async (jobData: Record<string, unknown>, qty: number, withTotalRow = false) => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('客户BOM')
    ws.addRow(['序号', '位号', '制造商零件编号', '描述', '数量'])
    ws.addRow([1, 'R1', `${marker}-PN-X`, '贴片电阻 10K 0603', qty])
    if (withTotalRow) ws.addRow(['合计', '', '', '', ''])
    const buffer = Buffer.from(await wb.xlsx.writeBuffer())
    const put = await putObject({ type: 'bom', originalFilename: `${marker}-worker-${qty}.xlsx`, buffer, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
    const storedDoc = await payload.create({
      collection: 'stored-files',
      data: { filename: put.filename, originalFilename: `${marker}-worker-${qty}.xlsx`, size: put.size, sha256: put.sha256, storageKey: put.storageKey, bucket: put.bucket, sourceType: 'bom' },
      overrideAccess: true,
    })
    workerStored.push(String(storedDoc.id))
    const jobDoc = await payload.create({
      collection: 'import-jobs',
      data: { jobType: 'bom_import', sourceFile: storedDoc.id, sourceHash: put.sha256, status: 'queued', retryCount: 0, rollbackable: true, triggeredBy: accounts.engineer.id, stagingStats: { customerId: ids.customerA } },
      overrideAccess: true,
    })
    workerJobs.push(String(jobDoc.id))
    let thrown = ''
    try {
      const out = await processBomImport({ id: `job-${marker}-${jobDoc.id}`, data: { importJobId: String(jobDoc.id), storedFileId: String(storedDoc.id), customerId: ids.customerA, uploadedBy: accounts.engineer.id, ...jobData } } as Job<BomImportJobData>)
      if (out?.bomFileId) workerBoms.push(String(out.bomFileId))
    } catch (error) {
      thrown = error instanceof Error ? error.message : String(error)
    }
    const finished = await payload.findByID({ collection: 'import-jobs', id: jobDoc.id, depth: 0, overrideAccess: true })
    const finalStats = (finished.finalStats ?? {}) as { matchingRun?: string; conversionFile?: string; rowCount?: number; skippedByProfile?: number }
    if (typeof finalStats.conversionFile === 'string') workerStored.push(finalStats.conversionFile)
    const matchingRunId = String(finalStats.matchingRun || '')
    if (matchingRunId) runIds.push(matchingRunId)
    const stats = matchingRunId ? await statsOf(matchingRunId) : {}
    // 方案 ID 换成名字：断言失败时读得出是哪一个
    const profileName = stats.matchingProfileId === ids.mpPref ? 'mpPref' : stats.matchingProfileId === ids.mpDefault ? 'mpDefault' : stats.matchingProfileId
    const candidates = matchingRunId ? (await payload.count({ collection: 'matching-candidates', where: { matchingRun: { equals: matchingRunId } }, overrideAccess: true })).totalDocs : 0
    const details = (finished.errorDetails ?? {}) as Record<string, unknown>
    const error = (Object.keys(details).length > 0 ? JSON.stringify(details) : '') + thrown
    return { status: finished.status, profile: profileName ?? null, candidates, rows: finalStats.rowCount ?? 0, skipped: finalStats.skippedByProfile ?? 0, error }
  }

  it('导入 Worker：上传没有选方案时采用客户的首选匹配方案；显式选的（系统默认、某个方案）不被丢掉；「不用方案」不报错', async () => {
    await updateCustomerPreferences(payload, ids.customerA, accounts.engineer, { preferredMatchingProfileId: ids.mpPref, substitutePolicy: 'allow', preferredManufacturers: [] })
    const results: Array<{ job: string; actual: Awaited<ReturnType<typeof importOnce>> }> = []
    // 没选方案 → 客户的首选方案（候选上限 2）
    results.push({ job: '(nothing)', actual: await importOnce({}, 2) })
    // 显式选「系统默认」→ 不用首选方案（候选上限回到默认的 5，三个精确命中都在）
    results.push({ job: 'matchingProfileId=default', actual: await importOnce({ matchingProfileId: 'default' }, 3) })
    // 上传页选「不用方案」时表单带的是 conversionProfileId=none：不套方案，各环节各自按默认（匹配仍落到客户的首选方案）
    results.push({ job: 'conversionProfileId=none', actual: await importOnce({ conversionProfileId: 'none' }, 4) })
    // 「不用方案」+ 单独选了一个匹配方案：显式选的那一个要生效，不能因为没有方案就被丢掉
    results.push({ job: 'conversionProfileId=none + matchingProfileId', actual: await importOnce({ conversionProfileId: 'none', matchingProfileId: ids.mpDefault }, 5) })

    // 四种任务都完成（上传页选「不用方案」不再报「转化方案不存在」）
    expect(results.map((item) => item.actual.status), 'NONE_PROFILE_COMPLETES').toEqual(['completed', 'completed', 'completed', 'completed'])
    // 「不用方案」+ 单独选的匹配方案：显式选的那一个生效
    expect(results[3].actual.profile, 'EXPLICIT_MATCHING_PROFILE_WITHOUT_CONVERSION_PROFILE').toBe('mpDefault')
    expect(results).toEqual([
      { job: '(nothing)', actual: { status: 'completed', profile: 'mpPref', candidates: 2, rows: 1, skipped: 0, error: '' } },
      { job: 'matchingProfileId=default', actual: { status: 'completed', profile: null, candidates: expect.any(Number), rows: 1, skipped: 0, error: '' } },
      { job: 'conversionProfileId=none', actual: { status: 'completed', profile: 'mpPref', candidates: 2, rows: 1, skipped: 0, error: '' } },
      { job: 'conversionProfileId=none + matchingProfileId', actual: { status: 'completed', profile: 'mpDefault', candidates: 1, rows: 1, skipped: 0, error: '' } },
    ])
    expect(results[1].actual.candidates).toBeGreaterThanOrEqual(3)
  }, 60_000)

  it('导入 Worker：不套方案时，上传页单独选的导入配置也生效（行过滤照做）', async () => {
    // 导入配置：跳过「合计」行
    ids.importProfile = (await createImportProfile(payload, accounts.engineer, { profileName: `${marker}-ip`, customerId: ids.customerA, spec: { version: 1, rowFilters: [{ id: 'f', type: 'contains', sources: ['序号'], value: '合计' }] } })).id
    // 对照：不选导入配置时「合计」行照常入库（2 行）；选了之后被跳过（1 行、按配置跳过 1 行）
    const plain = await importOnce({}, 6, true)
    const withProfile = await importOnce({ importProfileId: ids.importProfile }, 7, true)
    expect({ rows: withProfile.rows, skipped: withProfile.skipped }, 'IMPORT_PROFILE_WITHOUT_CONVERSION_PROFILE').toEqual({ rows: 1, skipped: 1 })
    expect({
      plain: { status: plain.status, rows: plain.rows, skipped: plain.skipped },
      withProfile: { status: withProfile.status, rows: withProfile.rows, skipped: withProfile.skipped },
    }).toEqual({
      plain: { status: 'completed', rows: 2, skipped: 0 },
      withProfile: { status: 'completed', rows: 1, skipped: 1 },
    })
  }, 60_000)
  it('严格按原厂料号：参数、描述关键词与料号模糊这些替代来源都不再给候选，原厂料号精确命中照常', async () => {
    // 对照：允许替代料时四行都有候选，来源各不相同
    await updateCustomerPreferences(payload, ids.customerA, accounts.engineer, { substitutePolicy: 'allow', preferredManufacturers: [] })
    const allow = await runDefault()
    expect(allow.candidatesByRow.get(ids.rowX)?.[0].scoreBreakdown).toHaveProperty('pn')
    expect(sourcesOf(allow, ids.rowP)[0]).toBe('precise')
    expect(sourcesOf(allow, ids.rowD)[0]).toBe('rule')
    expect(allow.candidatesByRow.get(ids.rowF)?.[0].scoreBreakdown).toHaveProperty('pnFuzzy')

    await updateCustomerPreferences(payload, ids.customerA, accounts.engineer, { substitutePolicy: 'strict_pn', preferredManufacturers: [] })
    const strict = await runDefault()
    expect(strict.candidatesByRow.get(ids.rowX)?.length).toBeGreaterThan(0)
    expect(strict.candidatesByRow.get(ids.rowX)?.[0].scoreBreakdown).toHaveProperty('pn')
    expect(strict.candidatesByRow.get(ids.rowP) ?? []).toHaveLength(0)
    expect(strict.candidatesByRow.get(ids.rowD) ?? []).toHaveLength(0)
    expect(strict.candidatesByRow.get(ids.rowF) ?? [], 'STRICT_NO_FUZZY').toHaveLength(0)
  }, 60_000)

  it('运行给替代料行做标记：逐行记下替代来源、运行摘要计数；严格按原厂料号时没有替代料行', async () => {
    const diagnosticsOf = async (rowId: string) => {
      const row = await payload.findByID({ collection: 'bom-rows', id: rowId, depth: 0, overrideAccess: true })
      const normalized = (row.normalizedData ?? null) as { matchingDiagnostics?: Record<string, unknown> } | null
      return (normalized?.matchingDiagnostics ?? {}) as { topConfidence?: string | null; unmatchedReason?: string | null; substituteSource?: string | null }
    }

    await updateCustomerPreferences(payload, ids.customerA, accounts.engineer, { substitutePolicy: 'allow', preferredManufacturers: [] })
    const allow = await runDefault()
    expect(allow.substituteRows, 'SUBSTITUTE_ROWS_COUNT').toBe(3)
    // 原厂料号精确命中：不是替代料；其余三行各记下自己的替代来源
    expect(await diagnosticsOf(ids.rowX)).toMatchObject({ topConfidence: 'high', unmatchedReason: null, substituteSource: null })
    expect(await diagnosticsOf(ids.rowP)).toMatchObject({ substituteSource: 'param_match' })
    expect(await diagnosticsOf(ids.rowD)).toMatchObject({ substituteSource: 'descriptor' })
    expect(await diagnosticsOf(ids.rowF)).toMatchObject({ substituteSource: 'pn_fuzzy' })
    const allowStats = await statsOf(allow.matchingRunId)
    expect(allowStats.substituteRows).toBe(3)
    expect(allowStats.substituteSourceCounts).toEqual({ pn_fuzzy: 1, param_match: 1, gear: 0, descriptor: 1 })
    expect(allowStats.customerPreferences?.substitutePolicy).toBe('allow')

    // 严格按原厂料号：三行都没有候选了，标记随之清掉，摘要计 0
    await updateCustomerPreferences(payload, ids.customerA, accounts.engineer, { substitutePolicy: 'strict_pn', preferredManufacturers: [] })
    const strict = await runDefault()
    expect(strict.substituteRows).toBe(0)
    expect(await diagnosticsOf(ids.rowX)).toMatchObject({ substituteSource: null })
    for (const rowId of [ids.rowP, ids.rowD, ids.rowF]) expect(await diagnosticsOf(rowId)).toMatchObject({ substituteSource: null })
    const strictStats = await statsOf(strict.matchingRunId)
    expect(strictStats.substituteRows).toBe(0)
    expect(strictStats.substituteSourceCounts).toEqual({ pn_fuzzy: 0, param_match: 0, gear: 0, descriptor: 0 })
    expect(strictStats.matchingPolicy, 'STRICT_DISABLED_SOURCES').toMatchObject({ disabled: ['parameter', 'gear', 'descriptor'], pnFuzzyEnabled: false })

    // 升级之前完成的运行没有这两项统计：详情如实给出「没有记录」，不显示成 0 行；新跑的运行有记录
    const legacy = await payload.create({
      collection: 'matching-runs',
      data: { bomFile: ids.bom, customer: ids.customerA, ruleVersion: ids.ruleVersion, status: 'completed', finishedAt: new Date().toISOString(), stats: { rowCount: 4, matchedRows: 4, pendingRows: 0 } } as never,
      overrideAccess: true,
    })
    runIds.push(String(legacy.id))
    const legacyDetail = await loadMatchingRunDetail(String(legacy.id), accounts.engineer)
    expect(legacyDetail?.stats.substituteStatsRecorded, 'RUN_SUBSTITUTE_STATS_NOT_RECORDED').toBe(false)
    expect((await loadMatchingRunDetail(strict.matchingRunId, accounts.engineer))?.stats.substituteStatsRecorded, 'RUN_SUBSTITUTE_STATS_RECORDED').toBe(true)
  }, 60_000)

  it('替代料需重点复核：确认替代料必须写依据，批量确认没写依据时跳过替代料行并如实回报，其它结论不受影响', async () => {
    const engineer = accounts.engineer
    await updateCustomerPreferences(payload, ids.customerA, engineer, { substitutePolicy: 'require_approval', preferredManufacturers: [] })
    await runDefault()
    // Worker 在匹配完成后把 BOM 置回 completed；这里直接调的匹配入口，自己补上
    await payload.update({ collection: 'bom-files', id: ids.bom, data: { parseStatus: 'completed' }, overrideAccess: true })
    const runId = (await payload.find({ collection: 'matching-runs', where: { bomFile: { equals: ids.bom } }, sort: '-createdAt', limit: 1, depth: 0, overrideAccess: true })).docs[0].id
    const topOf = async (rowId: string) =>
      String((await payload.find({ collection: 'matching-candidates', where: { and: [{ matchingRun: { equals: runId } }, { bomRow: { equals: rowId } }, { rank: { equals: 1 } }] }, limit: 1, depth: 0, overrideAccess: true })).docs[0].id)
    const topId: Record<string, string> = {}
    for (const rowId of [ids.rowX, ids.rowP, ids.rowD, ids.rowF]) topId[rowId] = await topOf(rowId)
    // 确认这一行的首选候选；comment 不传就是不写依据
    const confirm = (rowId: string, comment?: string) =>
      decideRow(payload, { rowId, user: engineer, decision: { action: 'confirm_candidate', candidateId: topId[rowId], ...(comment !== undefined ? { comment } : {}) } })

    // 复核台取数：三行带替代来源，客户此刻的策略是要重点复核；「替代料」视图只列这三行
    const workbench = await loadReviewWorkbench(ids.bom, engineer, {})
    expect(workbench.substitutePolicy).toBe('require_approval')
    expect(workbench.stats.substituteOpen).toBe(3)
    expect(Object.fromEntries(workbench.rows.map((row) => [row.rowNo, row.substituteSource]))).toEqual({ 1: null, 2: 'param_match', 3: 'descriptor', 4: 'pn_fuzzy' })
    const onlySubstitutes = await loadReviewWorkbench(ids.bom, engineer, { view: 'substitutes' })
    expect(onlySubstitutes.pagination.view).toBe('substitutes')
    expect(onlySubstitutes.rows.map((row) => row.rowNo).sort(), 'SUBSTITUTES_VIEW').toEqual([2, 3, 4])

    // 复核队列：这份 BOM 名下待处理的替代料行数与客户的策略
    const queue = await loadReviewQueue(engineer, { status: 'all', q: `${marker}-bom` })
    const mine = queue.items.find((item) => item.id === ids.bom)
    expect(mine?.substituteRows, 'QUEUE_SUBSTITUTE_ROWS').toBe(3)
    expect(mine?.substitutePolicy).toBe('require_approval')

    // 单行：确认替代料不写依据、或只写空白 → 422；写了依据 → 通过，依据记在这条确认记录上
    expect(await status(() => confirm(ids.rowP)), 'SUB_REASON_REQUIRED').toBe(422)
    expect(await status(() => confirm(ids.rowP, '   '))).toBe(422)
    const decided = await confirm(ids.rowP, '耐压 73V 高于要求，封装一致，已与硬件确认')
    expect(decided.rowStatus).toBe('confirmed')
    expect((await payload.findByID({ collection: 'bom-row-reviews', id: decided.reviewId, depth: 0, overrideAccess: true })).comment).toBe('耐压 73V 高于要求，封装一致，已与硬件确认')
    // 原厂料号那一行：不写依据照常确认
    expect((await confirm(ids.rowX)).rowStatus).toBe('confirmed')
    // 其它结论不受影响：替代料行照样可以驳回、手工绑定
    expect((await decideRow(payload, { rowId: ids.rowD, user: engineer, decision: { action: 'reject_all' } })).rowStatus).toBe('rejected')
    expect((await decideRow(payload, { rowId: ids.rowF, user: engineer, decision: { action: 'manual_bind', materialId: materialIds[0] } })).rowStatus).toBe('confirmed')

    // 批量确认首选：没写依据 → 只有原厂料号那一行被确认，三行替代料不动并记进 needsReason；写了依据 → 一起确认
    for (const rowId of [ids.rowX, ids.rowP, ids.rowD, ids.rowF]) await decideRow(payload, { rowId, user: engineer, decision: { action: 'reopen' } })
    // 首选并列的行不看依据，批量确认时留给人挑（记进 needsChoice）。描述关键词那一行在物料库里有别的同分候选时就是并列的
    // （开发库的副本上有）；空库上只有这一只用例自建的候选，不并列。两种情况各自核对
    const topCandidates = await payload.find({ collection: 'matching-candidates', where: { and: [{ matchingRun: { equals: runId } }, { rank: { equals: 1 } }] }, limit: 100, depth: 0, overrideAccess: true })
    const tiedTops = new Set(
      topCandidates.docs
        .filter((candidate) => ((candidate.scoreBreakdown as { tiedWith?: unknown[] } | undefined)?.tiedWith ?? []).length > 0)
        .map((candidate) => String(candidate.bomRow)),
    )
    const substitutes = [ids.rowP, ids.rowD, ids.rowF]
    const needChoice = substitutes.filter((rowId) => tiedTops.has(rowId))
    const needReason = substitutes.filter((rowId) => !tiedTops.has(rowId))
    expect([...needChoice, ...needReason].sort(), 'SUBSTITUTE_ROWS_ACCOUNTED').toEqual([...substitutes].sort())
    const withoutReason = await decideRows(payload, { bomFileId: ids.bom, user: engineer, action: 'confirm_top', rowIds: [ids.rowX, ids.rowP, ids.rowD, ids.rowF] })
    expect(withoutReason.changed).toEqual([ids.rowX])
    expect(withoutReason.needsReason, 'BATCH_NEEDS_REASON').toEqual(needReason)
    expect(withoutReason.needsChoice, 'BATCH_NEEDS_CHOICE').toEqual(needChoice)
    expect(withoutReason.skipped).toEqual([])
    // 只写空白不算依据：这一行照样留给人工（并列的那一行记进 needsChoice）
    const blankReason = await decideRows(payload, { bomFileId: ids.bom, user: engineer, action: 'confirm_top', rowIds: [ids.rowD], comment: '   ' })
    expect([blankReason.changed, blankReason.needsReason, blankReason.needsChoice], 'BATCH_BLANK_REASON').toEqual(tiedTops.has(ids.rowD) ? [[], [], [ids.rowD]] : [[], [ids.rowD], []])
    const withReason = await decideRows(payload, { bomFileId: ids.bom, user: engineer, action: 'confirm_top', rowIds: [ids.rowP, ids.rowD, ids.rowF], comment: '逐行核对过参数与封装' })
    expect(withReason.changed).toEqual(needReason)
    expect(withReason.needsReason).toEqual([])
    // 写了依据，并列的行还是留给人挑
    expect(withReason.needsChoice, 'BATCH_REASON_TIED_STAYS').toEqual(needChoice)

    // 对照：客户允许替代料时，确认替代料不写依据照常通过，批量确认也不再跳过
    await updateCustomerPreferences(payload, ids.customerA, engineer, { substitutePolicy: 'allow', preferredManufacturers: [] })
    // 并列的那一行上面没有被批量确认，还在待处理，不用重新打开
    if (!tiedTops.has(ids.rowD)) await decideRow(payload, { rowId: ids.rowD, user: engineer, decision: { action: 'reopen' } })
    expect((await confirm(ids.rowD)).rowStatus).toBe('confirmed')
    await decideRow(payload, { rowId: ids.rowF, user: engineer, decision: { action: 'reopen' } })
    expect((await decideRows(payload, { bomFileId: ids.bom, user: engineer, action: 'confirm_top', rowIds: [ids.rowF] })).changed).toEqual([ids.rowF])
  }, 60_000)
})
