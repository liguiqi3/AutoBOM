import { createHmac, randomBytes, sign as cryptoSign, constants as cryptoConstants } from 'node:crypto'

import { mapOAuth2Identity, type OAuth2FieldMapping, type OAuth2Identity } from './oauth2'
import {
  assertAllowedOidcUrl,
  defaultOidcFetch,
  OidcProtocolError,
  oidcTimeoutSignal,
  type OidcFetch,
} from './oidcProtocol'
import { OIDC_TOKEN_TIMEOUT_MS, OIDC_USERINFO_TIMEOUT_MS } from './oidc'

// OAuth 1.0a 协议层（RFC 5849）：给后台配置的那几家通用提供方用。零外部依赖，取数可注入，https 策略与 OIDC 同一套。
// 流程（1.0a，带 oauth_callback 与 oauth_callback_confirmed，堵住 1.0 的会话固定漏洞）：
//   1. POST 临时令牌地址（oauth_callback 签名在内）→ oauth_token + oauth_token_secret（回调确认必须是 true）
//   2. 把用户送去授权地址（oauth_token 带在地址上）
//   3. 用户回来带 oauth_verifier → POST 访问令牌地址（oauth_token + oauth_verifier 签名在内）
//   4. 拿访问令牌取用户信息（签名里带 oauth_token）
// 签名只认 HMAC-SHA1 与 RSA-SHA1；PLAINTEXT 把秘密放进明文传输参数，一律不做（调用方在集合层就配不出来）。
// 临时令牌的秘密不落库：放进发起登录时种下的签名 Cookie（ssoState.ts），绑定回发起登录的那个浏览器。

export { mapOAuth2Identity }
export type { OAuth2FieldMapping, OAuth2Identity }

// RFC 3986 / RFC 5849 §3.6 的百分号编码：只保留 unreserved（字母数字与 -._~），其余逐字节 %XX（大写十六进制）。
// 不能用 encodeURIComponent：它不编码 !'()*，而这五个字符在 RFC 3986 里不在 unreserved 集合里
const OAUTH1_UNRESERVED = /^[A-Za-z0-9\-._~]+$/

export const percentEncodeOauth1 = (value: string): string => {
  let out = ''
  // for…of 按 Unicode 码点遍历：非 BMP 字符保持完整，Buffer 按 UTF-8 转出整段字节——与 §3.6 的按字节编码一致。
  // 孤立代理对（不成对的半个）在 UTF-8 里没有对应字节，会编出替换符（EF BF BD）：这种字符串本来就不该出现在协议参数里
  for (const char of value) {
    if (OAUTH1_UNRESERVED.test(char)) out += char
    else {
      const bytes = Buffer.from(char, 'utf8')
      for (const byte of bytes) out += `%${byte.toString(16).toUpperCase().padStart(2, '0')}`
    }
  }
  return out
}

export interface OAuth1Param {
  name: string
  value: string
}

// 签名基串（§3.4.1）：「METHOD & 编码后的基串 URI & 编码后的参数串」。
// params 是「已解码」的名值对（调用方不得把 oauth_signature 放进来）；本项目的请求把全部协议参数放进
// Authorization 头、请求体不带参数，所以进基串的只有这些 oauth_* 参数。
// 已知的规范偏差：端点地址自带的查询参数没有收进基串（RFC 5849 第 3.4.1.3 节的严格读法要求收进去）——
// 管理员配了带查询串的端点时，严格的提供方会对不上签名回 401；这个场景罕见，先用注释交代清楚。
// 归一化顺序照 RFC 5849 第 3.4.1.3.2 节：先逐个编码名与值，再按编码后的名字升序（同名按编码后的值升序），用 = 与 & 连接
export const buildOAuth1SignatureBaseString = (method: string, url: string, params: OAuth1Param[]): string => {
  const parsed = new URL(url)
  // 基串 URI（RFC 5849 第 3.4.1.2 节）：scheme 与 host 小写；默认端口（http 80 / https 443）去掉，非默认端口保留；路径原样（保留已编码的 %XX）
  const scheme = parsed.protocol.replace(':', '').toLowerCase()
  const host = parsed.hostname.toLowerCase()
  const isDefaultPort = (scheme === 'http' && parsed.port === '80') || (scheme === 'https' && parsed.port === '443')
  const authority = parsed.port === '' || isDefaultPort ? host : `${host}:${parsed.port}`
  const baseUri = `${scheme}://${authority}${parsed.pathname === '' ? '/' : parsed.pathname}`
  const encoded = params.map((param) => ({ name: percentEncodeOauth1(param.name), value: percentEncodeOauth1(param.value) }))
  encoded.sort((a, b) => (a.name === b.name ? (a.value < b.value ? -1 : a.value > b.value ? 1 : 0) : a.name < b.name ? -1 : 1))
  const normalized = encoded.map((param) => `${param.name}=${param.value}`).join('&')
  return `${method.toUpperCase()}&${percentEncodeOauth1(baseUri)}&${percentEncodeOauth1(normalized)}`
}

