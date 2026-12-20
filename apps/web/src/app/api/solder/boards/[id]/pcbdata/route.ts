import { headers as getHeaders } from 'next/headers'

import { getBoardPcbdata } from '@/modules/solder'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 焊接板的视图数据（清单第 194 节，BOM焊接）：查看器（iframe）取 pcbdata 用。
// 能看板子的人才能取数据（与列表、详情同一条规则）；响应不缓存——进度与板子的增删要立刻反映
type Context = { params: Promise<{ id: string }> }

export const GET = async (request: Request, context: Context) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再使用 BOM焊接。', 401)
    const pcbdata = await getBoardPcbdata(payload, { user: auth.user, boardId: id })
    return Response.json(pcbdata, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
