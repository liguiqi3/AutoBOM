import { NextResponse } from 'next/server'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError } from '@/lib/utils/http'
import { authenticateV1Request } from '@/modules/platform'
import type { User } from '@/payload-types'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// 客户列表（清单第 206 节）：开放接口里查看这把密钥（账号）客户范围内的客户（id、名称、编码、状态、别名）。
// 客户的新建与修改仍在后台或应用里按「客户：维护」权限点做——这里只读，口径与集合的读访问一致（按数据范围收窄）。
// q 按名称、编码或别名做包含匹配；分页与其它列表接口相同
const listSchema = z.object({
  q: z.string().trim().min(1).max(200).optional(),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
})

const createSchema = z.object({
  name: z.string().trim().min(1).max(200),
  code: z.string().trim().max(60).optional(),
  status: z.enum(['active', 'inactive']).optional(),
  aliases: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
  contactInfo: z.record(z.string(), z.unknown()).optional(),
  notes: z.string().max(2000).optional(),
})

const viewOf = (customer: { id: string | number; name?: string | null; code?: string | null; status?: string | null; updatedAt?: string | null; aliases?: Array<{ value?: string | null }> | null }) => ({
  id: String(customer.id),
  name: customer.name || '',
  code: customer.code || '',
  status: customer.status || 'active',
  aliases: (customer.aliases ?? []).map((alias) => String(alias?.value ?? '')).filter(Boolean),
  updatedAt: String(customer.updatedAt || ''),
})

export async function GET(request: Request) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'customers:read')
    const query = listSchema.parse(Object.fromEntries(new URL(request.url).searchParams))
    const result = await payload.find({
      collection: 'customers',
      user: auth.actor,
      overrideAccess: false,
      where: query.q
        ? {
            or: [
              { name: { contains: query.q } },
              { code: { contains: query.q } },
              { 'aliases.value': { contains: query.q } },
            ],
          }
        : undefined,
      page: query.page,
      limit: query.limit,
      sort: 'name',
      depth: 0,
    })
    return NextResponse.json(
      {
        success: true,
        data: result.docs.map((customer) => viewOf(customer as never)),
        pagination: { page: result.page, limit: query.limit, totalDocs: result.totalDocs, totalPages: result.totalPages },
      },
      { headers: rateLimitHeaders(auth.rateLimit) },
    )
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}

// 新建客户（清单第 207 节）：作用域 customers:write（对应「客户：维护」权限点）。编码没给就按名称生成（与后台同一个钩子）；
// 客户名不允许与已有客户大小写不敏感地重复（422）
export async function POST(request: Request) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'customers:write')
    const body = createSchema.parse(await request.json().catch(() => ({})))
    const created = await payload.create({
      collection: 'customers',
      data: {
        name: body.name,
        ...(body.code ? { code: body.code } : {}),
        status: body.status ?? 'active',
        ...(body.aliases ? { aliases: body.aliases.map((value) => ({ value })) } : {}),
        ...(body.contactInfo !== undefined ? { contactInfo: body.contactInfo } : {}),
        ...(body.notes !== undefined ? { notes: body.notes } : {}),
      } as never,
      user: auth.actor as unknown as User,
      overrideAccess: false,
    })
    return NextResponse.json({ success: true, data: viewOf(created as never) }, { status: 201, headers: rateLimitHeaders(auth.rateLimit) })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
