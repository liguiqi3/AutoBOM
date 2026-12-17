import { headers as getHeaders } from 'next/headers'

import { resolveRowComment } from '@/modules/review'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonOk } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 把一条「对客户的提问」标为已解决（平台蓝图 9.5、阶段 3-4）。已经标过的原样返回；
// 权限点、数据范围与「只有提问能标」在 review 模块的 resolveRowComment 里
export const POST = async (_request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const comment = await resolveRowComment(payload, { id, user: auth.user })
    return jsonOk({ comment })
  } catch (error) {
    return handleRouteError(error, undefined, _request)
  }
}
