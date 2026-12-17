import type { Payload } from 'payload'
import { z } from 'zod'

import { consumePending2faUse, issuePending2faToken, PENDING_2FA_TTL_SEC, verifyPending2faToken } from '@/lib/auth/pending2fa'
import { SECOND_FACTOR_MESSAGES, secondFactorRejection } from '@/lib/auth/secondFactor'
import { SMS_UNAVAILABLE_MESSAGE, consumeVerificationCode } from '@/lib/auth/verificationCode'
import { codeChannelUsable } from '@/lib/messaging'
import { getPayloadClient } from '@/lib/payload'
import { authRateLimitRejection } from '@/lib/security/rateLimit'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON, PublicError } from '@/lib/utils/http'
import { issueSessionForUser, verifyLoginSecondFactor } from '@/modules/identity'
import { recordAudit } from '@/modules/platform'

export const runtime = 'nodejs'

// 按手机号或 ID 查出来的账号里，这条登录路径用到的字段
type User = {
  id: string | number
  email?: string | null
  status?: unknown
  totpEnabled?: boolean | null
}

// 两种请求二选一：第一步（手机号 + 短信验证码，可以直接带上动态码），或者第二步（第一步返回的凭据 + 动态码）
const codeStep = z.object({
  phone: z.string().min(5, '请输入手机号'),
  code: z.string().length(6, '验证码为 6 位'),
  totpCode: z.string().trim().max(32).optional(),
})
const totpStep = z.object({
  pendingToken: z.string().min(1, '缺少两步验证凭据').max(1024),
  totpCode: z.string().trim().min(1, '请输入动态码').max(32),
})
const loginCodeSchema = z.union([codeStep, totpStep])

// 两步验证第二步（2026-12-06 起）：开了两步验证的账号，短信验证码验对之后还要过动态码或备用恢复码。
// 此前这条登录路径根本不看两步验证——开了两步验证又登记了手机号的账号，有一条不要动态码的登录路径。
// 尝试次数的上限与审计在 verifyLoginSecondFactor 里（2026-12-06 起与密码登录共用一处定义，两条路径各记各的次数）
const TICKET_EXPIRED_MESSAGE = '两步验证已超时，请重新获取验证码登录。'

const isBlockedStatus = (status: unknown) => status === 'pending_verification' || status === 'disabled' || status === 'locked'

const blockedMessage = (status: unknown) =>
  status === 'pending_verification' ? '账号尚未完成验证，请先查收验证邮件激活。' : '账号已被禁用或锁定，请联系管理员。'

// 与密码登录同一会话体系。Payload 校验令牌时要求 sid 能在该用户的会话记录里找到（auth.useSessions），
// 所以先登记本次会话、再签发带 sid 的令牌。v0.10.0 及之前只签发不带 sid 的令牌：接口返回成功、cookie 也种下了，
// 但下一个请求就被判定为未登录，用户被弹回登录页且没有任何提示
// 会话只插一行（issueSessionForUser，与企业单点登录同一处），不把会话列表整份写回：整份写回用的是这次请求开始时读到的列表，
// 会把同时在进行的另一次登录刚写进去的会话冲掉（2026-12-08 集成用例抓到，见 tests/int/concurrentLogins.int.spec.ts）
const signIn = async (payload: Payload, user: User): Promise<Response> => {
  const session = await issueSessionForUser(payload, { id: String(user.id), email: String(user.email) }, { source: 'sms' })

  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : ''
  return jsonOk(
    { user: { id: user.id, email: user.email }, redirectTo: '/dashboard' },
    { headers: { 'Set-Cookie': `payload-token=${session.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${session.maxAge}${secure}` } },
  )
}

