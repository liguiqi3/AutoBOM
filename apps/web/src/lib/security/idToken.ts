import { constants, verify as cryptoVerify, type KeyObject } from 'node:crypto'

import { OidcProtocolError, normalizeOidcIssuer } from './oidcProtocol'

// OIDC ID Token 的校验（RFC 7519 / OpenID Connect Core 3.1.3.7）。
// 之前实现只解码 payload、核对 iss / aud / exp / nonce / sub / email，不验签名——令牌端点被替换、
// 签发方被冒充或配置写错时旧实现会照单全收。现在的规则（全部 fail closed）：
// - 紧凑序列化的 JWS 必须是三段，base64url 严格解码（字符集、长度、无 padding）；令牌上限 64 KB；
// - 头部 alg 只在允许清单里（默认 RS256 / PS256 / ES256，环境变量 OIDC_ID_TOKEN_ALGS 只能缩小）：
//   none 与 HS* 永远不在清单里（令牌是服务端自己去令牌端点取的，客户端侧的 HMAC 密钥不存在）；
//   带 crit 头的一律拒；kid / alg 要与选中的 JWK 一致（见 oidcJwks.ts 的挑选规则）；
// - 签名用 node:crypto 验：RS256（PKCS#1 v1.5）、PS256（PSS，盐长=摘要长）、ES256（ieee-p1363 的 r||s，各 32 字节）；
//   签名长度先于验签核对（RSA 等于模长、ES256 等于 64 字节），DER 包裹的输入在这里被拦下；
// - 声明：iss 等于配置的签发方；aud 含 client_id，多个受众必须带 azp 且等于 client_id，带了 azp 也必须等于 client_id；
//   exp 不早于现在；iat / nbf 不晚于现在 + 60 秒（时钟偏差）；nonce 等于这一次登录生成的；sub 是非空字符串。
// email / email_verified / name 不在这里判定归属，由 oidc.ts 的 collectOidcIdentity 与身份域的服务处理。

export const OIDC_ID_TOKEN_MAX_BYTES = 64 * 1024
export const DEFAULT_OIDC_ID_TOKEN_ALGS: readonly string[] = ['RS256', 'PS256', 'ES256']
// iat / nbf 允许的时钟偏差：提供方与应用的时钟差一点不该把人挡在门外，60 秒是常见的宽限度
export const OIDC_CLOCK_SKEW_SEC = 60

export interface OidcKeySelection {
  key: KeyObject
  expectedSignatureBytes: number
}

export type OidcKeyResolver = (kid: string | undefined, alg: string) => Promise<OidcKeySelection>

export interface OidcIdTokenVerificationInput {
  issuerUrl: string
  clientId: string
  nonce: string
  allowedAlgs: readonly string[]
  nowSec?: number
  resolveKey: OidcKeyResolver
}

export interface VerifiedOidcIdToken {
  header: Record<string, unknown>
  claims: Record<string, unknown>
  // users.oidc_subject 的存值（${iss}|${sub}），iss 与历史实现一致地做了去尾斜杠归一
  subjectKey: string
  sub: string
}

// base64url 严格解码：只认 [A-Za-z0-9_-]、长度对得上字节数、不许带 padding。
// Buffer.from(…, 'base64url') 会静默忽略非法字符，所以先手工校验再解码，解码长度不符再拒一次
const strictBase64UrlDecode = (value: string, what: string): Buffer => {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new OidcProtocolError('id_token_malformed', `${what} 不是严格的 base64url`)
  if (value.length % 4 === 1) throw new OidcProtocolError('id_token_malformed', `${what} 的 base64url 长度不合法`)
  const decoded = Buffer.from(value, 'base64url')
  if (decoded.length !== Math.floor((value.length * 3) / 4)) throw new OidcProtocolError('id_token_malformed', `${what} 解码长度不符`)
  return decoded
}

const parseJsonPart = <T>(bytes: Buffer, what: string): T => {
  let parsed: unknown
  try {
    parsed = JSON.parse(bytes.toString('utf8'))
  } catch {
    throw new OidcProtocolError('id_token_malformed', `${what} 不是合法的 JSON`)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new OidcProtocolError('id_token_malformed', `${what} 不是 JSON 对象`)
  }
  return parsed as T
}

// 环境变量 OIDC_ID_TOKEN_ALGS（逗号分隔）与默认清单的交集：只能缩小不能放开。
// 交出来是空的（比如只填了 HS256）就等于「没有任何算法可用」，每一条令牌都会被拒——这是配置错误时的 fail closed，
// 就绪检查（oidc.ts 的 oidcReadiness）会把这类配置标成 config_invalid
export const resolveAllowedIdTokenAlgs = (envValue: string | undefined): string[] => {
  if (!envValue || !envValue.trim()) return [...DEFAULT_OIDC_ID_TOKEN_ALGS]
  const requested = envValue
    .split(',')
    .map((value) => value.trim().toUpperCase())
    .filter((value) => value !== '')
  const allowed = DEFAULT_OIDC_ID_TOKEN_ALGS.filter((alg) => requested.includes(alg))
  // 保留请求的顺序，便于排查；重复项去掉
  const ordered = requested.filter((alg, index) => allowed.includes(alg) && requested.indexOf(alg) === index)
  return ordered
}

// 时间类声明：必须是 JSON 数字（不接受字符串），iat / nbf 不晚于现在 + 60 秒
const checkTimestampClaim = (claims: Record<string, unknown>, field: 'iat' | 'nbf', nowSec: number): void => {
  const value = claims[field]
  if (value === undefined) return
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new OidcProtocolError('id_token_claims', `${field} 不是数字`)
  if (value > nowSec + OIDC_CLOCK_SKEW_SEC) throw new OidcProtocolError('id_token_claims', `${field} 在未来`)
}

