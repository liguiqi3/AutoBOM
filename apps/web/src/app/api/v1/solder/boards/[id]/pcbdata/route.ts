import { NextResponse } from 'next/server'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError } from '@/lib/utils/http'
import { getBoardPcbdata } from '@/modules/solder'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// BOM焊接经开放接口开放（清单第 194 节）：GET /api/v1/solder/boards/{id}/pcbdata——
// 查看器的视图数据（footprints、bom 分组、板框与板子尺寸这一整套 JSON，字段与查看器模板吃的一致）。
// 看不见的板子按 404 回；pcbdata 文件已经不在存储里时按服务的说法回 404（带 code）。响应不缓存
type Context = { params: Promise<{ id: string }> }

export async function GET(request: Request, context: Context) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'solder:read')
    const { id } = await context.params
    const pcbdata = await getBoardPcbdata(payload, { user: auth.actor, boardId: id })
    return NextResponse.json({ success: true, data: pcbdata }, { headers: { ...rateLimitHeaders(auth.rateLimit), 'Cache-Control': 'no-store' } })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
