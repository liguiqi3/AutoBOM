// @vitest-environment node
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '@/payload.config'
import type { User } from '@/payload-types'
import type { Permission } from '@/lib/access/permissions'
import { getDbPool } from '@/lib/db/pool'
import {
  assignReview,
  claimReview,
  enterReviewQueue,
  listReviewAssignees,
  loadReviewQueue,
  releaseReview,
  syncReviewProgress,
  triageReview,
} from '@/modules/review'

// 复核队列（平台蓝图第 9 节、阶段 3-1）：领取、释放、分派、分诊的权限点、数据范围与状态判断，
// 匹配完成后进入队列时按客户的复核时限补截止时间、按待处理行数记完成，以及 bom-files 上拦住绕过服务改队列字段的守卫。
// 断言只针对本用例自己造的客户与 BOM：库里可能已经有别的数据（在开发库的副本上跑时），
// 队列的整体数字只在数据范围受限、名下只有本用例数据的账号上做精确断言。
// 用例自建的记录全部按 ID 清理，不碰库里已有的数据

type Account = User & { collection: 'users' }
type RowStatus = 'matched' | 'needs_review' | 'confirmed' | 'ignored'

const PASSWORD = 'TestPassword123!'
const marker = `int-rq-${Date.now().toString(36)}`
const GUARD_REASON = '复核的优先级、截止时间、负责人与项目请在工作台的复核队列里修改（领取、分派、分诊），这里不能直接改。'
const NOBODY = '00000000-0000-0000-0000-000000000000'

