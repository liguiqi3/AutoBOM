import type { Payload, PayloadRequest } from 'payload'

import { codeChannelUsable } from '@/lib/messaging'
import { getPayloadClient } from '@/lib/payload'

// 系统设置（Global system-settings，平台蓝图 4.10 / N6-02）的读取入口。
// 配置本身在 platform 模块的 globals/SystemSettings.ts；这里是平台基础设施层的读取器：
// 业务模块（含叶子模块 notify）、路由、页面与 Worker 都经这里取值，不深入 platform 模块内部。
// - 按 slug 读取、不鉴权：维护公告、功能开关本来就要对所有人生效；
// - 进程内缓存 15 秒，保存设置时由 afterChange 钩子清掉（同进程立即生效，Worker 进程最多晚 15 秒）；
// - 读不到（迁移还没跑、库连不上）时按默认值处理，不让页面因此报错。

export type SystemSettingsValues = {
  siteName: string
  // 默认复核时限（小时）：客户没有配置复核时限时用它算截止时间；0 = 不设默认（没有截止时间）
  defaultReviewSlaHours: number
  // 已读通知保留天数
  notificationRetentionDays: number
  enableSelfRegistration: boolean
  // 上传 BOM 时允许自动沿用旧版结论（手工在 BOM 页发起的沿用不受它限制）
  enableAutoCarryOver: boolean
  // 业务事件的即时通讯推送（群机器人）；不影响管理员手动做的连通性测试
  enableImNotifications: boolean
  // 系统维护公告，留空则不显示
  maintenanceNotice: string
  // 数据维护（v0.43.0，平台蓝图 4.10）：对象写进存储之后这么久之内，对账时即使文件库里没有它的记录也不回收——
  // 正在上传的对象先写对象、后登记记录，这会儿把它当孤儿删掉就丢了文件
  orphanObjectGraceDays: number
  // 每日维护时自动回收过了宽限期的孤儿对象；关掉时只扫描、报告，由人在后台的数据维护页点回收
  autoReclaimOrphanObjects: boolean
  // 已派发的任务外箱记录保留天数（0 = 一直保留）
  jobOutboxRetentionDays: number
  // 已送达的 Webhook 投递日志保留天数（0 = 一直保留）
  webhookDeliveryRetentionDays: number
  // 规则发布的仿真门槛（清单第 139 节）：打开后草稿要有一份覆盖当前规则内容、匹配率没有下降超过上限的仿真才能发布
  ruleSimulationGateEnabled: boolean
  // 门槛打开时允许的匹配率下降（百分点，0–100 的整数）
  ruleSimulationMaxRateDrop: number
  // 发布前仿真的固定样本清单（BOM 的 ID，至多 20 份）；非空时仿真默认用它，门槛也只认用它的仿真
  ruleSimulationSampleBomIds: string[]
  // 注册邀请码（资料这一轮）：留空表示不需要；填了之后自助注册必须带对它。给需要控制注册对象的部署用
  registrationInviteCode: string
  // 容量告警阈值（v2.39.0）：连接占用达到多少 % 算警告 / 严重，运维台的容量趋势按它分级
  capacityAlertWarnPct: number
  capacityAlertCriticalPct: number
}

export const SETTING_KEYS = [
  'siteName',
  'defaultReviewSlaHours',
  'notificationRetentionDays',
  'enableSelfRegistration',
  'enableAutoCarryOver',
  'enableImNotifications',
  'maintenanceNotice',
  'orphanObjectGraceDays',
  'autoReclaimOrphanObjects',
  'jobOutboxRetentionDays',
  'webhookDeliveryRetentionDays',
  'ruleSimulationGateEnabled',
  'ruleSimulationMaxRateDrop',
  'ruleSimulationSampleBomIds',
  'registrationInviteCode',
  'capacityAlertWarnPct',
  'capacityAlertCriticalPct',
] as const satisfies readonly (keyof SystemSettingsValues)[]

export const DEFAULT_SYSTEM_SETTINGS: SystemSettingsValues = {
  siteName: 'AutoBOM',
  defaultReviewSlaHours: 0,
  notificationRetentionDays: 90,
  enableSelfRegistration: true,
  enableAutoCarryOver: true,
  enableImNotifications: true,
  maintenanceNotice: '',
  orphanObjectGraceDays: 7,
  autoReclaimOrphanObjects: false,
  jobOutboxRetentionDays: 30,
  webhookDeliveryRetentionDays: 90,
  ruleSimulationGateEnabled: false,
  ruleSimulationMaxRateDrop: 0,
  ruleSimulationSampleBomIds: [],
  registrationInviteCode: '',
  capacityAlertWarnPct: 80,
  capacityAlertCriticalPct: 95,
}

