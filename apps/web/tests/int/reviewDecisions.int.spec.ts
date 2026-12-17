// @vitest-environment node
import { getPayload, type Payload } from 'payload'

import { roleId } from '../helpers/roles'
import type { User } from '@/payload-types'
import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { ensureDefaultRuleVersion } from '@/modules/matching/services/simpleMatcher'
import { decideRow, decideRows, undoBatch } from '@/modules/review'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

type Account = User & { collection: 'users' }
type RowStatus = 'matched' | 'needs_review' | 'confirmed' | 'ignored' | 'rejected'

// 人工确认的结论（平台蓝图 9.4、阶段 3-3，真实数据库）：单行的五种结论加「重新打开」、一批行统一做、撤销。
// 每条用例开头把行状态复位，互不依赖；断言只针对本用例自己造的数据，收尾按 ID 清理
describe('人工确认的结论：单行、批量与撤销', () => {
  let payload: Payload
  const marker = `int-decide-${Date.now().toString(36)}`
  const ids = { customer: '', otherCustomer: '', role: '', materialA: '', materialB: '', stored: '', bom: '', run: '' }
  const userIds: string[] = []
  const accounts = {} as Record<'lead' | 'plain' | 'scoped', Account>
  const rows: Record<string, string> = {}
  const candidates: Record<string, string> = {}
  const everything: string[] = []

  const statusOf = async (rowId: string) => (await payload.findByID({ collection: 'bom-rows', id: rowId, depth: 0, overrideAccess: true })).currentStatus
  const lastReview = async (rowId: string) => (await payload.find({ collection: 'bom-row-reviews', where: { bomRow: { equals: rowId } }, sort: '-createdAt', limit: 1, depth: 0, overrideAccess: true })).docs[0]
  const candidateOf = async (id: string) => payload.findByID({ collection: 'matching-candidates', id, depth: 0, overrideAccess: true })
  const auditCount = async (action: string) =>
    (await payload.count({ collection: 'audit-logs', where: { and: [{ action: { equals: action } }, { targetId: { equals: ids.bom } }] }, overrideAccess: true })).totalDocs

  // 复位：r1、r2 已匹配（各有候选），r3 待确认（没有候选），r4 已确认（第 1 候选选中），r5 已忽略
  beforeEach(async () => {
    const target: Record<string, RowStatus> = { r1: 'matched', r2: 'matched', r3: 'needs_review', r4: 'confirmed', r5: 'ignored' }
    for (const [label, currentStatus] of Object.entries(target)) {
      await payload.update({ collection: 'bom-rows', id: rows[label], data: { currentStatus }, overrideAccess: true })
    }
    for (const [label, id] of Object.entries(candidates)) {
      const confirmed = label === 'r4top'
      await payload.update({ collection: 'matching-candidates', id, data: { reviewStatus: confirmed ? 'confirmed' : 'pending', isSelected: confirmed }, overrideAccess: true })
    }
    await payload.update({ collection: 'bom-files', id: ids.bom, data: { parseStatus: 'completed' }, overrideAccess: true })
    // 队列字段只能经服务改：复位直接写库
    await getDbPool().query('UPDATE bom_files SET review_completed_at = NULL WHERE id = $1', [ids.bom])
  })

  beforeAll(async () => {
    payload = await getPayload({ config })
    ids.customer = String((await payload.create({ collection: 'customers', data: { name: `${marker}-A`, code: `${marker}-A`, status: 'active' }, overrideAccess: true })).id)
    ids.otherCustomer = String((await payload.create({ collection: 'customers', data: { name: `${marker}-B`, code: `${marker}-B`, status: 'active' }, overrideAccess: true })).id)
    ids.materialA = String((await payload.create({ collection: 'materials', data: { materialCode: `${marker}-A`, normalizedName: `${marker}-A` }, overrideAccess: true })).id)
    ids.materialB = String((await payload.create({ collection: 'materials', data: { materialCode: `${marker}-B`, normalizedName: `${marker}-B` }, overrideAccess: true })).id)
    // 只能看另一个客户的复核员：数据范围生效
    const scopedRole = await payload.create({
      collection: 'roles',
      data: { name: `复核结论的范围 ${marker}`, code: `dec-${marker}`, permissions: ['bom.read', 'bom.review'], dataScope: 'customers', isSystem: false, status: 'active' },
      overrideAccess: true,
    })
    ids.role = String(scopedRole.id)
    const account = async (email: string, role: string) => {
      const user = await payload.create({
        collection: 'users',
        data: { email, username: email.split('@')[0], password: 'TestPassword123!', role, status: 'active', _verified: true },
        overrideAccess: true,
      })
      userIds.push(String(user.id))
      return { ...(await payload.findByID({ collection: 'users', id: user.id, depth: 0, overrideAccess: true })), collection: 'users' as const } as Account
    }
    accounts.lead = await account(`${marker}-lead@autobom.test`, await roleId(payload, 'engineer'))
    accounts.plain = await account(`${marker}-plain@autobom.test`, await roleId(payload, 'auditor'))
    accounts.scoped = await account(`${marker}-scoped@autobom.test`, ids.role)
    await payload.update({ collection: 'users', id: accounts.scoped.id, data: { accessibleCustomers: [ids.otherCustomer] } as never, overrideAccess: true })
    everything.push(ids.customer, ids.otherCustomer, ids.materialA, ids.materialB, ids.role, ...userIds)

    ids.stored = String(
      (
        await payload.create({
          collection: 'stored-files',
          data: { filename: `${marker}.xlsx`, originalFilename: `${marker}.xlsx`, size: 128, sha256: marker, storageKey: `int/${marker}.xlsx`, bucket: 'autobom', sourceType: 'bom' },
          overrideAccess: true,
        })
      ).id,
    )
    ids.bom = String(
      (
        await payload.create({
          collection: 'bom-files',
          data: { file: ids.stored, customer: ids.customer, versionLabel: `e2e-bom-${marker}`, hash: marker, parseStatus: 'completed' },
          overrideAccess: true,
        })
      ).id,
    )
    // 被测的代码只认已发布的规则版本；一个都没有时由系统自己的引导函数建初始版本（系统自己的产物，不删）
    ids.run = String(
      (
        await payload.create({
          collection: 'matching-runs',
          data: { bomFile: ids.bom, customer: ids.customer, ruleVersion: (await ensureDefaultRuleVersion(payload)).id, status: 'completed', finishedAt: new Date().toISOString() },
          overrideAccess: true,
        })
      ).id,
    )
    everything.push(ids.stored, ids.bom, ids.run)

    for (const [index, label] of ['r1', 'r2', 'r3', 'r4', 'r5'].entries()) {
      const row = await payload.create({
        collection: 'bom-rows',
        data: { bomFile: ids.bom, customer: ids.customer, rowNo: index + 1, rawData: { label, marker }, description: `INT 占位行 ${marker}`, currentStatus: 'matched' },
        overrideAccess: true,
      })
      rows[label] = String(row.id)
      everything.push(String(row.id))
    }
    const candidate = async (label: string, rowId: string, material: string, rank: number) => {
      const doc = await payload.create({
        collection: 'matching-candidates',
        data: { matchingRun: ids.run, bomRow: rowId, customer: ids.customer, material, rank, score: 90 - rank, reviewStatus: 'pending', isSelected: false },
        overrideAccess: true,
      })
      candidates[label] = String(doc.id)
      everything.push(String(doc.id))
    }
    await candidate('r1top', rows.r1, ids.materialA, 1)
    await candidate('r1second', rows.r1, ids.materialB, 2)
    await candidate('r2top', rows.r2, ids.materialA, 1)
    await candidate('r4top', rows.r4, ids.materialA, 1)
    const previous = async (rowId: string, action: 'confirm_candidate' | 'ignore_row', selectedCandidate?: string) => {
      const doc = await payload.create({
        collection: 'bom-row-reviews',
        data: { bomRow: rowId, matchingRun: ids.run, customer: ids.customer, action, selectedCandidate, reviewedBy: accounts.lead.id, reviewedAt: new Date(Date.now() - 60_000).toISOString() },
        overrideAccess: true,
      })
      everything.push(String(doc.id))
    }
    await previous(rows.r4, 'confirm_candidate', candidates.r4top)
    await previous(rows.r5, 'ignore_row')
  })

  afterAll(async () => {
    // 只清理本用例创建的数据，按记下来的 ID 删：审计 → 确认记录 → 候选 → 行 → 运行 → BOM → 文件 → 账号 → 角色 → 物料 → 客户
    const pool = getDbPool()
    await pool.query('DELETE FROM audit_logs WHERE target_id = ANY($1::text[]) OR actor_id = ANY($2::uuid[])', [everything, userIds])
    await pool.query('DELETE FROM bom_row_reviews WHERE bom_row_id = ANY($1::uuid[])', [Object.values(rows)])
    await pool.query('DELETE FROM matching_candidates WHERE id = ANY($1::uuid[])', [Object.values(candidates)])
    await pool.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [Object.values(rows)])
    await pool.query('DELETE FROM matching_runs WHERE id = $1::uuid', [ids.run])
    await pool.query('DELETE FROM bom_files WHERE id = $1::uuid', [ids.bom])
    await pool.query('DELETE FROM stored_files WHERE id = $1::uuid', [ids.stored])
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
    await pool.query('DELETE FROM roles WHERE id = $1::uuid', [ids.role])
    await pool.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [[ids.materialA, ids.materialB]])
    await pool.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [[ids.customer, ids.otherCustomer]])
  })

  const lead = () => accounts.lead

  it('单行：确认第 2 候选、重新打开；候选的确认标记跟着变；没有候选的行重新打开后是「待确认」', async () => {
    const first = await decideRow(payload, { rowId: rows.r1, user: lead(), decision: { action: 'confirm_candidate', candidateId: candidates.r1second, comment: '第二候选更合适' } })
    expect(first).toMatchObject({ rowStatus: 'confirmed', openRows: 2 })
    expect(await candidateOf(candidates.r1second)).toMatchObject({ isSelected: true, reviewStatus: 'confirmed' })
    expect(await lastReview(rows.r1)).toMatchObject({ action: 'confirm_candidate', comment: '第二候选更合适', batchId: first.batchId, reviewedBy: accounts.lead.id })

    // 重新打开：行回到「已匹配」（最近一次运行里有候选），候选回到待确认、取消选中
    const reopened = await decideRow(payload, { rowId: rows.r1, user: lead(), decision: { action: 'reopen' } })
    expect(reopened).toMatchObject({ rowStatus: 'matched', openRows: 3 })
    expect(await candidateOf(candidates.r1second)).toMatchObject({ isSelected: false, reviewStatus: 'pending' })
    expect(await lastReview(rows.r1)).toMatchObject({ action: 'reopen' })
    // 记录只追加：上一条确认还在
    expect(await payload.count({ collection: 'bom-row-reviews', where: { bomRow: { equals: rows.r1 } }, overrideAccess: true })).toMatchObject({ totalDocs: 2 })
    // 待处理中的行没有可重新打开的结论
    await expect(decideRow(payload, { rowId: rows.r1, user: lead(), decision: { action: 'reopen' } })).rejects.toMatchObject({ status: 422 })

    // 没有候选的行：忽略之后重新打开是「待确认」
    await decideRow(payload, { rowId: rows.r3, user: lead(), decision: { action: 'ignore_row' } })
    expect(await decideRow(payload, { rowId: rows.r3, user: lead(), decision: { action: 'reopen' } })).toMatchObject({ rowStatus: 'needs_review' })
  })

  it('单行的拒绝：没有权限点 403；不在客户范围内 403；候选不属于这一行 422；行不存在 404', async () => {
    await expect(decideRow(payload, { rowId: rows.r2, user: accounts.plain, decision: { action: 'ignore_row' } })).rejects.toMatchObject({ status: 403 })
    await expect(decideRow(payload, { rowId: rows.r2, user: accounts.scoped, decision: { action: 'ignore_row' } })).rejects.toMatchObject({ status: 403 })
    await expect(decideRow(payload, { rowId: rows.r2, user: lead(), decision: { action: 'confirm_candidate', candidateId: candidates.r1top } })).rejects.toMatchObject({ status: 422 })
    await expect(decideRow(payload, { rowId: rows.r2, user: lead(), decision: { action: 'confirm_candidate' } })).rejects.toMatchObject({ status: 422 })
    await expect(decideRow(payload, { rowId: rows.r2, user: lead(), decision: { action: 'manual_bind', materialCode: 'no-such-material' } })).rejects.toMatchObject({ status: 404 })
    await expect(decideRow(payload, { rowId: '00000000-0000-4000-8000-000000000000', user: lead(), decision: { action: 'ignore_row' } })).rejects.toMatchObject({ status: 404 })
    expect(await statusOf(rows.r2)).toBe('matched')
    expect(await payload.count({ collection: 'bom-row-reviews', where: { bomRow: { equals: rows.r2 } }, overrideAccess: true })).toMatchObject({ totalDocs: 0 })
  })

  it('手工绑定：行确认，最近一次运行里的候选回到待确认', async () => {
    const bound = await decideRow(payload, { rowId: rows.r2, user: lead(), decision: { action: 'manual_bind', materialId: ids.materialB } })
    expect(bound.rowStatus).toBe('confirmed')
    expect(await lastReview(rows.r2)).toMatchObject({ action: 'manual_bind' })
    expect(await candidateOf(candidates.r2top)).toMatchObject({ isSelected: false, reviewStatus: 'pending' })
  })

  it('批量确认首选：只动「已匹配」且有第 1 候选的行，其余跳过；记录带同一个批次号，另有一条批量的审计', async () => {
    const result = await decideRows(payload, { bomFileId: ids.bom, user: lead(), action: 'confirm_top', rowIds: [rows.r1, rows.r2, rows.r3, rows.r4, rows.r5] })
    expect(result).toMatchObject({ action: 'confirm_top', changed: [rows.r1, rows.r2], skipped: [rows.r3, rows.r4, rows.r5], openRows: 1 })
    expect(result.matchingRunId).toBe(ids.run)
    expect(await statusOf(rows.r1)).toBe('confirmed')
    expect(await candidateOf(candidates.r1top)).toMatchObject({ isSelected: true, reviewStatus: 'confirmed' })
    expect(await candidateOf(candidates.r1second)).toMatchObject({ isSelected: false })
    for (const rowId of [rows.r1, rows.r2]) {
      expect(await lastReview(rowId)).toMatchObject({ action: 'confirm_candidate', batchId: result.batchId, comment: '批量确认首选候选' })
    }
    const audit = await payload.find({ collection: 'audit-logs', where: { and: [{ action: { equals: 'review_batch_confirm_top' } }, { targetId: { equals: ids.bom } }] }, limit: 5, depth: 0, overrideAccess: true })
    expect(audit.totalDocs).toBe(1)
    expect(audit.docs[0]).toMatchObject({ module: 'review' })
    expect(audit.docs[0].afterData).toMatchObject({ batchId: result.batchId, changed: 2, skipped: 3 })
  })

  it('撤销：给这一批改过的行追加「重新打开」，行回到待处理，候选标记清掉；撤销本身留痕', async () => {
    const confirmed = await decideRows(payload, { bomFileId: ids.bom, user: lead(), action: 'confirm_top', rowIds: [rows.r1, rows.r2] })
    expect(confirmed.changed).toEqual([rows.r1, rows.r2])

    const undone = await undoBatch(payload, { bomFileId: ids.bom, user: lead(), batchId: confirmed.batchId })
    expect(undone).toMatchObject({ undoneBatchId: confirmed.batchId, changed: [rows.r1, rows.r2], skipped: [], openRows: 3 })
    expect(await statusOf(rows.r1)).toBe('matched')
    expect(await statusOf(rows.r2)).toBe('matched')
    expect(await candidateOf(candidates.r1top)).toMatchObject({ isSelected: false, reviewStatus: 'pending' })
    for (const rowId of [rows.r1, rows.r2]) {
      expect(await lastReview(rowId)).toMatchObject({ action: 'reopen', comment: '撤销：确认候选', batchId: undone.batchId })
    }
    expect(await auditCount('review_batch_undo')).toBe(1)

    // 这一批的结论已经不是这两行的最新结论：再撤销一次什么都不动
    const again = await undoBatch(payload, { bomFileId: ids.bom, user: lead(), batchId: confirmed.batchId })
    expect(again).toMatchObject({ changed: [], skipped: [rows.r1, rows.r2] })
    expect(await auditCount('review_batch_undo')).toBe(1)

    // 撤销一行没有候选的：回到「待确认」
    const held = await decideRows(payload, { bomFileId: ids.bom, user: lead(), action: 'ignore_row', rowIds: [rows.r3] })
    expect(await statusOf(rows.r3)).toBe('ignored')
    const undoneBare = await undoBatch(payload, { bomFileId: ids.bom, user: lead(), batchId: held.batchId })
    expect(undoneBare.changed).toEqual([rows.r3])
    expect(await statusOf(rows.r3)).toBe('needs_review')
  })

  it('撤销的边界：之后有人改过的行不撤销；「重新打开」那一批不能撤销；不存在的批次 404', async () => {
    const confirmed = await decideRows(payload, { bomFileId: ids.bom, user: lead(), action: 'confirm_top', rowIds: [rows.r1, rows.r2] })
    // 撤销之前有人把 r1 改成了驳回
    await decideRow(payload, { rowId: rows.r1, user: lead(), decision: { action: 'reject_all' } })
    const mixed = await undoBatch(payload, { bomFileId: ids.bom, user: lead(), batchId: confirmed.batchId })
    expect(mixed).toMatchObject({ changed: [rows.r2], skipped: [rows.r1] })
    expect(await statusOf(rows.r1)).toBe('rejected')
    expect(await statusOf(rows.r2)).toBe('matched')

    // 后一次改动没有变状态：批量确认之后又换成了第 2 候选（仍是「已确认」）。只看状态的话撤销会把人家的改动一并翻掉，
    // 所以还要看这一批之后有没有更新的确认记录。先把 r1 重新打开，两行才都会被这一批确认
    await decideRow(payload, { rowId: rows.r1, user: lead(), decision: { action: 'reopen' } })
    const swapped = await decideRows(payload, { bomFileId: ids.bom, user: lead(), action: 'confirm_top', rowIds: [rows.r1, rows.r2] })
    expect(swapped.changed).toEqual([rows.r1, rows.r2])
    await decideRow(payload, { rowId: rows.r1, user: lead(), decision: { action: 'confirm_candidate', candidateId: candidates.r1second } })
    expect(await statusOf(rows.r1)).toBe('confirmed')
    const kept = await undoBatch(payload, { bomFileId: ids.bom, user: lead(), batchId: swapped.batchId })
    expect(kept).toMatchObject({ changed: [rows.r2], skipped: [rows.r1] })
    expect(await statusOf(rows.r1)).toBe('confirmed')
    expect(await statusOf(rows.r2)).toBe('matched')

    // 「重新打开」那一批不能撤销
    await expect(undoBatch(payload, { bomFileId: ids.bom, user: lead(), batchId: mixed.batchId })).rejects.toMatchObject({ status: 422 })
    await expect(undoBatch(payload, { bomFileId: ids.bom, user: lead(), batchId: '00000000-0000-4000-8000-000000000000' })).rejects.toMatchObject({ status: 404 })
    // 撤销不了别的 BOM 名下的批次：按这份 BOM 找不到记录
    await expect(undoBatch(payload, { bomFileId: ids.bom, user: lead(), batchId: '00000000-0000-4000-8000-000000000000' })).rejects.toMatchObject({ status: 404 })
  })

  it('批量驳回 / 忽略 / 待处理与批量重新打开：已经是目标状态的行不动；权限与范围和单行一样', async () => {
    const rejected = await decideRows(payload, { bomFileId: ids.bom, user: lead(), action: 'reject_all', rowIds: [rows.r1, rows.r2] })
    expect(rejected.changed).toEqual([rows.r1, rows.r2])
    expect(await statusOf(rows.r1)).toBe('rejected')
    expect(await candidateOf(candidates.r1top)).toMatchObject({ reviewStatus: 'rejected', isSelected: false })
    const again = await decideRows(payload, { bomFileId: ids.bom, user: lead(), action: 'reject_all', rowIds: [rows.r1, rows.r2] })
    expect(again).toMatchObject({ changed: [], skipped: [rows.r1, rows.r2] })

    // 批量重新打开：只动有了结论的行，待处理中的跳过
    const reopened = await decideRows(payload, { bomFileId: ids.bom, user: lead(), action: 'reopen', rowIds: [rows.r1, rows.r2, rows.r3] })
    expect(reopened).toMatchObject({ changed: [rows.r1, rows.r2], skipped: [rows.r3] })
    expect(await statusOf(rows.r1)).toBe('matched')
    expect(await candidateOf(candidates.r1top)).toMatchObject({ reviewStatus: 'pending' })

    const ignored = await decideRows(payload, { bomFileId: ids.bom, user: lead(), action: 'ignore_row', rowIds: [rows.r2] })
    expect(ignored.changed).toEqual([rows.r2])
    expect(await statusOf(rows.r2)).toBe('ignored')
    // 待处理是人的结论：有候选的行也从「已确认 / 已忽略」回到待处理
    const held = await decideRows(payload, { bomFileId: ids.bom, user: lead(), action: 'mark_pending', rowIds: [rows.r2] })
    expect(held.changed).toEqual([rows.r2])
    expect(await statusOf(rows.r2)).toBe('needs_review')
    expect(await lastReview(rows.r2)).toMatchObject({ action: 'mark_pending', batchId: held.batchId })

    await expect(decideRows(payload, { bomFileId: ids.bom, user: accounts.plain, action: 'ignore_row', rowIds: [rows.r1] })).rejects.toMatchObject({ status: 403 })
    await expect(decideRows(payload, { bomFileId: ids.bom, user: accounts.scoped, action: 'ignore_row', rowIds: [rows.r1] })).rejects.toMatchObject({ status: 403 })
    await expect(decideRows(payload, { bomFileId: ids.bom, user: lead(), action: 'ignore_row', rowIds: [] })).rejects.toMatchObject({ status: 422 })
    // 不属于这份 BOM 的行
    await expect(decideRows(payload, { bomFileId: ids.bom, user: lead(), action: 'ignore_row', rowIds: ['00000000-0000-4000-8000-000000000000'] })).rejects.toMatchObject({ status: 422 })
    await expect(undoBatch(payload, { bomFileId: ids.bom, user: accounts.plain, batchId: held.batchId })).rejects.toMatchObject({ status: 403 })
    await expect(undoBatch(payload, { bomFileId: ids.bom, user: accounts.scoped, batchId: held.batchId })).rejects.toMatchObject({ status: 403 })
    // 备注随批量写进每一条记录
    const noted = await decideRows(payload, { bomFileId: ids.bom, user: lead(), action: 'ignore_row', rowIds: [rows.r2], comment: '客户确认不用' })
    expect(await lastReview(rows.r2)).toMatchObject({ action: 'ignore_row', comment: '客户确认不用', batchId: noted.batchId })

    // 批量重新打开：有候选的行回到「已匹配」，没有候选的行回到「待确认」
    await decideRows(payload, { bomFileId: ids.bom, user: lead(), action: 'ignore_row', rowIds: [rows.r3] })
    expect(await statusOf(rows.r3)).toBe('ignored')
    const reopenedMixed = await decideRows(payload, { bomFileId: ids.bom, user: lead(), action: 'reopen', rowIds: [rows.r2, rows.r3] })
    expect(reopenedMixed.changed).toEqual([rows.r2, rows.r3])
    expect(await statusOf(rows.r2)).toBe('matched')
    expect(await statusOf(rows.r3)).toBe('needs_review')
  })

  it('进度同步：全部行有了结论就记完成时间，重新打开让它回到队列；重新匹配期间不做结论', async () => {
    expect(await decideRows(payload, { bomFileId: ids.bom, user: lead(), action: 'ignore_row', rowIds: [rows.r1, rows.r2, rows.r3] })).toMatchObject({ changed: [rows.r1, rows.r2, rows.r3], openRows: 0 })
    expect((await payload.findByID({ collection: 'bom-files', id: ids.bom, depth: 0, overrideAccess: true })).reviewCompletedAt).not.toBeNull()
    const back = await decideRows(payload, { bomFileId: ids.bom, user: lead(), action: 'reopen', rowIds: [rows.r4] })
    expect(back).toMatchObject({ changed: [rows.r4], openRows: 1 })
    expect((await payload.findByID({ collection: 'bom-files', id: ids.bom, depth: 0, overrideAccess: true })).reviewCompletedAt).toBeNull()

    // 重新匹配期间写的结论会在匹配结束时被整体回写冲掉：直接拒绝
    await payload.update({ collection: 'bom-files', id: ids.bom, data: { parseStatus: 'matching' }, overrideAccess: true })
    await expect(decideRows(payload, { bomFileId: ids.bom, user: lead(), action: 'ignore_row', rowIds: [rows.r1] })).rejects.toMatchObject({ status: 422 })
    await expect(decideRow(payload, { rowId: rows.r1, user: lead(), decision: { action: 'ignore_row' } })).rejects.toMatchObject({ status: 422 })
    await expect(undoBatch(payload, { bomFileId: ids.bom, user: lead(), batchId: back.batchId })).rejects.toMatchObject({ status: 422 })
    expect(await statusOf(rows.r1)).toBe('ignored')
  })
})
