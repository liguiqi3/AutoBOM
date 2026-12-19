import { OidcProtocolError, assertAllowedOidcUrl, defaultOidcFetch, normalizeOidcIssuer, oidcTimeoutSignal, type OidcFetch } from './oidcProtocol'

// OIDC 发现文档（OpenID Discovery，RFC 8414 / OpenID Connect Discovery 1.0）：
// 配了 OIDC_ISSUER_URL 时从这里拿 authorization_endpoint / token_endpoint / userinfo_endpoint / jwks_uri。
// 安全约束：
// - 发现文档的地址由签发方（配置的 OIDC_ISSUER_URL）推出，只允许 https（本机回环的 http 要调用方显式放行，见 oidcProtocol.ts）；
// - 返回的 issuer 必须与配置的一致（防发现文档被替换成另一家提供方的）；
// - 文档里给出的每个端点地址也过同一道 https 策略，不合的当作发现失败（fail closed）；
// - 进程内缓存 1 小时；取不到不算缓存（下一次登录重试）。clearOidcDiscoveryCache() 给用例与运维清缓存用。
// 环境变量显式配置的端点优先于发现文档（见 oidc.ts 的 resolveOidcRuntime）。

export const OIDC_DISCOVERY_TIMEOUT_MS = 5_000
export const OIDC_DISCOVERY_CACHE_TTL_MS = 60 * 60_000

export interface OidcDiscoveryDocument {
  issuer?: unknown
  authorization_endpoint?: unknown
  token_endpoint?: unknown
  userinfo_endpoint?: unknown
  jwks_uri?: unknown
}

interface DiscoveryCacheEntry {
  doc: OidcDiscoveryDocument
  expiresAtMs: number
}

const discoveryCache = new Map<string, DiscoveryCacheEntry>()

export const clearOidcDiscoveryCache = (): void => {
  discoveryCache.clear()
}

const asString = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined)

export const fetchOidcDiscovery = async (
  issuerUrl: string,
  options: { allowLoopbackHttp: boolean; fetchImpl?: OidcFetch; timeoutMs?: number; nowMs?: number; force?: boolean },
): Promise<OidcDiscoveryDocument> => {
  // 签发方地址本身就要过 https 策略——http 的签发方（非回环）一步就拒，不去发请求
  assertAllowedOidcUrl(issuerUrl, options.allowLoopbackHttp, 'OIDC 签发方地址')
  const now = options.nowMs ?? Date.now()
  if (!options.force) {
    const hit = discoveryCache.get(issuerUrl)
    if (hit && hit.expiresAtMs > now) return hit.doc
  }

  // 任务约定：发现文档取 <issuer>/.well-known/openid-configuration（签发方带路径时直接拼接）
  const discoveryUrl = `${issuerUrl}/.well-known/openid-configuration`
  const doFetch = options.fetchImpl ?? defaultOidcFetch
  let response: Awaited<ReturnType<OidcFetch>>
  try {
    response = await doFetch(discoveryUrl, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: oidcTimeoutSignal(options.timeoutMs ?? OIDC_DISCOVERY_TIMEOUT_MS),
    })
  } catch {
    // 超时、断网、DNS 失败：一律按「发现文档不可用」处理，由调用方决定走显式配置还是拦下
    throw new OidcProtocolError('discovery_unavailable', `取 ${discoveryUrl} 失败`)
  }
  if (!response.ok) throw new OidcProtocolError('discovery_unavailable', `发现文档返回 HTTP ${response.status}`)
  let data: unknown
  try {
    data = await response.json()
  } catch {
    throw new OidcProtocolError('discovery_unavailable', '发现文档不是合法的 JSON')
  }
  if (typeof data !== 'object' || data === null) throw new OidcProtocolError('discovery_unavailable', '发现文档不是 JSON 对象')

  const doc = data as OidcDiscoveryDocument
  // 核对 issuer：发现文档声称的签发方必须与配置的一致，防止拿别家的文档当真
  const docIssuer = asString(doc.issuer)
  if (!docIssuer || normalizeOidcIssuer(docIssuer) !== normalizeOidcIssuer(issuerUrl)) {
    throw new OidcProtocolError('discovery_issuer_mismatch', `发现文档的 issuer 与配置不一致`)
  }
  // 文档里的端点只要给了就核 https 策略：不合的整个文档当不可用（宁可不用它的其它字段）
  for (const field of ['authorization_endpoint', 'token_endpoint', 'userinfo_endpoint', 'jwks_uri'] as const) {
    const value = asString(doc[field])
    if (value) assertAllowedOidcUrl(value, options.allowLoopbackHttp, `发现文档的 ${field}`)
  }

  discoveryCache.set(issuerUrl, { doc, expiresAtMs: now + OIDC_DISCOVERY_CACHE_TTL_MS })
  return doc
}
