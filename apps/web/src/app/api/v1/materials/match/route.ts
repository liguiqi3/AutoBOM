import { NextResponse } from 'next/server'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError } from '@/lib/utils/http'
import { matchMaterialsBatch } from '@/modules/integrations'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const schema = z.object({
  topK: z.number().int().min(1).max(10).optional(),
  // 物料库（清单第 205 节）：对着哪个物料库推荐；不给时是系统库
  materialLibraryId: z.string().trim().optional().nullable(),
  items: z
    .array(
      z.object({
        refdes: z.string().optional(),
        manufacturerPN: z.string().optional(),
        customerPartNumber: z.string().optional(),
        description: z.string().optional(),
        packageRaw: z.string().optional(),
      }),
    )
    // 条数上限不在这里拦（校验里写了上限会回 422）：交给 matchMaterialsBatch 回 413，与文档的大小上限表一致
    .min(1),
})

export async function POST(request: Request) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'materials:read')
    const body = schema.parse(await request.json().catch(() => ({})))
    const results = await matchMaterialsBatch(payload, { items: body.items, topK: body.topK, actor: auth.actor, materialLibraryId: body.materialLibraryId })
    return NextResponse.json({ success: true, data: results }, { headers: rateLimitHeaders(auth.rateLimit) })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
