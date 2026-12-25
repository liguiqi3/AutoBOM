import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { can } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'
import { CUSTOMER_MANAGE_MESSAGES, createCustomer, listCustomers } from '@/modules/customers'

export const runtime = 'nodejs'

// 工作台客户列表（清单第 208 节）：GET 分页查客户（带项目数 / BOM 数，按数据范围收窄）；POST 新建客户。
// 路径放在 /api/customers/manage 下：/api/customers 与 /api/customers/{id} 仍是 Payload REST（后台表单与脚本用），不被工作台接口占用
const listSchema = z.object({
  q: z.string().trim().max(200).optional(),
  status: z.enum(['active', 'inactive']).optional(),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
})

const createSchema = z.object({
  name: z.string().trim().min(1).max(200),
  code: z.string().trim().max(60).optional(),
  status: z.enum(['active', 'inactive']).optional(),
  aliases: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
  contact: z.string().max(200).optional(),
  phone: z.string().max(60).optional(),
  email: z.union([z.string().email(), z.literal('')]).optional(),
  notes: z.string().max(2000).optional(),
})

export const GET = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    if (!can(auth.user, 'customers.read')) return jsonError(CUSTOMER_MANAGE_MESSAGES.READ_DENIED, 403)
    const parsed = listSchema.safeParse(Object.fromEntries(new URL(request.url).searchParams))
    if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten())
    return jsonOk(await listCustomers(payload, auth.user, parsed.data))
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}

export const POST = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    if (!can(auth.user, 'customers.write')) return jsonError(CUSTOMER_MANAGE_MESSAGES.WRITE_DENIED, 403)
    const parsed = createSchema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten())
    const customer = await createCustomer(payload, auth.user, parsed.data)
    return jsonOk({ customer }, { status: 201 })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
