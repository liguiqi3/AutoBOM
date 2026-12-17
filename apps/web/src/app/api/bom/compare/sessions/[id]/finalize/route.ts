import { headers as getHeaders } from 'next/headers'

import { COMPARE_SESSION_MESSAGES, finalizeCompareSession } from '@/modules/bom'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 定稿（清单第 191 节）：POST /api/bom/compare/sessions/<id>/finalize。
// 应定的都定了（转换对比看这份 BOM 此刻还有没有待定的行）才成；定稿之后这份记录不再改动
export const POST = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError(COMPARE_SESSION_MESSAGES.SIGN_IN_REQUIRED, 401)
    return jsonOk({ session: await finalizeCompareSession(payload, { sessionId: id, user: auth.user }) })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
