import { NextResponse } from 'next/server'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError } from '@/lib/utils/http'
import { createProject, listProjects } from '@/modules/customers'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// 项目（清单第 207 节）：GET 列出这个密钥（账号）客户范围内的项目（可按 customerId、status、q 筛，最多 200 条按更新时间倒序）；
// POST 新建项目（name 与 customerId 必填，code 缺省按名称生成）。作用域：读 projects:read、写 projects:write
const createSchema = z.object({
  name: z.string().trim().min(1).max(100),
  customerId: z.string().trim().min(1).max(100),
  code: z.string().trim().max(32).optional(),
  status: z.enum(['active', 'on_hold', 'archived']).optional(),
  notes: z.string().max(2000).optional(),
})

const viewOf = (project: {
  id: string
  name: string
  code: string
  customerId: string
  customerName: string
  status: string
  notes: string
  updatedAt: string
}) => ({
  id: project.id,
  name: project.name,
  code: project.code,
  customerId: project.customerId,
  customerName: project.customerName,
  status: project.status,
  notes: project.notes,
  updatedAt: project.updatedAt,
})

export async function GET(request: Request) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'projects:read')
    const url = new URL(request.url)
    const projects = await listProjects(payload, auth.actor, {
      customerId: url.searchParams.get('customerId')?.trim() || undefined,
      status: url.searchParams.get('status')?.trim() || undefined,
      q: url.searchParams.get('q')?.trim() || undefined,
    })
    return NextResponse.json({ success: true, data: projects.map(viewOf) }, { headers: rateLimitHeaders(auth.rateLimit) })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}

export async function POST(request: Request) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'projects:write')
    const body = createSchema.parse(await request.json().catch(() => ({})))
    const project = await createProject(payload, auth.actor, {
      name: body.name,
      customerId: body.customerId,
      code: body.code,
      status: body.status,
      notes: body.notes,
    })
    return NextResponse.json({ success: true, data: viewOf(project) }, { status: 201, headers: rateLimitHeaders(auth.rateLimit) })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
