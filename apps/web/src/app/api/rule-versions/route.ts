import { restRead, relayRestQuery } from '../_shared/payloadRest'
import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { recordAudit } from '@/modules/platform'
import { can, deniedMessage } from '@/lib/access/policy'
import { createDraftFromVersions } from '@/modules/rules'
import { getPayloadClient } from '@/lib/payload'
import { getAdminAwareLocale } from '@/i18n/server'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'

export const runtime = 'nodejs'

const createSchema = z.object({
  // 1~6 个来源版本：单个来源即「复制为新草稿」，多个来源即合并为一个完整草稿
  sourceVersionIds: z.array(z.string().min(1)).min(1).max(6),
  versionCode: z.string().trim().min(2).max(80).optional(),
  description: z.string().trim().max(500).optional(),
})

// 规则版本复制/合并为新草稿：已发布/已归档版本不可原地修改，规则迭代从这里开始
// 要有「规则版本：复制合并、发布、归档」权限点（与发布/归档流转一致：规则影响全局匹配行为）
export const POST = async (request: Request) => {
  // Payload 后台的关系字段下拉用「POST + 方法改写头」查询；这类请求不是创建，交还给 Payload 的 REST 处理
  const relayed = await relayRestQuery(request, 'rule-versions')
  if (relayed) return relayed
  try {
    // 这个接口同时服务 Payload 后台：报错的语言优先取后台的语言，其次才是工作台的语言
    const locale = await getAdminAwareLocale()
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401, undefined, locale)
    if (!can(auth.user, 'rules.publish')) return jsonError(deniedMessage('rules.publish'), 403, undefined, locale)

    const parsed = createSchema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten(), locale)

    // 写给调用方的原因（来源版本不存在 404、版本号用了保留前缀 422、版本号已存在 409）在服务里是 PublicError，
    // 由下面统一处理回。原先这里另有一层 catch 把服务抛出的一切都改成 422 回原文，数据库错误也会这样回出去
    const result = await createDraftFromVersions(payload, { ...parsed.data, user: auth.user })

    await recordAudit(payload, {
      actor: auth.user.id,
      module: 'rules',
      action: 'create_draft',
      targetType: 'rule-versions',
      targetId: result.id,
      afterData: {
        versionCode: result.versionCode,
        sourceVersionIds: parsed.data.sourceVersionIds,
        counts: result.counts,
        skippedDuplicates: result.skippedDuplicates,
      },
    })

    return jsonOk(result)
  } catch (error) {
    return handleRouteError(error, await getAdminAwareLocale().catch(() => undefined), request)
  }
}

// 本路由只接管 POST；读取交还 Payload 的 REST；
// 否则同路径的 GET 会是 405（Payload 后台里该集合的页面因此打不开）
const rest = restRead('rule-versions')
export const GET = rest.GET
export const OPTIONS = rest.OPTIONS
