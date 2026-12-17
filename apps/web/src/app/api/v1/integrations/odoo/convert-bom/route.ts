import { NextResponse } from 'next/server'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError } from '@/lib/utils/http'
import { convertOdooBomDirect, odooBomSchema, odooCustomerRefine } from '@/modules/integrations'
import { authenticateV1Request, withConversionQuota } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// 载荷的形状（bom 与行）与异步接口共用同一份定义；同步要在请求里等匹配跑完，所以行数有上限（超限 413，见 convertOdooBomDirect）
const convertSchema = z
  .object({
    customerId: z.string().trim().optional(),
    customerCode: z.string().trim().optional(),
    matchingProfileId: z.string().trim().optional().nullable(),
    persist: z.boolean().optional().default(false),
    connectionId: z.string().trim().optional(),
    pushBack: z.boolean().optional().default(false),
    bom: odooBomSchema(),
  })
  .refine(odooCustomerRefine.test, odooCustomerRefine.message)
  // 与异步接口同一个口径：开了 pushBack 却没有 connectionId 时回 422。此前同步接口会落库、回 200，但什么都没有推送
  .refine((data) => !data.pushBack || Boolean(data.connectionId?.trim()), {
    message: '开启 pushBack 时必须提供 connectionId。',
    path: ['connectionId'],
  })

export async function POST(request: Request) {
  try {
    const payload = await getPayloadClient()
    const body = convertSchema.parse(await request.json().catch(() => ({})))
    // pushBack 既落库又把 BOM 内容写出站到 Odoo：两个作用域都要，不能只凭 boms:write 往第三方写数据
    const auth = await authenticateV1Request(
      payload,
      request,
      body.pushBack ? ['boms:write', 'deliveries:write'] : body.persist ? 'boms:write' : 'boms:read',
    )
    const idempotencyKey = request.headers.get('idempotency-key')?.trim() || null

    // 每日转化额度：受理一次记一次，幂等重放不占（modules/platform/services/apiUsage.ts）
    const result = await withConversionQuota({
      auth,
      run: (reserve) =>
        convertOdooBomDirect(payload, {
          odooPayload: body.bom,
          customerId: body.customerId,
          customerCode: body.customerCode,
          matchingProfileId: body.matchingProfileId,
          persist: body.persist,
          connectionId: body.connectionId,
          pushBack: body.pushBack,
          idempotencyKey,
          beforeAccept: reserve,
          actor: auth.actor,
        }),
      isReplay: (outcome) => outcome.idempotentReplay,
      rowsOf: () => body.bom.lines.length,
    })

    return NextResponse.json({ success: true, data: result }, { headers: rateLimitHeaders(auth.rateLimit) })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
