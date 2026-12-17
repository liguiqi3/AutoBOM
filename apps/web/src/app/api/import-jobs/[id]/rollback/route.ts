import { headers as getHeaders } from 'next/headers'

import { requestRollback } from '@/modules/conversion'
import { getPayloadClient } from '@/lib/payload'
import { getAdminAwareLocale } from '@/i18n/server'
import { handleRouteError, jsonOk } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 回滚一次导入（PRD §6.2.12、§10.5.2）：受理后放进队列执行，立即返回「回滚中」。
// 权限、数据范围、能不能回滚的核对、审计都在模块服务里（见 modules/conversion/services/jobs/rollback.ts）。
// 这个接口同时服务 Payload 后台：报错语言优先取后台的语言
export const POST = async (_request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const result = await requestRollback(payload, { id, user: auth.user })
    return jsonOk(result)
  } catch (error) {
    return handleRouteError(error, await getAdminAwareLocale().catch(() => undefined), _request)
  }
}
