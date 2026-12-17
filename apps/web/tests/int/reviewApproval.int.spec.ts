// @vitest-environment node
import { getPayload, type Payload } from 'payload'

import { roleId } from '../helpers/roles'
import type { User } from '@/payload-types'
import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { ensureDefaultRuleVersion } from '@/modules/matching/services/simpleMatcher'
import { assertExportAllowed, decideApproval, enterReviewQueue, loadApprovalView, loadReviewKpi, loadReviewQueue, requestApproval } from '@/modules/review'
import { decideRow } from '@/modules/review'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

type Account = User & { collection: 'users' }

// 四眼审批（平台蓝图 9.4 / 9.5、阶段 3-5，真实数据库）：申请、通过、驳回、谁不能审批、结论改动后作废、导出前的核对、
// 队列的「待我审批」、没有能审批的人。用例按顺序往下走（状态机），断言只针对本用例自己造的数据，收尾按 ID 清理
describe('四眼审批：申请、通过、驳回与作废', () => {
  let payload: Payload
  const marker = `int-apv-${Date.now().toString(36)}`
  const ids = { customer: '', plainCustomer: '', approverRole: '', material: '', stored: '', plainStored: '', bom: '', plainBom: '', run: '', candidate: '' }
  const userIds: string[] = []
  const accounts = {} as Record<'reviewer' | 'secondReviewer' | 'requester' | 'approver' | 'plainUser' | 'auditor', Account>
  const rows: Record<string, string> = {}
  const everything: string[] = []

  const statusOf = async (bomFileId: string) =>
    (await getDbPool().query<{ review_approval_status: string }>('SELECT review_approval_status FROM bom_files WHERE id = $1', [bomFileId])).rows[0]?.review_approval_status
  const auditCount = async (action: string) =>
    (await payload.count({ collection: 'audit-logs', where: { and: [{ action: { equals: action } }, { targetId: { equals: ids.bom } }] }, overrideAccess: true })).totalDocs
  const notificationsOf = async (recipient: string, kind: string) =>
    (
      await payload.find({
        collection: 'notifications',
        where: { and: [{ recipient: { equals: recipient } }, { kind: { equals: kind } }, { targetId: { equals: ids.bom } }] },
        limit: 50,
        depth: 0,
        overrideAccess: true,
      })
    ).docs
  const statusOfCall = async (work: () => Promise<unknown>) => {
    try {
      await work()
      return 'ok'
    } catch (error) {
      return (error as { status?: number }).status ?? String(error)
    }
  }
  // 把这份 BOM 的两行都定下来：r1 确认第 1 候选、r2 忽略——待处理行清零，复核完成
  const completeReview = async (who: Account) => {
    await decideRow(payload, { rowId: rows.r1, user: who, decision: { action: 'confirm_candidate', candidateId: ids.candidate } })
    await decideRow(payload, { rowId: rows.r2, user: who, decision: { action: 'ignore_row' } })
  }

  beforeAll(async () => {
    payload = await getPayload({ config })
    ids.customer = String((await payload.create({ collection: 'customers', data: { name: `${marker}-A`, code: `${marker}-A`, status: 'active', reviewApprovalRequired: true }, overrideAccess: true })).id)
    ids.plainCustomer = String((await payload.create({ collection: 'customers', data: { name: `${marker}-B`, code: `${marker}-B`, status: 'active' }, overrideAccess: true })).id)
    // 只审批不复核的账号：有「复核：四眼审批」与「BOM：查看」，没有「人工确认」
    const approverRole = await payload.create({
      collection: 'roles',
      data: { name: `四眼审批 ${marker}`, code: `apv-${marker}`, permissions: ['bom.read', 'review.approve'], dataScope: 'all', isSystem: false, status: 'active' },
      overrideAccess: true,
    })
    ids.approverRole = String(approverRole.id)
    const account = async (email: string, role: string) => {
      const user = await payload.create({
        collection: 'users',
        data: { email, username: email.split('@')[0], password: 'TestPassword123!', role, status: 'active', _verified: true },
        overrideAccess: true,
      })
      userIds.push(String(user.id))
      return { ...(await payload.findByID({ collection: 'users', id: user.id, depth: 0, overrideAccess: true })), collection: 'users' as const } as Account
    }
    accounts.reviewer = await account(`${marker}-rev@autobom.test`, await roleId(payload, 'engineer'))
    accounts.secondReviewer = await account(`${marker}-rev2@autobom.test`, await roleId(payload, 'engineer'))
    accounts.requester = await account(`${marker}-req@autobom.test`, await roleId(payload, 'engineer'))
    accounts.approver = await account(`${marker}-apv@autobom.test`, ids.approverRole)
    accounts.plainUser = await account(`${marker}-usr@autobom.test`, await roleId(payload, 'user'))
    accounts.auditor = await account(`${marker}-aud@autobom.test`, await roleId(payload, 'auditor'))
    everything.push(ids.customer, ids.plainCustomer, ids.approverRole, ...userIds)

    ids.material = String((await payload.create({ collection: 'materials', data: { materialCode: `${marker}-M`, normalizedName: `${marker}-M` }, overrideAccess: true })).id)
    const stored = async (suffix: string) =>
      String(
        (
          await payload.create({
            collection: 'stored-files',
            data: { filename: `${marker}-${suffix}.xlsx`, originalFilename: `${marker}-${suffix}.xlsx`, size: 128, sha256: `${marker}-${suffix}`, storageKey: `int/${marker}-${suffix}.xlsx`, bucket: 'autobom', sourceType: 'bom' },
            overrideAccess: true,
          })
        ).id,
      )
    ids.stored = await stored('a')
    ids.plainStored = await stored('b')
    ids.bom = String(
      (await payload.create({ collection: 'bom-files', data: { file: ids.stored, customer: ids.customer, versionLabel: `int-apv-${marker}`, hash: `${marker}-a`, parseStatus: 'completed' }, overrideAccess: true })).id,
    )
    ids.plainBom = String(
      (await payload.create({ collection: 'bom-files', data: { file: ids.plainStored, customer: ids.plainCustomer, versionLabel: `int-plain-${marker}`, hash: `${marker}-b`, parseStatus: 'completed' }, overrideAccess: true })).id,
    )
    // 让不要求审批的 BOM 已经是「复核已完成」：这样唯一拦下申请的条件就是客户没勾要求审批
    await getDbPool().query('UPDATE bom_files SET review_completed_at = now() WHERE id = $1::uuid', [ids.plainBom])
    ids.run = String(
      (
        await payload.create({
          collection: 'matching-runs',
          data: { bomFile: ids.bom, customer: ids.customer, ruleVersion: (await ensureDefaultRuleVersion(payload)).id, status: 'completed', finishedAt: new Date().toISOString() },
          overrideAccess: true,
        })
      ).id,
    )
    everything.push(ids.material, ids.stored, ids.plainStored, ids.bom, ids.plainBom, ids.run)
    for (const [index, label] of ['r1', 'r2'].entries()) {
      const row = await payload.create({
        collection: 'bom-rows',
        data: { bomFile: ids.bom, customer: ids.customer, rowNo: index + 1, rawData: { label, marker }, description: `INT 占位行 ${marker}`, currentStatus: 'matched' },
        overrideAccess: true,
      })
      rows[label] = String(row.id)
      everything.push(String(row.id))
    }
    ids.candidate = String(
      (
        await payload.create({
          collection: 'matching-candidates',
          data: { matchingRun: ids.run, bomRow: rows.r1, customer: ids.customer, material: ids.material, rank: 1, score: 90, reviewStatus: 'pending', isSelected: false },
          overrideAccess: true,
        })
      ).id,
    )
    everything.push(ids.candidate)
  })

  afterAll(async () => {
    // 只清理本用例创建的数据，按记下来的 ID 删：审计 → 通知 → 候选 → 确认记录 → 行 → 运行 → BOM → 文件 → 物料 → 账号 → 角色 → 客户
    const pool = getDbPool()
    await pool.query('DELETE FROM audit_logs WHERE target_id = ANY($1::text[]) OR actor_id = ANY($2::uuid[])', [everything, userIds])
    await pool.query('DELETE FROM notifications WHERE recipient_id = ANY($1::uuid[])', [userIds])
    await pool.query('DELETE FROM matching_candidates WHERE id = $1::uuid', [ids.candidate])
    await pool.query('DELETE FROM bom_row_reviews WHERE bom_row_id = ANY($1::uuid[])', [Object.values(rows)])
    await pool.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [Object.values(rows)])
    await pool.query('DELETE FROM matching_runs WHERE id = $1::uuid', [ids.run])
    await pool.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [[ids.bom, ids.plainBom]])
    await pool.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [[ids.stored, ids.plainStored]])
    await pool.query('DELETE FROM materials WHERE id = $1::uuid', [ids.material])
    for (const id of userIds) await pool.query('DELETE FROM users WHERE id = $1::uuid', [id])
    await pool.query('DELETE FROM roles WHERE id = $1::uuid', [ids.approverRole])
    await pool.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [[ids.customer, ids.plainCustomer]])
  })

  it('客户不要求审批的 BOM：申请被拒、导出不受影响、页面上不出审批条', async () => {
    expect(await statusOfCall(() => requestApproval(payload, { bomFileId: ids.plainBom, user: accounts.reviewer }))).toBe(422)
    await expect(assertExportAllowed(payload, ids.plainBom)).resolves.toBeUndefined()
    const view = await loadApprovalView(payload, ids.plainBom, accounts.reviewer)
    expect(view).toMatchObject({ required: false, status: 'not_required', exportBlocked: false, canRequest: false })
  })

  it('复核没完成时不能申请', async () => {
    expect(await statusOfCall(() => requestApproval(payload, { bomFileId: ids.bom, user: accounts.reviewer }))).toBe(422)
  })

  it('申请审批：状态 pending、审计、通知每一位能审批的人（不发申请人）；导出被挡住', async () => {
    await completeReview(accounts.reviewer)
    const view = await requestApproval(payload, { bomFileId: ids.bom, user: accounts.reviewer })
    expect(view).toMatchObject({ required: true, status: 'pending', requestedById: String(accounts.reviewer.id), exportBlocked: true, canDecide: false })
    expect(view.decideBlocked).toContain('申请审批的人不能自己审批')
    expect(await statusOf(ids.bom)).toBe('pending')
    expect(await auditCount('review_approval_request')).toBe(1)
    // 能审批的两个人：只审批不复核的 approver，和还没参与过复核的第二个复核员（物料工程师有权限点）
    expect((await notificationsOf(accounts.approver.id, 'review_approval_requested')).length).toBeGreaterThanOrEqual(1)
    expect((await notificationsOf(accounts.secondReviewer.id, 'review_approval_requested')).length).toBeGreaterThanOrEqual(1)
    expect(await notificationsOf(accounts.reviewer.id, 'review_approval_requested')).toHaveLength(0)
    await expect(assertExportAllowed(payload, ids.bom)).rejects.toMatchObject({ status: 403 })
    expect((await loadApprovalView(payload, ids.bom, accounts.approver)).canDecide).toBe(true)
    expect((await loadApprovalView(payload, ids.bom, accounts.secondReviewer)).canDecide).toBe(true)
  })

  it('重复申请 409；没有「人工确认」权限点的账号不能申请', async () => {
    expect(await statusOfCall(() => requestApproval(payload, { bomFileId: ids.bom, user: accounts.reviewer }))).toBe(409)
    expect(await statusOfCall(() => requestApproval(payload, { bomFileId: ids.bom, user: accounts.approver }))).toBe(403)
  })

  it('审批的资格：没权限点 403；申请人不能自己审批 422；参与过复核的人不能审批 422；结论一改等着的审批作废', async () => {
    expect(await statusOfCall(() => decideApproval(payload, { bomFileId: ids.bom, user: accounts.auditor, decision: 'approve' }))).toBe(403)
    expect(await statusOfCall(() => decideApproval(payload, { bomFileId: ids.bom, user: accounts.plainUser, decision: 'approve' }))).toBe(403)
    expect(await statusOfCall(() => decideApproval(payload, { bomFileId: ids.bom, user: accounts.reviewer, decision: 'approve' }))).toBe(422)
    // 第二个复核员本来能审批；他一做结论就参与了复核，同时等着的审批作废
    expect(await statusOfCall(() => decideRow(payload, { rowId: rows.r2, user: accounts.secondReviewer, decision: { action: 'reopen' } }))).toBe('ok')
    expect(await statusOf(ids.bom)).toBe('not_required')
    expect(await auditCount('review_approval_invalidate')).toBe(1)
    expect((await loadApprovalView(payload, ids.bom, accounts.secondReviewer)).decideBlocked).toContain('没有等待审批')
    // 复核员重新做完、重新申请：参与过的第二个复核员不能再审批
    await decideRow(payload, { rowId: rows.r2, user: accounts.reviewer, decision: { action: 'ignore_row' } })
    await requestApproval(payload, { bomFileId: ids.bom, user: accounts.reviewer })
    expect(await statusOfCall(() => decideApproval(payload, { bomFileId: ids.bom, user: accounts.secondReviewer, decision: 'approve' }))).toBe(422)
    expect((await loadApprovalView(payload, ids.bom, accounts.secondReviewer)).decideBlocked).toContain('参与过这份 BOM 的复核')
  })

  it('驳回要写原因；驳回后申请人与负责人收到带原因的通知，导出仍被挡住', async () => {
    const reason = '第 2 行的物料与客户要求不符'
    expect(await statusOfCall(() => decideApproval(payload, { bomFileId: ids.bom, user: accounts.approver, decision: 'reject' }))).toBe(422)
    const rejected = await decideApproval(payload, { bomFileId: ids.bom, user: accounts.approver, decision: 'reject', note: reason })
    expect(rejected).toMatchObject({ status: 'rejected', note: reason, decidedById: String(accounts.approver.id), exportBlocked: true })
    expect(await auditCount('review_approval_reject')).toBe(1)
    const sent = await notificationsOf(accounts.reviewer.id, 'review_approval_rejected')
    expect(sent.length).toBeGreaterThanOrEqual(1)
    expect((sent[0].data as Record<string, unknown>).note).toBe(reason)
    await expect(assertExportAllowed(payload, ids.bom)).rejects.toMatchObject({ status: 403 })
    // 驳回之后可以重新申请
    expect((await loadApprovalView(payload, ids.bom, accounts.reviewer)).canRequest).toBe(true)
  })

  it('通过：状态 approved、导出放行、通知申请人；再改结论审批作废、导出又被挡住；没有等着的申请时不能审批', async () => {
    expect(await statusOfCall(() => decideApproval(payload, { bomFileId: ids.bom, user: accounts.approver, decision: 'approve' }))).toBe(409)
    await requestApproval(payload, { bomFileId: ids.bom, user: accounts.reviewer })
    const approved = await decideApproval(payload, { bomFileId: ids.bom, user: accounts.approver, decision: 'approve', note: '可以交付' })
    expect(approved).toMatchObject({ status: 'approved', note: '可以交付', decidedById: String(accounts.approver.id), exportBlocked: false })
    await expect(assertExportAllowed(payload, ids.bom)).resolves.toBeUndefined()
    expect((await notificationsOf(accounts.reviewer.id, 'review_approval_approved')).length).toBeGreaterThanOrEqual(1)
    // 结论一改（重新打开一行），已通过的审批作废
    await decideRow(payload, { rowId: rows.r2, user: accounts.reviewer, decision: { action: 'reopen' } })
    expect(await statusOf(ids.bom)).toBe('not_required')
    expect(await auditCount('review_approval_invalidate')).toBe(2)
    await expect(assertExportAllowed(payload, ids.bom)).rejects.toMatchObject({ status: 403 })
    expect(await statusOfCall(() => decideApproval(payload, { bomFileId: ids.bom, user: accounts.approver, decision: 'approve' }))).toBe(409)
    // 一条结论都没改的批量不作废审批：先通过，再对一个已有结论的行重复忽略（没有变化）
    await decideRow(payload, { rowId: rows.r2, user: accounts.reviewer, decision: { action: 'ignore_row' } })
    await requestApproval(payload, { bomFileId: ids.bom, user: accounts.reviewer })
    await decideApproval(payload, { bomFileId: ids.bom, user: accounts.approver, decision: 'approve' })
    await decideRowsNoop(payload, ids.bom, accounts.reviewer, rows.r2)
    expect(await statusOf(ids.bom)).toBe('approved')
    expect(await auditCount('review_approval_invalidate')).toBe(2)
  })

  it('重新匹配（进入复核队列）也会作废挂着的审批，审计里是系统动作', async () => {
    await enterReviewQueue(payload, { bomFileId: ids.bom, customerId: ids.customer })
    expect(await statusOf(ids.bom)).toBe('not_required')
    expect(await auditCount('review_approval_invalidate')).toBe(3)
    const audits = await payload.find({ collection: 'audit-logs', where: { and: [{ action: { equals: 'review_approval_invalidate' } }, { targetId: { equals: ids.bom } }] }, sort: '-createdAt', limit: 1, depth: 0, overrideAccess: true })
    expect(audits.docs[0]?.actor ?? null).toBeNull()
  })

  it('队列的「待我审批」：申请人、参与过的人、没权限点的人看不到；能审批的人看得到，审批完就消失', async () => {
    // 用没有参与过行复核的 requester 申请：这样就能独立验证「申请人不能自己审批」和「队列排除申请人自己」，不被「参与过复核」兜底
    await requestApproval(payload, { bomFileId: ids.bom, user: accounts.requester })
    expect(await statusOfCall(() => decideApproval(payload, { bomFileId: ids.bom, user: accounts.requester, decision: 'approve' }))).toBe(422)
    const asApprover = await loadReviewQueue(accounts.approver, { status: 'approval' })
    expect(asApprover.items.map((item) => item.id)).toContain(ids.bom)
    expect(asApprover.items.find((item) => item.id === ids.bom)).toMatchObject({ approvalRequired: true, approvalStatus: 'pending' })
    expect((await loadReviewQueue(accounts.requester, { status: 'approval' })).items.map((item) => item.id)).not.toContain(ids.bom)
    expect((await loadReviewQueue(accounts.reviewer, { status: 'approval' })).items.map((item) => item.id)).not.toContain(ids.bom)
    expect((await loadReviewQueue(accounts.secondReviewer, { status: 'approval' })).items.map((item) => item.id)).not.toContain(ids.bom)
    expect((await loadReviewQueue(accounts.plainUser, { status: 'approval' })).items.map((item) => item.id)).not.toContain(ids.bom)
    // auditor 数据范围是全库但没有 review.approve 权限点，用来独立验证队列的权限门禁
    expect((await loadReviewQueue(accounts.auditor, { status: 'approval' })).items.map((item) => item.id)).not.toContain(ids.bom)
    expect((await loadReviewKpi(accounts.approver)).pendingApproval).toBeGreaterThanOrEqual(1)
    expect((await loadReviewKpi(accounts.plainUser)).pendingApproval).toBe(0)
    expect((await loadReviewKpi(accounts.auditor)).pendingApproval).toBe(0)
    await decideApproval(payload, { bomFileId: ids.bom, user: accounts.approver, decision: 'approve' })
    expect((await loadReviewQueue(accounts.approver, { status: 'approval' })).items.map((item) => item.id)).not.toContain(ids.bom)
  })

  it('审计里记的「能审批的人」排除了申请人与参与过复核的人（副本上有系统管理员等存量账号，造不出没有人的情形）', async () => {
    // 让 approver 也参与复核（系统身份写一条确认记录），再改动一条结论让审批作废，然后重新申请
    await payload.create({
      collection: 'bom-row-reviews',
      data: { bomRow: rows.r1, matchingRun: ids.run, customer: ids.customer, action: 'ignore_row', reviewedBy: accounts.approver.id, reviewedAt: new Date().toISOString() },
      overrideAccess: true,
    })
    await decideRow(payload, { rowId: rows.r2, user: accounts.reviewer, decision: { action: 'reopen' } })
    await decideRow(payload, { rowId: rows.r2, user: accounts.reviewer, decision: { action: 'ignore_row' } })
    expect(await statusOfCall(() => requestApproval(payload, { bomFileId: ids.bom, user: accounts.reviewer }))).toBe('ok')
    const audits = await payload.find({ collection: 'audit-logs', where: { and: [{ action: { equals: 'review_approval_request' } }, { targetId: { equals: ids.bom } }] }, sort: '-createdAt', limit: 1, depth: 0, overrideAccess: true })
    const approvers = ((audits.docs[0]?.afterData as Record<string, unknown>)?.approvers ?? []) as string[]
    expect(approvers.length).toBeGreaterThanOrEqual(1)
    expect(approvers).not.toContain(String(accounts.reviewer.id))
    expect(approvers).not.toContain(String(accounts.secondReviewer.id))
    expect(approvers).not.toContain(String(accounts.approver.id))
  })
})

// 对一个已经是目标状态的行再做同一个结论：批量里一条都不改
const decideRowsNoop = async (payload: Payload, bomFileId: string, user: Account, rowId: string) => {
  const { decideRows } = await import('@/modules/review')
  await decideRows(payload, { bomFileId, user, action: 'ignore_row', rowIds: [rowId] })
}
