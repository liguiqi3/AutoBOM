// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import type { Locale } from '@/i18n/config'
import { translatorFor, type Translator } from '@/i18n/language'
import { getDbPool } from '@/lib/db/pool'
import { sendImMessage } from '@/lib/messaging'
import { sendTransactionalEmail } from '@/lib/notifications/email'
import { formatDateTime } from '@/lib/utils/datetime'
import { ensureDefaultRuleVersion } from '@/modules/matching/services/simpleMatcher'
import { describeNotification, emailBody, notifyRecipients, type NotificationEmail } from '@/modules/notify'
import { assignReview, decideRow, requestApproval, runReviewReminders } from '@/modules/review'
import type { User } from '@/payload-types'
import config from '@/payload.config'

import { acquireGlobalScanLock, releaseGlobalScanLock } from '../helpers/globalScanLock'
import { roleId } from '../helpers/roles'

// 通知按接收人语言（清单第 160 节，真实数据库）：
//   账号上通知语言不同的两个人收到同一个事件，各按各的语言收邮件（申请审批时通知所有能审批的人）；
//   分派给通知语言是英文的负责人，邮件是英文，只剩 1 行待处理时用单数；
//   同一种语言只渲染一次；某一种语言渲染不出来时只影响说这种语言的人；现成的邮件对象原样发；
//   群机器人推送按这次事件涉及的语言各推一条。
// 邮件与即时通讯走替身（只看交出去的是什么）；系统设置按默认值（即时通讯推送开着）。
// 断言只针对本用例自己造的账号：库里可能还有别的能审批的人（并行用例、副本上原有的账号），他们也会收到通知。
// 用例自建的记录全部按 ID 清理

vi.mock('@/lib/notifications/email', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/notifications/email')>()
  return {
    ...actual,
    isEmailConfigured: () => process.env.TEST_EMAIL_CONFIGURED === '1',
    sendTransactionalEmail: vi.fn(async () => ({ accepted: ['someone@example.com'] })),
  }
})

vi.mock('@/lib/messaging', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/messaging')>()
  return {
    ...actual,
    // 当作真实提供方收下了（没有跳过、不是 mock）
    sendImMessage: vi.fn(async () => ({ provider: 'wecom' as const, status: 200 })),
  }
})

vi.mock('@/lib/settings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/settings')>()
  return {
    ...actual,
    // 系统设置按默认值：即时通讯推送开着（别的用例会把这一项关掉再打开，这里不受它们影响）
    readSystemSettings: async () => ({ ...actual.DEFAULT_SYSTEM_SETTINGS }),
  }
})

type Account = User & { collection: 'users' }
type SentMail = { to: string; subject: string; text: string; html: string }
type Who = 'lead' | 'reviewer' | 'approverEn' | 'approverDe' | 'assigneeEn' | 'assigneeZh' | 'plainEn' | 'plainDe' | 'plainFr' | 'plainUnset'

const PASSWORD = 'TestPassword123!'
const DUE_AT = '2026-12-20T08:00:00.000Z'

