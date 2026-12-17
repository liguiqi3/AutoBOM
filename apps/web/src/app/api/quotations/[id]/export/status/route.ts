import { headers as getHeaders } from 'next/headers'

import { localizeApiMessage } from '@/i18n/apiMessages'
import { localeOfRequest } from '@/i18n/server'
import { loadQuotationFor } from '@/modules/quotation'
import { getQuotationQueue } from '@/lib/queue/queues'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 查询报价单导出任务的状态（页面上点了导出之后轮询）：只给能看这份报价单的人查
export const GET = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const jobId = new URL(request.url).searchParams.get('jobId') || ''
    if (!jobId) return jsonError('缺少 jobId。', 422)

    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    // 任务的编号里带着报价单的 ID：只能查自己那份报价单的导出任务
    if (!jobId.startsWith(`quote-export-${id}-`)) return jsonError('导出任务不存在或已过期。', 404)

    await loadQuotationFor(payload, id, auth.user)
    const job = await getQuotationQueue().getJob(jobId)
    if (!job) return jsonError('导出任务不存在或已过期。', 404)
    const state = await job.getState()
    // 失败的原因是 Worker 里抛出的原句（中文），页面上会原样显示出来：按请求的语言取词，没登记译文的出错原文原样返回
    const failedReason = job.failedReason ? localizeApiMessage(job.failedReason, await localeOfRequest(request)).text : null
    return jsonOk({
      exportJobId: job.id,
      state,
      failedReason,
      result: job.returnvalue ?? null,
      finishedOn: job.finishedOn || null,
    })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
