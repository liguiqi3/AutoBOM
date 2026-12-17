import { headers as getHeaders } from 'next/headers'
import { APIError } from 'payload'

import { can, deniedMessage } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonOk } from '@/lib/utils/http'
import { getIntegrationHealthMetrics } from '@/modules/integrations'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) throw new APIError('请先登录。', 401)
    if (!can(auth.user, 'admin.access')) throw new APIError(deniedMessage('admin.access'), 403)
    const url = new URL(request.url)
    const hours = Number(url.searchParams.get('hours') || 24)
    const metrics = await getIntegrationHealthMetrics(hours)
    return jsonOk(metrics)
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
