import { headers as getHeaders } from 'next/headers'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonOk } from '@/lib/utils/http'
import { sendWebhookTest } from '@/modules/platform'

export const runtime = 'nodejs'

// 后台的「测试推送」：只发给路径上的这一个订阅，即时发送、不进事件外箱（鉴权、停用判断与投递都在服务里）
export const POST = async (_request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const { id } = await context.params
    const deliveries = await sendWebhookTest(payload, { webhookId: id, actor: auth.user })
    return jsonOk({ deliveries })
  } catch (err) {
    return handleRouteError(err, undefined, _request)
  }
}