// HMAC-SHA1（§3.4.2）：key = 编码后的客户端秘密 + '&'（两个秘密缺了也要有它）+ 编码后的令牌秘密；摘要 Base64
export const signOAuth1HmacSha1 = (baseString: string, clientSecret: string, tokenSecret: string): string =>
  createHmac('sha1', `${percentEncodeOauth1(clientSecret)}&${percentEncodeOauth1(tokenSecret)}`).update(baseString, 'utf8').digest('base64')

// RSA-SHA1（§3.4.3）：RSASSA-PKCS1-v1_5 + SHA-1，私钥签名后 Base64
export const signOAuth1RsaSha1 = (baseString: string, privateKeyPem: string): string => {
  const signature = cryptoSign('sha1', Buffer.from(baseString, 'utf8'), {
    key: privateKeyPem,
    padding: cryptoConstants.RSA_PKCS1_PADDING,
  })
  return signature.toString('base64')
}

export type OAuth1SignatureMethod = 'HMAC-SHA1' | 'RSA-SHA1'

// 签一次：按方式挑算法；PLAINTEXT 或别的写法一律拒（集合层配不出来，这里是最后一道闸）
export const signOAuth1 = (method: OAuth1SignatureMethod, baseString: string, secrets: { clientSecret?: string; tokenSecret?: string; rsaPrivateKeyPem?: string }): string => {
  if (method === 'HMAC-SHA1') {
    if (typeof secrets.clientSecret !== 'string') throw new OidcProtocolError('oauth1_signature_failed', 'HMAC-SHA1 需要客户端秘密（Consumer Secret）')
    return signOAuth1HmacSha1(baseString, secrets.clientSecret, secrets.tokenSecret ?? '')
  }
  if (method === 'RSA-SHA1') {
    if (typeof secrets.rsaPrivateKeyPem !== 'string' || secrets.rsaPrivateKeyPem.trim() === '') {
      throw new OidcProtocolError('oauth1_signature_failed', 'RSA-SHA1 需要私钥')
    }
    return signOAuth1RsaSha1(baseString, secrets.rsaPrivateKeyPem)
  }
  throw new OidcProtocolError('oauth1_signature_failed', `不支持的签名方式：${method}`)
}

// Authorization 头（§3.5.1）：OAuth 参数放进头里（realm 不发）。名与值先编码再放进引号
export const oauth1AuthorizationHeader = (params: OAuth1Param[]): string => {
  const encoded = params.map((param) => `${percentEncodeOauth1(param.name)}="${percentEncodeOauth1(param.value)}"`)
  return `OAuth ${encoded.join(', ')}`
}

