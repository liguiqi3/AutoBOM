import { DEFAULT_LOCALE, type Locale } from '@/i18n/config'
import { countText, translate } from '@/i18n/dictionaries'
import { formatDateTime } from '@/lib/utils/datetime'

// 通知的类型全集与文案渲染。这里是纯函数：既给服务端（通知页、接口、邮件）用，也经 client.ts 给浏览器里的铃铛用。
// 通知记录里只存类型与参数，标题和正文在读取时按界面语言从词典取（键 notif.kind.<类型>），所以六种语言都能显示

export const NOTIFICATION_KINDS = [
  'review_assigned',
  'review_released',
  'review_due_soon',
  'review_overdue',
  'review_comment',
  'review_mention',
  'review_approval_requested',
  'review_approval_approved',
  'review_approval_rejected',
  'bom_import_completed',
  'bom_import_failed',
  'bom_export_completed',
  'bom_ready_for_review',
  'external_sync_completed',
  'external_sync_failed',
  'api_quota_warning',
  'api_quota_exhausted',
  'material_change_requested',
  'material_change_approved',
  'material_change_rejected',
] as const
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number]

export const NOTIFICATION_CATEGORIES = ['jobs', 'review', 'approval', 'reminder', 'api'] as const
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number]

export const NOTIFICATION_KINDS_BY_CATEGORY: Record<NotificationCategory, readonly NotificationKind[]> = {
  jobs: ['bom_import_completed', 'bom_import_failed', 'bom_export_completed', 'external_sync_completed', 'external_sync_failed'],
  review: ['bom_ready_for_review', 'review_assigned', 'review_released', 'review_comment', 'review_mention'],
  approval: [
    'review_approval_requested',
    'review_approval_approved',
    'review_approval_rejected',
    'material_change_requested',
    'material_change_approved',
    'material_change_rejected',
  ],
  reminder: ['review_due_soon', 'review_overdue'],
  api: ['api_quota_warning', 'api_quota_exhausted'],
}

export const isNotificationCategory = (value: unknown): value is NotificationCategory =>
  typeof value === 'string' && (NOTIFICATION_CATEGORIES as readonly string[]).includes(value)

export const categoryOfNotificationKind = (kind: NotificationKind): NotificationCategory => {
  for (const cat of NOTIFICATION_CATEGORIES) {
    if (NOTIFICATION_KINDS_BY_CATEGORY[cat].includes(kind)) return cat
  }
  return 'review'
}

export const isNotificationKind = (value: unknown): value is NotificationKind =>
  typeof value === 'string' && (NOTIFICATION_KINDS as readonly string[]).includes(value)

// 渲染文案要用的参数。各类型用到的子集：
//   review_assigned / review_released   label、customer、name（分派人 / 释放人）、due
//   review_due_soon / review_overdue    label、customer、due、open、unclaimed（没有负责人）、repeat（超期后的每日提醒）
//   review_comment / review_mention     label、customer、ref（行的叫法：位号 / 客户料号 / 行号）、name（评论的人）（阶段 3-4）
//   review_approval_*                  label、customer、name（申请 / 审批的人）、note（驳回原因或通过的说明）（阶段 3-5）
//   bom_import_* / bom_export_* / bom_ready_for_review  label、customer、bomFileId、importJobId、openRows、totalRows、file、note（阶段 5 N5-04）
//   external_sync_completed / external_sync_failed      label、customer、bomFileId、importJobId、totalRows、succeeded、failed、note（v0.36.0）
//   api_quota_warning / api_quota_exhausted              name（密钥名称）、prefix（密钥前缀）、used、limit、level（提醒的阈值百分比）、dueAt（额度恢复时刻）（v0.42.0）
//   material_change_*                                 requestId（申请的 ID，链接据此定位到那一条）、requestType（类型代码 create / update / deprecate / merge，
//                                                     叫法读取时按界面语言取 notif.materialChangeType.<代码>）、code（物料的编码）、duplicateCode（合并申请里重复物料的编码）、
//                                                     name（提交或审批的人）、note（驳回原因）（物料变更申请新建入口这一轮）
export type NotificationData = {
  bomFileId?: string
  importJobId?: string
  rowId?: string
  requestId?: string
  requestType?: string
  code?: string
  duplicateCode?: string
  label?: string
  customer?: string
  dueAt?: string
  openRows?: number
  totalRows?: number
  succeeded?: number
  failed?: number
  file?: string
  name?: string
  unclaimed?: boolean
  repeat?: boolean
  ref?: string
  note?: string
  prefix?: string
  used?: number
  limit?: number
  level?: number
}

