import { localeOfRequest } from '@/i18n/server'
import { registerSchema } from '@/lib/auth/schemas'
import { REGISTER_EMAIL_UNAVAILABLE_MESSAGE, issueEmailVerificationCode } from '@/lib/auth/verificationCode'
import { codeChannelUsable } from '@/lib/messaging'
import { getPayloadClient } from '@/lib/payload'
import { readSystemSettings } from '@/lib/settings'
import { authRateLimitRejection } from '@/lib/security/rateLimit'
import { roleIdByCode } from '@/modules/identity'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON, PublicError } from '@/lib/utils/http'

export const POST = async (request: Request) => {
  try {
    // 每次注册都会往填写的邮箱发一封验证码邮件：按来源 IP 限流，免得被人当成群发工具
    const limited = await authRateLimitRejection(request, 'register')
    if (limited) return jsonError(limited)
    const data = registerSchema.parse(await parseRequestJSON(request))
    if (!data.email) return jsonError('手机号注册已预留，请先使用邮箱注册。', 422)

    const payload = await getPayloadClient()
    // 系统设置里关闭了自助注册：注册接口一并关闭，账号只能由管理员创建
    if (!(await readSystemSettings(payload)).enableSelfRegistration) return jsonError('系统已关闭自助注册，请联系管理员开通账号。', 403)
    // 邮件通道不能用时（没配邮件服务，验证码也带不回来）同样关闭：注册出来的是一个永远验证不了的账号，邮箱还被占着。
    // 页面上的注册入口看的是同一个判断（lib/settings 的 selfRegistrationOpen）
    if (!codeChannelUsable('email')) {
      throw new PublicError(REGISTER_EMAIL_UNAVAILABLE_MESSAGE, 503, { code: 'email_unavailable' })
    }

    const existing = await payload.find({
      collection: 'users',
      where: { email: { equals: data.email } },
      limit: 1,
      overrideAccess: true,
    })
    if (existing.docs[0]) return jsonError(`邮箱已被使用：${data.email}`, 422)

    // 自助注册的账号都是「普通用户」角色（内置的预置角色）
    const userRoleId = await roleIdByCode(payload, 'user')

    const user = await payload.create({
      collection: 'users',
      data: {
        email: data.email,
        phone: data.phone || undefined,
        password: data.password,
        username: data.email,
        role: userRoleId,
        status: 'pending_verification',
        authMethods: data.phone ? ['email_password', 'phone_password'] : ['email_password'],
      },
      overrideAccess: true,
    })

    // P0-03：注册即签发邮箱验证码并发送（未配置 SMTP 时返回 devCode 供本机闭环）；邮件用注册页界面的语言写
    const issued = await issueEmailVerificationCode(payload, { email: data.email, purpose: 'register', locale: await localeOfRequest(request) })

    return jsonOk({
      userId: user.id,
      verificationRequired: true,
      emailDelivered: !issued.devCode,
      devCode: issued.devCode,
    })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
