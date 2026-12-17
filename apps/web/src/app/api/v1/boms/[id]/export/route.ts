import { NextResponse } from 'next/server'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError } from '@/lib/utils/http'
import { exportBomStructuredResult } from '@/modules/integrations'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'boms:read')
    const { id } = await context.params
    const url = new URL(request.url)
    const format = (url.searchParams.get('format') || 'json').trim().toLowerCase()

    const exported = await exportBomStructuredResult(payload, { bomFileId: id, actor: auth.actor })

    if (format === 'odoo_csv') {
      const safeName = `${exported.versionLabel || id}`.replace(/[^A-Za-z0-9._-]/g, '_')
      return new NextResponse(`\uFEFF${exported.odooCsv}`, {
        status: 200,
        headers: {
          ...rateLimitHeaders(auth.rateLimit),
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="odoo-bom-${safeName}.csv"`,
        },
      })
    }

    if (format === 'odoo_json') {
      return NextResponse.json({ success: true, data: exported.odooPayload }, { headers: rateLimitHeaders(auth.rateLimit) })
    }

    return NextResponse.json(
      {
        success: true,
        data: {
          bomFileId: exported.bomFileId,
          versionLabel: exported.versionLabel,
          customerId: exported.customerId,
          customerCode: exported.customerCode,
          customerName: exported.customerName,
          summary: exported.summary,
          lines: exported.lines,
        },
      },
      { headers: rateLimitHeaders(auth.rateLimit) },
    )
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