describe('复核队列', () => {
  let payload: Payload
  let counter = 0

  const track = { users: [] as string[], roles: [] as string[], customers: [] as string[], storedFiles: [] as string[], bomFiles: [] as string[] }
  const ids = { customerA: '', customerB: '', bomA1: '', bomA2: '', bomB1: '', bomFailed: '' }
  const accounts = {} as Record<string, Account>

  const account = async (permissions: Permission[], dataScope: 'all' | 'customers', accessibleCustomers: string[] = [], status: 'active' | 'disabled' = 'active') => {
    counter += 1
    const role = await payload.create({
      collection: 'roles',
      data: { name: `队列核对 ${counter}`, code: `rq-${marker}-${counter}`, permissions, dataScope, isSystem: false, status: 'active' },
      overrideAccess: true,
    })
    track.roles.push(String(role.id))
    const user = await payload.create({
      collection: 'users',
      data: {
        email: `rq-${marker}-${counter}@autobom.test`,
        username: `rq-user-${counter}`,
        password: PASSWORD,
        role: role.id,
        status,
        _verified: true,
        accessibleCustomers,
      },
      overrideAccess: true,
    })
    track.users.push(String(user.id))
    return { ...(await payload.findByID({ collection: 'users', id: user.id, depth: 0, overrideAccess: true })), collection: 'users' as const } as Account
  }

  // 造一份 BOM：行状态按给定的顺序写；parseStatus 默认是已完成（匹配结束、进入队列的样子）
  const seedBom = async (label: string, customerId: string, rowStatuses: RowStatus[], options: { parseStatus?: 'completed' | 'failed'; projectName?: string } = {}) => {
    const stored = await payload.create({
      collection: 'stored-files',
      data: {
        filename: `${marker}-${label}.xlsx`,
        originalFilename: `${marker}-${label}.xlsx`,
        size: 128,
        sha256: `${marker}-${label}`,
        storageKey: `int/${marker}-${label}.xlsx`,
        bucket: 'autobom',
        sourceType: 'bom',
      },
      overrideAccess: true,
    })
    track.storedFiles.push(String(stored.id))
    const bomFile = await payload.create({
      collection: 'bom-files',
      data: {
        file: stored.id,
        customer: customerId,
        versionLabel: `e2e-bom-${marker}-${label}`,
        hash: `${marker}-${label}`,
        parseStatus: options.parseStatus || 'completed',
        projectName: options.projectName,
      },
      overrideAccess: true,
    })
    track.bomFiles.push(String(bomFile.id))
    for (const [index, status] of rowStatuses.entries()) {
      await payload.create({
        collection: 'bom-rows',
        data: { bomFile: bomFile.id, customer: customerId, rowNo: index + 1, rawData: { label, marker }, description: `INT 占位行 ${marker}`, currentStatus: status },
        overrideAccess: true,
      })
    }
    return String(bomFile.id)
  }

  const reviewOf = async (bomFileId: string) => {
    const doc = await payload.findByID({ collection: 'bom-files', id: bomFileId, depth: 0, overrideAccess: true })
    return {
      priority: doc.reviewPriority,
      dueAt: doc.reviewDueAt || null,
      projectName: doc.projectName || '',
      assigneeId: typeof doc.reviewAssignee === 'string' ? doc.reviewAssignee : '',
      completedAt: doc.reviewCompletedAt || null,
    }
  }

  const auditCount = (bomFileId: string, action: string, actorId?: string) =>
    payload.count({
      collection: 'audit-logs',
      where: { and: [{ targetId: { equals: bomFileId } }, { action: { equals: action } }, ...(actorId ? [{ actor: { equals: actorId } }] : [])] },
      overrideAccess: true,
    }).then((result) => result.totalDocs)

  const setRowStatuses = async (bomFileId: string, status: RowStatus) => {
    await payload.update({ collection: 'bom-rows', data: { currentStatus: status }, where: { bomFile: { equals: bomFileId } }, overrideAccess: true })
  }

  // 数据范围受限、名下只有本用例数据的账号看队列
  const scopedQueue = (params: Record<string, string> = {}) => loadReviewQueue(accounts.scoped, params)
  const scopedIds = async (params: Record<string, string> = {}) => (await scopedQueue(params)).items.map((item) => item.id).sort()

  beforeAll(async () => {
    payload = await getPayload({ config })
    for (const key of ['customerA', 'customerB'] as const) {
      // 客户 A 配了 48 小时的复核时限，客户 B 没配
      const customer = await payload.create({
        collection: 'customers',
        data: { name: `${marker}-${key}`, code: `${marker}-${key}`, status: 'active', ...(key === 'customerA' ? { reviewSlaHours: 48 } : {}) },
        overrideAccess: true,
      })
      track.customers.push(String(customer.id))
      ids[key] = String(customer.id)
    }

    // lead：能领取、分派、分诊，看全部；worker：只能领取；viewer：只能看；
    // scoped：只能领取，只看得到客户 A；reviewerB：能复核、能领取，只看得到客户 B；
    // assignerScoped / triageScoped：有分派 / 分诊权限，但只看得到客户 A；
    // outsider：没有人工确认权限；disabled：有权限但账号已禁用
    accounts.lead = await account(['bom.read', 'bom.review', 'review.claim', 'review.assign', 'review.triage'], 'all')
    accounts.worker = await account(['bom.read', 'bom.review', 'review.claim'], 'all')
    accounts.viewer = await account(['bom.read'], 'all')
    accounts.scoped = await account(['bom.read', 'bom.review', 'review.claim'], 'customers', [ids.customerA])
    accounts.reviewerB = await account(['bom.read', 'bom.review', 'review.claim'], 'customers', [ids.customerB])
    accounts.assignerScoped = await account(['bom.read', 'bom.review', 'review.assign'], 'customers', [ids.customerA])
    accounts.triageScoped = await account(['bom.read', 'review.triage'], 'customers', [ids.customerA])
    accounts.outsider = await account(['bom.read'], 'all')
    accounts.disabled = await account(['bom.read', 'bom.review', 'review.claim'], 'all', [], 'disabled')

    ids.bomA1 = await seedBom('a1', ids.customerA, ['matched', 'needs_review', 'confirmed'], { projectName: '机型 X1' })
    ids.bomA2 = await seedBom('a2', ids.customerA, ['confirmed', 'ignored'])
    ids.bomB1 = await seedBom('b1', ids.customerB, ['matched', 'matched'])
    ids.bomFailed = await seedBom('failed', ids.customerA, ['matched'], { parseStatus: 'failed' })
  }, 120_000)

  afterAll(async () => {
    // 只清理本用例创建的数据，按记下来的 ID 删：先删审计（操作人与目标外键），再删行、BOM、文件、账号、角色、客户
    const pool = getDbPool()
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [
      track.users,
      [...track.bomFiles, ...track.storedFiles, ...track.customers, ...track.roles],
    ])
    await pool.query('DELETE FROM bom_rows WHERE bom_file_id = ANY($1::uuid[])', [track.bomFiles])
    await pool.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [track.bomFiles])
    await pool.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [track.storedFiles])
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [track.users])
    await pool.query('DELETE FROM roles WHERE id = ANY($1::uuid[])', [track.roles])
    await pool.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [track.customers])
  })

  it('进入队列：没配截止时间的按客户复核时限算，没有待处理行的直接算完成', async () => {
    const started = Date.now()
    await enterReviewQueue(payload, { bomFileId: ids.bomA1, customerId: ids.customerA })
    await enterReviewQueue(payload, { bomFileId: ids.bomA2, customerId: ids.customerA })
    await enterReviewQueue(payload, { bomFileId: ids.bomB1, customerId: ids.customerB })

    const a1 = await reviewOf(ids.bomA1)
    const hours = (new Date(String(a1.dueAt)).getTime() - started) / 3600_000
    expect(hours).toBeGreaterThan(47.9)
    expect(hours).toBeLessThan(48.1)
    expect(a1.completedAt).toBeNull()

    // 客户 B 没有复核时限：没有截止时间
    const b1 = await reviewOf(ids.bomB1)
    expect(b1.dueAt).toBeNull()
    expect(b1.completedAt).toBeNull()

    // 两行都已有结论：记下完成时间
    expect((await reviewOf(ids.bomA2)).completedAt).not.toBeNull()

    // 已经定过的截止时间不动（上一次匹配算的、分诊改的）
    await enterReviewQueue(payload, { bomFileId: ids.bomA1, customerId: ids.customerA })
    expect((await reviewOf(ids.bomA1)).dueAt).toBe(a1.dueAt)

    // BOM 已经不存在（例如导入回滚之后任务才结束）：什么都不做，不报错
    await expect(enterReviewQueue(payload, { bomFileId: NOBODY, customerId: ids.customerA })).resolves.toBeUndefined()
  })

  it('队列只列匹配已完成的 BOM；已完成的在「已完成」里，匹配失败的 BOM 不在队列里', async () => {
    expect(await scopedIds()).toEqual([ids.bomA1])
    const open = await scopedQueue()
    expect(open.items[0]).toMatchObject({ projectName: '机型 X1', priority: 'normal', openRows: 2, totalRows: 3, needsReviewRows: 1, overdue: false, assigneeId: '' })

    expect(await scopedIds({ status: 'completed' })).toEqual([ids.bomA2])
    expect(await scopedIds({ status: 'all' })).toEqual([ids.bomA1, ids.bomA2].sort())
    // 地址栏里不是 UUID 的筛选值当作没有这个筛选，不会让查询报错
    expect(await scopedIds({ customer: 'not-a-uuid', assignee: 'also-not-a-uuid' })).toEqual([ids.bomA1])
  })

  it('数据范围：只看得到自己客户范围内的 BOM，整体数字与工作量也只算这些', async () => {
    const scoped = await scopedQueue({ status: 'all' })
    expect(scoped.kpi).toMatchObject({ open: 1, overdue: 0, unclaimed: 1, mine: 0, dueSoon: 0, openRows: 2, completedThisWeek: 1 })
    expect(scoped.workload).toEqual([expect.objectContaining({ assigneeId: '', open: 1, overdue: 0, important: 0, openRows: 2, completedThisWeek: 1 })])
    const leadTotal = (await loadReviewQueue(accounts.lead, {})).total

    // 看全部数据的人：两个客户的待处理 BOM 都看得到（库里原有的也在队列里，所以按客户筛开来看）
    expect((await loadReviewQueue(accounts.lead, { customer: ids.customerA })).items.map((item) => item.id)).toEqual([ids.bomA1])
    expect((await loadReviewQueue(accounts.lead, { customer: ids.customerB })).items.map((item) => item.id)).toEqual([ids.bomB1])
    expect(leadTotal).toBeGreaterThanOrEqual(2)
  })

  it('领取：领给自己并记审计；重复领取什么都不做；别人领走的、已完成的、没权限的、范围外的都拒绝', async () => {
    const claimed = await claimReview(payload, { id: ids.bomA1, user: accounts.worker })
    expect(claimed.changed).toBe(true)
    // 显示名：用户名优先
    expect(claimed.state).toMatchObject({ assigneeId: String(accounts.worker.id), assigneeName: 'rq-user-2', priority: 'normal', projectName: '机型 X1' })
    expect(await auditCount(ids.bomA1, 'review_claim', String(accounts.worker.id))).toBe(1)

    const again = await claimReview(payload, { id: ids.bomA1, user: accounts.worker })
    expect(again.changed).toBe(false)
    expect(await auditCount(ids.bomA1, 'review_claim')).toBe(1)

    await expect(claimReview(payload, { id: ids.bomA1, user: accounts.lead })).rejects.toMatchObject({ status: 409 })
    await expect(claimReview(payload, { id: ids.bomA2, user: accounts.worker })).rejects.toMatchObject({ status: 422 })
    await expect(claimReview(payload, { id: ids.bomB1, user: accounts.viewer })).rejects.toMatchObject({ status: 403 })
    await expect(claimReview(payload, { id: ids.bomB1, user: accounts.scoped })).rejects.toMatchObject({ status: 403 })
    await expect(claimReview(payload, { id: ids.bomA1, user: null })).rejects.toMatchObject({ status: 401 })
    await expect(claimReview(payload, { id: NOBODY, user: accounts.worker })).rejects.toMatchObject({ status: 404 })
    expect((await reviewOf(ids.bomB1)).assigneeId).toBe('')

    // 「我的」与「未领取」筛选；整体数字里的「我的」
    const worker = await loadReviewQueue(accounts.worker, { customer: ids.customerA, assignee: 'mine' })
    expect(worker.items.map((item) => item.id)).toEqual([ids.bomA1])
    expect(worker.items[0]).toMatchObject({ assigneeName: 'rq-user-2' })
    expect((await loadReviewQueue(accounts.worker, { customer: ids.customerA, assignee: 'unclaimed' })).items).toEqual([])
    expect(worker.kpi.mine).toBeGreaterThanOrEqual(1)
  })

  it('释放：负责人自己能释放；没有分派权限的人不能释放别人的；有分派权限的可以替人释放', async () => {
    // lead 有 review.assign：能替 worker 释放，审计里记下原负责人
    const released = await releaseReview(payload, { id: ids.bomA1, user: accounts.lead })
    expect(released.changed).toBe(true)
    expect(released.state.assigneeId).toBe('')
    const audits = await payload.find({ collection: 'audit-logs', where: { targetId: { equals: ids.bomA1 }, action: { equals: 'review_release' } }, limit: 1, overrideAccess: true })
    expect(audits.docs[0].afterData).toMatchObject({ previousAssignee: String(accounts.worker.id) })

    // 没有负责人时什么都不做
    expect((await releaseReview(payload, { id: ids.bomA1, user: accounts.worker })).changed).toBe(false)

    await claimReview(payload, { id: ids.bomA1, user: accounts.lead })
    await expect(releaseReview(payload, { id: ids.bomA1, user: accounts.worker })).rejects.toMatchObject({ status: 403 })
    await expect(releaseReview(payload, { id: ids.bomA1, user: accounts.viewer })).rejects.toMatchObject({ status: 403 })
    expect((await reviewOf(ids.bomA1)).assigneeId).toBe(String(accounts.lead.id))
    expect((await releaseReview(payload, { id: ids.bomA1, user: accounts.lead })).state.assigneeId).toBe('')
  })

  it('分派：只给启用的、能做人工确认的、能访问这个客户的账号；负责人变了才记审计，审计里带上原负责人', async () => {
    const workerId = String(accounts.worker.id)
    await expect(assignReview(payload, { id: ids.bomB1, user: accounts.worker, assigneeId: String(accounts.lead.id) })).rejects.toMatchObject({ status: 403 })
    await expect(assignReview(payload, { id: ids.bomB1, user: accounts.assignerScoped, assigneeId: workerId })).rejects.toMatchObject({ status: 403 })
    await expect(assignReview(payload, { id: ids.bomB1, user: accounts.lead, assigneeId: String(accounts.outsider.id) })).rejects.toMatchObject({ status: 422 })
    await expect(assignReview(payload, { id: ids.bomB1, user: accounts.lead, assigneeId: String(accounts.disabled.id) })).rejects.toMatchObject({ status: 422 })
    // scoped 只看得到客户 A：不能接客户 B 的复核（领到了也打不开）
    await expect(assignReview(payload, { id: ids.bomB1, user: accounts.lead, assigneeId: String(accounts.scoped.id) })).rejects.toMatchObject({ status: 422 })
    await expect(assignReview(payload, { id: ids.bomB1, user: accounts.lead, assigneeId: NOBODY })).rejects.toMatchObject({ status: 404 })
    await expect(assignReview(payload, { id: ids.bomA2, user: accounts.lead, assigneeId: workerId })).rejects.toMatchObject({ status: 422 })

    const assigned = await assignReview(payload, { id: ids.bomB1, user: accounts.lead, assigneeId: workerId })
    expect(assigned.changed).toBe(true)
    expect(assigned.state).toMatchObject({ assigneeId: workerId, assignedAt: expect.any(String) })
    expect(await auditCount(ids.bomB1, 'review_assign', String(accounts.lead.id))).toBe(1)

    // 分派给同一个人：什么都不做
    expect((await assignReview(payload, { id: ids.bomB1, user: accounts.lead, assigneeId: workerId })).changed).toBe(false)
    expect(await auditCount(ids.bomB1, 'review_assign')).toBe(1)

    // 转派：审计里记下原负责人
    await assignReview(payload, { id: ids.bomB1, user: accounts.lead, assigneeId: String(accounts.reviewerB.id) })
    const audits = await payload.find({ collection: 'audit-logs', where: { targetId: { equals: ids.bomB1 }, action: { equals: 'review_assign' } }, sort: '-createdAt', limit: 1, overrideAccess: true })
    expect(audits.docs[0].afterData).toMatchObject({ assignee: String(accounts.reviewerB.id), previousAssignee: workerId })
  })

  it('候选人名单：只列启用的、有人工确认权限的、能访问这个客户的账号；没有分派权限的拿不到', async () => {
    const forA = await listReviewAssignees(payload, { user: accounts.lead, customerId: ids.customerA })
    const idsForA = forA.map((assignee) => assignee.id)
    expect(idsForA).toEqual(expect.arrayContaining([String(accounts.lead.id), String(accounts.worker.id), String(accounts.scoped.id)]))
    for (const excluded of ['reviewerB', 'outsider', 'disabled', 'viewer'] as const) expect(idsForA).not.toContain(String(accounts[excluded].id))
    // 名单只有 ID 与显示名（用户名优先），按名字排序
    expect(forA.find((assignee) => assignee.id === String(accounts.worker.id))).toMatchObject({ name: 'rq-user-2' })

    const forB = await listReviewAssignees(payload, { user: accounts.lead, customerId: ids.customerB })
    expect(forB.map((assignee) => assignee.id)).toEqual(expect.arrayContaining([String(accounts.worker.id), String(accounts.reviewerB.id)]))
    expect(forB.map((assignee) => assignee.id)).not.toContain(String(accounts.scoped.id))

    await expect(listReviewAssignees(payload, { user: accounts.worker, customerId: ids.customerA })).rejects.toMatchObject({ status: 403 })
    // 客户不在自己的数据范围内：报错，而不是一份空名单
    await expect(listReviewAssignees(payload, { user: accounts.assignerScoped, customerId: ids.customerB })).rejects.toMatchObject({ status: 403 })
  })

  it('分诊：改优先级、截止时间与项目并记审计；值不合法的、没有权限的、范围外的都拒绝；超期按截止时间算', async () => {
    const past = new Date(Date.now() - 3600_000).toISOString()
    const triaged = await triageReview(payload, { id: ids.bomA1, user: accounts.lead, input: { priority: 'urgent', dueAt: past, projectName: '  机型 X1 改  ' } })
    expect(triaged.changed).toBe(true)
    expect(triaged.state).toMatchObject({ priority: 'urgent', dueAt: past, projectName: '机型 X1 改' })
    expect(await auditCount(ids.bomA1, 'review_triage', String(accounts.lead.id))).toBe(1)

    // 没有变化的分诊什么都不做
    expect((await triageReview(payload, { id: ids.bomA1, user: accounts.lead, input: { priority: 'urgent' } })).changed).toBe(false)
    expect(await auditCount(ids.bomA1, 'review_triage')).toBe(1)

    // 超期：待处理、截止时间已过
    const scoped = await scopedQueue()
    expect(scoped.items.map((item) => item.id)).toEqual([ids.bomA1])
    expect(scoped.items[0]).toMatchObject({ overdue: true, priority: 'urgent' })
    expect(scoped.kpi).toMatchObject({ open: 1, overdue: 1, dueSoon: 0 })
    expect(scoped.workload).toEqual([expect.objectContaining({ open: 1, overdue: 1, important: 1, openRows: 2 })])
    expect(await scopedIds({ due: 'overdue' })).toEqual([ids.bomA1])
    expect(await scopedIds({ due: 'none' })).toEqual([])
    expect(await scopedIds({ priority: 'urgent' })).toEqual([ids.bomA1])
    expect(await scopedIds({ priority: 'high' })).toEqual([])
    expect(await scopedIds({ q: 'X1' })).toEqual([ids.bomA1])
    expect(await scopedIds({ project: '没有这个项目' })).toEqual([])

    await expect(triageReview(payload, { id: ids.bomA1, user: accounts.lead, input: { priority: 'critical' as never } })).rejects.toMatchObject({ status: 422 })
    // 不带时区的截止时间会被按服务器时区解释：拒绝
    await expect(triageReview(payload, { id: ids.bomA1, user: accounts.lead, input: { dueAt: '2026-11-30T17:30' } })).rejects.toMatchObject({ status: 422 })
    await expect(triageReview(payload, { id: ids.bomA1, user: accounts.lead, input: { projectName: 'x'.repeat(101) } })).rejects.toMatchObject({ status: 422 })
    await expect(triageReview(payload, { id: ids.bomA1, user: accounts.lead, input: {} })).rejects.toMatchObject({ status: 422 })
    await expect(triageReview(payload, { id: ids.bomA1, user: accounts.worker, input: { priority: 'high' } })).rejects.toMatchObject({ status: 403 })
    await expect(triageReview(payload, { id: ids.bomB1, user: accounts.triageScoped, input: { priority: 'high' } })).rejects.toMatchObject({ status: 403 })

    // 清掉截止时间与项目
    const cleared = await triageReview(payload, { id: ids.bomA1, user: accounts.lead, input: { dueAt: null, projectName: null } })
    expect(cleared.state).toMatchObject({ dueAt: null, projectName: '' })
    expect(await scopedIds({ due: 'none' })).toEqual([ids.bomA1])
    expect((await scopedQueue()).items[0].overdue).toBe(false)
  })

  it('进度同步：待处理行清零时记下完成时间并保留；又出现待处理行时清掉、回到队列；完成后不能再领取或释放', async () => {
    expect((await syncReviewProgress(ids.bomA1)).openRows).toBe(2)
    expect((await reviewOf(ids.bomA1)).completedAt).toBeNull()

    // 带着负责人的 BOM 复核完成：负责人留着（是谁做完的要能查到）
    await claimReview(payload, { id: ids.bomA1, user: accounts.scoped })

    await setRowStatuses(ids.bomA1, 'confirmed')
    const done = await syncReviewProgress(ids.bomA1)
    expect(done.openRows).toBe(0)
    const first = (await reviewOf(ids.bomA1)).completedAt
    expect(first).not.toBeNull()
    await new Promise((resolve) => setTimeout(resolve, 15))
    expect((await syncReviewProgress(ids.bomA1)).completedAt).toBe(first)
    expect(await scopedIds({ status: 'completed' })).toEqual([ids.bomA1, ids.bomA2].sort())

    await expect(claimReview(payload, { id: ids.bomA1, user: accounts.worker })).rejects.toMatchObject({ status: 422 })
    await expect(assignReview(payload, { id: ids.bomA1, user: accounts.lead, assigneeId: String(accounts.worker.id) })).rejects.toMatchObject({ status: 422 })
    await expect(releaseReview(payload, { id: ids.bomA1, user: accounts.lead })).rejects.toMatchObject({ status: 422 })

    // 又出现待处理行：清掉完成时间，回到队列
    await setRowStatuses(ids.bomA1, 'needs_review')
    expect((await syncReviewProgress(ids.bomA1)).completedAt).toBeNull()
    expect(await scopedIds()).toEqual([ids.bomA1])
    expect((await reviewOf(ids.bomA1)).assigneeId).toBe(String(accounts.scoped.id))

    // 本用例的 BOM 不留在队列里占着
    await setRowStatuses(ids.bomA1, 'ignored')
    await syncReviewProgress(ids.bomA1)
  })

  it('队列字段只能经服务修改：后台表单或接口直接改会被拦下；没改的值照常保存', async () => {
    await expect(payload.update({ collection: 'bom-files', id: ids.bomB1, data: { reviewAssignee: String(accounts.lead.id) }, overrideAccess: true })).rejects.toMatchObject({
      status: 400,
      message: GUARD_REASON,
    })
    await expect(payload.update({ collection: 'bom-files', id: ids.bomB1, data: { reviewPriority: 'high' }, overrideAccess: true })).rejects.toMatchObject({ status: 400 })
    await expect(payload.update({ collection: 'bom-files', id: ids.bomB1, data: { reviewCompletedAt: new Date().toISOString() }, overrideAccess: true })).rejects.toMatchObject({
      status: 400,
    })
    await expect(payload.update({ collection: 'bom-files', id: ids.bomB1, data: { projectName: '改项目' }, overrideAccess: true })).rejects.toMatchObject({ status: 400 })
    // 队列字段没有被改动：负责人还是分派时那个人
    expect((await reviewOf(ids.bomB1)).assigneeId).toBe(String(accounts.reviewerB.id))

    // 表单把没改过的字段一起提交（包括空的负责人字段）：不报错，其它字段照常保存
    const bomFile = await payload.findByID({ collection: 'bom-files', id: ids.bomB1, depth: 0, overrideAccess: true })
    const saved = await payload.update({
      collection: 'bom-files',
      id: ids.bomB1,
      data: { notes: '队列字段没改', reviewPriority: bomFile.reviewPriority, reviewDueAt: bomFile.reviewDueAt, reviewCompletedAt: null, projectName: null },
      overrideAccess: true,
    })
    expect(saved.notes).toBe('队列字段没改')
    expect(saved.reviewPriority).toBe('normal')
  })
})
