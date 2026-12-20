import { NextResponse } from 'next/server'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError, jsonError } from '@/lib/utils/http'
import { listMaterialUsageEvents, loadMaterialUsageSummary } from '@/modules/materials'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// 一只物料的使用记录（清单第 196 节，需求 R3）：GET /api/v1/materials/{id}/usage。
// 作用域 materials:read。返回使用汇总（份数、项目数、第一次 / 最后一次使用）与分页的使用日志——
// 每一次复用一条，带项目名、客户名、BOM 名、时间、数量与来源（sync / backfill / mock）。
// 统计口径见物料模块 services/usage.ts 的文件头；使用数据按调用人（密钥绑定账号，密钥另带客户范围时取交集）的数据范围收窄，
// 与工作台的同名接口同一个判定
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'materials:read')
    const headers = rateLimitHeaders(auth.rateLimit)
    const { id } = await context.params
    const url = new URL(request.url)
    const page = Math.max(1, Number(url.searchParams.get('page') || 1))
    const limit = Math.max(1, Math.min(100, Number(url.searchParams.get('limit') || 20)))

    const material = await payload
      .findByID({ collection: 'materials', id, depth: 0, user: auth.actor, overrideAccess: false })
      .catch(() => null)
    if (!material) return jsonError('物料不存在。', 404, undefined, undefined, { headers })

    const [summary, events] = await Promise.all([
      loadMaterialUsageSummary(payload, id, auth.actor),
      listMaterialUsageEvents(payload, id, { page, limit }, auth.actor),
    ])
    return NextResponse.json(
      {
        success: true,
        data: { id: String(material.id), materialCode: material.materialCode, ...summary },
        items: events.items,
        pagination: { page, limit, totalDocs: events.totalDocs, totalPages: Math.max(1, Math.ceil(events.totalDocs / limit)) },
      },
      { headers },
    )
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