export type NotificationTone = 'info' | 'warn' | 'danger' | ''
export type NotificationView = { kind: NotificationKind; tone: NotificationTone; title: string; body: string; link: string }

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
const text = (value: unknown) => (typeof value === 'string' || typeof value === 'number' ? String(value) : '')

const tones: Record<NotificationKind, NotificationTone> = {
  review_assigned: 'info',
  review_released: 'warn',
  review_due_soon: 'warn',
  review_overdue: 'danger',
  review_comment: 'info',
  review_mention: 'warn',
  review_approval_requested: 'warn',
  review_approval_approved: 'info',
  review_approval_rejected: 'danger',
  bom_import_completed: 'info',
  bom_import_failed: 'danger',
  bom_export_completed: 'info',
  bom_ready_for_review: 'warn',
  external_sync_completed: 'info',
  external_sync_failed: 'danger',
  api_quota_warning: 'warn',
  api_quota_exhausted: 'danger',
  material_change_requested: 'warn',
  material_change_approved: 'info',
  material_change_rejected: 'danger',
}

// 通知指向的页面：复核提醒与转化/导出完成直达这份 BOM 的详情；行评论直达复核台里的那一行；失败导入直达任务详情；
// 物料变更申请直达物料数据治理页的「变更申请」页签，并定位到那一条申请
export const notificationLink = (data: unknown) => {
  const params = asRecord(data)
  const bomFileId = text(params.bomFileId)
  if (bomFileId) {
    const rowId = text(params.rowId)
    return rowId ? `/review/${encodeURIComponent(bomFileId)}?row=${encodeURIComponent(rowId)}` : `/bom/${encodeURIComponent(bomFileId)}`
  }
  const importJobId = text(params.importJobId)
  if (importJobId) return `/import-jobs/${encodeURIComponent(importJobId)}`
  const requestId = text(params.requestId)
  if (requestId) return `/materials/governance?tab=requests&focus=${encodeURIComponent(requestId)}`
  return ''
}

// 超期有三句话：第一次、之后的每日提醒、还没有人领取
const bodyKeyOf = (kind: NotificationKind, data: NotificationData) => {
  if (kind === 'review_overdue' && data.unclaimed) return 'notif.kind.review_overdue.bodyUnclaimed'
  if (kind === 'review_overdue' && data.repeat) return 'notif.kind.review_overdue.bodyAgain'
  return `notif.kind.${kind}.body`
}

