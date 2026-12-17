import { headers as getHeaders } from 'next/headers'

import { can, deniedMessage } from '@/lib/access/policy'
import { loadSystemDiagnostics } from '@/lib/diagnostics'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'

export const runtime = 'nodejs'

export const GET = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再查看系统诊断。', 401)
    if (!can(auth.user, 'admin.access')) return jsonError(deniedMessage('admin.access'), 403)
    const diagnostics = await loadSystemDiagnostics()
    return jsonOk({ diagnostics })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
