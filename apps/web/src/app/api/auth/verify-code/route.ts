import { verifyCodeSchema } from '@/lib/auth/schemas'
import { consumeVerificationCode } from '@/lib/auth/verificationCode'
import { getPayloadClient } from '@/lib/payload'
import { authRateLimitRejection } from '@/lib/security/rateLimit'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'

// 校验一个验证码但不消费它的场景由业务路由各自处理；这里只做「核对并一次性消费」，
// 逻辑与登录、找回密码共用同一个函数（以前这段在路由里另写了一份）
export const POST = async (request: Request) => {
  try {
    const limited = await authRateLimitRejection(request, 'verify-code')
    if (limited) return jsonError(limited)
    const data = verifyCodeSchema.parse(await parseRequestJSON(request))
    const payload = await getPayloadClient()

    const consumed = await consumeVerificationCode(payload, {
      channel: data.channel,
      target: data.target,
      code: data.code,
      purpose: data.purpose,
    })
    if (!consumed.ok) return jsonError(consumed.message, consumed.rateLimited ? 429 : 422, consumed.details)

    return jsonOk()
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
