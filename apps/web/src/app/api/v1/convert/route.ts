import { NextResponse } from 'next/server'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError } from '@/lib/utils/http'
import { convertBomHeadless } from '@/modules/integrations'
import { authenticateV1Request, withConversionQuota } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const rowSchema = z.object({
  rowNo: z.number().int().positive().optional(),
  refdes: z.string().optional().default(''),
  customerPartNumber: z.string().optional().default(''),
  manufacturerPN: z.string().optional().default(''),
  description: z.string().optional().default(''),
  packageRaw: z.string().optional().default(''),
  qty: z.number().nullable().optional().default(1),
  layer: z.string().optional(),
  externalLineId: z.string().optional(),
})

const convertSchema = z
  .object({
    customerId: z.string().trim().optional(),
    customerCode: z.string().trim().optional(),
    versionLabel: z.string().trim().max(200).optional(),
    matchingProfileId: z.string().trim().optional().nullable(),
    materialLibraryId: z.string().trim().optional().nullable(),
    topK: z.number().int().min(1).max(10).optional(),
    persist: z.boolean().optional().default(false),
    // 行数上限不在这里拦：校验里写了上限，超限的请求会回 422。交给 convertBomHeadless 回 413，文案指向异步接口，
    // 与 Odoo 的同步转化、OpenAPI 和文档是同一个口径
    rows: z.array(rowSchema).min(1),
  })
  .refine((v) => Boolean(v.customerId || v.customerCode), '请提供 customerId 或 customerCode')

export async function POST(request: Request) {
  try {
    const payload = await getPayloadClient()
    const rawBody = await request.json().catch(() => ({}))
    const body = convertSchema.parse(rawBody)
    const auth = await authenticateV1Request(payload, request, body.persist ? 'boms:write' : 'boms:read')
    const idempotencyKey = request.headers.get('idempotency-key')?.trim() || null

    // 每日转化额度：受理一次记一次，幂等重放不占（modules/platform/services/apiUsage.ts）
    const result = await withConversionQuota({
      auth,
      run: (reserve) =>
        convertBomHeadless(payload, {
          customerId: body.customerId,
          customerCode: body.customerCode,
          versionLabel: body.versionLabel,
          matchingProfileId: body.matchingProfileId,
          materialLibraryId: body.materialLibraryId,
          topK: body.topK,
          persist: body.persist,
          idempotencyKey,
          rows: body.rows.map((r, i) => ({
            rowNo: r.rowNo ?? i + 1,
            refdes: r.refdes,
            customerPartNumber: r.customerPartNumber,
            manufacturerPN: r.manufacturerPN,
            description: r.description,
            packageRaw: r.packageRaw,
            qty: r.qty ?? 1,
            layer: r.layer,
            externalLineId: r.externalLineId,
          })),
          beforeAccept: reserve,
          actor: auth.actor,
        }),
      isReplay: (outcome) => outcome.idempotentReplay,
      rowsOf: () => body.rows.length,
    })

    return NextResponse.json(
      { success: true, data: result },
      { status: body.persist && !result.idempotentReplay ? 201 : 200, headers: rateLimitHeaders(auth.rateLimit) },
    )
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
