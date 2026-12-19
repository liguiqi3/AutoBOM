import { createPublicKey, type JsonWebKey as NodeJsonWebKey, type KeyObject } from 'node:crypto'

import { OidcProtocolError, assertAllowedOidcUrl, defaultOidcFetch, oidcTimeoutSignal, type OidcFetch } from './oidcProtocol'

// JWKS（JSON Web Key Set，RFC 7517）取数与密钥挑选：
// - 从 jwks_uri（发现文档给的，或环境变量 OIDC_JWKS_URI 显式配置的）取公钥表；
// - 超时 10 秒；进程内缓存：默认 15 分钟，响应带 Cache-Control: max-age 时用它，下限 5 分钟、上限 1 小时；
// - 遇到不认识的 kid 由调用方（oidc.ts 的验签流程）带 force 重新取一次；
// - 只认公钥：带 d 等私有成分的 JWK 直接不进候选（就算它 kid 对得上也不用）——验签只该用公钥，
//   JWKS 里出现私钥说明提供方配错了，用它等于把判定权交给不可信的一侧。
// clearOidcJwksCache() 给用例与运维清缓存用。

export const OIDC_JWKS_TIMEOUT_MS = 10_000
export const OIDC_JWKS_DEFAULT_TTL_MS = 15 * 60_000
export const OIDC_JWKS_MIN_TTL_MS = 5 * 60_000
export const OIDC_JWKS_MAX_TTL_MS = 60 * 60_000

export interface OidcJwk {
  kid?: unknown
  kty?: unknown
  use?: unknown
  alg?: unknown
  key_ops?: unknown
  n?: unknown
  e?: unknown
  crv?: unknown
  x?: unknown
  y?: unknown
  d?: unknown
  [extra: string]: unknown
}

interface JwksCacheEntry {
  keys: OidcJwk[]
  expiresAtMs: number
}

const jwksCache = new Map<string, JwksCacheEntry>()

export const clearOidcJwksCache = (): void => {
  jwksCache.clear()
}

// Cache-Control: max-age 换成毫秒；没有或写不出数字时返回 null（用默认 15 分钟），负数按 0 处理
const cacheControlMaxAgeMs = (cacheControl: string | null): number | null => {
  if (!cacheControl) return null
  const match = /max-age\s*=\s*(\d+)/i.exec(cacheControl)
  if (!match) return null
  return Number(match[1]) * 1000
}

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))

export const fetchOidcJwks = async (
  jwksUri: string,
  options: { allowLoopbackHttp: boolean; fetchImpl?: OidcFetch; timeoutMs?: number; force?: boolean; nowMs?: number },
): Promise<OidcJwk[]> => {
  assertAllowedOidcUrl(jwksUri, options.allowLoopbackHttp, 'jwks_uri')
  const now = options.nowMs ?? Date.now()
  if (!options.force) {
    const hit = jwksCache.get(jwksUri)
    if (hit && hit.expiresAtMs > now) return hit.keys
  }
  const doFetch = options.fetchImpl ?? defaultOidcFetch
  let response: Awaited<ReturnType<OidcFetch>>
  try {
    response = await doFetch(jwksUri, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: oidcTimeoutSignal(options.timeoutMs ?? OIDC_JWKS_TIMEOUT_MS),
    })
  } catch {
    throw new OidcProtocolError('jwks_unavailable', `取 ${jwksUri} 失败`)
  }
  if (!response.ok) throw new OidcProtocolError('jwks_unavailable', `JWKS 返回 HTTP ${response.status}`)
  let data: unknown
  try {
    data = await response.json()
  } catch {
    throw new OidcProtocolError('jwks_unavailable', 'JWKS 不是合法的 JSON')
  }
  const rawKeys = (data as { keys?: unknown } | null)?.keys
  if (!Array.isArray(rawKeys)) throw new OidcProtocolError('jwks_unavailable', 'JWKS 缺少 keys 数组')
  const keys = rawKeys.filter((entry): entry is OidcJwk => typeof entry === 'object' && entry !== null)

  const maxAgeMs = cacheControlMaxAgeMs(response.headers?.get?.('cache-control') ?? null)
  const ttlMs = clamp(maxAgeMs ?? OIDC_JWKS_DEFAULT_TTL_MS, OIDC_JWKS_MIN_TTL_MS, OIDC_JWKS_MAX_TTL_MS)
  jwksCache.set(jwksUri, { keys, expiresAtMs: now + ttlMs })
  return keys
}