const numberOr = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback)
const boolOr = (value: unknown, fallback: boolean) => (typeof value === 'boolean' ? value : fallback)
const textOr = (value: unknown, fallback: string) => (typeof value === 'string' ? value : fallback)
// 限定范围的整数（含两端）；超出范围、不是整数的一律取默认。宽限期不能用 numberOr：0 或负数落进去就成了「没有宽限期」，
// 对账时什么孤儿对象都可回收
const boundedIntOr = (value: unknown, fallback: number, min: number, max: number) =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : fallback
// 关系数组在文档里是 ID 的数组，也可能是带 id 的对象（读回来带了深度）：一律整理成 ID 字符串
const idsOr = (value: unknown, limit: number) =>
  Array.isArray(value)
    ? [...new Set(value.map((item) => (typeof item === 'object' && item !== null ? String((item as { id?: unknown }).id ?? '') : String(item ?? '')).trim()).filter((id) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)))].slice(0, limit)
    : []

// 把文档（或审计里存的快照）整理成完整的设置：缺的、类型不对的取默认值
export const normalizeSystemSettings = (doc: Record<string, unknown> | null | undefined): SystemSettingsValues => ({
  siteName: textOr(doc?.siteName, '').trim() || DEFAULT_SYSTEM_SETTINGS.siteName,
  defaultReviewSlaHours: numberOr(doc?.defaultReviewSlaHours, DEFAULT_SYSTEM_SETTINGS.defaultReviewSlaHours),
  notificationRetentionDays: numberOr(doc?.notificationRetentionDays, DEFAULT_SYSTEM_SETTINGS.notificationRetentionDays),
  enableSelfRegistration: boolOr(doc?.enableSelfRegistration, DEFAULT_SYSTEM_SETTINGS.enableSelfRegistration),
  enableAutoCarryOver: boolOr(doc?.enableAutoCarryOver, DEFAULT_SYSTEM_SETTINGS.enableAutoCarryOver),
  enableImNotifications: boolOr(doc?.enableImNotifications, DEFAULT_SYSTEM_SETTINGS.enableImNotifications),
  maintenanceNotice: textOr(doc?.maintenanceNotice, ''),
  // 与后台表单的取值范围一致（1–365 天）
  orphanObjectGraceDays: boundedIntOr(doc?.orphanObjectGraceDays, DEFAULT_SYSTEM_SETTINGS.orphanObjectGraceDays, 1, 365),
  autoReclaimOrphanObjects: boolOr(doc?.autoReclaimOrphanObjects, DEFAULT_SYSTEM_SETTINGS.autoReclaimOrphanObjects),
  jobOutboxRetentionDays: numberOr(doc?.jobOutboxRetentionDays, DEFAULT_SYSTEM_SETTINGS.jobOutboxRetentionDays),
  webhookDeliveryRetentionDays: numberOr(doc?.webhookDeliveryRetentionDays, DEFAULT_SYSTEM_SETTINGS.webhookDeliveryRetentionDays),
  ruleSimulationGateEnabled: boolOr(doc?.ruleSimulationGateEnabled, DEFAULT_SYSTEM_SETTINGS.ruleSimulationGateEnabled),
  // 与后台表单的取值范围一致（0–100 的整数）
  ruleSimulationMaxRateDrop: boundedIntOr(doc?.ruleSimulationMaxRateDrop, DEFAULT_SYSTEM_SETTINGS.ruleSimulationMaxRateDrop, 0, 100),
  // 至多 20 份：与一次仿真能带的 BOM 数上限（RULE_SIMULATION_MAX_BOMS）一致
  ruleSimulationSampleBomIds: idsOr(doc?.ruleSimulationSampleBomFiles, 20),
  registrationInviteCode: textOr(doc?.registrationInviteCode, '').trim(),
  capacityAlertWarnPct: boundedIntOr(doc?.capacityAlertWarnPct, DEFAULT_SYSTEM_SETTINGS.capacityAlertWarnPct, 1, 100),
  capacityAlertCriticalPct: boundedIntOr(doc?.capacityAlertCriticalPct, DEFAULT_SYSTEM_SETTINGS.capacityAlertCriticalPct, 1, 100),
})

// 审计里要记的那几项（afterData 与 meta.previous）
export const pickSystemSettings = (doc: Record<string, unknown> | null | undefined): SystemSettingsValues => {
  const full = normalizeSystemSettings(doc)
  return Object.fromEntries(SETTING_KEYS.map((key) => [key, full[key]])) as SystemSettingsValues
}

export const SYSTEM_SETTINGS_SLUG = 'system-settings'
const CACHE_TTL_MS = 15_000

// 注册时勾选的条款版本（资料这一轮）：记在 users.termsVersion。条款文字是 /terms 的静态内容；
// 条款改版就换一个版本号，老账号记录的是他们各自勾选时的版本。改号时要一起改的还有词典里的
// terms.version（i18n/dictionaries，六个语言块各一份，条款页上显示的就是它）——端到端断言取的就是这个常量
export const REGISTER_TERMS_VERSION = '2026-12'

let cache: { value: SystemSettingsValues; expiresAt: number } | null = null

// 保存设置后调用：清掉缓存，下一次读取重新查库
export const invalidateSystemSettings = () => {
  cache = null
}

