import { headers as getHeaders } from 'next/headers'
import { isLocale } from '@/i18n/config'
import { localeOfRequest } from '@/i18n/server'

import { can, canAccessCustomer } from '@/lib/access/policy'
import { getExportQueue } from '@/lib/queue/queues'
import { resolveExportTemplateForBom } from '@/modules/bom'
import { assertExportAllowed } from '@/modules/review'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'

export const runtime = 'nodejs'

const relationId = (value: unknown) => {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object' && 'id' in value) return String(value.id)
  return ''
}

// 异步导出 BOM 转化结果（PRD §13.5 / P1-05；v0.17.0 支持可选 templateId 指定自定义导出模板或 'legacy' 回退传统 30 列）
export const POST = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再导出结果。', 401)
    // 先判权限再查记录：否则「404 不存在」和「403」的区别会告诉没有权限的人某个 BOM 在不在
    if (!can(auth.user, 'bom.export')) return jsonError('当前账号不能导出 BOM。', 403)

    const bomFile = await payload.findByID({ collection: 'bom-files', id, overrideAccess: true }).catch(() => null)
    if (!bomFile) return jsonError('BOM 不存在。', 404)

    // 数据范围：只能导出自己触达的客户名下的 BOM
    const customerId = relationId(bomFile.customer)
    if (!canAccessCustomer(auth.user, customerId)) {
      return jsonError('当前账号无权导出该客户的 BOM。', 403)
    }
    // 四眼审批（阶段 3-5）：客户要求交付前审批的 BOM，审批没通过时不能生成导出
    await assertExportAllowed(payload, id)

    // 可选请求体：{ templateId?: string }；空请求体（旧调用方直接 POST）照常按客户/全局默认回退
    const body = (await request.json().catch(() => ({}))) as { templateId?: unknown; locale?: unknown }
    const requestedTemplateId = typeof body?.templateId === 'string' && body.templateId.trim() ? body.templateId.trim() : undefined
    // 导出语言：请求里带了合法的 locale 就用它（导出对话框里选的），否则取界面语言。Worker 按它写表名、表头与取值
    const locale = typeof body?.locale === 'string' && isLocale(body.locale) ? body.locale : await localeOfRequest(request)
    const resolvedTemplate = await resolveExportTemplateForBom(payload, { customerId, templateId: requestedTemplateId })

    const latestRun = await payload.find({
      collection: 'matching-runs',
      where: { bomFile: { equals: id } },
      sort: '-createdAt',
      limit: 1,
      overrideAccess: true,
    })
    const matchingRunId = latestRun.docs[0]?.id || ''
    if (!matchingRunId) return jsonError('该 BOM 尚无匹配运行记录，无法导出。', 422)

    const job = await getExportQueue().add(
      'export-bom-result',
      {
        bomFileId: id,
        matchingRunId,
        customerId,
        triggeredBy: auth.user.id,
        exportTemplateId: requestedTemplateId === 'legacy' ? 'legacy' : resolvedTemplate?.id,
        locale,
      },
      { jobId: `export-${id}-${matchingRunId}-${Date.now()}` },
    )

    return jsonOk({
      status: 'queued',
      exportJobId: job.id,
      matchingRunId,
      templateId: resolvedTemplate?.id ?? null,
      templateName: resolvedTemplate?.name ?? null,
    })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
