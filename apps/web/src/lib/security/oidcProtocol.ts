import { randomBytes } from 'node:crypto'

import type { FailurePlan } from '@/lib/utils/errors'

// OIDC 协议层各文件（oidcDiscovery / oidcJwks / idToken / oidc）共用的底层件：
// 1. OidcProtocolError：协议层的失败（验签不过、拿不到 JWKS、发现文档不对、URL 不合 https 策略）。
//    reason 是给服务端日志看的原因类别（不含令牌、断言与邮箱），对外一律回通用文案（见 oidcProtocolFailure）。
// 2. https 策略：企业登录涉及的每一个地址（发现文档、授权、令牌、JWKS、userinfo）只允许 https；
//    本机回环地址上的 http 只在非生产或用例里放行——调用方显式传 allowLoopbackHttp，绝不按环境猜。
// 3. oidcProtocolFailure：把协议层失败换算成「已经算好的失败」（503、通用文案、追踪号），路由用 jsonError 渲染。
//    文案是常量（本文件），词典里收了六种语言（i18n/apiMessages.ts 与 apiMessagesFour.ts），运行时经 jsonError 取词。

// 对外的通用文案：协议层失败对使用者只回这一句，具体原因进服务端日志。
// 改这句时同步改 i18n/apiMessages.ts（英文）与 i18n/apiMessagesFour.ts（日、法、德、韩）
export const OIDC_PROVIDER_UNAVAILABLE_MESSAGE = '企业登录暂时不可用，请联系管理员。'

// 对外的错误码：响应体顶层带回，管理员凭它分辨「企业登录不可用」与其它失败
export const OIDC_UNAVAILABLE_ERROR_CODE = 'oidc_unavailable'

export class OidcProtocolError extends Error {
  // 原因类别（给日志与就绪检查）：id_token_malformed / id_token_alg_not_allowed / id_token_crit_header /
  // id_token_signature_format / id_token_signature / id_token_claims / id_token_too_long / id_token_missing /
  // jwks_unavailable / jwks_unknown_kid / jwks_key_unusable / discovery_unavailable / discovery_issuer_mismatch /
  // insecure_endpoint / endpoint_missing / userinfo_sub_mismatch / userinfo_invalid / token_exchange_failed
  readonly reason: string

  constructor(reason: string, detail?: string) {
    // detail 只进服务端日志与测试断言，绝不回给调用方
    super(detail ? `${reason}: ${detail}` : reason)
    this.name = 'OidcProtocolError'
    this.reason = reason
  }
}

// 取数函数的形状：与全局 fetch 的 Response 结构兼容，测试可以注入替身。headers 供 JWKS 读 Cache-Control
export type OidcFetch = (
  input: string,
  init?: RequestInit,
) => Promise<{ ok: boolean; status: number; headers: { get(name: string): string | null }; json: () => Promise<unknown> }>

// 默认取数：全局 fetch（Node 的实现自带 AbortSignal 超时支持）。包一层是为了把形状对齐到 OidcFetch
export const defaultOidcFetch: OidcFetch = (input, init) => fetch(input, init)

// 取数超时：AbortController + 定时器（不用 AbortSignal.timeout，jsdom 的全局 AbortSignal 上未必有它）。
// 到点未完成就中止请求，调用方按「不可用」处理（fail closed）
export const oidcTimeoutSignal = (timeoutMs: number): AbortSignal => {
  const controller = new AbortController()
  setTimeout(() => controller.abort(), timeoutMs)
  return controller.signal
}

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

// 本机回环地址：发现文档、令牌端点这些地址在测试里用 127.0.0.1 的 http 假提供方，只有这里放行 http
export const isLoopbackOidcUrl = (url: URL): boolean => LOOPBACK_HOSTNAMES.has(url.hostname.toLowerCase())

// 该地址是否合 https 策略：https 一律可以；http 只在「回环地址 + 调用方显式放行」时可以
export const isAllowedOidcUrl = (rawUrl: string, allowLoopbackHttp: boolean): boolean => {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return false
  }
  if (parsed.protocol === 'https:') return true
  if (parsed.protocol === 'http:' && allowLoopbackHttp && isLoopbackOidcUrl(parsed)) return true
  return false
}

// 语法错误与不合 https 策略的地址一律按协议失败处理（fail closed）：调用方要么换 https，要么在非生产/用例里显式放行回环
export const assertAllowedOidcUrl = (rawUrl: string, allowLoopbackHttp: boolean, what: string): URL => {
  if (!isAllowedOidcUrl(rawUrl, allowLoopbackHttp)) {
    throw new OidcProtocolError('insecure_endpoint', `${what} 必须使用 https${allowLoopbackHttp ? '' : '（本机回环地址的 http 也只在显式放行时可用）'}`)
  }
  return new URL(rawUrl)
}

// iss 这类取值的统一写法：去掉结尾的斜杠再比较（与历史存值保持一致；OIDC 规范要求精确相等，这里放宽结尾斜杠）
export const normalizeOidcIssuer = (issuer: string): string => issuer.replace(/\/+$/, '')

// 协议层失败 → 「已经算好的失败」。生成一个追踪号并在服务端记一条不含敏感信息的日志：
// 只有原因类别与追踪号，不写令牌、断言、邮箱或提供方的原始报错。路由用 jsonError(plan) 渲染，
// 响应体顶层带 code（oidc_unavailable）与 requestId，运维凭追踪号对得上日志
export const oidcProtocolFailure = (error: OidcProtocolError): FailurePlan => {
  const requestId = randomBytes(6).toString('hex').toUpperCase()
  console.warn(`[oidc] 拒绝登录（${error.reason}）requestId=${requestId}`)
  return {
    status: 503,
    message: OIDC_PROVIDER_UNAVAILABLE_MESSAGE,
    extra: { code: OIDC_UNAVAILABLE_ERROR_CODE, requestId },
  }
}
