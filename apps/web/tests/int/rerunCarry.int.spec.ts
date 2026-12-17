// @vitest-environment node
import { getPayload, type Payload } from 'payload'

import { roleId } from '../helpers/roles'
import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { runMatchingForBomFile } from '@/modules/matching/services/runMatching'
import { ensureDefaultRuleVersion } from '@/modules/matching/services/simpleMatcher'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

type ReviewAction = 'confirm_candidate' | 'manual_bind' | 'reject_all' | 'mark_pending' | 'ignore_row' | 'reopen'

// 重跑匹配沿用人工结论（PRD §13.3，真实数据库）：候选物料序列未变化的行沿用此前的人工结论。
// 候选为空的行上的手工绑定、忽略、驳回同样不依赖候选，必须沿用——
// 此前只比较「有候选」的行，重跑一次人工绑定就退回待确认（v0.12.0 多账号转化矩阵发现）
describe('重跑匹配沿用人工结论', () => {
  let payload: Payload
  const marker = `int-carry-${Date.now().toString(36)}`
  const ids = { customer: '', material: '', reviewer: '', ruleVersion: '' }
  const bomFileIds: string[] = []
  const storedFileIds: string[] = []
  // 本用例造出的全部文档 ID：收尾时按目标 ID 清掉对应审计
  const everything: string[] = []

  const statusOf = async (rowId: string) => (await payload.findByID({ collection: 'bom-rows', id: rowId, depth: 0, overrideAccess: true })).currentStatus

  // 造一个 5 行的 BOM，并在「上一轮」运行里给每行留一种人工结论。
  // 这些行的 PN 为空、描述里没有器件关键词，新一轮匹配不会产生候选
  const seedBom = async (suffix: string) => {
    const storedFile = await payload.create({
      collection: 'stored-files',
      data: {
        filename: `${marker}-${suffix}.xlsx`,
        originalFilename: `${marker}-${suffix}.xlsx`,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        size: 128,
        sha256: `${marker}-${suffix}`,
        storageKey: `int/${marker}-${suffix}.xlsx`,
        bucket: 'autobom',
        sourceType: 'bom',
      },
      overrideAccess: true,
    })
    const bomFile = await payload.create({
      collection: 'bom-files',
      data: { file: storedFile.id, customer: ids.customer, versionLabel: `e2e-bom-${marker}-${suffix}`, hash: `${marker}-${suffix}`, parseStatus: 'completed' },
      overrideAccess: true,
    })
    bomFileIds.push(String(bomFile.id))
    storedFileIds.push(String(storedFile.id))
    everything.push(String(storedFile.id), String(bomFile.id))

    const labels = ['manual_bind', 'ignore_row', 'reject_all', 'mark_pending', 'had_candidate', 'reopened'] as const
    const rowIds: Record<string, string> = {}
    for (const [index, label] of labels.entries()) {
      const row = await payload.create({
        collection: 'bom-rows',
        data: { bomFile: bomFile.id, customer: ids.customer, rowNo: index + 1, rawData: { label, marker }, description: `INT 占位行 ${marker}`, currentStatus: 'confirmed' },
        overrideAccess: true,
      })
      rowIds[label] = String(row.id)
      everything.push(String(row.id))
    }

    const run = await payload.create({
      collection: 'matching-runs',
      data: { bomFile: bomFile.id, customer: ids.customer, ruleVersion: ids.ruleVersion, status: 'completed', finishedAt: new Date().toISOString() },
      overrideAccess: true,
    })
    everything.push(String(run.id))

    const review = async (rowId: string, action: ReviewAction, extra: Record<string, unknown> = {}) => {
      const doc = await payload.create({
        collection: 'bom-row-reviews',
        data: { bomRow: rowId, matchingRun: run.id, customer: ids.customer, action, comment: '', reviewedBy: ids.reviewer, reviewedAt: new Date().toISOString(), ...extra },
        overrideAccess: true,
      })
      everything.push(String(doc.id))
    }
    await review(rowIds.manual_bind, 'manual_bind', { selectedMaterial: ids.material })
    await review(rowIds.ignore_row, 'ignore_row')
    await review(rowIds.reject_all, 'reject_all')
    await review(rowIds.mark_pending, 'mark_pending')
    // 这一行上一轮有候选并确认了它：新一轮没有候选，属于「候选变化」，需要重新确认
    const candidate = await payload.create({
      collection: 'matching-candidates',
      data: { matchingRun: run.id, bomRow: rowIds.had_candidate, customer: ids.customer, material: ids.material, rank: 1, score: 90, reviewStatus: 'confirmed', isSelected: true },
      overrideAccess: true,
    })
    everything.push(String(candidate.id))
    await review(rowIds.had_candidate, 'confirm_candidate', { selectedCandidate: candidate.id, selectedMaterial: ids.material })
    // 这一行上一轮手工绑定过（没有候选，两轮都为空——沿用靠的正是这一点），之后被「重新打开」（阶段 3-3）：
    // 最近一条结论是 reopen，没有可沿用的东西。要是还按更早的那条沿用，这一行重跑后会变回「已确认」
    await review(rowIds.reopened, 'manual_bind', { selectedMaterial: ids.material, reviewedAt: new Date(Date.now() - 5000).toISOString() })
    await review(rowIds.reopened, 'reopen')
    await payload.update({ collection: 'bom-rows', id: rowIds.reopened, data: { currentStatus: 'needs_review' }, overrideAccess: true })
    return { bomFileId: String(bomFile.id), rowIds }
  }

  beforeAll(async () => {
    payload = await getPayload({ config })
    const customer = await payload.create({ collection: 'customers', data: { name: `${marker}-customer`, code: `${marker}`, status: 'active' } as never, overrideAccess: true })
    const reviewer = await payload.create({
      collection: 'users',
      data: { email: `${marker}@autobom.test`, password: 'TestPassword123!', role: await roleId(payload, 'engineer'), status: 'active', _verified: true } as never,
      overrideAccess: true,
    })
    const material = await payload.create({ collection: 'materials', data: { materialCode: `${marker}-M1`, normalizedName: `${marker}-M1` } as never, overrideAccess: true })
    // 被测函数只接受已发布的规则版本。取系统当前已发布的版本；一个都没有时由系统自己的引导函数建初始版本
    // （直接创建「已发布」的版本会被发布门槛拦下：版本里还没有任何规则）。
    // 初始版本是系统自己的产物，首次导入时本来就会创建，这里不删
    const ruleVersion = await ensureDefaultRuleVersion(payload)
    Object.assign(ids, { customer: String(customer.id), reviewer: String(reviewer.id), material: String(material.id), ruleVersion: String(ruleVersion.id) })
    everything.push(String(customer.id), String(reviewer.id), String(material.id), String(ruleVersion.id))
  })

  afterAll(async () => {
    const pool = getDbPool()
    const reviews = (await pool.query<{ id: string }>('SELECT id FROM bom_row_reviews WHERE bom_row_id IN (SELECT id FROM bom_rows WHERE bom_file_id = ANY($1::uuid[]))', [bomFileIds])).rows.map((row) => row.id)
    const runs = (await pool.query<{ id: string }>('SELECT id FROM matching_runs WHERE bom_file_id = ANY($1::uuid[])', [bomFileIds])).rows.map((row) => row.id)
    // 先清依赖方，再清被依赖方
    await pool.query('DELETE FROM audit_logs WHERE target_id = ANY($1::text[]) OR actor_id = ANY($2::uuid[])', [[...everything, ...reviews, ...runs], [ids.reviewer]])
    await pool.query('DELETE FROM bom_row_reviews WHERE id = ANY($1::uuid[])', [reviews])
    await pool.query('DELETE FROM matching_candidates WHERE bom_row_id IN (SELECT id FROM bom_rows WHERE bom_file_id = ANY($1::uuid[]))', [bomFileIds])
    await pool.query('DELETE FROM matching_runs WHERE bom_file_id = ANY($1::uuid[])', [bomFileIds])
    await pool.query('DELETE FROM bom_rows WHERE bom_file_id = ANY($1::uuid[])', [bomFileIds])
    await pool.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [bomFileIds])
    await pool.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [storedFileIds])
    await pool.query('DELETE FROM materials WHERE id = $1::uuid', [ids.material])
    await pool.query('DELETE FROM users WHERE id = $1::uuid', [ids.reviewer])
    await pool.query('DELETE FROM customers WHERE id = $1::uuid', [ids.customer])
  })

  it('没有候选的行：手工绑定、忽略、驳回、待处理在重跑后原样沿用', async () => {
    const { bomFileId, rowIds } = await seedBom('empty')

    const result = await runMatchingForBomFile(payload, { bomFileId, customerId: ids.customer, triggeredBy: ids.reviewer })

    // 新一轮确实没有候选：沿用靠的是「两轮都为空」
    expect(result.matchedRows).toBe(0)
    expect(result.carriedReviews).toBe(4)
    expect(await statusOf(rowIds.manual_bind)).toBe('confirmed')
    expect(await statusOf(rowIds.ignore_row)).toBe('ignored')
    expect(await statusOf(rowIds.reject_all)).toBe('rejected')
    expect(await statusOf(rowIds.mark_pending)).toBe('needs_review')
    // 上一轮有候选、这一轮没有：候选变了，回到待确认
    expect(await statusOf(rowIds.had_candidate)).toBe('needs_review')

    // 对新运行追加确认记录，沿用原结论、原确认人；手工绑定的物料跟着带过来
    const carried = await payload.find({ collection: 'bom-row-reviews', where: { matchingRun: { equals: result.matchingRunId } }, depth: 0, overrideAccess: true })
    expect(carried.docs.map((doc) => doc.action).sort()).toEqual(['ignore_row', 'manual_bind', 'mark_pending', 'reject_all'])
    const bound = carried.docs.find((doc) => doc.action === 'manual_bind')
    expect(String(bound?.selectedMaterial)).toBe(ids.material)
    expect(String(bound?.reviewedBy)).toBe(ids.reviewer)

    // 沿用是系统动作，不是新的人工确认：不再逐行记审计（否则一次重跑刷出几百条没有操作人的「创建」）
    const audit = await payload.find({ collection: 'audit-logs', where: { targetId: { in: carried.docs.map((doc) => String(doc.id)) } }, limit: 0, overrideAccess: true })
    expect(audit.totalDocs).toBe(0)
  })

  it('重新打开过的行：重跑后不沿用之前的结论，按本轮的候选结果回到待处理', async () => {
    const { bomFileId, rowIds } = await seedBom('reopen')
    const result = await runMatchingForBomFile(payload, { bomFileId, customerId: ids.customer, triggeredBy: ids.reviewer })
    // 新一轮没有候选：回到「待确认」，也不会把更早的那次确认沿用回来
    expect(await statusOf(rowIds.reopened)).toBe('needs_review')
    const carried = await payload.find({ collection: 'bom-row-reviews', where: { and: [{ matchingRun: { equals: result.matchingRunId } }, { bomRow: { equals: rowIds.reopened } }] }, depth: 0, overrideAccess: true })
    expect(carried.totalDocs).toBe(0)
    expect(result.carriedReviews).toBe(4)
  })

  it('人工确认入审计时记成可检索的动作名', async () => {
    const { bomFileId, rowIds } = await seedBom('audit')
    const run = await payload.create({
      collection: 'matching-runs',
      data: { bomFile: bomFileId, customer: ids.customer, ruleVersion: ids.ruleVersion, status: 'completed' },
      overrideAccess: true,
    })
    everything.push(String(run.id))
    const reviewer = await payload.findByID({ collection: 'users', id: ids.reviewer, depth: 0, overrideAccess: true })
    const human = await payload.create({
      collection: 'bom-row-reviews',
      data: { bomRow: rowIds.manual_bind, matchingRun: run.id, customer: ids.customer, action: 'manual_bind', selectedMaterial: ids.material, comment: '', reviewedBy: ids.reviewer, reviewedAt: new Date().toISOString() },
      user: reviewer,
      overrideAccess: true,
    })
    everything.push(String(human.id))

    const audit = await payload.find({ collection: 'audit-logs', where: { targetId: { equals: String(human.id) } }, depth: 0, overrideAccess: true })
    expect(audit.docs.map((log) => log.action)).toEqual(['review_manual_bind'])
    expect(String(audit.docs[0]?.actor)).toBe(ids.reviewer)
  })

  it('上一次重跑中途失败时，仍以最近一次成功完成的运行为准沿用', async () => {
    const { bomFileId, rowIds } = await seedBom('failed')
    // 失败的那一轮没有留下任何确认记录；拿它当基准会让全部行丢掉人工结论
    const failed = await payload.create({
      collection: 'matching-runs',
      data: { bomFile: bomFileId, customer: ids.customer, ruleVersion: ids.ruleVersion, status: 'failed', errorMessage: 'fixture failure' },
      overrideAccess: true,
    })
    everything.push(String(failed.id))

    const result = await runMatchingForBomFile(payload, { bomFileId, customerId: ids.customer, triggeredBy: ids.reviewer })

    expect(result.carriedReviews).toBe(4)
    expect(await statusOf(rowIds.manual_bind)).toBe('confirmed')
    expect(await statusOf(rowIds.ignore_row)).toBe('ignored')
  })
})