// 第二步：验动态码或备用恢复码，过了才发会话。凭据的一次性在这里把关；次数上限、审计与文案在共用的小函数里
const completeSecondFactor = async (payload: Payload, user: User, totpCode: string, ticketId: string | null): Promise<Response> => {
  const secondFactor = await verifyLoginSecondFactor(payload, { userId: String(user.id), code: totpCode, path: 'sms' })
  if (!secondFactor.ok) return jsonError(secondFactorRejection(secondFactor))
  if (!(await consumePending2faUse(ticketId))) return jsonError(TICKET_EXPIRED_MESSAGE, 401)
  return signIn(payload, user)
}

// P0-04：手机号验证码登录闭环（PRD §7.2 手机号登录与密码会话统一）
export const POST = async (request: Request) => {
  try {
    const limited = await authRateLimitRejection(request, 'login-code')
    if (limited) return jsonError(limited)
    const data = loginCodeSchema.parse(await parseRequestJSON(request))
    // 短信通道不能用时（没配短信服务）第一步直接明说：验证码根本发不出去，往下走只会得到一句「验证码无效」
    if ('phone' in data && !codeChannelUsable('sms')) {
      throw new PublicError(SMS_UNAVAILABLE_MESSAGE, 503, { code: 'sms_unavailable' })
    }
    const payload = await getPayloadClient()

    if ('pendingToken' in data) {
      const ticket = verifyPending2faToken(payload.secret, data.pendingToken)
      if (!ticket) return jsonError(TICKET_EXPIRED_MESSAGE, 401)
      const found = await payload.find({ collection: 'users', where: { id: { equals: ticket.userId } }, limit: 1, overrideAccess: true })
      const user = found.docs[0]
      // 两步验证已经被关掉的账号走不到这里：它的登录必须从第一步重新来
      if (!user?.email || !user.totpEnabled) return jsonError(TICKET_EXPIRED_MESSAGE, 401)
      if (isBlockedStatus(user.status)) {
        await recordAudit(payload, {
          module: 'security',
          action: 'login_blocked',
          targetType: 'users',
          targetId: String(user.id),
          afterData: { channel: 'sms', status: user.status },
          meta: { auth: true },
        })
        return jsonError(blockedMessage(user.status), 403)
      }
      return completeSecondFactor(payload, user, data.totpCode, ticket.jti)
    }

    const found = await payload.find({
      collection: 'users',
      where: { phone: { equals: data.phone } },
      limit: 1,
      overrideAccess: true,
    })
    const user = found.docs[0]
    if (!user?.email) return jsonError('该手机号未注册或未绑定邮箱账号。', 404)
    // 本接口不走 payload.login（验证码登录直接签发令牌），账号状态与审计在这里自行把关，口径与密码登录一致
    if (isBlockedStatus(user.status)) {
      await recordAudit(payload, {
        module: 'security',
        action: 'login_blocked',
        targetType: 'users',
        targetId: String(user.id),
        afterData: { channel: 'sms', status: user.status },
        meta: { auth: true },
      })
      return jsonError(blockedMessage(user.status), 403)
    }

    const consumed = await consumeVerificationCode(payload, {
      channel: 'sms',
      target: data.phone,
      code: data.code,
      purpose: 'login',
    })
    if (!consumed.ok) {
      await recordAudit(payload, {
        module: 'security',
        action: 'login_failed',
        targetType: 'users',
        targetId: String(user.id),
        afterData: { channel: 'sms' },
        meta: { auth: true },
      })
      return jsonError(consumed.message, consumed.rateLimited ? 429 : 422)
    }

    if (!user.totpEnabled) return signIn(payload, user)
    // 没开两步验证的账号到上面就登录完成了；开了的，验证码验对之后把第二步交给动态码
    if (data.totpCode) return completeSecondFactor(payload, user, data.totpCode, null)
    return jsonError(SECOND_FACTOR_MESSAGES.required, 401, undefined, undefined, {
      headers: { 'Retry-After': String(PENDING_2FA_TTL_SEC) },
      extra: { requires2FA: true, pendingToken: issuePending2faToken(payload.secret, String(user.id)) },
    })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
