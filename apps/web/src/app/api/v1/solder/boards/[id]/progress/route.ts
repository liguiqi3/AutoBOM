import { NextResponse } from 'next/server'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError, jsonError, parseRequestJSON } from '@/lib/utils/http'
import { boardOf, getBoardPcbdata, getProgressRefs, setProgressRefs } from '@/modules/solder'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// BOM焊接经开放接口开放（清单第 194 节）：GET / PUT /api/v1/solder/boards/{id}/progress——
// 调用方（密钥所属的账号）自己在这块板子上的进度。PUT 的形状与页面用的接口相同：{ done: [位号…] } 整行更新，
// 提交上来的位号先按板子的位号清单取交集再存（不认识的丢掉）。进度是「自己的工作记录」：
// 读与写都只要 solder:read（会话鉴权要求「BOM焊接：查看」权限点）
type Context = { params: Promise<{ id: string }> }

export async function GET(request: Request, context: Context) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'solder:read')
    const { id } = await context.params
    // 进度是「自己的工作记录」，但板子的存在性要先核对：看不见的板子按 404 回（不返回空清单装作存在）
    await boardOf(payload, auth.actor, id)
    const done = await getProgressRefs(payload, { user: auth.actor, boardId: id })
    return NextResponse.json({ success: true, data: { done } }, { headers: rateLimitHeaders(auth.rateLimit) })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}

export async function PUT(request: Request, context: Context) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'solder:read')
    const { id } = await context.params
    const body = await parseRequestJSON(request)
    if (!Array.isArray((body as { done?: unknown }).done)) {
      return jsonError('请求参数不合法：done 应当是位号数组。', 422, undefined, undefined, { headers: rateLimitHeaders(auth.rateLimit) })
    }
    // 取交集要板子的位号清单：pcbdata 从对象存储读一次（保存是低频操作，与页面用的接口同一个口径）。
    // footprints 显式按「有 ref 的元件」读：类型经导入器包进来，包边界上的类型按 unknown 级联
    const pcbdata = await getBoardPcbdata(payload, { user: auth.actor, boardId: id })
    const knownRefs = new Set((pcbdata.footprints as Array<{ ref: string }>).map((footprint) => footprint.ref))
    const done = await setProgressRefs(payload, { user: auth.actor, boardId: id, done: (body as { done: unknown }).done, knownRefs })
    return NextResponse.json({ success: true, data: { done } }, { headers: rateLimitHeaders(auth.rateLimit) })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