// options.req：调用方在数据库事务里时带上（集合钩子里收到的 req）——设置从事务里读，看得到事务里刚改、还没提交的值。
// 不带 req 的读取走另一个连接，读不到事务里的改动
export const readSystemSettings = async (
  payload: Pick<Payload, 'findGlobal' | 'logger'>,
  options: { fresh?: boolean; req?: PayloadRequest } = {},
): Promise<SystemSettingsValues> => {
  if (!options.fresh && !options.req && cache && cache.expiresAt > Date.now()) return cache.value
  try {
    // 生成的类型里这个 Global 的文档是具名接口，按通用记录处理
    const doc = (await payload.findGlobal({ slug: SYSTEM_SETTINGS_SLUG, depth: 0, overrideAccess: true, req: options.req })) as unknown as Record<string, unknown>
    const value = normalizeSystemSettings(doc)
    // 事务里读到的值不进缓存：事务可能回滚
    if (!options.req) cache = { value, expiresAt: Date.now() + CACHE_TTL_MS }
    return value
  } catch (error) {
    // 读不到时沿用上一次读到的值，没有就按默认值
    payload.logger?.warn({ err: error }, '系统设置读取失败，暂按默认值处理')
    return cache?.value ?? DEFAULT_SYSTEM_SETTINGS
  }
}

// 给路由、页面与脚本用：自己取 Payload 实例
export const loadSystemSettings = async (options: { fresh?: boolean } = {}): Promise<SystemSettingsValues> =>
  readSystemSettings(await getPayloadClient(), options)

// 自助注册现在开没开：系统设置里开着，并且邮件通道能把验证码送出去（注册后要通过邮件验证邮箱）。
// 没配邮件服务的部署里照常开着的话，访客注册出来的是一个永远验证不了的账号，邮箱还被占着。页面上的注册入口都看这一个判断
export const selfRegistrationOpen = async (): Promise<boolean> =>
  (await loadSystemSettings({ fresh: true })).enableSelfRegistration && codeChannelUsable('email')

// 注册入口现在通到哪些路（资料这一轮）：邮箱验证码的路看邮件通道，手机号 + 短信验证码的路看短信通道，
// 判法与 selfRegistrationOpen 相同（系统设置开着、通道把码送得出去）。inviteRequired：设置里填了注册邀请码，
// 注册表单显示邀请码输入框、注册接口校验它；没填的时候输入框收起、接口也不看
export type RegistrationGate = {
  // 系统设置里是否允许自助注册（打开开关；通道是否可用看下面两项）
  enabled: boolean
  open: boolean
  smsOpen: boolean
  inviteRequired: boolean
}

export const registrationGate = async (): Promise<RegistrationGate> => {
  // 注册入口的开关与邀请码实时读库：管理员在别的实例（或测试进程）改了设置也要立即生效，不沿用 15 秒缓存
  const settings = await loadSystemSettings({ fresh: true })
  const enabled = settings.enableSelfRegistration
  return {
    enabled,
    open: enabled && codeChannelUsable('email'),
    smsOpen: enabled && codeChannelUsable('sms'),
    inviteRequired: enabled && settings.registrationInviteCode.length > 0,
  }
}

// 自助注册的前置条件（清单第 208 节）：运维台与注册页看同一份状态。
// 一条注册路能走通要满足：系统设置里允许自助注册，并且这条路的验证码通道可用（邮箱注册要邮件通道，手机号注册要短信通道）。
// 设置了注册邀请码时注册必须填对；条款每次注册都要勾选（版本号 REGISTER_TERMS_VERSION）
export type RegistrationBlockReason = 'self_registration_disabled' | 'channels_missing'
export type RegistrationPrerequisites = {
  enabled: boolean
  emailChannel: boolean
  smsChannel: boolean
  inviteRequired: boolean
  inviteCodeSet: boolean
  termsVersion: string
  termsUrl: string
  open: boolean
  blockers: RegistrationBlockReason[]
}

export const registrationPrerequisitesOf = (input: {
  enabled: boolean
  emailChannel: boolean
  smsChannel: boolean
  inviteCodeSet: boolean
  termsVersion?: string
}): RegistrationPrerequisites => {
  const open = input.enabled && (input.emailChannel || input.smsChannel)
  const blockers: RegistrationBlockReason[] = []
  if (!input.enabled) blockers.push('self_registration_disabled')
  else if (!open) blockers.push('channels_missing')
  return {
    enabled: input.enabled,
    emailChannel: input.emailChannel,
    smsChannel: input.smsChannel,
    inviteRequired: input.enabled && input.inviteCodeSet,
    inviteCodeSet: input.inviteCodeSet,
    termsVersion: input.termsVersion ?? REGISTER_TERMS_VERSION,
    termsUrl: '/terms',
    open,
    blockers,
  }
}

export const registrationPrerequisites = async (): Promise<RegistrationPrerequisites> => {
  const settings = await loadSystemSettings({ fresh: true })
  return registrationPrerequisitesOf({
    enabled: settings.enableSelfRegistration,
    emailChannel: codeChannelUsable('email'),
    smsChannel: codeChannelUsable('sms'),
    inviteCodeSet: settings.registrationInviteCode.length > 0,
    termsVersion: REGISTER_TERMS_VERSION,
  })
}
