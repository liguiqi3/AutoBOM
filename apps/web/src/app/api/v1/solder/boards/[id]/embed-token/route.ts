import { NextResponse } from 'next/server'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError, readJsonBody } from '@/lib/utils/http'
import { issueEmbedTokenForBoard } from '@/modules/solder'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// BOM焊接经开放接口开放（清单第 194 节）：POST /api/v1/solder/boards/{id}/embed-token——
// 给一块板子签一枚短期的嵌入令牌，别的系统拿 { token, url, expiresAt } 在 iframe 里嵌 /embed/solder/{id}?token=…。
// 令牌绑定板子 ID 与签发账号（密钥所属账号），默认 12 小时；请求体可选 { hours }（整数，1 起；超过 168 不报错，
// 签发服务按 7 天夹住——与规范、文档同一口径）。请求体走开放接口统一的读取（与换版对比的接口同一个 64 KB 上限）。
// 看不见的板子按 404 回。取令牌只要 solder:read（查看本来就是「BOM焊接：查看」权限点里的工作）
const bodySchema = z.object({ hours: z.coerce.number().int().min(1).optional() })

type Context = { params: Promise<{ id: string }> }

export async function POST(request: Request, context: Context) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'solder:read')
    const headers = rateLimitHeaders(auth.rateLimit)
    const read = await readJsonBody(request, { maxBytes: 64 * 1024, headers })
    if (!read.ok) return read.response
    const { hours } = bodySchema.parse(read.body)
    const { id } = await context.params
    const result = await issueEmbedTokenForBoard(payload, { user: auth.actor, boardId: id, ttlSec: hours === undefined ? undefined : hours * 60 * 60 })
    return NextResponse.json({ success: true, data: result }, { headers })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
