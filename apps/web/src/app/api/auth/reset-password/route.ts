import { publishedDefaultPasswordRefused } from '@/lib/auth/defaultAdmin'
import { resetPasswordSchema } from '@/lib/auth/schemas'
import { consumeVerificationCode } from '@/lib/auth/verificationCode'
import { getPayloadClient } from '@/lib/payload'
import { authRateLimitRejection } from '@/lib/security/rateLimit'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'

export const POST = async (request: Request) => {
  try {
    const limited = await authRateLimitRejection(request, 'reset-password')
    if (limited) return jsonError(limited)
    const data = resetPasswordSchema.parse(await parseRequestJSON(request))
    // 文档里公开的默认口令在对外的部署里不能登录（见登录接口）：也不能把它设成新口令，否则重置完就进不来了。
    // 放在核销验证码之前：被拒绝的这一次不占用验证码
    if (publishedDefaultPasswordRefused(data.password)) {
      return jsonError('不能使用文档里公开的默认口令：对外的部署不允许用它登录，请换一个口令。', 422)
    }
    const payload = await getPayloadClient()

    // P0-05：手机号 + 验证码重置路径
    if (data.phone && data.code) {
      const found = await payload.find({
        collection: 'users',
        where: { phone: { equals: data.phone } },
        limit: 1,
        overrideAccess: true,
      })
      const user = found.docs[0]
      if (!user?.email) return jsonError('该手机号未注册或未绑定邮箱账号。', 404)

      const consumed = await consumeVerificationCode(payload, {
        channel: 'sms',
        target: data.phone,
        code: data.code,
        purpose: 'reset-password',
      })
      if (!consumed.ok) return jsonError(consumed.message, consumed.rateLimited ? 429 : 422)

      await payload.update({
        collection: 'users',
        id: user.id,
        data: { password: data.password },
        overrideAccess: true,
      })
      return jsonOk({ reset: true, channel: 'sms' })
    }

    // 邮箱令牌路径（schema refine 已保证 token 与 phone+code 二选一）
    await payload.resetPassword({
      collection: 'users',
      data: {
        token: data.token!,
        password: data.password,
      },
      overrideAccess: true,
    })
    return jsonOk({ reset: true, channel: 'email' })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