describe('通知按接收人的语言', () => {
  let payload: Payload
  const marker = `int-nlm-${Date.now().toString(36)}`
  const track = {
    users: [] as string[],
    roles: [] as string[],
    customers: [] as string[],
    storedFiles: [] as string[],
    bomFiles: [] as string[],
    rows: [] as string[],
    material: '',
    candidate: '',
    run: '',
  }
  const accounts = {} as Record<Who, Account>
  const ids = { customer: '', one: '', two: '', zh: '', remind: '', approval: '' }
  const approvalRows: string[] = []
  const labelOf = (suffix: string) => `${marker}-${suffix}`
  // 通知里的客户名取客户档案上的名字，不是 BOM 上记的那一份
  const customerName = `${marker}-A`

  const account = async (slug: string, role: string, notificationLocale?: Locale): Promise<Account> => {
    const user = await payload.create({
      collection: 'users',
      data: {
        email: `${marker}-${slug}@autobom.test`,
        username: `nlm-${marker}-${slug}`,
        password: PASSWORD,
        role,
        status: 'active',
        _verified: true,
        ...(notificationLocale ? { notificationLocale } : {}),
      },
      overrideAccess: true,
    })
    track.users.push(String(user.id))
    return { ...(await payload.findByID({ collection: 'users', id: user.id, depth: 0, overrideAccess: true })), collection: 'users' as const } as Account
  }

  // 自定义角色（权限点清单）
  const role = async (code: string, permissions: Array<'bom.read' | 'bom.review' | 'review.claim' | 'review.assign' | 'review.triage' | 'review.approve'>) => {
    const created = await payload.create({
      collection: 'roles',
      data: { name: `通知语言 ${code} ${marker}`, code: `nlm-${code}-${marker}`, permissions, dataScope: 'all', isSystem: false, status: 'active' },
      overrideAccess: true,
    })
    track.roles.push(String(created.id))
    return String(created.id)
  }

  const seedBom = async (suffix: string, openRows: number) => {
    const stored = await payload.create({
      collection: 'stored-files',
      data: {
        filename: `${marker}-${suffix}.xlsx`,
        originalFilename: `${marker}-${suffix}.xlsx`,
        size: 128,
        sha256: `${marker}-${suffix}`,
        storageKey: `int/${marker}-${suffix}.xlsx`,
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
        customer: ids.customer,
        versionLabel: labelOf(suffix),
        hash: `${marker}-${suffix}`,
        parseStatus: 'completed',
        reviewDueAt: DUE_AT,
      },
      overrideAccess: true,
    })
    track.bomFiles.push(String(bomFile.id))
    for (let index = 0; index < openRows; index += 1) {
      const row = await payload.create({
        collection: 'bom-rows',
        data: { bomFile: bomFile.id, customer: ids.customer, rowNo: index + 1, rawData: { label: `R${index + 1}`, marker }, description: `INT 占位行 ${marker}`, currentStatus: 'matched' },
        overrideAccess: true,
      })
      track.rows.push(String(row.id))
    }
    return String(bomFile.id)
  }

  const mailsTo = (email: string | null | undefined) =>
    vi.mocked(sendTransactionalEmail).mock.calls.map(([message]) => message as SentMail).filter((message) => message.to === email)
  const pushesOf = (kind: string) => vi.mocked(sendImMessage).mock.calls.map(([message]) => message).filter((message) => message.kind === kind)
  const recipientsOf = (...who: Who[]) => who.map((key) => ({ id: String(accounts[key].id), email: accounts[key].email }))

  beforeAll(async () => {
    // 这份文件跑全库扫描（复核提醒，时钟拨到 2026-12-21）：和别的也跑全库扫描的文件互斥，见 helpers/globalScanLock
    await acquireGlobalScanLock()
    payload = await getPayload({ config })
    process.env.TEST_EMAIL_CONFIGURED = '1'
    const customer = await payload.create({
      collection: 'customers',
      data: { name: customerName, code: `${marker}-A`, status: 'active', reviewApprovalRequired: true },
      overrideAccess: true,
    })
    track.customers.push(String(customer.id))
    ids.customer = String(customer.id)

    const leadRole = await role('lead', ['bom.read', 'bom.review', 'review.claim', 'review.assign', 'review.triage'])
    const approverRole = await role('apv', ['bom.read', 'review.approve'])
    const workerRole = await role('work', ['bom.read', 'bom.review', 'review.claim'])
    accounts.lead = await account('lead', leadRole)
    accounts.reviewer = await account('reviewer', await roleId(payload, 'engineer'))
    accounts.approverEn = await account('apv-en', approverRole, 'en')
    accounts.approverDe = await account('apv-de', approverRole, 'de')
    accounts.assigneeEn = await account('asg-en', workerRole, 'en')
    accounts.assigneeZh = await account('asg-zh', workerRole)
    accounts.plainEn = await account('plain-en', await roleId(payload, 'user'), 'en')
    accounts.plainDe = await account('plain-de', await roleId(payload, 'user'), 'de')
    accounts.plainFr = await account('plain-fr', await roleId(payload, 'user'), 'fr')
    accounts.plainUnset = await account('plain-unset', await roleId(payload, 'user'))

    ids.one = await seedBom('one', 1)
    ids.two = await seedBom('two', 2)
    ids.zh = await seedBom('zh', 2)
    ids.remind = await seedBom('remind', 1)
    ids.approval = await seedBom('approval', 2)

    track.material = String((await payload.create({ collection: 'materials', data: { materialCode: `${marker}-M`, normalizedName: `${marker}-M` }, overrideAccess: true })).id)
    // 编号由库生成（Payload 不收调用方给的编号），记下来给候选与清理用
    track.run = String(
      (
        await payload.create({
          collection: 'matching-runs',
          data: { bomFile: ids.approval, customer: ids.customer, ruleVersion: (await ensureDefaultRuleVersion(payload)).id, status: 'completed', finishedAt: new Date().toISOString() },
          overrideAccess: true,
        })
      ).id,
    )
    approvalRows.push(...track.rows.slice(-2))
    const candidate = await payload.create({
      collection: 'matching-candidates',
      data: { matchingRun: track.run, bomRow: approvalRows[0], customer: ids.customer, material: track.material, rank: 1, score: 90, reviewStatus: 'pending', isSelected: false },
      overrideAccess: true,
    })
    track.candidate = String(candidate.id)
    // 把这份 BOM 的两行都定下来：复核完成，可以申请审批
    await decideRow(payload, { rowId: approvalRows[0], user: accounts.reviewer, decision: { action: 'confirm_candidate', candidateId: track.candidate } })
    await decideRow(payload, { rowId: approvalRows[1], user: accounts.reviewer, decision: { action: 'ignore_row' } })
  }, 120_000)

  afterAll(async () => {
    delete process.env.TEST_EMAIL_CONFIGURED
    // 只清理本用例创建的数据，按记下来的 ID 删：审计 → 通知 → 候选 → 确认记录 → 行 → 运行 → BOM → 文件 → 物料 → 账号 → 角色 → 客户
    const pool = getDbPool()
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      await client.query('SELECT pg_advisory_xact_lock($1)', [2026120601])
      // 准备阶段中途失败时有的 ID 还没有：空的不往语句里放
      const one = async (sql: string, ...values: string[][]) => {
        if (values.some((value) => value.some(Boolean))) await client.query(sql, values)
      }
      await one('DELETE FROM notifications WHERE recipient_id = ANY($1::uuid[])', track.users)
      await one(
        'DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])',
        track.users,
        [...track.rows, ...track.bomFiles, ...track.storedFiles, ...track.customers, ...track.roles, track.material, track.candidate].filter(Boolean),
      )
      await one('DELETE FROM matching_candidates WHERE id = ANY($1::uuid[])', [track.candidate])
      await one('DELETE FROM bom_row_reviews WHERE bom_row_id = ANY($1::uuid[])', track.rows)
      await one('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', track.rows)
      await one('DELETE FROM matching_runs WHERE id = ANY($1::uuid[])', [track.run])
      await one('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', track.bomFiles)
      await one('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', track.storedFiles)
      await one('DELETE FROM materials WHERE id = ANY($1::uuid[])', [track.material])
      await one('DELETE FROM users WHERE id = ANY($1::uuid[])', track.users)
      await one('DELETE FROM roles WHERE id = ANY($1::uuid[])', track.roles)
      await one('DELETE FROM customers WHERE id = ANY($1::uuid[])', track.customers)
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
    await releaseGlobalScanLock()
  })

  it('两个语言偏好不同的账号收到同一个事件：申请审批时，能审批的人各按各的通知语言收邮件，群机器人按语言各推一条', async () => {
    vi.mocked(sendTransactionalEmail).mockClear()
    vi.mocked(sendImMessage).mockClear()
    await requestApproval(payload, { bomFileId: ids.approval, user: accounts.reviewer })

    const data = { bomFileId: ids.approval, label: labelOf('approval'), customer: customerName, name: accounts.reviewer.username ?? '' }
    for (const [who, locale] of [
      ['approverEn', 'en'],
      ['approverDe', 'de'],
    ] as const) {
      const say = translatorFor(locale)
      const mails = mailsTo(accounts[who].email)
      expect(mails, `${locale}_MAIL_COUNT`).toHaveLength(1)
      expect(mails[0].subject, `${locale}_SUBJECT`).toBe(say('notif.email.review_approval_requested.subject', { label: data.label, customer: data.customer }))
      expect(mails[0].text, `${locale}_TEXT`).toContain(say('notif.email.review_approval_requested.line1', { name: data.name }))
      expect(mails[0].text, `${locale}_LINK_LABEL`).toContain(say('notif.email.openReview'))
      expect(mails[0].text, `${locale}_LINK`).toContain(`/review/${ids.approval}`)
      // 站内通知两个人都有一条
      const notices = await payload.count({
        collection: 'notifications',
        where: { and: [{ recipient: { equals: accounts[who].id } }, { kind: { equals: 'review_approval_requested' } }, { targetId: { equals: ids.approval } }] },
        overrideAccess: true,
      })
      expect(notices.totalDocs, `${locale}_NOTICE`).toBe(1)
    }
    // 两个人的邮件不是同一种语言
    expect(mailsTo(accounts.approverEn.email)[0].subject).not.toBe(mailsTo(accounts.approverDe.email)[0].subject)

    // 群机器人：说这两种语言的人各有一条自己语言的推送（库里别的能审批的人若说别的语言，还会有别的语言的推送）
    const pushes = pushesOf('review_approval_requested')
    for (const locale of ['en', 'de'] as const) {
      const view = describeNotification('review_approval_requested', data, locale)
      const mine = pushes.filter((push) => push.title === view.title)
      expect(mine, `${locale}_PUSH`).toHaveLength(1)
      expect(mine[0].text, `${locale}_PUSH_TEXT`).toBe(view.body)
      expect(mine[0].linkUrl, `${locale}_PUSH_LINK`).toContain(`/bom/${ids.approval}`)
    }
    // 没有设置通知语言的能审批的人收中文：推送里中文的那条也恰好一条
    const zhView = describeNotification('review_approval_requested', data, 'zh')
    expect(pushes.filter((push) => push.title === zhView.title, 'ZH_PUSH').length).toBeLessThanOrEqual(1)
  })

  it('分派给通知语言是英文的负责人：邮件是英文；只剩 1 行待处理时用单数，2 行用复数；没设置语言的照旧收中文', async () => {
    vi.mocked(sendTransactionalEmail).mockClear()
    const say = translatorFor('en')
    await assignReview(payload, { id: ids.one, user: accounts.lead, assigneeId: String(accounts.assigneeEn.id) })
    await assignReview(payload, { id: ids.two, user: accounts.lead, assigneeId: String(accounts.assigneeEn.id) })

    const one = mailsTo(accounts.assigneeEn.email).find((mail) => mail.subject.includes(labelOf('one')))
    const two = mailsTo(accounts.assigneeEn.email).find((mail) => mail.subject.includes(labelOf('two')))
    expect(one?.subject, 'ONE_SUBJECT').toBe(say('notif.email.review_assigned.subject', { label: labelOf('one'), customer: customerName }))
    expect(two?.subject, 'TWO_SUBJECT').toBe(say('notif.email.review_assigned.subject', { label: labelOf('two'), customer: customerName }))
    // 截止时间按负责人自己的语言（英文）写；数量是 1 时取单数词条，2 行取复数
    expect(one?.text, 'ONE_SINGULAR').toContain(say('notif.email.review_assigned.line2', { time: formatDateTime(DUE_AT, 'en'), n: 1 }))
    expect(one?.text, 'ONE_SINGULAR_LITERAL').toContain('1 row is open.')
    expect(one?.text, 'ONE_NOT_PLURAL').not.toContain('1 rows')
    expect(two?.text, 'TWO_PLURAL').toContain(say('notif.email.review_assigned.line2', { time: formatDateTime(DUE_AT, 'en'), n: 2 }))
    expect(two?.text, 'TWO_PLURAL_LITERAL').toContain('2 rows are open.')

    await assignReview(payload, { id: ids.zh, user: accounts.lead, assigneeId: String(accounts.assigneeZh.id) })
    const zh = mailsTo(accounts.assigneeZh.email)
    expect(zh).toHaveLength(1)
    expect(zh[0].subject).toBe(translatorFor('zh')('notif.email.review_assigned.subject', { label: labelOf('zh'), customer: customerName }))
    expect(zh[0].text).toContain(translatorFor('zh')('notif.email.review_assigned.line2', { time: formatDateTime(DUE_AT, 'zh'), n: 2 }))
  })

  it('复核提醒（Worker 每小时跑的那一轮）：邮件按负责人的通知语言写，只剩 1 行待处理时用单数', async () => {
    vi.mocked(sendTransactionalEmail).mockClear()
    await assignReview(payload, { id: ids.remind, user: accounts.lead, assigneeId: String(accounts.assigneeEn.id) })
    // 截止时间（2026-12-20 08:00 UTC）已经过了：这一轮提醒「已超期」，带邮件
    const summary = await runReviewReminders(payload, { now: new Date('2026-12-21T00:00:00.000Z') })
    expect(summary.overdueFirst).toBeGreaterThan(0)

    const say = translatorFor('en')
    // 这一步的分派本身也会发一封邮件，这里只看「已超期」那一封
    const overdueSubject = say('notif.email.review_overdue.subject', { label: labelOf('remind'), customer: customerName })
    const overdueMails = () => mailsTo(accounts.assigneeEn.email).filter((mail) => mail.subject === overdueSubject)
    const mails = overdueMails()
    expect(mails).toHaveLength(1)
    expect(mails[0].text).toContain(say('notif.email.review_overdue.line1', { time: formatDateTime(DUE_AT, 'en'), n: 1 }))
    expect(mails[0].text).toContain('1 row is still open.')
    expect(mails[0].text).not.toContain('1 rows')
    // 只提醒一次：再跑一轮不重复发
    await runReviewReminders(payload, { now: new Date('2026-12-21T01:00:00.000Z') })
    expect(overdueMails()).toHaveLength(1)
  })

  it('同一种语言只渲染一次；没有设置语言的按系统默认语言；现成的邮件对象原样发', async () => {
    vi.mocked(sendTransactionalEmail).mockClear()
    const render = vi.fn((t: Translator, locale: Locale) =>
      emailBody({ subject: `${t('notif.email.openBom')} [${locale}]`, lines: [t('notif.email.review_overdue.line1', { time: '2026-12-20 16:00', n: 1 })], linkPath: '/bom/x', linkLabel: t('notif.email.openBom') }),
    )
    // 说德文的两个人（plainDe、approverDe）共用一份：德文、英文、法文、默认的中文各渲染一次
    const result = await notifyRecipients(payload, {
      recipients: recipientsOf('plainDe', 'approverDe', 'plainEn', 'plainUnset', 'plainFr'),
      kind: 'review_overdue',
      data: { label: 'x', customer: 'y', dueAt: DUE_AT, openRows: 1 },
      targetId: randomUUID(),
      email: render,
    })
    expect(result).toEqual({ notified: 5, emailed: 5, emailFailed: 0, emailSkipped: false })
    expect(render.mock.calls.map(([, locale]) => locale)).toEqual(['de', 'en', 'zh', 'fr'])
    expect(mailsTo(accounts.plainDe.email)).toHaveLength(1)
    expect(mailsTo(accounts.plainDe.email)[0].subject).toBe(`${translatorFor('de')('notif.email.openBom')} [de]`)
    expect(mailsTo(accounts.approverDe.email)[0].subject).toBe(mailsTo(accounts.plainDe.email)[0].subject)
    expect(mailsTo(accounts.plainEn.email)[0].text).toContain(translatorFor('en')('notif.email.review_overdue.line1', { time: '2026-12-20 16:00', n: 1 }))
    expect(mailsTo(accounts.plainUnset.email)[0].subject).toBe(`${translatorFor('zh')('notif.email.openBom')} [zh]`)

    // 现成的邮件对象：不按语言换，原样发给每一个人
    vi.mocked(sendTransactionalEmail).mockClear()
    const ready: NotificationEmail = { subject: '定好的主题', text: '定好的正文', html: '<p>定好的正文</p>' }
    const asIs = await notifyRecipients(payload, {
      recipients: recipientsOf('plainEn', 'plainDe'),
      kind: 'review_due_soon',
      data: {},
      email: ready,
    })
    expect(asIs).toEqual({ notified: 2, emailed: 2, emailFailed: 0, emailSkipped: false })
    expect(vi.mocked(sendTransactionalEmail).mock.calls.map(([message]) => message.subject)).toEqual(['定好的主题', '定好的主题'])
  })

  it('某一种语言渲染不出来：说这种语言的人这一封没发出去，别人照常收到，站内通知不受影响', async () => {
    vi.mocked(sendTransactionalEmail).mockClear()
    const render = (t: Translator, locale: Locale): NotificationEmail => {
      if (locale === 'fr') throw new Error('法文的词条缺了')
      return emailBody({ subject: `${t('notif.email.openBom')} [${locale}]`, lines: [], linkPath: '/bom/x', linkLabel: t('notif.email.openBom') })
    }
    const result = await notifyRecipients(payload, {
      recipients: recipientsOf('plainFr', 'plainEn'),
      kind: 'review_overdue',
      data: {},
      targetId: randomUUID(),
      email: render,
    })
    expect(result).toEqual({ notified: 2, emailed: 1, emailFailed: 1, emailSkipped: false })
    expect(mailsTo(accounts.plainEn.email)).toHaveLength(1)
    expect(mailsTo(accounts.plainFr.email)).toHaveLength(0)
  })

  it('群机器人推送：这次事件涉及几种语言就推几条；某一条失败时其余照推、结果记失败；文字都给了的原样推一条', async () => {
    vi.mocked(sendImMessage).mockClear()
    const data = { bomFileId: randomUUID(), label: 'x', customer: 'y', dueAt: DUE_AT, openRows: 3, unclaimed: true }
    const result = await notifyRecipients(payload, { recipients: recipientsOf('plainEn', 'plainDe', 'plainUnset', 'plainDe'), kind: 'review_overdue', data, targetId: data.bomFileId, im: true })
    // 说英文的、德文的与没有设置语言的（中文）；同一个账号出现两次只算一次
    expect(result).toMatchObject({ notified: 3, imDispatched: 'sent', imSent: 3 })
    const pushes = pushesOf('review_overdue')
    // 先后按第一次出现的；正文按各自的语言取词（还没有人领取的那一句），链接是同一条
    expect(pushes.map((push) => [push.title, push.text])).toEqual(
      (['en', 'de', 'zh'] as const).map((locale) => {
        const view = describeNotification('review_overdue', data, locale)
        return [view.title, view.body]
      }),
    )
    expect(new Set(pushes.map((push) => push.linkUrl)).size).toBe(1)

    // 某一条失败：其余的照推，结果里记失败
    vi.mocked(sendImMessage).mockClear()
    vi.mocked(sendImMessage).mockRejectedValueOnce(new Error('群机器人挂了'))
    const partial = await notifyRecipients(payload, { recipients: recipientsOf('plainEn', 'plainDe'), kind: 'review_overdue', data, targetId: data.bomFileId, im: true })
    expect(partial).toMatchObject({ notified: 2, imDispatched: 'failed', imSent: 1 })
    expect(pushesOf('review_overdue')).toHaveLength(2)

    // 调用方把标题与正文都给了：文字是它定好的，只推一条、原样推
    vi.mocked(sendImMessage).mockClear()
    const custom = await notifyRecipients(payload, {
      recipients: recipientsOf('plainEn', 'plainDe'),
      kind: 'review_overdue',
      data,
      im: { title: '定好的标题', text: '定好的正文' },
    })
    expect(custom).toMatchObject({ notified: 2, imDispatched: 'sent', imSent: 1 })
    expect(pushesOf('review_overdue')).toMatchObject([{ title: '定好的标题', text: '定好的正文' }])

    // 只往群机器人推、一个人也不通知（只给了链接）：按系统默认语言推一条
    vi.mocked(sendImMessage).mockClear()
    const linkOnly = await notifyRecipients(payload, { recipients: [], kind: 'review_overdue', data, im: { linkPath: '/review/queue' } })
    expect(linkOnly).toMatchObject({ notified: 0, imDispatched: 'sent', imSent: 1 })
    expect(pushesOf('review_overdue').map((push) => push.title)).toEqual([describeNotification('review_overdue', data, 'zh').title])

    // 不带 im：一条也不推，结果里没有群机器人的项
    vi.mocked(sendImMessage).mockClear()
    const quiet = await notifyRecipients(payload, { recipients: recipientsOf('plainEn'), kind: 'review_overdue', data, targetId: data.bomFileId })
    expect(quiet).toEqual({ notified: 1, emailed: 0, emailFailed: 0, emailSkipped: false })
    expect(pushesOf('review_overdue')).toHaveLength(0)
  })
})
