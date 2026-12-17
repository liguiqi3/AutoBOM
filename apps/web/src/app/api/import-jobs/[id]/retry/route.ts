import { headers as getHeaders } from 'next/headers'

import { requestRetry } from '@/modules/conversion'
import { getPayloadClient } from '@/lib/payload'
import { getAdminAwareLocale } from '@/i18n/server'
import { handleRouteError, jsonOk } from '@/lib/utils/http'

// 导入任务重试（PRD §6.2.12）：核对、放回队列与审计都在模块服务里（见 modules/conversion/services/jobs/retry.ts）。
// 这个接口同时服务 Payload 后台：报错语言优先取后台的语言
export const POST = async (_request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const result = await requestRetry(payload, { id, user: auth.user })
    return jsonOk(result)
  } catch (error) {
    return handleRouteError(error, await getAdminAwareLocale().catch(() => undefined), _request)
  }
}
