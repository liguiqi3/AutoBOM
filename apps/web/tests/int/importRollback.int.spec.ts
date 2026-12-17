// @vitest-environment node
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { roleId } from '../helpers/roles'
import config from '@/payload.config'
import type { DataScope, Permission } from '@/lib/access/permissions'
import { getDbPool } from '@/lib/db/pool'
import { loadImportJobDetail, performRollback, requestRetry, requestRollback, type RollbackJobData } from '@/modules/conversion'
import { ensureDefaultRuleVersion } from '@/modules/matching'
import { transitionRuleVersion } from '@/modules/rules'
import type { User } from '@/payload-types'

// 导入任务的回滚（真实数据库，PRD §6.2.12 / §10.5.2，清单 N2-02）：撤销一次导入产生的数据。
//   BOM 转化   删掉这次导入新建的 BOM 及其行、匹配运行、候选与转化结果文件；来源文件与暂存记录保留
//   规则导入   删掉这次导入新建的草稿规则版本及其中的规则
// 守门条件（BOM 上有确认记录、版本已不是草稿、类型不支持、任务没完成……）在受理与执行时各核对一次；
// 执行放进一个事务：任何一步失败都一条不动。用例自建的记录全部按 ID 清理

// Local API 的 user 参数要的是完整的用户文档
type Account = User & { collection: 'users' }

const PASSWORD = 'TestPassword123!'

type Track = {
  users: string[]
  roles: string[]
  customers: string[]
  materials: string[]
  stored: string[]
  jobs: string[]
  staging: string[]
  bomFiles: string[]
  rows: string[]
  runs: string[]
  candidates: string[]
  reviews: string[]
  versions: string[]
  rules: string[]
}
const emptyTrack = (): Track => ({
  users: [], roles: [], customers: [], materials: [], stored: [], jobs: [], staging: [], bomFiles: [], rows: [], runs: [], candidates: [], reviews: [], versions: [], rules: [],
})

const forbidden = { status: 403 }
const unprocessable = { status: 422 }