const oauthProtocolParams = (input: { clientId: string; signatureMethod: OAuth1SignatureMethod; token?: string; callback?: string; verifier?: string; timestamp?: number; nonce?: string }): OAuth1Param[] => {
  const params: OAuth1Param[] = [
    { name: 'oauth_consumer_key', value: input.clientId },
    { name: 'oauth_signature_method', value: input.signatureMethod },
    // 时间戳（秒）与 nonce（§3.3）：nonce 每次请求随机（16 字节十六进制）；用例可注入固定的以便对答案
    { name: 'oauth_timestamp', value: String(input.timestamp ?? Math.floor(Date.now() / 1000)) },
    { name: 'oauth_nonce', value: input.nonce ?? randomBytes(16).toString('hex') },
    { name: 'oauth_version', value: '1.0' },
  ]
  if (input.token) params.push({ name: 'oauth_token', value: input.token })
  if (input.callback) params.push({ name: 'oauth_callback', value: input.callback })
  if (input.verifier) params.push({ name: 'oauth_verifier', value: input.verifier })
  return params
}

export interface OAuth1EndpointSet {
  requestTokenEndpoint: string
  accessTokenEndpoint: string
  userinfoEndpoint: string
}

export interface OAuth1Credentials {
  clientId: string
  signatureMethod: OAuth1SignatureMethod
  clientSecret?: string
  rsaPrivateKeyPem?: string
}

// 响应体的读法：OidcFetch 的形状只约定了 json()；默认 fetch 还有 text()——有就用，
// 没有（替身只实现了 json）就按 JSON 重组
type FetchResponseWithText = Awaited<ReturnType<OidcFetch>> & { text?: () => Promise<string> }

const readResponseText = async (response: FetchResponseWithText): Promise<string> => {
  if (typeof response.text === 'function') return response.text()
  return JSON.stringify(await response.json())
}

// 签好名的 POST：所有协议参数进 Authorization 头，请求体不带 OAuth 参数
// （§3.5.2 的表单方式也可以，但头里带参数最通用——有的提供方不收表单里的 oauth_*）。
// tokenSecret 是参与签名钥匙的令牌秘密（§3.4.2：取临时令牌时为空串，换访问令牌 / 取用户信息时带上）
const signedOAuth1Post = async (
  url: string,
  credentials: OAuth1Credentials,
  extra: { token?: string; callback?: string; verifier?: string; tokenSecret?: string },
  options: { allowLoopbackHttp: boolean; fetchImpl?: OidcFetch; timeoutMs?: number; timestamp?: number; nonce?: string },
): Promise<{ status: number; ok: boolean; text: string }> => {
  assertAllowedOidcUrl(url, options.allowLoopbackHttp, 'oauth1 endpoint')
  const protocolParams = oauthProtocolParams({
    clientId: credentials.clientId,
    signatureMethod: credentials.signatureMethod,
    token: extra.token,
    callback: extra.callback,
    verifier: extra.verifier,
    timestamp: options.timestamp,
    nonce: options.nonce,
  })
  const baseString = buildOAuth1SignatureBaseString('POST', url, protocolParams)
  const signature = signOAuth1(credentials.signatureMethod, baseString, { ...credentials, tokenSecret: extra.tokenSecret ?? '' })
  const doFetch = options.fetchImpl ?? defaultOidcFetch
  let response: FetchResponseWithText
  try {
    response = (await doFetch(url, {
      method: 'POST',
      headers: { authorization: oauth1AuthorizationHeader([...protocolParams, { name: 'oauth_signature', value: signature }]), accept: 'application/json, text/plain' },
      signal: oidcTimeoutSignal(options.timeoutMs ?? OIDC_TOKEN_TIMEOUT_MS),
    })) as FetchResponseWithText
  } catch (error) {
    throw new OidcProtocolError('oauth1_token_request_failed', `OAuth 1.0a 端点请求失败：${error instanceof Error ? error.message : url}`)
  }
  let text = ''
  try {
    text = await readResponseText(response)
  } catch {
    text = ''
  }
  return { status: response.status, ok: response.ok, text }
}

