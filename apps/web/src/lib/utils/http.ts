import { randomBytes } from 'node:crypto'

import { ZodError } from 'zod'

import { localizeApiMessage } from '@/i18n/apiMessages'
import type { Locale } from '@/i18n/config'
import { translate } from '@/i18n/dictionaries'
import { getLocale } from '@/i18n/server'
import { recordRequestError } from '@/lib/errors/record'

import { statusCodeOf, type FailurePlan } from './errors'

// 路由从这一个入口取有意为之的失败（PublicError）与统一处理（handleRouteError）；
// 服务里从 lib/utils/errors 引 PublicError——那个文件不带上 Next 与词典，Worker 与脚本也可以引
export { PublicError } from './errors'

export const jsonOk = (data: Record<string, unknown> = {}, init?: ResponseInit) =>
  Response.json({ success: true, ...data }, init)

// 接口报错按请求的语言 cookie 取词（见 i18n/apiMessages）。
// 各路由均为 `return jsonError(...)`，这里返回 Promise 对调用点透明；读取语言失败时按中文返回。
// 同时服务 Payload 后台的路由把已经算好的语言传进来（getAdminAwareLocale）：后台的语言 cookie 与工作台的不一定是同一种。
// 第五个参数是响应头与额外的顶层字段：开放接口的失败要带着限流头回，两步验证那一步要回 requires2FA（与 pendingToken）。
// 不引 Next 与词典的小函数算好的失败（认证限流、两步验证）整个交给第一个参数：jsonError(plan)。
// 2026-12-11 之前这些地方是自己拼的响应（Response.json({ success: false, message })），词典里收了译文，运行时却取不到，
// 五种语言下都是中文——守护不许再出现这种写法（i18n/apiMessages.test.ts）
export const jsonError = async (
  message: string | FailurePlan,
  status = 400,
  details?: unknown,
  locale?: Locale,
  init: { headers?: Record<string, string>; extra?: Record<string, unknown> } = {},
): Promise<Response> => {
  const plan: FailurePlan = typeof message === 'string' ? { message, status, headers: init.headers, extra: init.extra } : message
  const resolved = locale ?? (await getLocale().catch(() => 'zh' as const))
  const { text } = localizeApiMessage(plan.message, resolved)
  // 额外的字段放在前面：success、文案与明细不被它顶掉
  return Response.json({ ...plan.extra, success: false, message: text, details }, { status: plan.status, headers: plan.headers })
}

export const parseRequestJSON = async (request: Request) => {
  try {
    return await request.json()
  } catch {
    return {}
  }
}

export type JsonBodyResult = { ok: true; body: unknown } | { ok: false; response: Response }

// 公开错误（例如每日转化额度超限）：把 code、明细与建议等待的秒数一起回给调用方，调用方不必解析文案。
// 只有明确标了 expose 的错误才带 code 与明细——别的错误对象上挂的数据（内部校验信息之类）不外泄；
// 5xx 也只有这一类才回文案（PublicError 给了 code 时置 expose，上游系统不可用这类原因要给管理员看）
export interface PublicRouteError {
  status: number
  code: string
  expose: true
  details?: Record<string, unknown>
  retryAfterSec?: number
}

const isPublicRouteError = (error: unknown): error is PublicRouteError => {
  if (typeof error !== 'object' || error === null) return false
  const candidate = error as Partial<PublicRouteError>
  return candidate.expose === true && typeof candidate.code === 'string' && typeof candidate.status === 'number'
}

// 请求体超过上限时的失败响应（readJsonBody 用）
const tooLargeBody = (maxBytes: number, headers?: Record<string, string>) =>
  jsonError(`请求体超过限制（${Math.round(maxBytes / 1024 / 1024)} MB）。`, 413, undefined, undefined, { headers })

