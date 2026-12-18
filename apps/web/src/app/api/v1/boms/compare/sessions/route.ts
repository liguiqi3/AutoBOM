import { NextResponse } from 'next/server'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError, readJsonBody } from '@/lib/utils/http'
import { COMPARE_KINDS, COMPARE_STATUSES, listCompareSessions, openVersionSession, withRowKeys } from '@/modules/bom'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// 换版对比的对比记录（清单第 192 节，蓝图阶段 10 第二轮）。记录里存两边的输入与逐行的取舍，取舍经复核模块现有的入口写结论。
// 两个上传的文件没有系统里的 BOM，不在开放接口里；导出合并结果的 Excel 也只在页面上有
const listSchema = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  kind: z.enum(COMPARE_KINDS).optional(),
  status: z.enum(COMPARE_STATUSES).optional(),
  // 格式不对的 ID 回 422：带着它去查库，数据库按 UUID 比较时报错，调用方拿到的是 500
  baseBomId: z.uuid().optional(),
  targetBomId: z.uuid().optional(),
})
const createSchema = z.object({
  baseBomId: z.string().trim().min(1),
  targetBomId: z.string().trim().min(1),
})

// GET /api/v1/boms/compare/sessions：对比记录的列表，按当前调用者的数据范围。可以按种类、状态与哪一对版本筛，新的在前
export async function GET(request: Request) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'boms:read')
    const query = listSchema.parse(Object.fromEntries(new URL(request.url).searchParams))
    const { docs, page, totalPages, totalDocs, limit } = await listCompareSessions(payload, { ...query, user: auth.actor })
    return NextResponse.json(
      {
        success: true,
        data: docs,
        pagination: { page, limit, totalDocs, totalPages },
      },
      { headers: rateLimitHeaders(auth.rateLimit) },
    )
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}

// POST /api/v1/boms/compare/sessions { baseBomId, targetBomId }：为一对版本建对比记录，连此刻的报告一起回。
// 同一对版本进行中的记录只有一条：已经有了就回那一条，不另建。建记录就是开始取舍：要 reviews:write 作用域
export async function POST(request: Request) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'reviews:write')
    const headers = rateLimitHeaders(auth.rateLimit)
    const body = await readJsonBody(request, { maxBytes: 64 * 1024, headers })
    if (!body.ok) return body.response
    const parsed = createSchema.parse(body.body)
    const { session, report } = await openVersionSession(payload, { ...parsed, user: auth.actor, create: true })
    if (!session) throw new Error('对比记录没有建成')
    return NextResponse.json({ success: true, data: { session, report: withRowKeys(report) } }, { headers })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
