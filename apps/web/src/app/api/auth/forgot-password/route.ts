import { forgotPasswordSchema, isEmailIdentifier } from '@/lib/auth/schemas'
import { EMAIL_UNAVAILABLE_MESSAGE, issueSmsVerificationCode, SMS_UNAVAILABLE_MESSAGE } from '@/lib/auth/verificationCode'
import { codeChannelUsable } from '@/lib/messaging'
import { getPayloadClient } from '@/lib/payload'
import { authRateLimitRejection, checkRateLimit, rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON, PublicError } from '@/lib/utils/http'

// 手机号找回密码发的是重置验证码，与「发送验证码」接口共用同一份按目标的额度（键的格式两处必须一致）
const SEND_CODE_TARGET_LIMIT = 5
const SEND_CODE_TARGET_WINDOW_SEC = 600

export const POST = async (request: Request) => {
  try {
    const limited = await authRateLimitRejection(request, 'forgot-password')
    if (limited) return jsonError(limited)
    const data = forgotPasswordSchema.parse(await parseRequestJSON(request))
    const byEmail = isEmailIdentifier(data.identifier)
    // 这条通道现在把重置邮件 / 验证码送不出去（没配邮件 / 短信服务，也带不回来）：明说，不让访客等一封永远不来的邮件
    if (!codeChannelUsable(byEmail ? 'email' : 'sms')) {
      throw new PublicError(byEmail ? EMAIL_UNAVAILABLE_MESSAGE : SMS_UNAVAILABLE_MESSAGE, 503, {
        code: byEmail ? 'email_unavailable' : 'sms_unavailable',
      })
    }
    const payload = await getPayloadClient()

    if (byEmail) {
      await payload.forgotPassword({
        collection: 'users',
        data: {
          email: data.identifier,
        },
      })
      return jsonOk({ channel: 'email' })
    }

    const targetLimit = await checkRateLimit({
      key: `auth:send-code:sms:reset-password:${data.identifier}`,
      limit: SEND_CODE_TARGET_LIMIT,
      windowSec: SEND_CODE_TARGET_WINDOW_SEC,
    })
    if (!targetLimit.allowed) {
      return jsonError(`验证码发送过于频繁，请在 ${targetLimit.retryAfterSec} 秒后重试。`, 429, undefined, undefined, { headers: rateLimitHeaders(targetLimit) })
    }

    // P0-05：手机号找回密码——签发重置验证码（短信降级时返回 devCode 供本机闭环）
    const issued = await issueSmsVerificationCode(payload, {
      phone: data.identifier,
      purpose: 'reset-password',
    })
    return jsonOk(
      {
        channel: 'sms',
        ...(issued.devCode ? { devCode: issued.devCode } : {}),
      },
      { headers: rateLimitHeaders(targetLimit) },
    )
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
