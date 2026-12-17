import type { Payload, Where } from 'payload'

import { DEFAULT_LOCALE, isLocale, type Locale } from '@/i18n/config'
import { translatorFor, type Translator } from '@/i18n/language'
import { getDbPool } from '@/lib/db/pool'
import { sendImMessage, type ImSendResult } from '@/lib/messaging'
import { deleteWhere } from '@/lib/payload/bulk'
import { appUrl, emailLink, emailParagraph, isEmailConfigured, sendTransactionalEmail } from '@/lib/notifications/email'
import { DEFAULT_SYSTEM_SETTINGS, readSystemSettings } from '@/lib/settings'

import {
  describeNotification,
  isNotificationCategory,
  isNotificationKind,
  NOTIFICATION_KINDS_BY_CATEGORY,
  notificationLink,
  toNotificationItem,
  type NotificationCategory,
  type NotificationItem,
  type NotificationKind,
} from './describe'
import { imLocalesFor, localeForRecipient } from './recipientLocale'

// 站内通知的领域服务（平台蓝图 9.6）。业务模块要通知谁时调 notifyRecipients：每个接收人一条站内通知，
// 需要邮件的同时发邮件。读自己的通知、标已读给通知页、铃铛与接口用。
// 这个模块不引用任何业务模块：通知的内容（类型、参数、链接、邮件正文）由调用方给

export type NotificationInput = {
  recipient: string
  kind: NotificationKind
  // 渲染文案要用的参数，见 describe.ts 的 NotificationData
  data?: Record<string, unknown>
  targetId?: string
  // 通知指向的站内页面。参数里带 BOM 或任务时链接由参数推出来（describe.ts 的 notificationLink），其余的通知由调用方给
  link?: string
}

export type NotificationRecipient = { id: string; email?: string | null }
export type NotificationEmail = { subject: string; text: string; html: string }

// 写入一批通知（系统身份）。通知只追加：集合的 update / delete 对外关闭，只有标已读与保留期清理经这里改写
export const createNotifications = async (payload: Payload, inputs: NotificationInput[]) => {
  const docs = []
  for (const input of inputs) {
    if (!isNotificationKind(input.kind)) throw new Error(`未知的通知类型：${String(input.kind)}`)
    docs.push(
      await payload.create({
        collection: 'notifications',
        data: {
          recipient: input.recipient,
          kind: input.kind,
          data: input.data || {},
          targetId: input.targetId || null,
          link: input.link || null,
        },
        overrideAccess: true,
      }),
    )
  }
  return docs
}

export type NotifyResult = {
  notified: number
  emailed: number
  emailFailed: number
  emailSkipped: boolean
  imDispatched?: 'sent' | 'mock' | 'skipped' | 'failed'
  // 群机器人这一次实际推出去的条数（每个事件一条，接收人的语言不止一种时每种语言一条）；没有推送时不带这一项
  imSent?: number
}

export type NotificationImOptions = boolean | { title?: string; text?: string; linkPath?: string }

// 给定取词函数与语言，返回这一种语言的邮件：调用方把标题、正文、日期与链接上的文字都按这种语言写好交给这里。
// 同一种语言只渲染一次，发给说这种语言的每一个人
export type NotificationEmailRender = (t: Translator, locale: Locale) => NotificationEmail

// 接收人的通知语言：账号上记了的按记的（users.notification_locale），没记的不放进结果里、由调用处按系统默认语言算。
// 这里直接查表：接收人可能有好几百个（待复核通知发给所有能领取的人），不必把整份账号文档取回来。
// 查不出来时不耽误发通知：这一次都按系统默认语言发
export const loadNotificationLocales = async (payload: Payload, ids: readonly string[]): Promise<Map<string, Locale>> => {
  const locales = new Map<string, Locale>()
  if (ids.length === 0) return locales
  try {
    const { rows } = await getDbPool().query<{ id: string; notification_locale: string | null }>(
      'SELECT id, notification_locale FROM users WHERE id = ANY($1::uuid[])',
      [ids],
    )
    for (const row of rows) if (isLocale(row.notification_locale)) locales.set(row.id, row.notification_locale)
  } catch (error) {
    payload.logger?.error({ err: error }, '读取接收人的通知语言失败，这一次都按系统默认语言发')
  }
  return locales
}

