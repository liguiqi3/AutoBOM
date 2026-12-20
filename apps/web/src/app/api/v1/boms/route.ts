import { NextResponse } from 'next/server'
import type { Payload, Where } from 'payload'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError, jsonError } from '@/lib/utils/http'
import { authenticateV1Request } from '@/modules/platform'

export const dynamic = 'force-dynamic'

// BOM 解析状态的取值：从集合配置里读（单一来源），不在这里再抄一份
const bomStatuses = (payload: Payload): string[] => {
  const field = payload.collections['bom-files'].config.fields.find((candidate) => 'name' in candidate && candidate.name === 'parseStatus')
  const options = field && 'options' in field && Array.isArray(field.options) ? field.options : []
  return options.flatMap((option) => (typeof option === 'string' ? [option] : typeof option?.value === 'string' ? [option.value] : []))
}

export async function GET(request: Request) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'boms:read')
    const url = new URL(request.url)
    const customerId = url.searchParams.get('customerId')?.trim() || undefined
    const status = url.searchParams.get('status')?.trim() || undefined
    const page = Math.max(1, Number(url.searchParams.get('page') || 1))
    const limit = Math.max(1, Math.min(100, Number(url.searchParams.get('limit') || 20)))

    // 状态是枚举：不认识的取值直接回 422 并列出可以填的。不拦的话数据库按枚举比较时报错，调用方拿到的是 500
    const statuses = status ? bomStatuses(payload) : []
    if (status && !statuses.includes(status)) {
      return jsonError('请求参数不合法', 422, { formErrors: [], fieldErrors: { status: [`只能是其中之一：${statuses.join('、')}`] } }, undefined, { headers: rateLimitHeaders(auth.rateLimit) })
    }

    const clauses: Where[] = []
    if (customerId) clauses.push({ customer: { equals: customerId } })
    if (status) clauses.push({ parseStatus: { equals: status } })

    const result = await payload.find({
      collection: 'bom-files',
      where: clauses.length > 0 ? { and: clauses } : undefined,
      page,
      limit,
      depth: 1,
      sort: '-createdAt',
      user: auth.actor,
      overrideAccess: false,
    })

    const data = result.docs.map((doc) => ({
      id: String(doc.id),
      versionLabel: doc.versionLabel,
      customerId: typeof doc.customer === 'object' && doc.customer ? String(doc.customer.id) : String(doc.customer || ''),
      customerName: typeof doc.customer === 'object' && doc.customer && 'name' in doc.customer ? String(doc.customer.name || '') : '',
      parseStatus: doc.parseStatus,
      lifecycleStatus: doc.lifecycleStatus || 'active',
      rowCount: Number(doc.rowCount || 0),
      createdAt: doc.createdAt,
    }))

    return NextResponse.json(
      {
        success: true,
        data,
        pagination: {
          page: result.page,
          limit: result.limit,
          totalDocs: result.totalDocs,
          totalPages: result.totalPages,
        },
      },
      { headers: rateLimitHeaders(auth.rateLimit) },
    )
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
