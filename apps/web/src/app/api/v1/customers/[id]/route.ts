import { NextResponse } from 'next/server'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError, jsonError } from '@/lib/utils/http'
import type { User } from '@/payload-types'
import { authenticateV1Request } from '@/modules/platform'

const patchSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  code: z.string().trim().min(1).max(60).optional(),
  status: z.enum(['active', 'inactive']).optional(),
  aliases: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
  contactInfo: z.record(z.string(), z.unknown()).optional(),
  notes: z.string().max(2000).optional(),
})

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

// 修改客户（清单第 207 节）：作用域 customers:write。只改客户范围里读得到的客户（读不到按不存在回 404），没带的字段不动
export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'customers:write')
    const headers = rateLimitHeaders(auth.rateLimit)
    const body = patchSchema.parse(await request.json().catch(() => ({})))
    const { id } = await context.params
    const existing = await payload
      .findByID({ collection: 'customers', id, depth: 0, user: auth.actor as unknown as User, overrideAccess: false, disableErrors: true })
      .catch(() => null)
    if (!existing) return jsonError('客户不存在。', 404, undefined, undefined, { headers })
    const data: Record<string, unknown> = {}
    if (body.name !== undefined) data.name = body.name
    if (body.code !== undefined) data.code = body.code
    if (body.status !== undefined) data.status = body.status
    if (body.aliases !== undefined) data.aliases = body.aliases.map((value) => ({ value }))
    if (body.contactInfo !== undefined) data.contactInfo = body.contactInfo
    if (body.notes !== undefined) data.notes = body.notes
    const updated = await payload.update({
      collection: 'customers',
      id,
      data: data as never,
      user: auth.actor as unknown as User,
      overrideAccess: false,
    })
    const aliases = Array.isArray(updated.aliases) ? updated.aliases.map((alias) => String((alias as { value?: unknown })?.value ?? '')).filter(Boolean) : []
    return NextResponse.json(
      {
        success: true,
        data: {
          id: String(updated.id),
          name: updated.name || '',
          code: updated.code || '',
          status: updated.status || 'active',
          aliases,
          updatedAt: String(updated.updatedAt || ''),
        },
      },
      { headers },
    )
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
