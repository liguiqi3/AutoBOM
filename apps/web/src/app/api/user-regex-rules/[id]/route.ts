import { restReadDoc } from '../../_shared/payloadRest'
import { headers as getHeaders } from 'next/headers'

import { can } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'

import { rulePatchSchema } from '../route'

export const runtime = 'nodejs'

// 读取时按集合的访问控制过滤：非管理人员读不到别人的规则，表现为「不存在」
const findOwnOrStaff = async (payload: Awaited<ReturnType<typeof getPayloadClient>>, id: string, user: { id: string }) =>
  payload
    .findByID({ collection: 'user-regex-rules', id, user, overrideAccess: false, depth: 0 })
    .catch(() => null)

// 编辑个人规则：归属人本人或管理员/物料工程师
export const PATCH = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    if (!can(auth.user, 'rules.personal')) return jsonError('当前账号不能维护个人规则。', 403)
    if (!(await findOwnOrStaff(payload, id, auth.user))) return jsonError('规则不存在，或无权维护。', 404)

    const parsed = rulePatchSchema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten())
    const { applicableCustomerIds, ...fields } = parsed.data

    const doc = await payload.update({
      collection: 'user-regex-rules',
      id,
      data: { ...fields, ...(applicableCustomerIds !== undefined ? { applicableCustomers: applicableCustomerIds } : {}) },
      user: auth.user,
    })
    return jsonOk({ id: doc.id })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}

export const DELETE = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    if (!can(auth.user, 'rules.personal')) return jsonError('当前账号不能维护个人规则。', 403)
    if (!(await findOwnOrStaff(payload, id, auth.user))) return jsonError('规则不存在，或无权维护。', 404)

    await payload.delete({ collection: 'user-regex-rules', id, user: auth.user })
    return jsonOk({ id })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}

// 本路由只接管 PATCH / DELETE；读取交还 Payload 的 REST；
// 否则同路径的 GET 会是 405（Payload 后台里该集合的页面因此打不开）
const rest = restReadDoc('user-regex-rules')
export const GET = rest.GET
export const OPTIONS = rest.OPTIONS
