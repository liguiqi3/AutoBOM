import { headers as getHeaders } from 'next/headers'

import { COMPARE_SESSION_MESSAGES, getCompareSession } from '@/modules/bom'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 一份对比记录（清单第 191 节）：GET /api/bom/compare/sessions/<id>。
// 换版与转换按此刻的数据重算应定的行、套上保存的取舍；两个文件回保存下来的那一份结果。范围之外与不存在一律 404
export const GET = async (_request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError(COMPARE_SESSION_MESSAGES.SIGN_IN_REQUIRED, 401)
    return jsonOk({ session: await getCompareSession(payload, { sessionId: id, user: auth.user }) })
  } catch (error) {
    return handleRouteError(error, undefined, _request)
  }
}