export const describeNotification = (kind: NotificationKind, data: unknown, locale: Locale = DEFAULT_LOCALE): Omit<NotificationView, 'link'> => {
  const params = asRecord(data)
  const parsed: NotificationData = {
    bomFileId: text(params.bomFileId),
    importJobId: text(params.importJobId),
    rowId: text(params.rowId),
    requestId: text(params.requestId),
    requestType: text(params.requestType),
    code: text(params.code),
    duplicateCode: text(params.duplicateCode),
    label: text(params.label),
    customer: text(params.customer),
    dueAt: text(params.dueAt),
    openRows: typeof params.openRows === 'number' ? params.openRows : undefined,
    totalRows: typeof params.totalRows === 'number' ? params.totalRows : undefined,
    succeeded: typeof params.succeeded === 'number' ? params.succeeded : undefined,
    failed: typeof params.failed === 'number' ? params.failed : undefined,
    file: text(params.file),
    name: text(params.name),
    unclaimed: params.unclaimed === true,
    repeat: params.repeat === true,
    ref: text(params.ref),
    note: text(params.note),
    prefix: text(params.prefix),
    used: typeof params.used === 'number' ? params.used : undefined,
    limit: typeof params.limit === 'number' ? params.limit : undefined,
    level: typeof params.level === 'number' ? params.level : undefined,
  }
  const numberText = (value: number | undefined) => (typeof value === 'number' && Number.isFinite(value) ? String(value) : '')
  // 物料变更申请：类型的叫法按界面语言取（词典里没有这个代码时显示代码本身）；合并申请的对象是主物料与重复物料两条，
  // 并列的编码在中文与日文里用顿号隔开，其余语言用逗号
  const changeTypeKey = `notif.materialChangeType.${parsed.requestType ?? ''}`
  const changeTypeLabel = parsed.requestType ? translate(locale, changeTypeKey) : ''
  const changeCodes = [parsed.code, parsed.duplicateCode].filter(Boolean)
  const values = {
    type: !changeTypeLabel || changeTypeLabel === changeTypeKey ? (parsed.requestType ?? '') : changeTypeLabel,
    target: changeCodes.join(locale === 'zh' || locale === 'ja' ? '、' : ', ') || '—',
    label: parsed.label || '—',
    customer: parsed.customer || '—',
    time: parsed.dueAt ? formatDateTime(parsed.dueAt, locale) : '—',
    open: parsed.openRows ?? 0,
    total: parsed.totalRows ?? 0,
    succeeded: parsed.succeeded ?? 0,
    failed: parsed.failed ?? 0,
    file: parsed.file || '—',
    name: parsed.name || '—',
    ref: parsed.ref || '—',
    note: parsed.note || '—',
    prefix: parsed.prefix || '—',
    used: numberText(parsed.used) || '—',
    limit: numberText(parsed.limit) || '—',
    level: numberText(parsed.level) || '—',
  }
  const fill = (template: string) => template.replace(/\{(\w+)\}/g, (match, key: string) => (key in values ? String(values[key as keyof typeof values]) : match))
  // 正文带数量的那几种（数量的占位符叫 {n}，数的是待处理的行）：数量是 1 时英文、法文、德文取单数那一条（键.one）
  const fillBody = (key: string) => (translate(locale, key).includes('{n}') ? countText(locale, key, values.open, values) : fill(translate(locale, key)))
  return {
    kind,
    tone: tones[kind],
    title: fill(translate(locale, `notif.kind.${kind}`)),
    body: fillBody(bodyKeyOf(kind, parsed)),
  }
}

// 传给浏览器与页面的通知条目：记录本身加上按语言渲染好的标题、正文与链接
export type NotificationItem = {
  id: string
  // 库里存的类型。正常情况下都在 NOTIFICATION_KINDS 里；万一类型下线了，标题直接显示类型名、正文留空
  kind: string
  data: unknown
  link: string
  readAt: string | null
  createdAt: string
  title: string
  body: string
  tone: NotificationTone
}

type NotificationDoc = { id: string; kind: string; data?: unknown; link?: string | null; readAt?: string | null; createdAt: string }

export const toNotificationItem = (doc: NotificationDoc, locale: Locale = DEFAULT_LOCALE): NotificationItem => {
  const link = notificationLink(doc.data) || doc.link || ''
  const readAt = doc.readAt || null
  if (!isNotificationKind(doc.kind)) {
    return { id: doc.id, kind: doc.kind, data: doc.data, link, readAt, createdAt: doc.createdAt, title: doc.kind, body: '', tone: '' }
  }
  const view = describeNotification(doc.kind, doc.data, locale)
  return { id: doc.id, kind: doc.kind, data: doc.data, link, readAt, createdAt: doc.createdAt, title: view.title, body: view.body, tone: view.tone }
}
