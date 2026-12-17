import { NextResponse } from 'next/server'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError, readJsonBody } from '@/lib/utils/http'
import { ASYNC_CONVERT_MAX_ROWS, buildAsyncConvertResponse, convertOdooBomAsync, odooBomSchema, odooCustomerRefine } from '@/modules/integrations'
import { authenticateV1Request, withConversionQuota } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const maxBodyBytes = Number(process.env.BOM_UPLOAD_MAX_BYTES || 50 * 1024 * 1024)

const schema = z
  .object({
    customerId: z.string().trim().optional(),
    customerCode: z.string().trim().optional(),
    matchingProfileId: z.string().trim().optional().nullable(),
    // v0.36.0：允许传 pushBack=true + connectionId——转化完成后由后台自动把结果推送到指定 Odoo 连接
    pushBack: z.boolean().optional().default(false),
    connectionId: z.string().trim().optional().nullable(),
    bom: odooBomSchema(),
  })
  .refine(odooCustomerRefine.test, odooCustomerRefine.message)
  .refine((data) => !data.pushBack || Boolean(data.connectionId?.trim()), {
    message: '开启 pushBack 时必须提供 connectionId。',
    path: ['connectionId'],
  })

// Odoo 清单的异步转化（POST /api/v1/integrations/odoo/convert-bom/async）：
// 入参与同步接口 convert-bom 相同，行交给后台流水线——同步接口要在请求里等匹配跑完、单次最多 500 行，
// 整机 BOM 动辄上千行，走这里（单次最多 ASYNC_CONVERT_MAX_ROWS 行）。受理后返回 202 与轮询地址 GET /api/v1/jobs/{jobId}，
// 任务完成后取 GET /api/v1/boms/{bomFileId}/export?format=odoo_json，就是与同步接口 odooBom 同形状的结果。
// Odoo 的 line_id 作为 externalLineId 随行保存，结果的 bom_line_ids 里原样带回。
// 传 pushBack=true + connectionId 时，任务完成后自动推送到指定 Odoo 连接（需要 boms:write + deliveries:write）。幂等与去重的口径同 /convert/async
export async function POST(request: Request) {
  try {
    const payload = await getPayloadClient()
    const read = await readJsonBody(request, { maxBytes: maxBodyBytes })
    if (!read.ok) return read.response
    const wantsPushBack = Boolean(
      read.body && typeof read.body === 'object' && (read.body as { pushBack?: unknown }).pushBack === true,
    )
    const auth = await authenticateV1Request(
      payload,
      request,
      wantsPushBack ? ['boms:write', 'deliveries:write'] : 'boms:write',
    )
    const headers = rateLimitHeaders(auth.rateLimit)
    const body = schema.parse(read.body)

    // 每日转化额度：受理一次记一次，内容相同或 Idempotency-Key 相同的重放不占（modules/platform/services/apiUsage.ts）
    const result = await withConversionQuota({
      auth,
      run: (reserve) =>
        convertOdooBomAsync(payload, {
          odooPayload: body.bom,
          customerId: body.customerId,
          customerCode: body.customerCode,
          matchingProfileId: body.matchingProfileId,
          pushBack: body.pushBack,
          connectionId: body.connectionId,
          idempotencyKey: request.headers.get('idempotency-key'),
          beforeAccept: reserve,
          actor: auth.actor,
        }),
      isReplay: (outcome) => outcome.duplicate,
      rowsOf: (outcome) => (outcome.duplicate ? 0 : outcome.rowCount),
    })

    const response = buildAsyncConvertResponse(result, { exportFormat: 'odoo_json', maxRows: ASYNC_CONVERT_MAX_ROWS })
    return NextResponse.json(response.body, { status: response.status, headers })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
