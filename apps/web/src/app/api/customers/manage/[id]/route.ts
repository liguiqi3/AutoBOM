import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { can } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'
import { CUSTOMER_MANAGE_MESSAGES, deleteCustomer, updateCustomer } from '@/modules/customers'

export const runtime = 'nodejs'

// 工作台客户列表：PATCH 修改客户的部分字段（没带的字段不动）；DELETE 删除客户（仍被 BOM、匹配运行、项目、报价单或条款引用时拒绝）
const updateSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  code: z.string().trim().max(60).optional(),
  status: z.enum(['active', 'inactive']).optional(),
  aliases: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
  contact: z.string().max(200).optional(),
  phone: z.string().max(60).optional(),
  email: z.union([z.string().email(), z.literal('')]).optional(),
  notes: z.string().max(2000).optional(),
})

export const PATCH = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    if (!can(auth.user, 'customers.write')) return jsonError(CUSTOMER_MANAGE_MESSAGES.WRITE_DENIED, 403)
    const parsed = updateSchema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten())
    const { id } = await context.params
    const customer = await updateCustomer(payload, auth.user, id, parsed.data)
    return jsonOk({ customer })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}

export const DELETE = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    if (!can(auth.user, 'customers.write')) return jsonError(CUSTOMER_MANAGE_MESSAGES.WRITE_DENIED, 403)
    const { id } = await context.params
    const result = await deleteCustomer(payload, auth.user, id)
    return jsonOk(result)
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
