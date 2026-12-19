import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'
import { isLocale } from '@/i18n/config'
import { localizeApiMessage } from '@/i18n/apiMessages'
import { localeOfRequest } from '@/i18n/server'

import { can, canAccessCustomer } from '@/lib/access/policy'
import { getExportQueue } from '@/lib/queue/queues'
import { parseBomLayerFilter, resolveExportTemplateForBom } from '@/modules/bom'
import { assertExportAllowed } from '@/modules/review'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 可选请求体：{ templateId?, locale?, layer?, showInternalColumns? }；空请求体（旧调用方直接 POST）照常按客户/全局默认回退。
// showInternalColumns（清单第 194 节）：导出的 Excel 里显示内部列——默认 false，传统 30 列的六个内部列写成隐藏列
// （数据还在文件里，接文件的人可以取消隐藏）；true 时照常显示。写错类型按参数不合法回 422
const exportRequestSchema = z.object({
  templateId: z.string().max(80).optional(),
  locale: z.string().max(20).optional(),
  layer: z.union([z.string(), z.number()]).nullish(),
  showInternalColumns: z.boolean().optional(),
})

const relationId = (value: unknown) => {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object' && 'id' in value) return String(value.id)
  return ''
}

// 异步导出 BOM 转化结果（PRD §13.5 / P1-05；v0.17.0 支持可选 templateId 指定自定义导出模板或 'legacy' 回退传统 30 列）。
// 请求体里带 layer（层号，清单第 193 节）时只导出那一层的行：文件另存一份，不顶替这份 BOM 的「转化结果」，页面轮询 GET 拿到文件后直接下载。
// GET ?jobId=<任务号>：只有发起这个任务的人能查，所以不要求「导出任务：查看」权限点。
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

    // 可选请求体（形状不对按参数不合法回 422）：空请求体（旧调用方直接 POST）照常按客户/全局默认回退
    const body = exportRequestSchema.parse(await request.json().catch(() => ({})))
    // 导出范围：给了 layer 就必须是层号或 'none'（没有层的行），别的写法按参数不合法处理
    const wantsLayer = body?.layer !== undefined && body?.layer !== null && body?.layer !== ''
    const layer = parseBomLayerFilter(body?.layer)
    if (wantsLayer && layer === '') return jsonError('请求参数不合法。', 422)
    const requestedTemplateId = body.templateId && body.templateId.trim() ? body.templateId.trim() : undefined
    // 导出语言：请求里带了合法的 locale 就用它（导出对话框里选的），否则取界面语言。Worker 按它写表名、表头与取值
    const locale = body.locale && isLocale(body.locale) ? body.locale : await localeOfRequest(request)
    // 显示内部列（清单第 194 节）：默认 false——Worker 把传统 30 列的六个内部列写成隐藏列；任务上记下这次的选择
    const showInternalColumns = body?.showInternalColumns === true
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
        showInternalColumns,
        ...(layer === '' ? {} : { layer }),
      },
      // 只导出某一层的任务在编号里带上层：按层导出可以连着做几次，各是各的任务
      { jobId: `export-${id}-${matchingRunId}${layer === '' ? '' : `-L${layer}`}-${Date.now()}` },
    )

    return jsonOk({
      status: 'queued',
      exportJobId: job.id,
      matchingRunId,
      templateId: resolvedTemplate?.id ?? null,
      templateName: resolvedTemplate?.name ?? null,
      // 这一次是不是只导出某一层（层号或 'none'）
      layer: layer === '' ? null : layer,
      // 这一次显示不显示内部列（清单第 194 节）
      showInternalColumns,
    })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}

// 按层导出的任务状态（页面每 1.5 秒问一次）：任务的编号只认这一种前缀，再核对发起人——别人拿到任务号也查不到
export const GET = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const jobId = new URL(request.url).searchParams.get('jobId') || ''
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再导出结果。', 401)
    const jobMissing = '导出任务不存在或已过期。'
    if (!jobId.startsWith(`export-${id}-`)) return jsonError(jobMissing, 404)
    const job = await getExportQueue().getJob(jobId)
    if (!job || String((job.data as { triggeredBy?: string }).triggeredBy ?? '') !== String(auth.user.id)) return jsonError(jobMissing, 404)
    const state = await job.getState()
    // 失败的原因是 Worker 里抛出的原句：按请求的语言取词，没登记译文的出错原文原样返回
    const failedReason = job.failedReason ? localizeApiMessage(job.failedReason, await localeOfRequest(request)).text : null
    return jsonOk({ exportJobId: job.id, state, result: job.returnvalue ?? null, failedReason, finishedOn: job.finishedOn || null })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
