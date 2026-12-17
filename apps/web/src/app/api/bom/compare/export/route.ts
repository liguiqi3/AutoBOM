import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { LOCALES } from '@/i18n/config'
import { localizeApiMessage } from '@/i18n/apiMessages'
import { localeOfRequest } from '@/i18n/server'

import { getPayloadClient } from '@/lib/payload'
import { getExportQueue } from '@/lib/queue/queues'
import { BOM_COMPARE_EXPORT_JOB, enqueueBomCompareExport, type BomCompareExportJobData } from '@/modules/bom'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'

export const runtime = 'nodejs'

// BOM 换版对比的 Excel（清单第 187 节）。
// POST：入队，由 Worker 生成文件（差异汇总、物料汇总、逐行差异三张表），回 { status: 'queued', exportJobId }。
// GET ?jobId=<任务号>：页面轮询任务状态；只有发起这个任务的人能查，所以不要求「导出任务：查看」权限点。
// locale：导出语言，不带时取界面语言。
const schema = z.object({
  base: z.string().min(1),
  target: z.string().min(1),
  locale: z.enum(LOCALES).optional(),
})

const JOB_MISSING = '导出任务不存在或已过期。'

export const POST = async (request: Request) => {
  try {
    const parsed = schema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten())
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再导出对比结果。', 401)
    const queued = await enqueueBomCompareExport(payload, {
      baseBomId: parsed.data.base,
      targetBomId: parsed.data.target,
      user: auth.user,
      locale: parsed.data.locale ?? (await localeOfRequest(request)),
    })
    return jsonOk({ status: 'queued', exportJobId: queued.jobId })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}

export const GET = async (request: Request) => {
  try {
    const jobId = new URL(request.url).searchParams.get('jobId') || ''
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再导出对比结果。', 401)
    // 任务的编号只认这一种前缀，再核对发起人：别人拿到任务号也查不到
    if (!jobId.startsWith(`${BOM_COMPARE_EXPORT_JOB}-`)) return jsonError(JOB_MISSING, 404)
    const job = await getExportQueue().getJob(jobId)
    if (!job || String((job.data as BomCompareExportJobData).userId ?? '') !== String(auth.user.id)) return jsonError(JOB_MISSING, 404)
    const state = await job.getState()
    // 失败的原因是 Worker 里抛出的原句：按请求的语言取词，没登记译文的出错原文原样返回
    const failedReason = job.failedReason ? localizeApiMessage(job.failedReason, await localeOfRequest(request)).text : null
    return jsonOk({ exportJobId: job.id, state, result: job.returnvalue ?? null, failedReason, finishedOn: job.finishedOn || null })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
