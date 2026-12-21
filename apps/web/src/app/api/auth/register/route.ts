import { localeOfRequest } from '@/i18n/server'
import { registerSchema } from '@/lib/auth/schemas'
import { inviteCodeMatches, isHoneypotFilled } from '@/lib/auth/registerGuards'
import { REGISTER_EMAIL_UNAVAILABLE_MESSAGE, consumeVerificationCode, issueEmailVerificationCode } from '@/lib/auth/verificationCode'
import { codeChannelUsable } from '@/lib/messaging'
import { getPayloadClient } from '@/lib/payload'
import { readSystemSettings, REGISTER_TERMS_VERSION } from '@/lib/settings'
import { authRateLimitRejection } from '@/lib/security/rateLimit'
import { roleIdByCode } from '@/modules/identity'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON, PublicError } from '@/lib/utils/http'

export const POST = async (request: Request) => {
  try {
    // 每次注册都会往填写的邮箱发一封验证码邮件：按来源 IP 限流，免得被人当成群发工具
    const limited = await authRateLimitRejection(request, 'register')
    if (limited) return jsonError(limited)
    const data = registerSchema.parse(await parseRequestJSON(request))

    // 蜜罐（资料这一轮）：真人看不见这个字段（样式收起、不进键盘焦点），机器人会照表单往里填。
    // 填了就当机器人：回一份与注册成功同形状的响应体（带一个占位的 userId），但既不建号也不发码——
    // 机器人比对字段的有无分辨不出来，管理员也不会在账号清单里看到它。限流照常计数（这次请求也在那个窗口里）。
    // 跑在系统设置与邀请码的判断之前是刻意的（注册关闭的实例上也回这个形状）；没配邮件通道的开发环境里
    // 真注册还会多一个 devCode 字段，上线配了通道的实例两边字段一致
    if (isHoneypotFilled(data.website)) {
      return jsonOk({ userId: '', verificationRequired: true, emailDelivered: false, devCode: undefined })
    }

    const payload = await getPayloadClient()
    // 开关与邀请码实时读库：管理员改设置要立即生效（同页上的 registrationGate 也是实时读）
    const settings = await readSystemSettings(payload, { fresh: true })
    // 系统设置里关闭了自助注册：注册接口一并关闭，账号只能由管理员创建
    if (!settings.enableSelfRegistration) return jsonError('系统已关闭自助注册，请联系管理员开通账号。', 403)

    // 注册邀请码（资料这一轮）：设置里填了就必须带对；没填不看这个字段（表单里输入框也不显示）
    if (!inviteCodeMatches(settings.registrationInviteCode, data.inviteCode)) {
      return jsonError('注册邀请码不正确，请核对后重试。', 422)
    }

    const emailPath = Boolean(data.email)
    if (!emailPath && !data.phone) return jsonError('邮箱和手机号至少填写一个', 422)
    // 邮箱路径不接受手机号：表单的邮箱页签没有手机号输入框，接口上带了的也丢弃（手机号注册走短信页签，
    // 码在提交时就验掉）。这样「邮箱 + 手机号」拼出来的账号不会带着一个没验证过的手机号
    const registeredPhone = emailPath ? '' : (data.phone as string)
    // 邮件通道不能用时（没配邮件服务，验证码也带不回来）邮箱路径关闭：注册出来的是一个永远验证不了的账号，邮箱还被占着。
    // 页面上的注册入口看的是同一个判断（lib/settings 的 selfRegistrationOpen）
    if (emailPath && !codeChannelUsable('email')) {
      throw new PublicError(REGISTER_EMAIL_UNAVAILABLE_MESSAGE, 503, { code: 'email_unavailable' })
    }
    // 短信路径的码在注册时就验掉（与邮箱路径「先建号再验邮箱」并列的另一条路）：没配短信通道、或码不对，都不建号
    const smsPath = !emailPath && Boolean(registeredPhone)
    if (smsPath && data.smsCode) {
      const consumed = await consumeVerificationCode(payload, {
        channel: 'sms',
        target: registeredPhone,
        code: data.smsCode,
        purpose: 'register',
      })
      if (!consumed.ok) return jsonError(consumed.message, consumed.rateLimited ? 429 : 422)
    }

    // 带上 email 时按邮箱查重；手机号路径按手机号查重（验证码在建号之前就验掉了，能走到这里的号都是收得到短信的）
    if (emailPath) {
      const existing = await payload.find({
        collection: 'users',
        where: { email: { equals: data.email } },
        limit: 1,
        overrideAccess: true,
      })
      if (existing.docs[0]) return jsonError(`邮箱已被使用：${data.email}`, 422)
    } else if (registeredPhone) {
      const existing = await payload.find({
        collection: 'users',
        where: { phone: { equals: registeredPhone } },
        limit: 1,
        overrideAccess: true,
      })
      // 不回显手机号（与登录那条路的枚举防护同一考虑）：库里已有这一条就照已有的登记文案回
      if (existing.docs[0]) return jsonError('手机号已被使用。', 422)
    }

    // 自助注册的账号都是「普通用户」角色（内置的预置角色）。用户 ID（publicId）由用户集合的建号钩子统一生成
    const userRoleId = await roleIdByCode(payload, 'user')

    // 条款（资料这一轮）：接口只接受勾选了「同意条款」的提交（schema 已拦），记录勾选时间与条款版本；
    // 版本在 REGISTER_TERMS_VERSION（lib/settings），条款页是 /terms 的静态文字
    const termsAcceptedAt = data.agreeTerms ? new Date().toISOString() : undefined

    const registeredEmail = emailPath ? (data.email as string) : `${registeredPhone}@sms.local`
    const user = await payload.create({
      collection: 'users',
      data: {
        // 手机号注册没有邮箱可填，但 Payload 的认证集合要求 email 非空：落一个明确的占位邮箱
        // （<手机号>@sms.local，邮箱唯一约束下不会与真实邮箱相撞）。登录按手机号找到账号之后仍用它走到会话签发；
        // 对外不展示邮箱——对外用的是用户 ID（publicId）
        email: registeredEmail,
        phone: registeredPhone || undefined,
        password: data.password,
        username: emailPath ? registeredEmail : registeredPhone,
        displayName: data.displayName || undefined,
        role: userRoleId,
        status: smsPath ? 'active' : 'pending_verification',
        ...(smsPath ? { phoneVerifiedAt: new Date().toISOString() } : {}),
        // 登录方式跟着实际写进去的号走：短信路径才有手机号密码，邮箱路径只认邮箱密码
        authMethods: smsPath ? ['email_password', 'phone_password'] : ['email_password'],
        ...(termsAcceptedAt ? { termsAcceptedAt, termsVersion: REGISTER_TERMS_VERSION } : {}),
      },
      overrideAccess: true,
    })

    // P0-03：邮箱注册即签发邮箱验证码并发送（未配置 SMTP 时返回 devCode 供本机闭环）；邮件用注册页界面的语言写。
    // 短信注册的验证码在建号之前已经消费掉，这里不再发
    const issued = emailPath
      ? await issueEmailVerificationCode(payload, { email: registeredEmail, purpose: 'register', locale: await localeOfRequest(request) })
      : { devCode: undefined as string | undefined }

    return jsonOk({
      userId: user.id,
      verificationRequired: !smsPath,
      emailDelivered: Boolean(!issued.devCode && emailPath),
      devCode: issued.devCode,
    })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