// 签好名的 GET（取用户信息）
const signedOAuth1Get = async (
  url: string,
  credentials: OAuth1Credentials,
  token: string,
  tokenSecret: string,
  options: { allowLoopbackHttp: boolean; fetchImpl?: OidcFetch; timeoutMs?: number; timestamp?: number; nonce?: string },
): Promise<Record<string, unknown>> => {
  assertAllowedOidcUrl(url, options.allowLoopbackHttp, 'user info endpoint')
  const protocolParams = oauthProtocolParams({
    clientId: credentials.clientId,
    signatureMethod: credentials.signatureMethod,
    token,
    timestamp: options.timestamp,
    nonce: options.nonce,
  })
  const baseString = buildOAuth1SignatureBaseString('GET', url, protocolParams)
  const signature = signOAuth1(credentials.signatureMethod, baseString, { ...credentials, tokenSecret })
  const doFetch = options.fetchImpl ?? defaultOidcFetch
  let response: Awaited<ReturnType<OidcFetch>>
  try {
    response = await doFetch(url, {
      method: 'GET',
      headers: { authorization: oauth1AuthorizationHeader([...protocolParams, { name: 'oauth_signature', value: signature }]), accept: 'application/json' },
      signal: oidcTimeoutSignal(options.timeoutMs ?? OIDC_USERINFO_TIMEOUT_MS),
    })
  } catch {
    throw new OidcProtocolError('userinfo_invalid', '用户信息端点请求失败')
  }
  if (!response.ok) throw new OidcProtocolError('userinfo_invalid', `用户信息端点返回 HTTP ${response.status}`)
  let data: unknown
  try {
    data = await response.json()
  } catch {
    throw new OidcProtocolError('userinfo_invalid', '用户信息端点的响应不是合法的 JSON')
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new OidcProtocolError('userinfo_invalid', '用户信息不是 JSON 对象')
  }
  return data as Record<string, unknown>
}

// 表单或 JSON 响应里的令牌对：提供方两样都可能回（OAuth 1.0a 的规范回法是表单）。
// callbackConfirmed 原样带出（true / false / undefined = 提供方没给这个字段）：
// 「明确回 false」在这里就拒（不认回调地址的提供方，后面的 oauth_verifier 没有着落）；
// 「缺失」算不算拒由调用方按响应类型定——临时令牌响应按 RFC 5849 §2.1 必须是 true（fetchOAuth1RequestToken 里拒），
// 访问令牌响应按 §2.3 本来就不带这个字段，不因缺失拒
const parseTokenResponse = (text: string, reason: string): { token: string; tokenSecret: string; callbackConfirmed: boolean | undefined } => {
  let token = ''
  let tokenSecret = ''
  let callbackConfirmed: boolean | undefined
  const trimmed = text.trim()
  if (trimmed.startsWith('{')) {
    try {
      const data = JSON.parse(trimmed) as Record<string, unknown>
      token = typeof data.oauth_token === 'string' ? data.oauth_token : ''
      tokenSecret = typeof data.oauth_token_secret === 'string' ? data.oauth_token_secret : ''
      if (typeof data.oauth_callback_confirmed === 'boolean') callbackConfirmed = data.oauth_callback_confirmed
      if (typeof data.oauth_callback_confirmed === 'string') callbackConfirmed = data.oauth_callback_confirmed === 'true'
    } catch {
      // 落到下面的「取不到令牌」处理
    }
  } else {
    const form = new URLSearchParams(trimmed)
    token = form.get('oauth_token') ?? ''
    tokenSecret = form.get('oauth_token_secret') ?? ''
    const confirmed = form.get('oauth_callback_confirmed')
    if (confirmed !== null) callbackConfirmed = confirmed === 'true'
  }
  if (token === '' || tokenSecret === '') throw new OidcProtocolError(reason, '提供方的令牌响应里没有 oauth_token / oauth_token_secret')
  // 提供方明确说 false（或非 true 的写法）说明它不认回调地址——一律拒；「缺失」的判定在调用方
  if (callbackConfirmed === false) throw new OidcProtocolError('oauth1_callback_not_confirmed', '提供方未确认 oauth_callback（oauth_callback_confirmed 不是 true）')
  return { token, tokenSecret, callbackConfirmed }
}

export interface OAuth1RequestTokenResult {
  token: string
  tokenSecret: string
}

