import { NextResponse } from 'next/server'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError } from '@/lib/utils/http'
import { createLibrary, libraryApiView, listUsableLibraries } from '@/modules/materials'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// 物料库经开放接口开放（清单第 206 节）：
//   GET  列出这把密钥（账号）用得了的物料库——系统物料库加上自己的私有库（数据范围是「全部」的角色是所有库）；
//   POST 新建自己的私有库（名称必填、同一个人不能同名、每个账号最多 20 个）。权限、同名与上限都在物料模块的服务里
const createSchema = z.object({
  name: z.string().trim().min(1).max(61),
  description: z.string().trim().max(501).optional(),
})

export async function GET(request: Request) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'libraries:read')
    const libraries = await listUsableLibraries(payload, auth.actor)
    return NextResponse.json({ success: true, data: libraries.map(libraryApiView) }, { headers: rateLimitHeaders(auth.rateLimit) })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}

export async function POST(request: Request) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'libraries:write')
    const body = createSchema.parse(await request.json().catch(() => ({})))
    const library = await createLibrary(payload, { user: auth.actor, name: body.name, description: body.description })
    return NextResponse.json({ success: true, data: libraryApiView(library) }, { status: 201, headers: rateLimitHeaders(auth.rateLimit) })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
