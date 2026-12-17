import { headers as getHeaders } from 'next/headers'

import { listRowComments } from '@/modules/review'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonOk } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 一份 BOM 下的全部行评论（按时间正序；平台蓝图 9.5、阶段 3-4）。复核台随页面一次取完，这里给别的入口与接口核对用。
// 内部备注只有带「复核：内部备注」权限点的人拿得到；范围判断在 review 模块的 listRowComments 里
export const GET = async (_request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const comments = await listRowComments(payload, { bomFileId: id, user: auth.user })
    return jsonOk({ comments })
  } catch (error) {
    return handleRouteError(error, undefined, _request)
  }
}
