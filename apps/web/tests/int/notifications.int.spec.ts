// @vitest-environment node
import { getPayload, type Payload, type Where } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import config from '@/payload.config'
import type { User } from '@/payload-types'
import type { Permission } from '@/lib/access/permissions'
import { sendTransactionalEmail } from '@/lib/notifications/email'
import { getDbPool } from '@/lib/db/pool'
import {
  countUnreadNotifications,
  listNotifications,
  markNotificationsRead,
  notifyRecipients,
  pruneReadNotifications,
} from '@/modules/notify'
import { assignReview, claimReview, releaseReview, runReviewReminders, triageReview } from '@/modules/review'

import { acquireGlobalScanLock, releaseGlobalScanLock } from '../helpers/globalScanLock'
import { roleId } from '../helpers/roles'

// 站内通知（平台蓝图 9.6、阶段 3-2）与复核提醒：
//   通知是本人的（别人读不到、改不了）；分派与替人释放会通知对方；邮件发不出去不影响队列上的动作；
//   定时检查在截止前提醒一次、超期后每天提醒一次，没负责人时发给管队列的人，改了截止时间从头来。
// 断言只针对本用例自己造的账号与 BOM：库里可能已经有别的数据（在开发库的副本上跑时），
// 别的物料工程师也会收到兜底提醒，所以只断言「我建的谁收到了、谁没收到」。用例自建的记录全部按 ID 清理

// 邮件开关与发信走 mock：默认当作没配置 SMTP；要验证发信的用例把 TEST_EMAIL_CONFIGURED 设成 1
vi.mock('@/lib/notifications/email', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/notifications/email')>()
  return {
    ...actual,
    isEmailConfigured: () => process.env.TEST_EMAIL_CONFIGURED === '1',
    sendTransactionalEmail: vi.fn(async () => ({ accepted: ['someone@example.com'] })),
  }
})

type Account = User & { collection: 'users' }
type RowStatus = 'matched' | 'needs_review' | 'confirmed' | 'ignored'

const PASSWORD = 'TestPassword123!'
const HOUR = 3600_000
// 这份用例开跑的时刻：定时检查是全库扫描，会给并行跑的别的用例造的 BOM（以及库里原有的账号）也生成提醒通知，收尾时按这个时刻把它们找出来、按 ID 删掉
const startedAt = new Date()
const forbidden = { status: 403 }

