import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

import { incrementTimedCounter } from '@/lib/security/rateLimit'

// 短信验证码登录的第二步（2026-12-06 起）：验证码验对并消费之后、动态码还没验之前，用这张凭据接着做第二步，
// 用户不必再取一次验证码。自签名、不落库：签名密钥由 Payload 的密钥派生，只认「短信登录的第二步」这一个用途，
// 有效期 5 分钟。验证码那一步仍然只认短信，所以这张凭据不会让没拿到验证码的人绕过任何东西。
export const PENDING_2FA_TTL_SEC = 300

type PendingClaims = { uid: string; jti: string; exp: number }

const PURPOSE = 'autobom:sms-login-2fa:v1'

const signingKey = (secret: string) => createHmac('sha256', PURPOSE).update(secret).digest()

export const issuePending2faToken = (secret: string, userId: string, now = Date.now()): string => {
  const claims: PendingClaims = { uid: userId, jti: randomBytes(12).toString('hex'), exp: Math.floor(now / 1000) + PENDING_2FA_TTL_SEC }
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url')
  const signature = createHmac('sha256', signingKey(secret)).update(body).digest('base64url')
  return `${body}.${signature}`
}

// 签名、有效期、字段形状任何一项不对都返回 null；比对签名用恒定时间比较
export const verifyPending2faToken = (secret: string, token: string, now = Date.now()): { userId: string; jti: string } | null => {
  if (typeof token !== 'string' || token.length > 1024) return null
  const dot = token.indexOf('.')
  if (dot <= 0 || dot === token.length - 1 || token.indexOf('.', dot + 1) >= 0) return null
  const body = token.slice(0, dot)
  const given = Buffer.from(token.slice(dot + 1), 'base64url')
  const expected = createHmac('sha256', signingKey(secret)).update(body).digest()
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null

  let claims: Partial<PendingClaims> | null = null
  try {
    claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Partial<PendingClaims>
  } catch {
    return null
  }
  if (!claims || typeof claims.uid !== 'string' || !claims.uid || typeof claims.jti !== 'string' || !claims.jti) return null
  if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp) || claims.exp * 1000 <= now) return null
  return { userId: claims.uid, jti: claims.jti }
}

// 凭据用过一次就作废：动态码验对之后才计数，所以输错动态码不会把凭据耗掉，
// 而拿着同一张凭据第二次走通动态码（比如同一个 30 秒里的同一个动态码）会被拒。没有凭据（第一步直接带了动态码）时恒为真。
// 计数从第一次用的时候起算、到点自动消失（带到期时间的计数），不用按墙上时钟对齐的那套窗口：
// 凭据的有效期是 5 分钟，对齐的窗口也是 5 分钟，第一次用落在窗口末尾时，下一个窗口里同一张凭据还能再用一次。
// 凭据先发出、后使用，计数的到期不会早于凭据的到期，所以凭据有效期内第二次用一定是第 2 次。
// 进程内的计数表满了、记不上时按用过处理：宁可让人重新登录，也不放第二次
export const consumePending2faUse = async (jti: string | null): Promise<boolean> => {
  if (!jti) return true
  const use = await incrementTimedCounter({ key: `2fa-ticket:${jti}`, ttlSec: PENDING_2FA_TTL_SEC })
  return use?.count === 1
}
