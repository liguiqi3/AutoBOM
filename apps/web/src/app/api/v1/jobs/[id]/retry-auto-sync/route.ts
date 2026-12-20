import { NextResponse } from 'next/server'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError, jsonError } from '@/lib/utils/http'
import { retryAutoSyncForJob } from '@/modules/integrations'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const bodySchema = z.object({
  connectionIds: z.array(z.string().trim().min(1)).max(50).optional(),
})

// 重试任务里失败的外部自动联动连接（v0.37.0，POST /api/v1/jobs/{id}/retry-auto-sync）：
// 仅重跑上次失败的目标，保留已经成功的连接结果；需要 deliveries:write 作用域（会话鉴权要求 bom.export 权限）
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'deliveries:write')
    const headers = rateLimitHeaders(auth.rateLimit)
    const { id } = await context.params

    const rawText = await request.text().catch(() => '')
    let parsedBody: { connectionIds?: string[] } = {}
    if (rawText.trim()) {
      let rawJson: unknown
      try {
        rawJson = JSON.parse(rawText)
      } catch {
        return jsonError('请求体不是合法的 JSON。', 400, undefined, undefined, { headers })
      }
      parsedBody = bodySchema.parse(rawJson)
    }

    const result = await retryAutoSyncForJob(payload, {
      importJobId: id,
      actor: auth.actor,
      connectionIds: parsedBody.connectionIds,
    })

    return NextResponse.json({ success: true, data: result }, { headers })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