// 第 1 步：取临时令牌（oauth_callback 签名在内；此时还没有令牌秘密，签名钥匙以空串收尾）
export const fetchOAuth1RequestToken = async (
  endpoints: Pick<OAuth1EndpointSet, 'requestTokenEndpoint'>,
  credentials: OAuth1Credentials,
  input: { callbackUrl: string },
  options: { allowLoopbackHttp: boolean; fetchImpl?: OidcFetch; timeoutMs?: number; timestamp?: number; nonce?: string },
): Promise<OAuth1RequestTokenResult> => {
  const response = await signedOAuth1Post(endpoints.requestTokenEndpoint, credentials, { callback: input.callbackUrl, tokenSecret: '' }, options)
  if (!response.ok) throw new OidcProtocolError('oauth1_token_request_failed', `临时令牌端点返回 HTTP ${response.status}`)
  const parsed = parseTokenResponse(response.text, 'oauth1_token_request_failed')
  // RFC 5849 §2.1：临时令牌响应必须明确 oauth_callback_confirmed=true——这是 1.0a 的标志，
  // 后面的 oauth_verifier 全靠它。纯 1.0 的老提供方根本不回这个字段（会固定会话）：一律拒，宁可不支持也不放宽
  if (parsed.callbackConfirmed !== true) {
    throw new OidcProtocolError('oauth1_callback_not_confirmed', '提供方未确认 oauth_callback（oauth_callback_confirmed 不是 true）')
  }
  return { token: parsed.token, tokenSecret: parsed.tokenSecret }
}

// 第 2 步：授权地址（浏览器被送去的地址；oauth_token 带在查询串上）
export const buildOAuth1AuthorizeUrl = (
  authorizationEndpoint: string,
  input: { requestToken: string },
  options: { allowLoopbackHttp: boolean },
): string => {
  const url = assertAllowedOidcUrl(authorizationEndpoint, options.allowLoopbackHttp, 'authorization endpoint')
  url.searchParams.set('oauth_token', input.requestToken)
  return url.toString()
}

// 第 3 步：oauth_verifier 换访问令牌（oauth_token + oauth_verifier 签名在内，钥匙带临时令牌的秘密）
export const exchangeOAuth1AccessToken = async (
  endpoints: Pick<OAuth1EndpointSet, 'accessTokenEndpoint'>,
  credentials: OAuth1Credentials,
  input: { requestToken: string; requestTokenSecret: string; verifier: string },
  options: { allowLoopbackHttp: boolean; fetchImpl?: OidcFetch; timeoutMs?: number; timestamp?: number; nonce?: string },
): Promise<OAuth1RequestTokenResult> => {
  const response = await signedOAuth1Post(
    endpoints.accessTokenEndpoint,
    credentials,
    { token: input.requestToken, verifier: input.verifier, tokenSecret: input.requestTokenSecret },
    options,
  )
  if (!response.ok) throw new OidcProtocolError('oauth1_access_token_failed', `访问令牌端点返回 HTTP ${response.status}`)
  // 访问令牌是提供方新签发的一枚令牌（与临时令牌不是同一个，RFC 5849 §2.3）；这里只核对响应里有完整的令牌对。
  // §2.3 的访问令牌响应不带 oauth_callback_confirmed（那个字段只在临时令牌响应里），缺失不算问题
  const parsed = parseTokenResponse(response.text, 'oauth1_access_token_failed')
  return { token: parsed.token, tokenSecret: parsed.tokenSecret }
}

// 第 4 步：取用户信息并按字段映射整理成身份（映射语义与 OAuth 2 相同，直接复用）
export const fetchOAuth1Userinfo = async (
  endpoints: Pick<OAuth1EndpointSet, 'userinfoEndpoint'>,
  credentials: OAuth1Credentials,
  input: { token: string; tokenSecret: string; providerSlug: string; mapping: OAuth2FieldMapping; trustEmail: boolean },
  options: { allowLoopbackHttp: boolean; fetchImpl?: OidcFetch; timeoutMs?: number; timestamp?: number; nonce?: string },
): Promise<OAuth2Identity> => {
  const raw = await signedOAuth1Get(endpoints.userinfoEndpoint, credentials, input.token, input.tokenSecret, options)
  return mapOAuth2Identity(raw, { providerSlug: input.providerSlug, mapping: input.mapping, trustEmail: input.trustEmail })
}
