import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { COMPARE_SESSION_MESSAGES, revertCompareDecision } from '@/modules/bom'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 撤销一处取舍（清单第 191 节）：POST /api/bom/compare/sessions/<id>/revert { decisionId }。
// 不是删记录：追加一条「撤销」指向被撤销的那一条；只有这一行最新的一条能撤销。
// 逐行取舍写出的结论只属于这一行时把这一行重新打开，整批沿用与批量处理补记的只撤记录
const schema = z.object({ decisionId: z.string().min(1) })

export const POST = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const parsed = schema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten())
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError(COMPARE_SESSION_MESSAGES.SIGN_IN_REQUIRED, 401)
    return jsonOk({ session: await revertCompareDecision(payload, { sessionId: id, decisionId: parsed.data.decisionId, user: auth.user }) })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