export interface OidcSigningKey {
  key: KeyObject
  // 期望的签名长度（字节）：RSA 等于模长，ES256 固定 64（r、s 各 32）。
  // 长度不对的签名在交给 crypto.verify 之前就拒掉，防 BER/DER 包裹的怪输入混进解析
  expectedSignatureBytes: number
}

// 这把 JWK 能不能当给定算法的验签公钥用：
// - 带 d（RSA/EC 的私有成分）的一律不要；
// - kty 必须与算法匹配（RS256/PS256 → RSA，ES256 → EC 的 P-256 曲线）；
// - 声明了 use 必须是 sig；声明了 key_ops 必须含 verify；声明了 alg 必须与令牌头的 alg 相等。
const isUsablePublicSigningJwk = (jwk: OidcJwk, alg: string): boolean => {
  if (typeof jwk.d === 'string' && jwk.d !== '') return false
  if (jwk.use !== undefined && jwk.use !== 'sig') return false
  if (Array.isArray(jwk.key_ops) && !jwk.key_ops.includes('verify')) return false
  if (typeof jwk.alg === 'string' && jwk.alg !== alg) return false
  if (alg === 'ES256') return jwk.kty === 'EC' && jwk.crv === 'P-256'
  if (alg === 'RS256' || alg === 'PS256') return jwk.kty === 'RSA' && typeof jwk.n === 'string' && jwk.n !== '' && typeof jwk.e === 'string'
  return false
}

// 挑选验签用的公钥。返回 null 表示「没有匹配的密钥」（调用方据此对未知 kid 重取 JWKS）；
// 挑中的密钥造不出公钥（材料坏了）按协议失败抛出。kid 的匹配规则：
// 令牌头带 kid 时必须精确相等；不带 kid 时只有在整个 JWKS 只剩一把可用公钥时才允许（多把不选，宁可失败）
export const selectOidcSigningKey = (keys: OidcJwk[], input: { kid: string | undefined; alg: string }): OidcSigningKey | null => {
  const candidates = keys.filter((jwk) => isUsablePublicSigningJwk(jwk, input.alg))
  let matched: OidcJwk | undefined
  if (input.kid) matched = candidates.find((jwk) => jwk.kid === input.kid)
  else if (candidates.length === 1) matched = candidates[0]
  if (!matched) return null

  // 只把密码学字段交给 node:crypto：kid/use/alg/key_ops 是元数据，带着可能让导入行为出意外
  const cryptoJwk: NodeJsonWebKey =
    matched.kty === 'RSA' ? { kty: 'RSA', n: String(matched.n), e: String(matched.e) } : { kty: 'EC', crv: 'P-256', x: String(matched.x), y: String(matched.y) }
  let key: KeyObject
  try {
    key = createPublicKey({ key: cryptoJwk, format: 'jwk' })
  } catch (error) {
    throw new OidcProtocolError('jwks_key_unusable', `kid=${String(matched.kid ?? '')} 的公钥材料不合法：${String(error)}`)
  }
  // 期望签名长度：RSA 按模长（n 的字节数），ES256 固定 r||s 各 32 字节
  const expectedSignatureBytes = matched.kty === 'RSA' ? Buffer.from(String(matched.n), 'base64url').length : 64
  return { key, expectedSignatureBytes }
}