export const verifyOidcIdToken = async (idToken: string, input: OidcIdTokenVerificationInput): Promise<VerifiedOidcIdToken> => {
  if (typeof idToken !== 'string' || idToken === '') throw new OidcProtocolError('id_token_missing')
  if (Buffer.byteLength(idToken, 'utf8') > OIDC_ID_TOKEN_MAX_BYTES) throw new OidcProtocolError('id_token_too_long')

  // 紧凑 JWS：恰好三段、没有空段（alg=none 的令牌第三段为空，在这里就被拦下）
  const parts = idToken.split('.')
  if (parts.length !== 3 || parts.some((part) => part === '')) {
    throw new OidcProtocolError('id_token_malformed', 'ID Token 不是三段的紧凑 JWS')
  }
  const [headPart, payloadPart, signaturePart] = parts as [string, string, string]
  const headerBytes = strictBase64UrlDecode(headPart, '头部')
  const payloadBytes = strictBase64UrlDecode(payloadPart, '载荷')
  const signatureBytes = strictBase64UrlDecode(signaturePart, '签名')

  const header = parseJsonPart<Record<string, unknown>>(headerBytes, '头部')
  const alg = header.alg
  if (typeof alg !== 'string' || !input.allowedAlgs.includes(alg)) {
    // alg 不在允许清单里：none、HS* 与一切没放开的算法都在这一步拒掉（先于取密钥，不给伪造的头部挑钥匙的机会）
    throw new OidcProtocolError('id_token_alg_not_allowed', `alg=${String(alg)}`)
  }
  // crit（RFC 7516 的关键头扩展）：本实现不支持任何扩展头，声明了 crit 就说明对方期望我们理解额外的处理，直接拒
  if ('crit' in header) throw new OidcProtocolError('id_token_crit_header')
  const kid = typeof header.kid === 'string' && header.kid !== '' ? header.kid : undefined

  // 选密钥并验签。签名长度先核对（与模长或 64 字节不等直接拒，不给 BER/DER 怪输入进解析的机会），再交给 crypto.verify
  const { key, expectedSignatureBytes } = await input.resolveKey(kid, alg)
  if (signatureBytes.length !== expectedSignatureBytes) {
    throw new OidcProtocolError('id_token_signature_format', `签名长度 ${signatureBytes.length}，期望 ${expectedSignatureBytes}`)
  }
  const signedInput = Buffer.from(`${headPart}.${payloadPart}`, 'utf8')
  let signatureValid = false
  try {
    // crypto.verify 的参数顺序是 (算法, 数据, 密钥, 签名)；dsaEncoding 是密钥选项（ES256 的 r||s 用 ieee-p1363 定长格式）
    if (alg === 'RS256') {
      signatureValid = cryptoVerify('sha256', signedInput, key, signatureBytes)
    } else if (alg === 'PS256') {
      signatureValid = cryptoVerify(
        'sha256',
        signedInput,
        { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST },
        signatureBytes,
      )
    } else if (alg === 'ES256') {
      signatureValid = cryptoVerify('sha256', signedInput, { key, dsaEncoding: 'ieee-p1363' }, signatureBytes)
    }
  } catch {
    // crypto.verify 对个别坏输入会抛错（比如密钥类型与算法不符）：按验签不过处理
    signatureValid = false
  }
  if (!signatureValid) throw new OidcProtocolError('id_token_signature', '签名验证未通过')

  const claims = parseJsonPart<Record<string, unknown>>(payloadBytes, '载荷')
  const nowSec = input.nowSec ?? Math.floor(Date.now() / 1000)

  // iss：必须等于配置的签发方（去尾斜杠比较，与历史存值一致）
  const iss = typeof claims.iss === 'string' ? claims.iss : ''
  if (!iss || normalizeOidcIssuer(iss) !== normalizeOidcIssuer(input.issuerUrl)) {
    throw new OidcProtocolError('id_token_claims', 'iss 与配置的签发方不一致')
  }

  // aud：必须包含 client_id；多个受众必须带 azp 且等于 client_id；带了 azp 也必须等于 client_id
  const aud = claims.aud
  const audList = typeof aud === 'string' ? [aud] : Array.isArray(aud) ? aud.map((value) => String(value)) : []
  if (audList.length === 0 || !audList.includes(input.clientId)) {
    throw new OidcProtocolError('id_token_claims', 'aud 不含配置的 client_id')
  }
  const azp = claims.azp
  if (azp !== undefined) {
    if (typeof azp !== 'string' || azp !== input.clientId) throw new OidcProtocolError('id_token_claims', 'azp 与 client_id 不一致')
  } else if (audList.length > 1) {
    throw new OidcProtocolError('id_token_claims', 'aud 有多个受众但没有 azp')
  }

  // exp：不早于现在（与历史实现一致：exp <= now 即过期）
  const exp = claims.exp
  if (typeof exp !== 'number' || !Number.isFinite(exp) || exp <= nowSec) {
    throw new OidcProtocolError('id_token_claims', 'exp 缺失、不是数字或已过期')
  }
  checkTimestampClaim(claims, 'iat', nowSec)
  checkTimestampClaim(claims, 'nbf', nowSec)

  // nonce：必须等于这一次登录（state Cookie 里存的那一次）生成的值
  if (typeof claims.nonce !== 'string' || claims.nonce !== input.nonce) {
    throw new OidcProtocolError('id_token_claims', 'nonce 不匹配')
  }

  // sub：非空字符串
  const sub = claims.sub
  if (typeof sub !== 'string' || sub.trim() === '') throw new OidcProtocolError('id_token_claims', 'sub 缺失或为空')

  return {
    header,
    claims,
    sub,
    subjectKey: `${normalizeOidcIssuer(iss)}|${sub}`,
  }
}
