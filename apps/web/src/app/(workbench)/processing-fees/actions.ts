'use server'

// 加工费规则库页面的操作（清单第 197 节）。放在 Server Actions 而不是 /api 路由上：这些操作只给工作台页面用，
// 不对集成方开放（开放接口这一轮明确不加），而应用自己的每个 /api 路由都要在文档站点名（routeDocs 守护）——
// 文档站这一轮由主流程统一写，先把操作走 Server Actions，之后要开放再挪到路由上。
// 每个动作自带鉴权（Next.js 的官方生产清单：不能只靠页面级的判定）：读的动作核对 fees.read，写的核对 fees.manage
// （processingFee 模块服务里的 requirePermission 保留，两层都在）；门槛（发布前至少一条基线、发布后不可改）与审计在服务里。
// 预期的失败作为返回值带回（{ ok: false, message }）：Server Action 抛错的话生产环境的 Next.js 会把 message 掩成通用句，
// 页面读不到拒绝原因；意外的错误不回原文——记日志、落接口错误记录，回通用文案与追踪号（lib/utils/http.ts 的统一出口同一套做法）。
// 文案按调用方界面的语言取词（客户端从 i18n 上下文把 locale 传进来），经 localizeApiMessage 查接口报错词典

import { randomBytes } from 'node:crypto'

import type { ProcessingFeeList } from '@autobom/core'
import type { Payload } from 'payload'

import { localizeApiMessage } from '@/i18n/apiMessages'
import type { Locale } from '@/i18n/config'
import { translate } from '@/i18n/dictionaries'
import { can, deniedMessage, type Actor } from '@/lib/access/policy'
import type { Permission } from '@/lib/access/permissions'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { recordRequestError } from '@/lib/errors/record'
import { getPayloadClient } from '@/lib/payload'
import {
  ProcessingFeeError,
  applyUniformUplift,
  createDraftFrom,
  getFeeListById,
  publishFeeList,
  registerKnownFeeCodes,
  replaceDraftContent,
  setFeeCodeMap,
  type DraftContent,
} from '@/modules/processingFee'

// 动作的统一返回值：可序列化。ok 为 false 时 message 是已经按语言取好的整句，页面直接显示
export type FeeActionResult<T> = ({ ok: true } & T) | { ok: false; message: string }

// 每个动作都过的两道关：登录、权限点。过了才跑服务；服务抛的预期失败（4xx）在下面接住换成返回值。
// 登录态的缺失维持原口径向上抛（页面同样处理）；拿数据库连接与跑服务放进同一层接住——
// 连接拿不到（库不可用）与动作里的意外错误同一套处理：记日志、落接口错误记录，回通用文案与追踪号
const withPermission = async <T extends Record<string, unknown>>(
  permission: Permission,
  locale: Locale,
  run: (payload: Payload, user: Actor) => Promise<T>,
): Promise<FeeActionResult<T>> => {
  const user = await requireAuthenticatedUser()
  try {
    const payload = await getPayloadClient()
    if (!can(user, permission)) return { ok: false, message: localizeApiMessage(deniedMessage(permission), locale).text }
    return { ok: true, ...(await run(payload, user)) }
  } catch (error) {
    return await failureOf(error, locale)
  }
}

// 预期的失败（ProcessingFeeError 的 4xx：发布门槛、只认草稿、权限这类）按语言取词带回；
// 其余按意外错误处理：原文里可能有 SQL、内部路径，不回给页面——记日志并落接口错误记录（运维台凭追踪号查得到），
// 回通用文案与追踪号。lib/utils/http.ts 的 internalErrorResponse 对路由是同一套做法；Server Action 拿不到请求对象，
// 落库的那条不带方法与路径，追踪号在日志里对得上
const failureOf = async (error: unknown, locale: Locale): Promise<{ ok: false; message: string }> => {
  if (error instanceof ProcessingFeeError && error.status >= 400 && error.status < 500) {
    return { ok: false, message: localizeApiMessage(error.message, locale).text }
  }
  const requestId = randomBytes(6).toString('hex').toUpperCase()
  console.error(`[fee-action] internal error ${requestId}`, error)
  await recordRequestError({ requestId, error, status: 500 })
  return { ok: false, message: translate(locale, 'common.internalError').replace('{id}', requestId) }
}

export const createDraftAction = async (input: { locale: Locale; fromId?: string; version?: string; note?: string }): Promise<FeeActionResult<{ id: string; version: string }>> =>
  withPermission('fees.manage', input.locale, async (payload, user) => createDraftFrom(payload, { from: input.fromId ?? 'active', user, version: input.version, note: input.note }))

export const replaceDraftContentAction = async (input: { locale: Locale; id: string; content: DraftContent }): Promise<FeeActionResult<{ id: string }>> =>
  withPermission('fees.manage', input.locale, async (payload, user) => replaceDraftContent(payload, { id: input.id, content: input.content, user }))

export const upliftAction = async (input: { locale: Locale; id: string; perPieceCNY: number; reason: string }): Promise<FeeActionResult<{ id: string; upliftPerPieceCNY: number }>> =>
  withPermission('fees.manage', input.locale, async (payload, user) => applyUniformUplift(payload, { id: input.id, perPieceCNY: input.perPieceCNY, reason: input.reason, user }))

export const publishAction = async (input: { locale: Locale; id: string }): Promise<FeeActionResult<{ id: string; version: string; archived: string | null }>> =>
  withPermission('fees.manage', input.locale, async (payload, user) => publishFeeList(payload, { id: input.id, user }))

export const registerCodesAction = async (input: { locale: Locale; keys: string[] }): Promise<FeeActionResult<{ registered: string[]; skipped: number }>> =>
  withPermission('fees.manage', input.locale, async (payload, user) => registerKnownFeeCodes(payload, { keys: input.keys, user }))

export const setFeeCodeMapAction = async (input: { locale: Locale; key: string; ruleId: string; note?: string }): Promise<FeeActionResult<{ id: string; key: string }>> =>
  withPermission('fees.manage', input.locale, async (payload, user) => setFeeCodeMap(payload, { key: input.key, ruleId: input.ruleId, note: input.note, user }))

// 版本明细（页面上点开一个版本时按需取）：读的动作核对 fees.read——没有这个权限点的账号带上任意版本的 id
// 调这个动作也拿不到基线金额、检查项与上调，回的是与页面无权限卡同一句拒绝
export const loadFeeVersionAction = async (input: { locale: Locale; id: string }): Promise<FeeActionResult<{ id: string; list: ProcessingFeeList }>> =>
  withPermission('fees.read', input.locale, async (payload) => getFeeListById(payload, input.id))
