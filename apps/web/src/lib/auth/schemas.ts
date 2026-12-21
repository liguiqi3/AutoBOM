import { z } from 'zod'

// 大陆手机号：注册、管理员创建/编辑用户与验证码登录共用同一校验
export const phoneRegex = /^1[3-9]\d{9}$/

// 管理端录入手机号：未填或传空串表示不设置，填了就必须合法
export const optionalPhoneSchema = z.string().regex(phoneRegex, '手机号格式不正确').optional().or(z.literal(''))

export const registerSchema = z
  .object({
    email: z.email('邮箱格式不正确').optional().or(z.literal('')),
    phone: z.string().regex(phoneRegex, '手机号格式不正确').optional().or(z.literal('')),
    password: z.string().min(8, '密码至少 8 位'),
    confirmPassword: z.string().min(8, '确认密码至少 8 位'),
    // 显示名（资料这一轮）：可填，页头菜单上显示它；40 字以内与用户集合的 maxLength 一致
    displayName: z.string().max(40, '显示名不能超过 40 个字符。').optional().or(z.literal('')),
    agreeTerms: z.boolean(),
    // 邮箱注册路径：邮箱验证码；短信注册路径（手机号必填）：短信验证码在注册时就验掉
    smsCode: z.string().length(6, '验证码为 6 位').optional().or(z.literal('')),
    // 表单里没有邀请码输入框时 FormData 取出来是 null（JSON 里就是 null），按「没带」放行
    inviteCode: z.string().nullish(),
    // 蜜罐字段（资料这一轮）：表单里有一个真人看不见、机器人会填的 website 输入框；
    // 填了就当机器人处理，响应与成功一样、但什么都不做（见注册接口）
    website: z.string().nullish(),
  })
  .refine((data) => Boolean(data.email || data.phone), '邮箱和手机号至少填写一个')
  .refine((data) => data.password === data.confirmPassword, '两次输入的密码不一致')
  .refine((data) => data.agreeTerms, '请先确认服务协议')
  .refine((data) => !(data.phone && !data.email && !data.smsCode), '手机号注册需要短信验证码：请先获取并填写验证码。')

export const loginSchema = z.object({
  identifier: z.string().min(1, '请输入邮箱或手机号'),
  password: z.string().min(1, '请输入密码'),
  rememberMe: z.boolean().optional(),
  totpCode: z.string().trim().max(32).optional(),
})

export const forgotPasswordSchema = z.object({
  identifier: z.string().min(1, '请输入邮箱或手机号'),
})

export const resetPasswordSchema = z
  .object({
    token: z.string().min(1, '缺少重置令牌').optional(),
    // P0-05：手机号 + 验证码重置路径（与邮箱令牌二选一）
    phone: z.string().min(5, '手机号格式不正确').optional(),
    code: z.string().length(6, '验证码为 6 位').optional(),
    password: z.string().min(8, '密码至少 8 位'),
  })
  .refine((data) => data.token || (data.phone && data.code), {
    message: '缺少重置令牌或手机号验证码',
  })

export const sendCodeSchema = z.object({
  channel: z.enum(['email', 'sms']),
  target: z.string().min(1, '缺少发送目标'),
  purpose: z.enum(['register', 'login', 'reset-password', 'verify']),
})

// 发验证码的入参按渠道校验目标格式（2026-12-06 起）：此前只要求非空，任何字符串都能触发一次发送
export const sendCodeRequestSchema = sendCodeSchema.superRefine((data, ctx) => {
  if (data.channel === 'sms' && !phoneRegex.test(data.target)) {
    ctx.addIssue({ code: 'custom', path: ['target'], message: '手机号格式不正确' })
  }
  if (data.channel === 'email' && !z.email().safeParse(data.target).success) {
    ctx.addIssue({ code: 'custom', path: ['target'], message: '邮箱格式不正确' })
  }
})

export const verifyCodeSchema = sendCodeSchema.extend({
  code: z.string().length(6, '验证码为 6 位'),
})

export const isEmailIdentifier = (identifier: string) => identifier.includes('@')
