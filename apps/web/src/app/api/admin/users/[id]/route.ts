import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { optionalPhoneSchema } from '@/lib/auth/schemas'
import { can, deniedMessage } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { roleIdByCode } from '@/modules/identity'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'

export const runtime = 'nodejs'

const updateUserSchema = z.object({
  status: z.enum(['active', 'pending_verification', 'disabled', 'locked']).optional(),
  // 角色按编码传；库里存的是角色记录的 ID
  role: z.string().trim().min(2).max(32).optional(),
  // 传空串表示清空手机号
  phone: optionalPhoneSchema,
  accessibleCustomerIds: z.array(z.string().min(1)).optional(),
})

// P1-07：用户状态/角色/手机号/客户范围更新（PRD §6.2.10），要有「管理用户」权限点。能不能动这个账号、能分派哪些角色
// 由用户集合的钩子判断（与后台表单同一处规则），审计也由钩子记（admin_update_user，带变更前后快照）
export const PATCH = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    if (!can(auth.user, 'users.manage')) return jsonError(deniedMessage('users.manage'), 403)
    if (String(auth.user.id) === String(id)) {
      return jsonError('不能通过该接口修改自己的账号（避免自锁）。', 422)
    }

    const parsed = updateUserSchema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten())
    const { status, role, accessibleCustomerIds } = parsed.data
    // 手机号与其它字段不同：未传表示不改，传了空串表示清空
    const phoneProvided = parsed.data.phone !== undefined
    const phone = parsed.data.phone || null
    if (!status && !role && !accessibleCustomerIds && !phoneProvided) {
      return jsonError('没有可更新的字段。', 422)
    }

    const existing = await payload.findByID({ collection: 'users', id, overrideAccess: true }).catch(() => null)
    if (!existing) return jsonError('用户不存在。', 404)

    if (phone) {
      const taken = await payload.count({
        collection: 'users',
        where: { and: [{ phone: { equals: phone } }, { id: { not_equals: id } }] },
        overrideAccess: true,
      })
      if (taken.totalDocs > 0) return jsonError('手机号已被使用。', 422)
    }

    const roleId = role ? await roleIdByCode(payload, role).catch(() => '') : ''
    if (role && !roleId) return jsonError('角色不存在。', 422)

    const user = await payload.update({
      collection: 'users',
      id,
      data: {
        ...(status ? { status } : {}),
        ...(roleId ? { role: roleId } : {}),
        ...(phoneProvided ? { phone } : {}),
        ...(accessibleCustomerIds ? { accessibleCustomers: accessibleCustomerIds } : {}),
      },
      // 带上操作人、不绕过访问控制：能不能动这个账号、能不能分派这个角色，由用户集合的钩子判断（与后台表单同一处规则）。
      // 审计也只由集合钩子记一条（admin_update_user，带变更前后快照），这里不再另记
      user: auth.user,
      overrideAccess: false,
    })

    return jsonOk({ userId: user.id })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
