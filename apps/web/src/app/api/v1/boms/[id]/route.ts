import { NextResponse } from 'next/server'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError, jsonError } from '@/lib/utils/http'
import { authenticateV1Request } from '@/modules/platform'

export const dynamic = 'force-dynamic'

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'boms:read')
    const { id } = await context.params
    const url = new URL(request.url)
    const page = Math.max(1, Number(url.searchParams.get('page') || 1))
    const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit') || 50)))

    const bom = await payload
      .findByID({
        collection: 'bom-files',
        id,
        depth: 1,
        user: auth.actor,
        overrideAccess: false,
      })
      .catch(() => null)
    if (!bom) {
      return jsonError('BOM 不存在或无权访问。', 404, undefined, undefined, rateLimitHeaders(auth.rateLimit))
    }

    const rows = await payload.find({
      collection: 'bom-rows',
      where: { bomFile: { equals: bom.id } },
      page,
      limit,
      sort: 'rowNo',
      depth: 0,
      user: auth.actor,
      overrideAccess: false,
    })

    return NextResponse.json(
      {
        success: true,
        data: {
          id: String(bom.id),
          versionLabel: bom.versionLabel,
          parseStatus: bom.parseStatus,
          lifecycleStatus: bom.lifecycleStatus || 'active',
          rowCount: Number(bom.rowCount || 0),
          createdAt: bom.createdAt,
          rows: rows.docs.map((r) => ({
            id: String(r.id),
            rowNo: r.rowNo,
            refdes: r.refdes || '',
            customerPartNumber: r.customerPartNumber || '',
            manufacturerPN: r.manufacturerPN || '',
            description: r.description || '',
            packageRaw: r.packageRaw || '',
            qty: r.qty ?? null,
            currentStatus: r.currentStatus,
          })),
        },
        pagination: {
          page: rows.page,
          limit: rows.limit,
          totalDocs: rows.totalDocs,
          totalPages: rows.totalPages,
        },
      },
      { headers: rateLimitHeaders(auth.rateLimit) },
    )
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
