import { restRead, relayRestQuery } from '../_shared/payloadRest'
import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { can } from '@/lib/access/policy'
import { PATTERN_LIMITS } from '@/modules/rules'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 新建与编辑共用一份字段定义。校验（编译、回溯实测、数量上限、客户范围）在集合钩子里统一执行，
// 这里只做入参形态与登录态/角色检查
export const ruleInputSchema = z.object({
  name: z.string().min(1, '算子名称不能为空').max(PATTERN_LIMITS.name),
  pattern: z.string().min(1, '正则表达式不能为空').max(PATTERN_LIMITS.pattern, '正则表达式过长'),
  flags: z.string().max(PATTERN_LIMITS.flags).optional().default('i'),
  priority: z.coerce.number().int().min(0).max(9999).optional().default(100),
  enabled: z.boolean().optional().default(true),
  // 不传或空数组表示适用于该用户的全部客户
  applicableCustomerIds: z.array(z.string().min(1)).max(200).optional().default([]),
  // 仅管理员与物料工程师可以替别人维护；其他人传了也按本人处理
  owner: z.string().min(1).optional(),
})

export const rulePatchSchema = ruleInputSchema.omit({ owner: true }).partial()

// 个人正则规则：某个用户自己维护的参数算子，可指定适用客户。只读审计员只读
export const POST = async (request: Request) => {
  // Payload 后台的关系字段下拉用「POST + 方法改写头」查询；这类请求不是创建，交还给 Payload 的 REST 处理
  const relayed = await relayRestQuery(request, 'user-regex-rules')
  if (relayed) return relayed
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    if (!can(auth.user, 'rules.personal')) return jsonError('当前账号不能维护个人规则。', 403)

    const parsed = ruleInputSchema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten())
    const { applicableCustomerIds, owner, ...fields } = parsed.data

    const doc = await payload.create({
      collection: 'user-regex-rules',
      data: { ...fields, owner: owner && can(auth.user, 'rules.write') ? owner : auth.user.id, applicableCustomers: applicableCustomerIds },
      user: auth.user,
    })
    return jsonOk({ id: doc.id })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}

// 本路由只接管 POST；读取交还 Payload 的 REST；
// 否则同路径的 GET 会是 405（Payload 后台里该集合的页面因此打不开）
const rest = restRead('user-regex-rules')
export const GET = rest.GET
export const OPTIONS = rest.OPTIONS
