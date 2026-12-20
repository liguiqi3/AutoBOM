import { NextResponse } from 'next/server'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError } from '@/lib/utils/http'
import { deleteBoard, getBoardDetail } from '@/modules/solder'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// BOM焊接经开放接口开放（清单第 194 节）。
// GET /api/v1/solder/boards/{id}：元数据、统计、BOM 行与提示（不含 pcbdata 本体，走 /pcbdata）；
//   看不见的板子按 404 回（不透露存在性）。响应里 board 的字段名与页面用的接口一致。
// DELETE /api/v1/solder/boards/{id}：只能删自己建的板子（范围「全部」的角色例外，与服务同一条归属判断）；
//   删除连带板子名下的进度，原始文件与 pcbdata 的对象留在存储里由存储对账回收（与页面同一条口径）
type Context = { params: Promise<{ id: string }> }

export async function GET(request: Request, context: Context) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'solder:read')
    const { id } = await context.params
    const board = await getBoardDetail(payload, { user: auth.actor, boardId: id })
    return NextResponse.json({ success: true, data: { board } }, { headers: rateLimitHeaders(auth.rateLimit) })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}

export async function DELETE(request: Request, context: Context) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'solder:write')
    const { id } = await context.params
    await deleteBoard(payload, { user: auth.actor, boardId: id })
    return NextResponse.json({ success: true, data: { id } }, { headers: rateLimitHeaders(auth.rateLimit) })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
