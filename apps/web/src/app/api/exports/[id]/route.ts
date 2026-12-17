import { headers as getHeaders } from 'next/headers'

import { can, deniedMessage } from '@/lib/access/policy'
import { localizeApiMessage } from '@/i18n/apiMessages'
import { localeOfRequest } from '@/i18n/server'
import { getExportQueue } from '@/lib/queue/queues'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 查询导出任务状态（PRD §13.5）：仅登录员工可查
export const GET = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    if (!can(auth.user, 'exports.read')) return jsonError(deniedMessage('exports.read'), 403)

    const job = await getExportQueue().getJob(id)
    if (!job) return jsonError('导出任务不存在或已过期。', 404)

    const state = await job.getState()
    // 失败的原因是 Worker 里抛出的原句：按请求的语言取词，没登记译文的出错原文原样返回
    const failedReason = job.failedReason ? localizeApiMessage(job.failedReason, await localeOfRequest(request)).text : null
    return jsonOk({
      exportJobId: job.id,
      name: job.name,
      state,
      progress: job.progress,
      result: job.returnvalue ?? null,
      failedReason,
      timestamp: job.timestamp,
      finishedOn: job.finishedOn || null,
    })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