describe('导入任务的回滚', () => {
  let payload: Payload
  const marker = `rb-${Date.now().toString(36)}`
  const track: Track = emptyTrack()
  const ids = { customerA: '', customerB: '', engineer: '', auditor: '', limited: '', outsider: '', admin: '', ruleVersion: '' }
  let counter = 0

  const doc = async (id: string) =>
    ({ ...(await payload.findByID({ collection: 'users', id, depth: 0, overrideAccess: true })), collection: 'users' as const }) as Account

  const exists = async (collection: 'bom-files' | 'bom-rows' | 'matching-runs' | 'matching-candidates' | 'stored-files' | 'staging-bom-rows' | 'rule-versions' | 'classification-rules', id: string) =>
    Boolean(await payload.findByID({ collection, id, depth: 0, overrideAccess: true }).catch(() => null))

  // 一个自定义角色 + 账号
  const account = async (permissions: Permission[], dataScope: DataScope = 'all', accessibleCustomers: string[] = []) => {
    counter += 1
    const role = await payload.create({
      collection: 'roles',
      data: { name: `回滚核对 ${counter}`, code: `${marker}-${counter}`, permissions, dataScope, status: 'active' },
      overrideAccess: true,
    })
    track.roles.push(String(role.id))
    const user = await payload.create({
      collection: 'users',
      data: { email: `rb-${marker}-${counter}@autobom.test`, password: PASSWORD, role: role.id, status: 'active', _verified: true, accessibleCustomers },
      overrideAccess: true,
    })
    track.users.push(String(user.id))
    return doc(String(user.id))
  }
  const builtIn = async (code: string, suffix: string) => {
    counter += 1
    const user = await payload.create({
      collection: 'users',
      data: { email: `rb-${marker}-${suffix}@autobom.test`, password: PASSWORD, role: await roleId(payload, code), status: 'active', _verified: true },
      overrideAccess: true,
    })
    track.users.push(String(user.id))
    return doc(String(user.id))
  }

  const storedFile = async (suffix: string, sourceType: 'bom' | 'export' | 'truth') => {
    const file = await payload.create({
      collection: 'stored-files',
      data: {
        filename: `${marker}-${suffix}.bin`,
        originalFilename: `${marker}-${suffix}.bin`,
        size: 16,
        sha256: `${marker}-${suffix}`,
        storageKey: `int/${marker}-${suffix}.bin`,
        bucket: 'autobom',
        sourceType,
      },
      overrideAccess: true,
    })
    track.stored.push(String(file.id))
    return String(file.id)
  }

  type BomSeed = { jobId: string; bomFileId: string; rowIds: string[]; runId: string; candidateIds: string[]; stagingId: string; sourceFileId: string; conversionFileId: string }

  // 一次已经完成的 BOM 转化：任务、暂存行、BOM 与三行、一次匹配运行与两个候选、一份转化结果文件
  const seedBomJob = async (suffix: string, customerId: string, options: { status?: 'completed' | 'failed'; review?: boolean } = {}): Promise<BomSeed> => {
    const sourceFileId = await storedFile(`${suffix}-src`, 'bom')
    const conversionFileId = await storedFile(`${suffix}-out`, 'export')
    const job = await payload.create({
      collection: 'import-jobs',
      data: {
        jobType: 'bom_import',
        sourceFile: sourceFileId,
        sourceHash: `${marker}-${suffix}`,
        status: options.status ?? 'completed',
        retryCount: 0,
        rollbackable: true,
        triggeredBy: ids.engineer,
        stagingStats: { customerId },
        // 先建任务再建 BOM：BOM 的 ID 等建完再写回任务
        finalStats: {},
      },
      overrideAccess: true,
    })
    track.jobs.push(String(job.id))
    const staging = await payload.create({
      collection: 'staging-bom-rows',
      data: { importJob: job.id, sourceFile: sourceFileId, rowNo: 1, rawPayload: { marker }, validationStatus: 'valid' },
      overrideAccess: true,
    })
    track.staging.push(String(staging.id))
    const bomFile = await payload.create({
      collection: 'bom-files',
      data: { file: sourceFileId, customer: customerId, versionLabel: `${marker}-${suffix}`, hash: `${marker}-${suffix}`, parseStatus: 'completed', importJob: job.id },
      overrideAccess: true,
    })
    track.bomFiles.push(String(bomFile.id))
    const rowIds: string[] = []
    for (const rowNo of [1, 2, 3]) {
      const row = await payload.create({
        collection: 'bom-rows',
        data: { bomFile: bomFile.id, customer: customerId, rowNo, rawData: { rowNo, marker }, description: `回滚核对 ${marker}`, currentStatus: 'parsed' },
        overrideAccess: true,
      })
      rowIds.push(String(row.id))
      track.rows.push(String(row.id))
    }
    const run = await payload.create({
      collection: 'matching-runs',
      data: { bomFile: bomFile.id, customer: customerId, ruleVersion: ids.ruleVersion, status: 'completed' },
      overrideAccess: true,
    })
    track.runs.push(String(run.id))
    const candidateIds: string[] = []
    for (const [index, rowId] of rowIds.slice(0, 2).entries()) {
      const candidate = await payload.create({
        collection: 'matching-candidates',
        data: { matchingRun: run.id, bomRow: rowId, customer: customerId, rank: index + 1, score: 90 },
        overrideAccess: true,
      })
      candidateIds.push(String(candidate.id))
      track.candidates.push(String(candidate.id))
    }
    if (options.review) {
      const review = await payload.create({
        collection: 'bom-row-reviews',
        data: { bomRow: rowIds[0], matchingRun: run.id, customer: customerId, action: 'ignore_row', comment: '', reviewedBy: ids.engineer, reviewedAt: new Date().toISOString() },
        overrideAccess: true,
      })
      track.reviews.push(String(review.id))
    }
    await payload.update({
      collection: 'import-jobs',
      id: job.id,
      data: { finalStats: { bomFile: String(bomFile.id), conversionFile: conversionFileId, rowCount: 3 } },
      overrideAccess: true,
    })
    return { jobId: String(job.id), bomFileId: String(bomFile.id), rowIds, runId: String(run.id), candidateIds, stagingId: String(staging.id), sourceFileId, conversionFileId }
  }

  type RuleSeed = { jobId: string; versionId: string; ruleId: string }

  // 一次已经完成的规则导入：新建了一个草稿版本，里面有一条分类规则
  const seedRuleJob = async (suffix: string, options: { reused?: boolean; rollbackable?: boolean } = {}): Promise<RuleSeed> => {
    const sourceFileId = await storedFile(`${suffix}-rules`, 'truth')
    const job = await payload.create({
      collection: 'import-jobs',
      data: {
        jobType: 'rule_import',
        sourceFile: sourceFileId,
        sourceHash: `${marker}-${suffix}`,
        status: 'completed',
        retryCount: 0,
        rollbackable: options.rollbackable ?? true,
        triggeredBy: ids.engineer,
        finalStats: {},
      },
      overrideAccess: true,
    })
    track.jobs.push(String(job.id))
    const version = await payload.create({
      collection: 'rule-versions',
      data: { versionCode: `${marker}-${suffix}`, status: 'draft', hash: `${marker}-${suffix}`, sourceImportJob: job.id },
      overrideAccess: true,
    })
    track.versions.push(String(version.id))
    const rule = await payload.create({
      collection: 'classification-rules',
      data: { ruleVersion: version.id, name: `回滚核对 ${marker} ${suffix}`, conditions: { marker }, outputs: { category: '回滚核对' } } as never,
      overrideAccess: true,
    })
    track.rules.push(String(rule.id))
    await payload.update({
      collection: 'import-jobs',
      id: job.id,
      data: { finalStats: { ruleVersion: String(version.id), versionCode: `${marker}-${suffix}`, reusedExistingVersion: Boolean(options.reused) } },
      overrideAccess: true,
    })
    return { jobId: String(job.id), versionId: String(version.id), ruleId: String(rule.id) }
  }

  const job = async (id: string) => payload.findByID({ collection: 'import-jobs', id, depth: 0, overrideAccess: true })
  // 受理回滚：不连队列，记下本该入队的数据，执行时把它原样交给 performRollback
  const accept = async (id: string, user: Account) => {
    const enqueue = vi.fn(async (_data: RollbackJobData) => undefined)
    const result = await requestRollback(payload, { id, user, enqueue })
    const data = enqueue.mock.calls[0]?.[0]
    return { result, data, enqueue }
  }

  beforeAll(async () => {
    payload = await getPayload({ config })
    for (const [key, suffix] of [
      ['customerA', 'A'],
      ['customerB', 'B'],
    ] as const) {
      const customer = await payload.create({
        collection: 'customers',
        data: { name: `${marker}-${suffix}`, code: `${marker}-${suffix}`, status: 'active' },
        overrideAccess: true,
      })
      ids[key] = String(customer.id)
      track.customers.push(String(customer.id))
    }
    ids.engineer = String((await builtIn('engineer', 'engineer')).id)
    ids.auditor = String((await builtIn('auditor', 'auditor')).id)
    ids.admin = String((await builtIn('admin', 'admin')).id)
    // 只能回滚、范围是客户、只授权了客户 A 的账号
    const limited = await account(['jobs.rollback'], 'customers', [ids.customerA])
    ids.limited = String(limited.id)
    // 能重试、不能回滚；范围是客户但没有授权任何客户
    ids.outsider = String((await account(['jobs.retry'], 'customers')).id)
    ids.ruleVersion = String((await ensureDefaultRuleVersion(payload)).id)
  })

  afterAll(async () => {
    // 只清理本用例创建的数据，按记下来的 ID 删。确认记录与已归档的规则版本不能经集合删除，直接按 ID 清
    const pool = getDbPool()
    const everything = Object.values(track).flat()
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [track.users, everything])
    await pool.query('DELETE FROM bom_row_reviews WHERE id = ANY($1::uuid[])', [track.reviews])
    await pool.query('DELETE FROM matching_candidates WHERE id = ANY($1::uuid[])', [track.candidates])
    await pool.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [track.rows])
    await pool.query('DELETE FROM matching_runs WHERE id = ANY($1::uuid[])', [track.runs])
    await pool.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [track.bomFiles])
    await pool.query('DELETE FROM staging_bom_rows WHERE id = ANY($1::uuid[])', [track.staging])
    await pool.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [track.stored])
    await pool.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [track.jobs])
    await pool.query('DELETE FROM classification_rules WHERE rule_version_id = ANY($1::uuid[])', [track.versions])
    await pool.query('DELETE FROM rule_versions WHERE id = ANY($1::uuid[])', [track.versions])
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [track.users])
    await pool.query('DELETE FROM roles_permissions WHERE parent_id = ANY($1::uuid[])', [track.roles])
    await pool.query('DELETE FROM roles WHERE id = ANY($1::uuid[])', [track.roles])
    await pool.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [track.customers])
  })

  it('BOM 转化：回滚删掉这次导入新建的 BOM 及其行、匹配运行、候选与转化结果文件；来源文件与暂存记录保留', async () => {
    const seed = await seedBomJob('bom-ok', ids.customerA)
    const engineer = await doc(ids.engineer)

    // 详情：此刻可以回滚
    expect((await loadImportJobDetail(seed.jobId, engineer))?.rollback).toMatchObject({ canRequest: true, kind: 'bom' })

    const { result, data } = await accept(seed.jobId, engineer)
    expect(result).toEqual({ status: 'rolling_back' })
    expect(data).toEqual({ importJobId: seed.jobId, requestedBy: ids.engineer })
    expect((await job(seed.jobId)).rollbackStatus).toBe('rolling_back')

    const removed = await performRollback(payload, data!)
    expect(removed).toMatchObject({ bomFile: seed.bomFileId, rows: 3, candidates: 2, matchingRuns: 1 })

    expect(await exists('bom-files', seed.bomFileId)).toBe(false)
    for (const rowId of seed.rowIds) expect(await exists('bom-rows', rowId)).toBe(false)
    expect(await exists('matching-runs', seed.runId)).toBe(false)
    for (const candidateId of seed.candidateIds) expect(await exists('matching-candidates', candidateId)).toBe(false)
    expect(await exists('stored-files', seed.conversionFileId)).toBe(false)
    // 上传的原始文件与暂存行是这次导入的追溯依据，留着
    expect(await exists('stored-files', seed.sourceFileId)).toBe(true)
    expect(await exists('staging-bom-rows', seed.stagingId)).toBe(true)

    const after = await job(seed.jobId)
    expect(after.rollbackStatus).toBe('rolled_back')
    expect(after.rolledBackAt).toBeTruthy()
    expect(after.rollbackError).toBeNull()
    // 任务本身的状态不动：回滚是任务之后发生的另一件事
    expect(after.status).toBe('completed')

    // 审计：受理一条（谁发起的）、完成一条（删了什么），动作名可检索
    const audit = await payload.find({ collection: 'audit-logs', where: { targetId: { equals: seed.jobId }, action: { equals: 'rollback_import' } }, depth: 0, overrideAccess: true, sort: 'createdAt' })
    expect(audit.docs.map((log) => (log.afterData as { phase?: string })?.phase)).toEqual(['queued', 'completed'])
    expect(audit.docs.every((log) => String(log.actor) === ids.engineer)).toBe(true)
    expect((audit.docs[1]?.afterData as { removed?: unknown })?.removed).toMatchObject({ rows: 3, candidates: 2 })

    // 详情：已回滚，不能再发起
    expect((await loadImportJobDetail(seed.jobId, engineer))?.rollback).toMatchObject({ status: 'rolled_back', canRequest: false, blockedReason: 'alreadyRolledBack' })
  })

  it('结果文件的记录还被这次导入之外的任务或匹配运行引用时保留：只撤销这次导入自己的数据', async () => {
    // 同一条文件记录可能被多处复用：内容、文件名与日期都相同的导出登记到同一个存储键上（lib/storage/storedFiles.ts）
    const owner = await seedBomJob('bom-shared-a', ids.customerA)
    const otherJob = await seedBomJob('bom-shared-b', ids.customerB)
    const otherRunOwner = await seedBomJob('bom-shared-c', ids.customerA)
    // 别的任务的结果文件就是这一条
    await payload.update({
      collection: 'import-jobs',
      id: otherJob.jobId,
      data: { finalStats: { bomFile: otherJob.bomFileId, conversionFile: owner.conversionFileId, rowCount: 3 } },
      overrideAccess: true,
    })
    // 别的 BOM 的一次匹配运行也导出过这一条
    await payload.update({
      collection: 'matching-runs',
      id: otherRunOwner.runId,
      data: { stats: { conversionFile: owner.conversionFileId, conversionFilename: 'x.xlsx' } },
      overrideAccess: true,
    })

    const { data } = await accept(owner.jobId, await doc(ids.engineer))
    const removed = await performRollback(payload, data!)
    // 这次导入自己的数据照常撤销
    expect(removed).toMatchObject({ bomFile: owner.bomFileId, rows: 3, candidates: 2, matchingRuns: 1, conversionFileKept: owner.conversionFileId })
    expect(await exists('bom-files', owner.bomFileId)).toBe(false)
    expect(await exists('matching-runs', owner.runId)).toBe(false)
    // 结果文件的记录留着，别处的引用不受影响
    expect(await exists('stored-files', owner.conversionFileId)).toBe(true)
    expect(await exists('bom-files', otherJob.bomFileId)).toBe(true)
    expect((await job(otherJob.jobId)).status).toBe('completed')
    expect(await exists('bom-files', otherRunOwner.bomFileId)).toBe(true)

    const audit = await payload.find({ collection: 'audit-logs', where: { targetId: { equals: owner.jobId }, action: { equals: 'rollback_import' } }, depth: 0, overrideAccess: true, sort: 'createdAt' })
    expect((audit.docs[1]?.afterData as { removed?: unknown })?.removed).toMatchObject({ conversionFileKept: owner.conversionFileId })
  })

  it('规则导入：回滚删掉这次导入新建的草稿版本及其中的规则', async () => {
    const seed = await seedRuleJob('rules-ok')
    const engineer = await doc(ids.engineer)
    const { data } = await accept(seed.jobId, engineer)

    await performRollback(payload, data!)

    expect(await exists('rule-versions', seed.versionId)).toBe(false)
    expect(await exists('classification-rules', seed.ruleId)).toBe(false)
    expect(await job(seed.jobId)).toMatchObject({ rollbackStatus: 'rolled_back' })
  })

  it('BOM 上已有确认记录时不能回滚：受理时就拒绝，数据一条不动', async () => {
    const seed = await seedBomJob('bom-reviewed', ids.customerA, { review: true })
    const engineer = await doc(ids.engineer)

    const enqueue = vi.fn(async () => undefined)
    await expect(requestRollback(payload, { id: seed.jobId, user: engineer, enqueue })).rejects.toMatchObject({ ...unprocessable, message: expect.stringContaining('已有 1 条人工确认记录') })
    expect(enqueue).not.toHaveBeenCalled()
    expect((await job(seed.jobId)).rollbackStatus).toBeNull()
    expect(await exists('bom-files', seed.bomFileId)).toBe(true)

    // 详情页把原因告诉有权限的人
    expect((await loadImportJobDetail(seed.jobId, engineer))?.rollback).toMatchObject({ canRequest: false, blockedReason: 'hasReviews', blockedCount: 1 })
  })

  it('受理之后、执行之前有人在 BOM 上做了确认：执行时重新核对，整次回滚不作数', async () => {
    const seed = await seedBomJob('bom-late-review', ids.customerA)
    const engineer = await doc(ids.engineer)
    const { data } = await accept(seed.jobId, engineer)

    const review = await payload.create({
      collection: 'bom-row-reviews',
      data: { bomRow: seed.rowIds[0], matchingRun: seed.runId, customer: ids.customerA, action: 'ignore_row', comment: '', reviewedBy: ids.engineer, reviewedAt: new Date().toISOString() },
      overrideAccess: true,
    })
    track.reviews.push(String(review.id))

    await expect(performRollback(payload, data!)).rejects.toMatchObject({ ...unprocessable, message: expect.stringContaining('人工确认记录') })
    expect(await exists('bom-files', seed.bomFileId)).toBe(true)
    for (const candidateId of seed.candidateIds) expect(await exists('matching-candidates', candidateId)).toBe(true)
    const after = await job(seed.jobId)
    expect(after.rollbackStatus).toBe('failed')
    expect(after.rollbackError).toContain('人工确认记录')
    expect(after.rolledBackAt).toBeNull()
  })

  it('执行到一半失败时整体回滚：已经删掉的候选也回来，任务记为失败并写明原因', async () => {
    const seed = await seedBomJob('bom-crash', ids.customerA)
    const engineer = await doc(ids.engineer)
    const { data } = await accept(seed.jobId, engineer)

    // 第二次删除（行已经删了一批之后）时进程挂掉
    const realDelete = payload.delete.bind(payload) as (args: never) => Promise<unknown>
    let calls = 0
    const spy = vi.spyOn(payload, 'delete').mockImplementation((async (args: never) => {
      calls += 1
      if (calls === 2) throw new Error('模拟：执行到一半进程挂了')
      return realDelete(args)
    }) as never)
    try {
      await expect(performRollback(payload, data!)).rejects.toThrow('执行到一半')
    } finally {
      spy.mockRestore()
    }
    expect(calls).toBe(2)

    for (const candidateId of seed.candidateIds) expect(await exists('matching-candidates', candidateId)).toBe(true)
    for (const rowId of seed.rowIds) expect(await exists('bom-rows', rowId)).toBe(true)
    expect(await exists('bom-files', seed.bomFileId)).toBe(true)
    expect(await job(seed.jobId)).toMatchObject({ rollbackStatus: 'failed', rollbackError: '模拟：执行到一半进程挂了' })

    // 失败之后可以重新发起，这次走完
    const again = await accept(seed.jobId, engineer)
    await performRollback(payload, again.data!)
    expect(await exists('bom-files', seed.bomFileId)).toBe(false)
    expect(await job(seed.jobId)).toMatchObject({ rollbackStatus: 'rolled_back', rollbackError: null })
  })

  // 让满足条件的审计写入失败（唯一约束、连接断开这类）；其余写入照常
  const failAuditWrites = (match: (data: Record<string, unknown>) => boolean) => {
    const realCreate = payload.create.bind(payload) as (args: never) => Promise<unknown>
    return vi.spyOn(payload, 'create').mockImplementation((async (args: never) => {
      const { collection, data } = args as { collection?: string; data?: Record<string, unknown> }
      if (collection === 'audit-logs' && match(data || {})) throw new Error('模拟：审计写不进去')
      return realCreate(args)
    }) as never)
  }
  const nothingDeleted = async (seed: BomSeed) => {
    // 已经删掉的候选与行都随事务回来
    expect(await exists('bom-files', seed.bomFileId)).toBe(true)
    for (const rowId of seed.rowIds) expect(await exists('bom-rows', rowId)).toBe(true)
    for (const candidateId of seed.candidateIds) expect(await exists('matching-candidates', candidateId)).toBe(true)
    expect(await exists('stored-files', seed.conversionFileId)).toBe(true)
  }

  it('完成审计与状态改进同一个事务：只有这一条审计写不进去时，数据一条不删，任务记为失败', async () => {
    const seed = await seedBomJob('bom-audit-down', ids.customerA)
    const engineer = await doc(ids.engineer)
    const { data } = await accept(seed.jobId, engineer)

    // 只让「回滚完成」这一条写不进去：集合钩子写的任务变更审计、失败的那条回滚审计都不受影响，单独看完成审计这一步
    const spy = failAuditWrites((data) => data.action === 'rollback_import' && (data.afterData as { phase?: string } | null)?.phase === 'completed')
    try {
      await expect(performRollback(payload, data!)).rejects.toThrow('审计写不进去')
    } finally {
      spy.mockRestore()
    }

    await nothingDeleted(seed)
    expect(await job(seed.jobId)).toMatchObject({ rollbackStatus: 'failed', rollbackError: '模拟：审计写不进去' })
    expect((await job(seed.jobId)).rolledBackAt).toBeNull()
    // 有受理、有失败，没有「完成」：任务状态与完成审计同进同退
    const audit = await payload.find({ collection: 'audit-logs', where: { targetId: { equals: seed.jobId }, action: { equals: 'rollback_import' } }, depth: 0, overrideAccess: true, sort: 'createdAt' })
    expect(audit.docs.map((log) => (log.afterData as { phase?: string })?.phase)).toEqual(['queued', 'failed'])
  })

  it('审计整体写不进去时：回滚不作数，任务照样记为失败并写明原因，不会停在「回滚中」', async () => {
    const seed = await seedBomJob('bom-audit-all-down', ids.customerA)
    const engineer = await doc(ids.engineer)
    const { data } = await accept(seed.jobId, engineer)

    const spy = failAuditWrites(() => true)
    try {
      await expect(performRollback(payload, data!)).rejects.toThrow('审计写不进去')
    } finally {
      spy.mockRestore()
    }

    await nothingDeleted(seed)
    // 记失败这一步不经过审计钩子，所以审计写不进去也照样记得上；停不下来的话任务永远不能再回滚
    expect(await job(seed.jobId)).toMatchObject({ rollbackStatus: 'failed', rollbackError: '模拟：审计写不进去' })
    expect((await job(seed.jobId)).rolledBackAt).toBeNull()
  })

  it('重复投递不重复执行：已经回滚过、或任务不在「回滚中」时什么都不做', async () => {
    const seed = await seedBomJob('bom-duplicate', ids.customerA)
    const engineer = await doc(ids.engineer)
    // 任务还没被受理：跳过
    expect(await performRollback(payload, { importJobId: seed.jobId, requestedBy: ids.engineer })).toEqual({ skipped: true })
    expect(await exists('bom-files', seed.bomFileId)).toBe(true)

    const { data } = await accept(seed.jobId, engineer)
    await performRollback(payload, data!)
    // 同一份队列数据再执行一遍：跳过，不出错
    expect(await performRollback(payload, data!)).toEqual({ skipped: true })
    // 已经回滚过的任务不能再受理
    await expect(requestRollback(payload, { id: seed.jobId, user: engineer, enqueue: async () => undefined })).rejects.toMatchObject({ ...unprocessable, message: expect.stringContaining('已经回滚过') })
    // 已经不存在的任务：跳过
    expect(await performRollback(payload, { importJobId: '00000000-0000-4000-8000-00000000e2e2' })).toEqual({ skipped: true })
  })

  it('正在回滚中的任务不能再次受理', async () => {
    const seed = await seedBomJob('bom-busy', ids.customerA)
    const engineer = await doc(ids.engineer)
    await accept(seed.jobId, engineer)
    await expect(requestRollback(payload, { id: seed.jobId, user: engineer, enqueue: async () => undefined })).rejects.toMatchObject({ ...unprocessable, message: expect.stringContaining('正在回滚') })
  })

  it('两个人同时点回滚：只受理一次，只入队一次', async () => {
    const seed = await seedBomJob('bom-race', ids.customerA)
    const engineer = await doc(ids.engineer)
    const enqueue = vi.fn(async (_data: RollbackJobData) => undefined)

    // 两个请求都先通过了核对（任务当时还不在回滚中），真正分出先后的是受理那一步带条件的更新：
    // 后到的那一个改不动已经是「回滚中」的任务
    const outcomes = await Promise.allSettled([1, 2].map(() => requestRollback(payload, { id: seed.jobId, user: engineer, enqueue })))
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1)
    const rejected = outcomes.find((outcome) => outcome.status === 'rejected') as PromiseRejectedResult
    expect(rejected.reason).toMatchObject({ ...unprocessable, message: expect.stringContaining('正在回滚') })
    expect(enqueue).toHaveBeenCalledTimes(1)
    expect((await job(seed.jobId)).rollbackStatus).toBe('rolling_back')
  })

  it('受理是「比较并设置」：核对通过之后、受理之前任务被别人受理了，这一次要落空', async () => {
    const seed = await seedBomJob('bom-cas', ids.customerA)
    const engineer = await doc(ids.engineer)
    // 另一个连接把任务改成「回滚中」但先不提交（相当于另一个人的受理正做到一半，行锁还拿着）
    const holder = await getDbPool().connect()
    try {
      await holder.query('begin')
      await holder.query("update import_jobs set rollback_status = 'rolling_back' where id = $1", [seed.jobId])
      const enqueue = vi.fn(async (_data: RollbackJobData) => undefined)
      const attempt = requestRollback(payload, { id: seed.jobId, user: engineer, enqueue })
      // 等它走完核对、卡在受理那一步（UPDATE 被行锁挡住）
      await new Promise((resolve) => setTimeout(resolve, 400))
      await holder.query('commit')
      await expect(attempt).rejects.toMatchObject({ ...unprocessable, message: expect.stringContaining('正在回滚') })
      expect(enqueue).not.toHaveBeenCalled()
    } finally {
      await holder.query('rollback').catch(() => undefined)
      holder.release()
    }
  })

  it('守门条件：类型不支持、任务没完成、生成的数据已不在、版本已不是草稿', async () => {
    const engineer = await doc(ids.engineer)
    const refuse = async (id: string, text: string) => {
      const enqueue = vi.fn(async () => undefined)
      await expect(requestRollback(payload, { id, user: engineer, enqueue })).rejects.toMatchObject({ ...unprocessable, message: expect.stringContaining(text) })
      expect(enqueue).not.toHaveBeenCalled()
    }

    // 真值表导入按业务键更新已有记录，没有改之前的快照：不可回滚
    const truth = await payload.create({
      collection: 'import-jobs',
      data: { jobType: 'truth_import', sourceFile: await storedFile('truth', 'truth'), sourceHash: `${marker}-truth`, status: 'completed', rollbackable: false },
      overrideAccess: true,
    })
    track.jobs.push(String(truth.id))
    await refuse(String(truth.id), '不支持回滚')

    // 同文件重复的规则导入复用了已有版本：没有可撤销的
    const reused = await seedRuleJob('rules-reused', { reused: true })
    await refuse(reused.jobId, '不支持回滚')

    // 没完成的任务没有东西可撤销
    const failed = await seedBomJob('bom-failed', ids.customerA, { status: 'failed' })
    await refuse(failed.jobId, '只有已完成的任务可以回滚')

    // 任务指向的 BOM 已经不在了
    const missingSource = await storedFile('missing', 'bom')
    const missing = await payload.create({
      collection: 'import-jobs',
      data: {
        jobType: 'bom_import',
        sourceFile: missingSource,
        sourceHash: `${marker}-missing`,
        status: 'completed',
        rollbackable: true,
        finalStats: { bomFile: '00000000-0000-4000-8000-00000000e2e3' },
      },
      overrideAccess: true,
    })
    track.jobs.push(String(missing.id))
    await refuse(String(missing.id), '已经不在了')

    // 草稿版本被归档之后承载追溯：不能回滚
    const archived = await seedRuleJob('rules-archived')
    await transitionRuleVersion(payload, { id: archived.versionId, status: 'archived', user: await doc(ids.admin) })
    await refuse(archived.jobId, '已经发布或归档')
    expect(await exists('rule-versions', archived.versionId)).toBe(true)

    // 详情页对不支持回滚的类型不给入口
    expect((await loadImportJobDetail(String(truth.id), engineer))?.rollback).toMatchObject({ canRequest: false, blockedReason: 'unsupported' })
  })

  it('权限与数据范围：要有「导入任务：回滚」权限点；受限的角色只能回滚自己触达的客户名下的任务', async () => {
    const seedA = await seedBomJob('bom-scope-a', ids.customerA)
    const seedB = await seedBomJob('bom-scope-b', ids.customerB)

    // 只读审计员没有这个权限点
    await expect(requestRollback(payload, { id: seedA.jobId, user: await doc(ids.auditor), enqueue: async () => undefined })).rejects.toMatchObject(forbidden)
    // 能重试不等于能回滚
    await expect(requestRollback(payload, { id: seedA.jobId, user: await doc(ids.outsider), enqueue: async () => undefined })).rejects.toMatchObject(forbidden)
    // 受限的角色：客户 B 不在范围内
    await expect(requestRollback(payload, { id: seedB.jobId, user: await doc(ids.limited), enqueue: async () => undefined })).rejects.toMatchObject({ ...forbidden, message: expect.stringContaining('无权回滚该客户') })
    expect((await job(seedB.jobId)).rollbackStatus).toBeNull()
    // 客户 A 在范围内：可以
    const { data } = await accept(seedA.jobId, await doc(ids.limited))
    await performRollback(payload, data!)
    expect(await exists('bom-files', seedA.bomFileId)).toBe(false)
    expect(await exists('bom-files', seedB.bomFileId)).toBe(true)

    // 没登录、任务不存在
    await expect(requestRollback(payload, { id: seedA.jobId, user: null, enqueue: async () => undefined })).rejects.toMatchObject({ status: 401 })
    await expect(
      requestRollback(payload, { id: '00000000-0000-4000-8000-00000000e2e4', user: await doc(ids.engineer), enqueue: async () => undefined }),
    ).rejects.toMatchObject({ status: 404 })
  })

  it('重试同样受数据范围约束：受限的角色不能重试范围之外客户的任务', async () => {
    const seed = await seedBomJob('bom-retry-scope', ids.customerB, { status: 'failed' })
    await expect(requestRetry(payload, { id: seed.jobId, user: await doc(ids.outsider) })).rejects.toMatchObject({ ...forbidden, message: expect.stringContaining('无权重试该客户') })
    expect((await job(seed.jobId)).status).toBe('failed')
  })

  it('任务记录不经过后台或 REST 修改：状态字段只能由上传、重试、回滚在系统层面写入', async () => {
    const seed = await seedBomJob('bom-locked', ids.customerA)
    const engineer = await doc(ids.engineer)
    await expect(
      payload.update({ collection: 'import-jobs', id: seed.jobId, data: { rollbackStatus: 'rolled_back', rolledBackAt: new Date().toISOString() }, user: engineer, overrideAccess: false }),
    ).rejects.toMatchObject(forbidden)
    expect((await job(seed.jobId)).rollbackStatus).toBeNull()
  })
})