// 读 JSON 请求体并限制体积（Headless 的异步接口共用）：超过上限 413、不是合法 JSON 400，都带上调用方给的响应头（限流头），
// 文案与别的失败一样按语言取词；读取成功时交给调用方做字段校验。先看 Content-Length 再按实际字节数复核，没有声明长度的请求也拦得住
export const readJsonBody = async (
  request: Request,
  options: { maxBytes: number; headers?: Record<string, string> },
): Promise<JsonBodyResult> => {
  if (Number(request.headers.get('content-length') || '0') > options.maxBytes) {
    return { ok: false, response: await tooLargeBody(options.maxBytes, options.headers) }
  }
  const rawBody = await request.text()
  if (Buffer.byteLength(rawBody, 'utf8') > options.maxBytes) return { ok: false, response: await tooLargeBody(options.maxBytes, options.headers) }
  if (!rawBody) return { ok: true, body: {} }
  try {
    return { ok: true, body: JSON.parse(rawBody) }
  } catch {
    return { ok: false, response: await jsonError('请求体不是合法的 JSON。', 400, undefined, undefined, { headers: options.headers }) }
  }
}

// 意外错误（数据库、依赖服务、代码缺陷）：原文里可能有 SQL、内部路径之类的信息，不回给调用方。
// 服务端按追踪号记一条日志，调用方拿到通用文案与这个追踪号（响应体的 requestId、响应头 x-request-id），报障时凭它在日志里找到原始错误；
// 带上请求对象时还会落库（lib/errors/record.ts：哪个接口、什么时候、什么原因），运维台凭追踪号查得到。
// 落库限时且永不抛出，等不到也照常回响应
export const internalErrorResponse = async (error: unknown, locale?: Locale, request?: Request): Promise<Response> => {
  const requestId = randomBytes(6).toString('hex').toUpperCase()
  console.error(`[api] internal error ${requestId}`, error)
  await recordRequestError({ requestId, error, request }).catch((recordError: unknown) => {
    // 记录器自己保证不抛；真抛了也不能耽误回响应
    console.error(`[api] request error ${requestId} not recorded (the recorder threw)`, recordError)
  })
  const resolved = locale ?? (await getLocale().catch(() => 'zh' as const))
  const message = translate(resolved, 'common.internalError').replace('{id}', requestId)
  return Response.json(
    { success: false, message, code: 'internal_error', requestId },
    { status: 500, headers: { 'x-request-id': requestId } },
  )
}

// 路由的失败统一从这里出去。三类：
//   公开错误（expose，带 code）        文案、状态码、code、明细与 Retry-After 原样回——额度、限流，以及给了 code 的 5xx（上游系统不可用这类）
//   其余 4xx（含 Payload 的错误）      文案按状态码回；消息含 not found 的一律 404「资源不存在」
//   其余（没有状态码，或 5xx 没标 expose）  意外错误，见 internalErrorResponse
// 第二个参数是语言（后台的路由把自己算好的语言传进来），第三个参数是请求对象：路由一律传，意外错误落库时才知道是哪个接口
export const handleRouteError = async (error: unknown, locale?: Locale, request?: Request): Promise<Response> => {
  if (error instanceof ZodError) {
    return jsonError('请求参数不合法', 422, error.flatten(), locale)
  }

  const message = error instanceof Error ? error.message : '服务处理失败'
  const status = statusCodeOf(error)
  if (status === undefined || status < 400 || (status >= 500 && !isPublicRouteError(error))) {
    return internalErrorResponse(error, locale, request)
  }

  if (isPublicRouteError(error)) {
    const response = await jsonError(message, status, error.details ?? {}, locale)
    const body = (await response.json()) as Record<string, unknown>
    const headers = new Headers(response.headers)
    if (error.retryAfterSec && error.retryAfterSec > 0) {
      headers.set('Retry-After', String(Math.ceil(error.retryAfterSec)))
    }
    // code 放在响应体顶层（紧跟 success / message），SDK 按 code 分辨，不必解析文案
    return Response.json({ ...body, code: error.code }, { status, headers })
  }

  if (/not found/i.test(message)) {
    return jsonError('资源不存在', 404, undefined, locale)
  }

  return jsonError(message, status, undefined, locale)
}