describe('站内通知与复核提醒', () => {
  let payload: Payload
  let counter = 0
  const marker = `int-nf-${Date.now().toString(36)}`
  const now = new Date('2026-12-01T00:00:00.000Z')

  const track = { users: [] as string[], roles: [] as string[], customers: [] as string[], storedFiles: [] as string[], bomFiles: [] as string[] }
  const ids = { customer: '', soon: '', overdue: '', far: '', done: '', none: '', closed: '', disabledAssignee: '' }
  const accounts = {} as Record<string, Account>

  const account = async (permissions: Permission[] | 'builtin:engineer' | 'builtin:admin' | 'builtin:user', status: 'active' | 'disabled' = 'active') => {
    counter += 1
    let role: string
    if (typeof permissions === 'string') {
      role = await roleId(payload, permissions.replace('builtin:', ''))
    } else {
      role = String(
        (
          await payload.create({
            collection: 'roles',
            data: { name: `通知核对 ${counter}`, code: `nf-${marker}-${counter}`, permissions, dataScope: 'all', isSystem: false, status: 'active' },
            overrideAccess: true,
          })
        ).id,
      )
      track.roles.push(role)
    }
    const user = await payload.create({
      collection: 'users',
      data: { email: `nf-${marker}-${counter}@autobom.test`, username: `nf-user-${counter}`, password: PASSWORD, role, status, _verified: true },
      overrideAccess: true,
    })
    track.users.push(String(user.id))
    return { ...(await payload.findByID({ collection: 'users', id: user.id, depth: 0, overrideAccess: true })), collection: 'users' as const } as Account
  }

  // 造一份匹配已完成的 BOM：截止时间相对 now 的偏移（毫秒）、负责人、是否已完成、待处理行数
  const seedBom = async (
    label: string,
    options: { dueIn?: number | null; assignee?: string; completed?: boolean; openRows?: number; totalRows?: number } = {},
  ) => {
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
    const dueAt = options.dueIn === null || options.dueIn === undefined ? null : new Date(now.getTime() + options.dueIn).toISOString()
    const bomFile = await payload.create({
      collection: 'bom-files',
      data: {
        file: stored.id,
        customer: ids.customer,
        versionLabel: `e2e-bom-${marker}-${label}`,
        hash: `${marker}-${label}`,
        parseStatus: 'completed',
        reviewDueAt: dueAt,
        reviewAssignee: options.assignee,
        reviewCompletedAt: options.completed ? new Date(now.getTime() - HOUR).toISOString() : null,
      },
      overrideAccess: true,
    })
    track.bomFiles.push(String(bomFile.id))
    const statuses: RowStatus[] = [...Array<RowStatus>(options.openRows ?? 2).fill('matched'), ...Array<RowStatus>((options.totalRows ?? 2) - (options.openRows ?? 2)).fill('confirmed')]
    for (const [index, status] of statuses.entries()) {
      await payload.create({
        collection: 'bom-rows',
        data: { bomFile: bomFile.id, customer: ids.customer, rowNo: index + 1, rawData: { label, marker }, description: `INT 占位行 ${marker}`, currentStatus: status },
        overrideAccess: true,
      })
    }
    return String(bomFile.id)
  }

  // 本用例的 BOM 名下的全部通知（发给任何人的都算）
  const noticesOf = async (bomFileId: string, kind?: string) => {
    const where: Where = kind
      ? { and: [{ targetId: { equals: bomFileId } }, { kind: { equals: kind } }] }
      : { targetId: { equals: bomFileId } }
    return payload.find({ collection: 'notifications', where, sort: 'createdAt', limit: 500, depth: 0, overrideAccess: true })
  }
  const remindersOf = async (bomFileId: string) =>
    (await getDbPool().query<{ review_due_soon_notified_at: Date | null; review_overdue_notified_at: Date | null }>(
      'SELECT review_due_soon_notified_at, review_overdue_notified_at FROM bom_files WHERE id = $1',
      [bomFileId],
    )).rows[0]

  beforeAll(async () => {
    // 这份文件跑全库扫描（复核提醒）：和别的也跑全库扫描的文件互斥，见 helpers/globalScanLock
    await acquireGlobalScanLock()
    payload = await getPayload({ config })
    const customer = await payload.create({ collection: 'customers', data: { name: `${marker}-A`, code: `${marker}-A`, status: 'active' }, overrideAccess: true })
    track.customers.push(String(customer.id))
    ids.customer = String(customer.id)

    accounts.lead = await account(['bom.read', 'bom.review', 'review.claim', 'review.assign', 'review.triage'])
    accounts.worker = await account(['bom.read', 'bom.review', 'review.claim'])
    accounts.other = await account(['bom.read', 'bom.review', 'review.claim'])
    accounts.disabled = await account(['bom.read', 'bom.review', 'review.claim'], 'disabled')
    // 兜底通知的对象是内置角色的账号：物料工程师收，系统管理员与普通用户不收
    accounts.engineer = await account('builtin:engineer')
    accounts.admin = await account('builtin:admin')
    accounts.plain = await account('builtin:user')

    ids.soon = await seedBom('soon', { dueIn: 2 * HOUR, assignee: String(accounts.worker.id) })
    ids.overdue = await seedBom('overdue', { dueIn: -HOUR })
    ids.far = await seedBom('far', { dueIn: 3 * 24 * HOUR })
    ids.done = await seedBom('done', { dueIn: -HOUR, completed: true })
    ids.none = await seedBom('none', { dueIn: null })
    ids.closed = await seedBom('closed', { dueIn: -HOUR, openRows: 0, totalRows: 3 })
    ids.disabledAssignee = await seedBom('disabled-assignee', { dueIn: HOUR, assignee: String(accounts.disabled.id) })
  }, 120_000)

  afterAll(async () => {
    // 只清理本用例创建的数据，按记下来的 ID 删。通知按「本用例的 BOM 名下」删（兜底提醒会发给库里原有的账号），
    // 其余按 ID：审计 → 行 → BOM → 文件 → 账号 → 角色 → 客户
    const pool = getDbPool()
    await pool.query('DELETE FROM notifications WHERE target_id = ANY($1::text[])', [track.bomFiles])
    // 本用例的定时检查为别的 BOM 生成的提醒（收件人可能是库里原有的账号）：先查出 ID 再删
    const stray = await pool.query<{ id: string }>(
      `SELECT id FROM notifications WHERE created_at >= $1 AND kind IN ('review_due_soon', 'review_overdue')`,
      [startedAt.toISOString()],
    )
    const strayIds = stray.rows.map((row) => row.id)
    if (strayIds.length > 0) await pool.query('DELETE FROM notifications WHERE id = ANY($1::uuid[])', [strayIds])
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
    delete process.env.TEST_EMAIL_CONFIGURED
    await releaseGlobalScanLock()
  })

  it('分派给别人：对方收到站内通知；自己分给自己、自己领取：没有通知；没配 SMTP 时不发邮件', async () => {
    vi.mocked(sendTransactionalEmail).mockClear()
    const { changed } = await assignReview(payload, { id: ids.soon, user: accounts.lead, assigneeId: String(accounts.worker.id) })
    // soon 本来就归 worker：负责人没变，什么都不做
    expect(changed).toBe(false)
    expect((await noticesOf(ids.soon)).totalDocs).toBe(0)

    await assignReview(payload, { id: ids.far, user: accounts.lead, assigneeId: String(accounts.other.id) })
    const notices = await noticesOf(ids.far, 'review_assigned')
    expect(notices.totalDocs).toBe(1)
    expect(notices.docs[0]).toMatchObject({ recipient: String(accounts.other.id), emailedAt: null })
    expect(notices.docs[0].data).toMatchObject({ bomFileId: ids.far, label: `e2e-bom-${marker}-far`, customer: `${marker}-A`, name: 'nf-user-1', openRows: 2 })

    // 自己分给自己、自己领取：不是「影响到别人」的动作
    await assignReview(payload, { id: ids.none, user: accounts.lead, assigneeId: String(accounts.lead.id) })
    await claimReview(payload, { id: ids.overdue, user: accounts.lead })
    expect((await noticesOf(ids.none)).totalDocs).toBe(0)
    expect((await noticesOf(ids.overdue)).totalDocs).toBe(0)
    expect(sendTransactionalEmail).not.toHaveBeenCalled()
  })

  it('替别人释放：原负责人收到通知；自己释放自己的：没有', async () => {
    // overdue 此刻归 lead（上一条用例领取的）：worker 领不到，先由 lead 释放
    await releaseReview(payload, { id: ids.overdue, user: accounts.lead })
    expect((await noticesOf(ids.overdue)).totalDocs).toBe(0)

    await claimReview(payload, { id: ids.overdue, user: accounts.worker })
    await releaseReview(payload, { id: ids.overdue, user: accounts.lead })
    const notices = await noticesOf(ids.overdue, 'review_released')
    expect(notices.totalDocs).toBe(1)
    expect(notices.docs[0]).toMatchObject({ recipient: String(accounts.worker.id) })
    expect((notices.docs[0].data as { name: string }).name).toBe('nf-user-1')
  })

  it('通知是本人的：只看得到自己的，别人读不到；标已读只改自己名下的；集合的写入对外关闭', async () => {
    // 有 review.claim 且数据范围是全部的账号，还会收到并行用例里导入完成时发的「待复核」通知（收件人按全库范围找）。
    // 这里只断言本用例的 BOM 名下的通知，不断言这个账号名下的总数
    const ownLinks = new Set(track.bomFiles.map((id) => `/bom/${id}`))
    const ownOnly = <T extends { link?: string }>(items: T[]): T[] => items.filter((item) => ownLinks.has(item.link || ''))
    const listOwn = async (query: Parameters<typeof listNotifications>[2]) =>
      ownOnly((await listNotifications(payload, { id: String(accounts.other.id) }, { ...query, limit: 50 }, 'zh')).items)

    const own = await listOwn({})
    expect(own.map((item) => item.kind)).toEqual(['review_assigned'])
    expect(own[0]).toMatchObject({ link: `/bom/${ids.far}`, readAt: null, tone: 'info', title: '复核任务分派给你' })
    expect((await listOwn({ unreadOnly: true })).map((item) => item.id)).toEqual([own[0].id])
    // 不相关的人一条也没有
    expect(await countUnreadNotifications(payload, { id: String(accounts.plain.id) })).toBe(0)
    const asUser = (await payload.find({ collection: 'notifications', user: accounts.other, overrideAccess: false, depth: 0 })).docs
    expect(asUser.every((doc) => String(doc.recipient) === String(accounts.other.id))).toBe(true)
    expect(asUser.length).toBeGreaterThan(0)
    // 本人看不到别人的：plain 的列表里没有发给 other 的那一条
    expect(
      (await payload.find({ collection: 'notifications', user: accounts.plain, overrideAccess: false, depth: 0, where: { id: { equals: own[0].id } } })).docs,
    ).toEqual([])

    // 给别人的通知 ID 去标已读：一条也改不了
    expect(await markNotificationsRead(payload, { id: String(accounts.plain.id) }, { ids: [own[0].id] })).toBe(0)
    expect((await noticesOf(ids.far, 'review_assigned')).docs[0].readAt).toBeNull()
    // 只看未读：此刻这一条还没读
    expect((await listOwn({ unreadOnly: true })).map((item) => item.id)).toEqual([own[0].id])
    expect(await markNotificationsRead(payload, { id: String(accounts.other.id) }, { ids: [own[0].id] })).toBe(1)
    expect(await markNotificationsRead(payload, { id: String(accounts.other.id) }, { ids: [own[0].id] })).toBe(0)
    expect((await noticesOf(ids.far, 'review_assigned')).docs[0].readAt).not.toBeNull()
    expect(await listOwn({ unreadOnly: true })).toEqual([])
    // 什么都不指定：什么都不做
    expect(await markNotificationsRead(payload, { id: String(accounts.other.id) }, {})).toBe(0)

    // 集合的 REST 写入对外关闭：经访问控制新建、修改、删除都不行；系统身份可以
    await expect(
      payload.create({ collection: 'notifications', user: accounts.other, overrideAccess: false, data: { recipient: accounts.other.id, kind: 'review_due_soon' } as never }),
    ).rejects.toMatchObject(forbidden)
    await expect(
      payload.update({ collection: 'notifications', id: own[0].id, user: accounts.other, overrideAccess: false, data: { readAt: null } as never }),
    ).rejects.toMatchObject(forbidden)
    await expect(payload.delete({ collection: 'notifications', id: own[0].id, user: accounts.other, overrideAccess: false })).rejects.toMatchObject(forbidden)
    // 类型不在全集里的写不进去
    await expect(notifyRecipients(payload, { recipients: [{ id: String(accounts.other.id) }], kind: 'review_approved' as never })).rejects.toThrow('未知的通知类型')
  })

  it('配置了 SMTP：分派发邮件并记下发出时间；同一个账号出现两次只通知一次', async () => {
    process.env.TEST_EMAIL_CONFIGURED = '1'
    vi.mocked(sendTransactionalEmail).mockClear()
    await assignReview(payload, { id: ids.none, user: accounts.lead, assigneeId: String(accounts.worker.id) })
    const result = await notifyRecipients(payload, {
      recipients: [accounts.worker, accounts.worker, accounts.plain].map((item) => ({ id: String(item.id), email: item.email || null })),
      kind: 'review_due_soon',
      data: { bomFileId: ids.none, label: 'x', customer: 'y', dueAt: new Date(now.getTime()).toISOString(), openRows: 3 },
      email: { subject: '主题', text: '正文', html: '<p>正文</p>' },
    })
    expect(result).toEqual({ notified: 2, emailed: 2, emailFailed: 0, emailSkipped: false })
    expect(sendTransactionalEmail).toHaveBeenCalledTimes(3)
    const first = (await noticesOf(ids.none, 'review_assigned')).docs[0]
    expect(first.emailedAt).not.toBeNull()
    expect(first.emailedAt).not.toBe(first.readAt)
    delete process.env.TEST_EMAIL_CONFIGURED
  })

  it('邮件发不出去：站内通知照常有，队列上的动作照常成功；没配 SMTP：静默跳过', async () => {
    process.env.TEST_EMAIL_CONFIGURED = '1'
    vi.mocked(sendTransactionalEmail).mockRejectedValueOnce(new Error('smtp down'))
    await expect(assignReview(payload, { id: ids.closed, user: accounts.lead, assigneeId: String(accounts.worker.id) })).resolves.toMatchObject({ changed: true })
    const sent = await noticesOf(ids.closed, 'review_assigned')
    expect(sent.totalDocs).toBe(1)
    expect(sent.docs[0].emailedAt).toBeNull()
    vi.mocked(sendTransactionalEmail).mockClear()
    // 调用方（队列上的动作、定时提醒）自己有一层隔离，上面分派成功说明不了是通知服务兜住的。直接调它：
    // 发信失败只计入 emailFailed、留空 emailedAt，自己不抛。不带关联记录，免得混进后面按 BOM 核对的数里
    vi.mocked(sendTransactionalEmail).mockRejectedValueOnce(new Error('smtp down'))
    const failed = await notifyRecipients(payload, {
      recipients: [{ id: String(accounts.worker.id), email: accounts.worker.email }],
      kind: 'review_overdue',
      data: { bomFileId: ids.closed, label: 'x', customer: 'y', dueAt: new Date(now.getTime()).toISOString(), openRows: 2, repeat: false },
      email: { subject: '主题', text: '正文', html: '<p>正文</p>' },
    })
    expect(failed).toEqual({ notified: 1, emailed: 0, emailFailed: 1, emailSkipped: false })
    const failedDoc = (await payload.find({ collection: 'notifications', where: { and: [{ recipient: { equals: accounts.worker.id } }, { kind: { equals: 'review_overdue' } }] }, sort: '-createdAt', limit: 1, depth: 0, overrideAccess: true })).docs[0]
    expect(failedDoc.emailedAt).toBeNull()
    vi.mocked(sendTransactionalEmail).mockClear()

    delete process.env.TEST_EMAIL_CONFIGURED
    const skipped = await notifyRecipients(payload, {
      recipients: [{ id: String(accounts.worker.id), email: accounts.worker.email }],
      kind: 'review_due_soon',
      data: {},
      email: { subject: '主题', text: '正文', html: '<p>正文</p>' },
    })
    expect(skipped).toEqual({ notified: 1, emailed: 0, emailFailed: 0, emailSkipped: true })
    expect(sendTransactionalEmail).not.toHaveBeenCalled()
  })

  it('接收人里有一个写不进去（账号已经被删），其余的人照常收到', async () => {
    // 定时提醒的接收人清单是先列出来的：往下一个一个写的时候，其中一个人可能已经不在了
    // （并行的用例文件刚删掉自己建的账号时真的会发生——一批一起写的话整批都抛出，其余的人也收不到）
    const gone = await account(['bom.read', 'bom.review'])
    await payload.delete({ collection: 'users', id: gone.id, overrideAccess: true })
    track.users = track.users.filter((id) => id !== String(gone.id))
    const mine = async () =>
      payload.count({ collection: 'notifications', where: { and: [{ recipient: { equals: accounts.other.id } }, { kind: { equals: 'review_due_soon' } }] }, overrideAccess: true })
    const before = (await mine()).totalDocs
    const result = await notifyRecipients(payload, { recipients: [gone, accounts.other], kind: 'review_due_soon', data: {} })
    expect(result).toEqual({ notified: 1, emailed: 0, emailFailed: 0, emailSkipped: false })
    expect((await mine()).totalDocs).toBe(before + 1)
  })

  it('定时检查：截止前提醒一次、超期后提醒一次（都只提醒该提醒的）；重复跑不重复提醒', async () => {
    // 配置了 SMTP：只有超期发邮件
    process.env.TEST_EMAIL_CONFIGURED = '1'
    vi.mocked(sendTransactionalEmail).mockClear()
    const first = await runReviewReminders(payload, { now })
    // 候选里没有 far（截止时间还在 24 小时之外）、done（复核已完成）、none（没有截止时间）；
    // closed 过了截止时间但没有待处理行，检查后跳过。本用例造的里检查了 3 份：soon、overdue、disabled-assignee
    // 定时检查扫全库：并行跑的别的用例也有带截止时间的 BOM，所以汇总只做下限判断，细节逐份 BOM 核对
    expect(first.checked).toBeGreaterThanOrEqual(3)
    expect(first.dueSoon).toBeGreaterThanOrEqual(2)
    expect(first.overdueFirst).toBeGreaterThanOrEqual(1)
    expect(first).toMatchObject({ overdueAgain: 0, failed: 0 })

    // 即将到期：负责人收到；超期且没人领取：物料工程师收到，系统管理员与普通用户不收
    const soon = await noticesOf(ids.soon, 'review_due_soon')
    expect(soon.docs.map((doc) => String(doc.recipient))).toEqual([String(accounts.worker.id)])
    expect(soon.docs[0].data).toMatchObject({ bomFileId: ids.soon, openRows: 2, unclaimed: false, repeat: false })
    const overdue = await noticesOf(ids.overdue, 'review_overdue')
    expect(overdue.docs.map((doc) => String(doc.recipient))).toContain(String(accounts.engineer.id))
    expect(overdue.docs.map((doc) => String(doc.recipient))).not.toContain(String(accounts.admin.id))
    expect(overdue.docs.map((doc) => String(doc.recipient))).not.toContain(String(accounts.plain.id))
    expect(overdue.docs[0].data).toMatchObject({ bomFileId: ids.overdue, openRows: 2, unclaimed: true, repeat: false })
    // 负责人的账号停用：提醒转给物料工程师
    expect((await noticesOf(ids.disabledAssignee, 'review_due_soon')).docs.map((doc) => String(doc.recipient))).toContain(String(accounts.engineer.id))
    // 记下每份 BOM 此刻发给自己账号的提醒（类型 + 接收人），后面「再跑不重复提醒」拿它对照。
    // 只看自己造的账号：定时检查扫全库，并行跑的别的用例文件的账号也会收到兜底提醒，那些文件跑完会删掉账号、通知跟着级联删除
    const ownAccountIds = Object.values(accounts).map((account) => String(account.id))
    const ownReminders = async (bomFileId: string) =>
      (await noticesOf(bomFileId)).docs
        .filter((doc) => ownAccountIds.includes(String(doc.recipient)) && (doc.kind === 'review_due_soon' || doc.kind === 'review_overdue'))
        .map((doc) => `${doc.kind}:${doc.recipient}`)
        .sort()
    const remindersAfterFirst = new Map<string, string[]>()
    for (const bomFileId of [ids.soon, ids.overdue, ids.disabledAssignee, ids.far, ids.done, ids.none, ids.closed]) {
      remindersAfterFirst.set(bomFileId, await ownReminders(bomFileId))
    }
    for (const bomFileId of [ids.far, ids.done, ids.none, ids.closed]) expect((await noticesOf(bomFileId, 'review_overdue')).totalDocs).toBe(0)
    expect((await noticesOf(ids.far)).totalDocs).toBe(1)
    // 只有超期发邮件：超期的每一条都记了发出时间，即将到期的没有
    expect(overdue.docs.every((doc) => doc.emailedAt)).toBe(true)
    expect(soon.docs.some((doc) => doc.emailedAt)).toBe(false)
    expect(sendTransactionalEmail).toHaveBeenCalled()
    expect((await remindersOf(ids.soon)).review_due_soon_notified_at).not.toBeNull()
    expect((await remindersOf(ids.overdue)).review_overdue_notified_at).not.toBeNull()

    // 半小时后再跑：都在提醒间隔之内，自己造的这几份一份也不该再发
    // （disabled-assignee 的截止时间是一小时后：再往后跑它就真的超期了，那是应该提醒的）
    await runReviewReminders(payload, { now: new Date(now.getTime() + HOUR / 2) })
    for (const bomFileId of [ids.soon, ids.overdue, ids.disabledAssignee, ids.far, ids.done, ids.none, ids.closed]) {
      expect(await ownReminders(bomFileId), bomFileId).toEqual(remindersAfterFirst.get(bomFileId))
    }
  })

  it('过了 24 小时：超期的每天再提醒一次；原来「即将到期」的那份此时已超期，第一次超期提醒', async () => {
    const engineerNoticesBefore = (await noticesOf(ids.overdue, 'review_overdue')).docs.filter((doc) => String(doc.recipient) === String(accounts.engineer.id)).length
    const later = new Date(now.getTime() + 25 * HOUR)
    await runReviewReminders(payload, { now: later })
    // soon 此时超期：第一次超期提醒，发给负责人
    const soonNow = await noticesOf(ids.soon, 'review_overdue')
    expect(soonNow.docs.map((doc) => String(doc.recipient))).toEqual([String(accounts.worker.id)])
    expect((soonNow.docs[0].data as { repeat: boolean }).repeat).toBe(false)
    // overdue：每日提醒又发了一次，标明是重复提醒
    const repeated = (await noticesOf(ids.overdue, 'review_overdue')).docs.filter((doc) => String(doc.recipient) === String(accounts.engineer.id))
    expect(repeated.length).toBe(engineerNoticesBefore + 1)
    expect((repeated[repeated.length - 1].data as { repeat: boolean }).repeat).toBe(true)
    // disabled-assignee 此时也第一次超期
    expect((await noticesOf(ids.disabledAssignee, 'review_overdue')).totalDocs).toBeGreaterThanOrEqual(1)
  })

  it('改了截止时间：提醒从头来；复核完成或没有截止时间的 BOM 永远不提醒', async () => {
    // overdue 改到三天后：此刻不该有任何提醒
    await triageReview(payload, { id: ids.overdue, user: accounts.lead, input: { dueAt: new Date(now.getTime() + 3 * 24 * HOUR).toISOString() } })
    expect(await remindersOf(ids.overdue)).toEqual({ review_due_soon_notified_at: null, review_overdue_notified_at: null })
    await runReviewReminders(payload, { now: new Date(now.getTime() + 26 * HOUR) })
    expect(await noticesOf(ids.overdue, 'review_due_soon')).toMatchObject({ totalDocs: 0 })
    // 再改到一小时后：按新的截止时间提醒「即将到期」，发给管队列的人（物料工程师收，系统管理员与普通用户不收）
    await triageReview(payload, { id: ids.overdue, user: accounts.lead, input: { dueAt: new Date(now.getTime() + 28 * HOUR).toISOString() } })
    await runReviewReminders(payload, { now: new Date(now.getTime() + 26 * HOUR) })
    const dueSoon = await noticesOf(ids.overdue, 'review_due_soon')
    expect(dueSoon.docs.filter((doc) => String(doc.recipient) === String(accounts.engineer.id))).toHaveLength(1)
    expect(dueSoon.docs.map((doc) => String(doc.recipient))).not.toContain(String(accounts.admin.id))
    expect(dueSoon.docs.map((doc) => String(doc.recipient))).not.toContain(String(accounts.plain.id))

    for (const bomFileId of [ids.done, ids.none, ids.closed]) expect((await noticesOf(bomFileId, 'review_due_soon')).totalDocs).toBe(0)
    expect((await noticesOf(ids.done)).totalDocs).toBe(0)
  })

  it('队列字段只能经服务修改：两个提醒时间也一样', async () => {
    await expect(
      payload.update({ collection: 'bom-files', id: ids.soon, data: { reviewOverdueNotifiedAt: new Date().toISOString() }, overrideAccess: true }),
    ).rejects.toMatchObject({ status: 400 })
    await expect(payload.update({ collection: 'bom-files', id: ids.soon, data: { reviewDueSoonNotifiedAt: new Date().toISOString() }, overrideAccess: true })).rejects.toMatchObject({
      status: 400,
    })
  })

  it('保留期：已读超过 90 天的通知清掉，未读的与 90 天之内的留着', async () => {
    const pool = getDbPool()
    const other = { id: String(accounts.other.id) }
    const newest = async (kind: string) =>
      (await payload.find({ collection: 'notifications', where: { and: [{ recipient: { equals: other.id } }, { kind: { equals: kind } }] }, sort: '-createdAt', limit: 1, overrideAccess: true })).docs[0]

    // 三条：一条很久以前读过、一条没读、一条刚读过。已读时间按 ID 改成本用例的时间口径（now 是个构造出来的时刻，
    // 真实时间里读过的通知相对它来说都是「很久以前」，不能拿来当「刚读过」）
    await notifyRecipients(payload, { recipients: [other], kind: 'review_due_soon', data: {}, targetId: ids.far })
    const stale = await newest('review_due_soon')
    await pool.query('UPDATE notifications SET read_at = $2, created_at = $2 WHERE id = $1', [stale.id, new Date(now.getTime() - 91 * 24 * HOUR).toISOString()])
    await notifyRecipients(payload, { recipients: [other], kind: 'review_due_soon', data: {}, targetId: ids.far })
    const unread = await newest('review_due_soon')
    await notifyRecipients(payload, { recipients: [other], kind: 'review_overdue', data: {}, targetId: ids.far })
    const recent = await newest('review_overdue')
    await pool.query('UPDATE notifications SET read_at = $2 WHERE id = $1', [recent.id, new Date(now.getTime() - HOUR).toISOString()])

    // 在 now 之后 89 天清理：90 天的线落在 now 的前一天
    const pruned = await pruneReadNotifications(payload, new Date(now.getTime() + 89 * 24 * HOUR))
    expect(pruned).toBeGreaterThanOrEqual(1)
    const exists = async (id: string) => (await payload.findByID({ collection: 'notifications', id, overrideAccess: true }).catch(() => null)) !== null
    expect(await exists(stale.id)).toBe(false)
    expect(await exists(unread.id)).toBe(true)
    expect(await exists(recent.id)).toBe(true)
  })
})
