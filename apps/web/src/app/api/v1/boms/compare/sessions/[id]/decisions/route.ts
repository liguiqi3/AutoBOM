import { NextResponse } from 'next/server'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError, readJsonBody } from '@/lib/utils/http'
import { COMPARE_DECISION_CHOICES, decideCompareRow } from '@/modules/bom'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const schema = z.object({
  // 对比报告里每一行的 rowKey
  rowKey: z.string().trim().min(1).max(200),
  // keep 保留原始（旧版怎么定、新版这一行就怎么定；新增的行等于新版里不要它）；accept 确认更改（新版这一行按新的来）
  choice: z.enum(COMPARE_DECISION_CHOICES),
  // 确认更改时可以指定候选；不给就用排第一的候选（并列的、没有候选的回 422）
  candidateId: z.string().trim().min(1).optional(),
  comment: z.string().max(1000).optional(),
})

// 一处取舍（清单第 192 节）：POST /api/v1/boms/compare/sessions/{id}/decisions { rowKey, choice, candidateId?, comment? }
// 经复核模块现有的入口写结论，取舍记录上带着结论的批次号；只追加，回这份记录此刻的样子。
// 「保留原始」是沿用旧版这一行的结论时，旧版这一行引用的子 BOM 也一起带过来，带得怎么样放在 data.subBomReferences 里（没有可带的就没有这一项）
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'reviews:write')
    const headers = rateLimitHeaders(auth.rateLimit)
    const { id } = await context.params
    const body = await readJsonBody(request, { maxBytes: 64 * 1024, headers })
    if (!body.ok) return body.response
    const parsed = schema.parse(body.body)
    const data = await decideCompareRow(payload, { sessionId: id, ...parsed, user: auth.actor })
    return NextResponse.json({ success: true, data }, { headers })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