// 通知一组人：每个接收人一条站内通知，需要邮件的同时发邮件，需要即时通讯（企业微信/钉钉/飞书）的按事件推到群。
// 同一个账号出现两次只通知一次。邮件与 IM 发不发得出去不影响站内通知，也不该让调用方的业务动作失败：发失败了只记日志。
// 邮件按接收人自己的通知语言写（账号上的「通知语言」，没设置时是系统默认语言）：调用方给「给定语言后返回邮件」的函数，
// 这里按每个接收人的语言各渲染一次；给的是现成的邮件对象时原样发（不按语言换）。
// 群机器人推送按这次事件通知到的人的语言各推一条（见 recipientLocale.ts）；调用方把标题与正文都给了时原样推一条
export const notifyRecipients = async (
  payload: Payload,
  input: {
    recipients: NotificationRecipient[]
    kind: NotificationKind
    data?: Record<string, unknown>
    targetId?: string
    link?: string
    email?: NotificationEmail | NotificationEmailRender
    im?: NotificationImOptions
  },
): Promise<NotifyResult> => {
  // 类型不在全集里的，一条都不写就报错
  if (!isNotificationKind(input.kind)) throw new Error(`未知的通知类型：${String(input.kind)}`)
  const recipients = [...new Map(input.recipients.map((recipient) => [recipient.id, recipient])).values()]
  const result: NotifyResult = { notified: 0, emailed: 0, emailFailed: 0, emailSkipped: Boolean(input.email) && !isEmailConfigured() }
  const preferred = await loadNotificationLocales(payload, recipients.map((recipient) => recipient.id))
  // 这次通知到的人各按各的语言（先后按通知的先后）；邮件按语言渲染一次
  const notified = new Map<string, Locale>()
  const emails = new Map<Locale, NotificationEmail>()

  for (const recipient of recipients) {
    const sent = await createNotifications(payload, [
      { recipient: recipient.id, kind: input.kind, data: input.data, targetId: input.targetId, link: input.link },
    ]).catch((error: unknown) => {
      payload.logger?.error({ err: error }, `站内通知写入失败（${input.kind}，接收人 ${recipient.id}）`)
      return null
    })
    if (!sent) continue
    result.notified += 1
    const locale = localeForRecipient(preferred, recipient.id)
    notified.set(recipient.id, locale)
    if (!input.email || result.emailSkipped || !recipient.email) continue
    try {
      let email = emails.get(locale)
      if (!email) {
        email = typeof input.email === 'function' ? input.email(translatorFor(locale), locale) : input.email
        emails.set(locale, email)
      }
      await sendTransactionalEmail({ to: recipient.email, ...email })
      result.emailed += 1
      await payload.update({ collection: 'notifications', id: sent[0].id, data: { emailedAt: new Date().toISOString() }, overrideAccess: true })
    } catch (error) {
      result.emailFailed += 1
      payload.logger?.error({ err: error }, `通知邮件发送失败（${input.kind}，接收人 ${recipient.id}，${locale}）`)
    }
  }

  // 即时通讯渠道（群机器人）：每个业务事件推到群里，不按人数刷屏。通知到的人语言不止一种时，每种语言各推一条
  if (input.im && (result.notified > 0 || typeof input.im === 'object')) {
    // 系统设置里关掉了即时通讯推送：一条都不发，结果里记为跳过（站内通知与邮件不受影响）
    if (!(await readSystemSettings(payload)).enableImNotifications) {
      result.imDispatched = 'skipped'
      return result
    }
    const override = typeof input.im === 'object' ? input.im : {}
    // 标题与正文都给了的：文字是调用方定好的，原样推一条；其余的按语言各推一条，没给的文字按那种语言取词
    const given = Boolean(override.title && override.text)
    const linkPath = override.linkPath ?? notificationLink(input.data)
    result.imSent = 0
    let mocked = 0
    let failed = 0
    for (const locale of given ? [DEFAULT_LOCALE] : imLocalesFor(notified)) {
      try {
        const view = given ? null : describeNotification(input.kind, input.data, locale)
        const imRes = await sendImMessage({
          title: override.title || view?.title || '',
          text: override.text || view?.body || '',
          linkUrl: linkPath ? appUrl(linkPath) : undefined,
          kind: input.kind,
        })
        if (imRes.skipped) {
          if (imRes.mock) mocked += 1
        } else {
          result.imSent += 1
        }
      } catch (error) {
        failed += 1
        payload.logger?.error({ err: error }, `即时通讯通知发送失败（${input.kind}，${locale}）`)
      }
    }
    // 有一条推失败就记「失败」；推出去了记「已推」；一条也没推出去时，记进发件箱（mock）的记 mock，其余记「跳过」
    result.imDispatched = failed > 0 ? 'failed' : result.imSent > 0 ? 'sent' : mocked > 0 ? 'mock' : 'skipped'
  }
  return result
}

// 管理员测试即时通讯渠道连通性：直接走统一出口 sendImMessage
export const sendTestImNotification = async (actorName: string): Promise<ImSendResult> =>
  sendImMessage({
    title: 'AutoBOM 即时通讯渠道测试',
    text: `由 ${actorName} 触发的连通性测试消息。如果您看到这条消息，说明即时通讯渠道已正常接通。`,
    linkUrl: appUrl('/notifications'),
    kind: 'im_test',
  })

