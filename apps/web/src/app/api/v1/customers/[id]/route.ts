import { NextResponse } from 'next/server'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError, jsonError } from '@/lib/utils/http'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// 一个客户（清单第 206 节）：按集合的读访问取（客户范围之外的、不存在的都按不存在回 404，不说明它在不在）
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'customers:read')
    const headers = rateLimitHeaders(auth.rateLimit)
    const { id } = await context.params
    const customer = await payload
      .findByID({ collection: 'customers', id, depth: 0, user: auth.actor, overrideAccess: false, disableErrors: true })
      .catch(() => null)
    if (!customer) return jsonError('客户不存在。', 404, undefined, undefined, { headers })
    const aliases = Array.isArray(customer.aliases) ? customer.aliases.map((alias) => String((alias as { value?: unknown })?.value ?? '')).filter(Boolean) : []
    return NextResponse.json(
      {
        success: true,
        data: {
          id: String(customer.id),
          name: customer.name || '',
          code: customer.code || '',
          status: customer.status || 'active',
          aliases,
          updatedAt: String(customer.updatedAt || ''),
        },
      },
      { headers },
    )
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
