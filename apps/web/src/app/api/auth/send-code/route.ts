import { localeOfRequest } from '@/i18n/server'
import { sendCodeRequestSchema } from '@/lib/auth/schemas'
import { EMAIL_UNAVAILABLE_MESSAGE, issueEmailVerificationCode, issueSmsVerificationCode, SMS_UNAVAILABLE_MESSAGE } from '@/lib/auth/verificationCode'
import { codeChannelUsable } from '@/lib/messaging'
import { getPayloadClient } from '@/lib/payload'
import { authRateLimitRejection, checkRateLimit, rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON, PublicError } from '@/lib/utils/http'

// 同一个目标、同一个用途在 10 分钟内最多发这么多次（2026-12-06 起）。找回密码那条路（/api/auth/forgot-password 的短信分支）共用这份额度
export const SEND_CODE_TARGET_LIMIT = 5
export const SEND_CODE_TARGET_WINDOW_SEC = 600

export const POST = async (request: Request) => {
  try {
    const limited = await authRateLimitRejection(request, 'send-code')
    if (limited) return jsonError(limited)
    const data = sendCodeRequestSchema.parse(await parseRequestJSON(request))
    // 这条通道现在把验证码送不出去（没配短信 / 邮件服务，也带不回来）：明说，不白占一次按目标的发送额度
    if (!codeChannelUsable(data.channel)) {
      throw new PublicError(data.channel === 'sms' ? SMS_UNAVAILABLE_MESSAGE : EMAIL_UNAVAILABLE_MESSAGE, 503, {
        code: data.channel === 'sms' ? 'sms_unavailable' : 'email_unavailable',
      })
    }
    const payload = await getPayloadClient()

    const targetLimit = await checkRateLimit({
      key: `auth:send-code:${data.channel}:${data.purpose}:${data.target}`,
      limit: SEND_CODE_TARGET_LIMIT,
      windowSec: SEND_CODE_TARGET_WINDOW_SEC,
    })
    if (!targetLimit.allowed) {
      return jsonError(`验证码发送过于频繁，请在 ${targetLimit.retryAfterSec} 秒后重试。`, 429, undefined, undefined, { headers: rateLimitHeaders(targetLimit) })
    }

    // 统一走 lib/auth/verificationCode（降级返回 devCode；provider 局部模式由 lib 处理哈希口径）；邮件用界面的语言写
    const locale = await localeOfRequest(request)
    const issued =
      data.channel === 'email'
        ? await issueEmailVerificationCode(payload, { email: data.target, purpose: data.purpose, locale })
        : await issueSmsVerificationCode(payload, { phone: data.target, purpose: data.purpose })

    return jsonOk(
      {
        channel: data.channel,
        providerPayload: issued.providerPayload,
        ...(issued.devCode ? { devCode: issued.devCode } : {}),
      },
      { headers: rateLimitHeaders(targetLimit) },
    )
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
