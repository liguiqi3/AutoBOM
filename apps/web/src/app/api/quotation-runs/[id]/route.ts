import { headers as getHeaders } from 'next/headers'

import { loadQuotationRun } from '@/modules/quotation'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 查询批量报价任务的进度（批量报价面板上轮询）
export const GET = async (_request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    const run = await loadQuotationRun(payload, id, auth.user)
    if (!run) return jsonError('批量报价任务不存在。', 404)
    return jsonOk({
      run: {
        id: String(run.id),
        status: run.status,
        total: run.total ?? 0,
        done: run.done ?? 0,
        failed: run.failed ?? 0,
        results: run.results ?? [],
        errorMessage: run.errorMessage || null,
        startedAt: run.startedAt || null,
        finishedAt: run.finishedAt || null,
      },
    })
  } catch (error) {
    return handleRouteError(error, undefined, _request)
  }
}
