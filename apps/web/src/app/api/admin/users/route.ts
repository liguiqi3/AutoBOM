import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { optionalPhoneSchema } from '@/lib/auth/schemas'
import { can, deniedMessage } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { roleIdByCode } from '@/modules/identity'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'

export const runtime = 'nodejs'

const createUserSchema = z.object({
  email: z.string().email('邮箱格式不正确'),
  password: z.string().min(8, '密码至少 8 位'),
  username: z.string().min(1).optional(),
  // 手机号可选：登记后该账号才能使用短信验证码登录
  phone: optionalPhoneSchema,
  // 角色按编码传（调用方是旧的用户管理页）；库里存的是角色记录的 ID
  role: z.string().trim().min(2).max(32).default('user'),
  accessibleCustomerIds: z.array(z.string().min(1)).default([]),
})

// P1-07：用户创建（PRD §6.2.10），要有「管理用户」权限点。能分派哪些角色由用户集合的钩子判断：
// 只有系统管理员能分派系统管理员角色，任何人不能分派权限或数据范围超过自己的角色
export const POST = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    if (!can(auth.user, 'users.manage')) return jsonError(deniedMessage('users.manage'), 403)

    const parsed = createUserSchema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten())
    const { email, password, username, role, accessibleCustomerIds } = parsed.data
    const phone = parsed.data.phone || undefined

    const existing = await payload.find({
      collection: 'users',
      where: { email: { equals: email } },
      limit: 1,
      overrideAccess: true,
    })
    if (existing.docs[0]) return jsonError(`邮箱已被使用：${email}`, 422)

    if (phone) {
      const taken = await payload.count({ collection: 'users', where: { phone: { equals: phone } }, overrideAccess: true })
      if (taken.totalDocs > 0) return jsonError('手机号已被使用。', 422)
    }

    const roleId = await roleIdByCode(payload, role).catch(() => '')
    if (!roleId) return jsonError('角色不存在。', 422)

    const user = await payload.create({
      collection: 'users',
      data: {
        email,
        password,
        username,
        ...(phone ? { phone } : {}),
        role: roleId,
        status: 'active',
        _verified: true,
        emailVerifiedAt: new Date().toISOString(),
        authMethods: ['email_password'],
        accessibleCustomers: accessibleCustomerIds,
      },
      // 带上操作人、不绕过访问控制：能不能分派这个角色、能不能动这个账号，由用户集合的钩子判断（与后台表单同一处规则）。
      // 以系统身份建号的话，一个只有「管理用户」权限的账号就能给自己造出一个系统管理员。
      // 审计也只由集合钩子记一条（admin_create_user），这里不再另记
      user: auth.user,
      overrideAccess: false,
    })

    return jsonOk({ userId: user.id })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