// ── 读取与标已读（都是本人） ──

const own = (user: { id: string }) => ({ recipient: { equals: user.id } })
const unreadClause = { readAt: { exists: false } }

export const countUnreadNotifications = async (payload: Payload, user: { id: string }): Promise<number> =>
  (
    await payload.count({
      collection: 'notifications',
      where: { and: [own(user), unreadClause] },
      overrideAccess: true,
    })
  ).totalDocs

export const NOTIFICATION_PAGE_SIZE = 20
export const NOTIFICATION_MAX_PAGE_SIZE = 50
export type NotificationQuery = { page?: number; limit?: number; unreadOnly?: boolean; category?: NotificationCategory; kind?: NotificationKind }

// 自己的通知，按时间倒序。返回的条目带着按语言渲染好的标题与正文。
// total 是当前筛选下的条数，all 是不分已读未读（受分类筛选时保持总览数）的总数
export const listNotifications = async (
  payload: Payload,
  user: { id: string },
  query: NotificationQuery = {},
  locale: Locale = 'zh',
): Promise<{ items: NotificationItem[]; total: number; all: number; unread: number; page: number; limit: number }> => {
  const limit = Math.min(NOTIFICATION_MAX_PAGE_SIZE, Math.max(1, query.limit || NOTIFICATION_PAGE_SIZE))
  const page = Math.max(1, query.page || 1)
  const unreadOnly = Boolean(query.unreadOnly)
  const clauses: Where[] = [own(user)]
  if (unreadOnly) clauses.push(unreadClause)
  if (query.kind && isNotificationKind(query.kind)) {
    clauses.push({ kind: { equals: query.kind } })
  } else if (query.category && isNotificationCategory(query.category)) {
    clauses.push({ kind: { in: [...NOTIFICATION_KINDS_BY_CATEGORY[query.category]] } })
  }
  const hasNarrowFilter = unreadOnly || Boolean(query.kind) || Boolean(query.category)
  const [result, all, unread] = await Promise.all([
    payload.find({
      collection: 'notifications',
      where: { and: clauses },
      sort: '-createdAt',
      limit,
      page,
      depth: 0,
      overrideAccess: true,
    }),
    hasNarrowFilter ? payload.count({ collection: 'notifications', where: own(user), overrideAccess: true }) : Promise.resolve(null),
    countUnreadNotifications(payload, user),
  ])
  return {
    items: result.docs.map((doc) => toNotificationItem(doc, locale)),
    total: result.totalDocs,
    all: all?.totalDocs ?? result.totalDocs,
    unread,
    page,
    limit,
  }
}

// 标已读：ids 指定几条，或 all 表示自己的全部未读。条件里带着接收人，所以只能改到自己名下的——
// 给别人的通知 ID 也改不动。返回实际改动的条数
export const markNotificationsRead = async (payload: Payload, user: { id: string }, target: { ids?: string[]; all?: boolean }): Promise<number> => {
  const ids = (target.ids || []).filter(Boolean)
  if (!target.all && ids.length === 0) return 0
  const result = await payload.update({
    collection: 'notifications',
    where: { and: [own(user), unreadClause, ...(target.all ? [] : [{ id: { in: ids } }])] },
    data: { readAt: new Date().toISOString() },
    overrideAccess: true,
  })
  if (result.errors.length > 0) throw new Error(result.errors.map((item) => item.message).join('；'))
  return result.docs.length
}

// 保留期：已读超过保留期的通知删掉，天数取系统设置「已读通知保留天数」（默认 90 天）。
// 站内通知不是追溯依据（那是审计日志的事），不必永久保留
export const NOTIFICATION_RETENTION_DAYS = DEFAULT_SYSTEM_SETTINGS.notificationRetentionDays
export const pruneReadNotifications = async (payload: Payload, now: Date = new Date(), retentionDays?: number): Promise<number> => {
  const days = retentionDays ?? (await readSystemSettings(payload)).notificationRetentionDays
  return deleteWhere(payload, 'notifications', {
    readAt: { less_than: new Date(now.getTime() - days * 864e5).toISOString() },
  })
}

// 给邮件正文用：标题、几行文字、一个指向应用内页面的链接（文本与 HTML 两个版本）。链接只指向本应用的对外地址。
// 调用方在「给定语言后返回邮件」的函数里调它（见 NotificationEmailRender），文字按那种语言取词
export const emailBody = (input: { subject: string; lines: string[]; linkPath: string; linkLabel: string }): NotificationEmail => {
  const url = appUrl(input.linkPath)
  return {
    subject: input.subject,
    text: [...input.lines, '', input.linkLabel, url].join('\n'),
    html: [...input.lines.map(emailParagraph), emailLink(url, input.linkLabel)].join(''),
  }
}
