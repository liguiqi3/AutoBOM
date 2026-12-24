import { NextResponse } from 'next/server'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError } from '@/lib/utils/http'
import { listLibraryRevisions, restoreLibraryRevision } from '@/modules/materials'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// 物料库修订历史（清单第 207 节）：GET 列出修订（从新到旧，含差异摘要，不带快照正文）；
// POST { revision } 把库回滚到这一版，写成新的一个修订（不删历史）。作用域：读 libraries:read、回滚 libraries:write
const restoreSchema = z.object({ revision: z.coerce.number().int().min(1).max(1_000_000) })

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'libraries:read')
    const { id } = await context.params
    const revisions = await listLibraryRevisions(payload, { user: auth.actor, libraryId: id })
    return NextResponse.json({ success: true, data: revisions }, { headers: rateLimitHeaders(auth.rateLimit) })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'libraries:write')
    const body = restoreSchema.parse(await request.json().catch(() => ({})))
    const { id } = await context.params
    const result = await restoreLibraryRevision(payload, { user: auth.actor, libraryId: id, revision: body.revision })
    return NextResponse.json({ success: true, data: result }, { headers: rateLimitHeaders(auth.rateLimit) })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
