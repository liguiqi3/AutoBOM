import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

// 焊接板的嵌入令牌（清单第 194 节）：给一块板子签一枚带到期时间的签名串，
// 别的系统拿它在 iframe 里嵌我们的查看器页（/embed/solder/{id}?token=…）。
// 自签名、不落库：签名密钥由应用已有的 secret（payload.secret）按用途派生，只认「焊接嵌入」这一个用途；
// 令牌绑定板子 ID 与签发账号，查看器与进度接口凭它放行时都按绑定的板子与账号核对。
// 写法与 lib/auth/pending2fa.ts 同一套（HMAC + base64url + 恒定时间比较）；没有登录态也能用，
// 所以签名与到期就是全部的凭据：密文里只有板子与账号的 ID，不带任何别的权限

// 默认 12 小时，最长 7 天（签发时给多了按上限夹住；给的不足 1 分钟按默认算）
export const SOLDER_EMBED_TOKEN_DEFAULT_TTL_SEC = 12 * 60 * 60
export const SOLDER_EMBED_TOKEN_MAX_TTL_SEC = 7 * 24 * 60 * 60

const PURPOSE = 'autobom:solder-embed:v1'

type EmbedClaims = { bid: string; uid: string; jti: string; exp: number }

const signingKey = (secret: string) => createHmac('sha256', PURPOSE).update(secret).digest()

// 有效期夹在默认与上限之间（不足 1 分钟、0、负数与不成规矩的值按默认算）
export const clampEmbedTtlSec = (ttlSec: unknown): number => {
  const requested = Number(ttlSec)
  if (!Number.isFinite(requested) || requested < 60) return SOLDER_EMBED_TOKEN_DEFAULT_TTL_SEC
  return Math.min(Math.floor(requested), SOLDER_EMBED_TOKEN_MAX_TTL_SEC)
}

export const issueEmbedToken = (secret: string, boardId: string, accountId: string, ttlSec = SOLDER_EMBED_TOKEN_DEFAULT_TTL_SEC, now = Date.now()): string => {
  const claims: EmbedClaims = {
    bid: String(boardId),
    uid: String(accountId),
    jti: randomBytes(12).toString('hex'),
    exp: Math.floor(now / 1000) + clampEmbedTtlSec(ttlSec),
  }
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url')
  const signature = createHmac('sha256', signingKey(secret)).update(body).digest('base64url')
  return `${body}.${signature}`
}

// 签名、有效期、字段形状任何一项不对都返回 null；比对签名用恒定时间比较。
// 到期只看令牌自己带的 exp（签发那一刻起算），不与「最近一次使用」挂钩
export const verifyEmbedToken = (secret: string, token: unknown, boardId: string, now = Date.now()): { accountId: string } | null => {
  if (typeof token !== 'string' || token.length > 1024) return null
  const dot = token.indexOf('.')
  if (dot <= 0 || dot === token.length - 1 || token.indexOf('.', dot + 1) >= 0) return null
  const body = token.slice(0, dot)
  const given = Buffer.from(token.slice(dot + 1), 'base64url')
  const expected = createHmac('sha256', signingKey(secret)).update(body).digest()
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null

  let claims: Partial<EmbedClaims> | null = null
  try {
    claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Partial<EmbedClaims>
  } catch {
    return null
  }
  if (!claims || typeof claims.uid !== 'string' || !claims.uid) return null
  // 绑定板子：令牌只对签发时那块板子有效（拿一块板子的令牌去看另一块回不了有效）
  if (typeof claims.bid !== 'string' || claims.bid !== String(boardId)) return null
  if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp) || claims.exp * 1000 <= now) return null
  return { accountId: claims.uid }
}

// 嵌入页地址：带令牌的相对路径（调用方要绝对地址时自己拼站点域名；embed-token 接口按环境变量补全）
export const embedUrlOf = (boardId: string, token: string): string => `/embed/solder/${encodeURIComponent(String(boardId))}?token=${encodeURIComponent(token)}`
