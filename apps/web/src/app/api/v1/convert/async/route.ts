import { NextResponse } from 'next/server'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError, readJsonBody } from '@/lib/utils/http'
import { ASYNC_CONVERT_MAX_ROWS, buildAsyncConvertResponse, enqueueAsyncConvert } from '@/modules/integrations'
import { authenticateV1Request, withConversionQuota } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const maxBodyBytes = Number(process.env.BOM_UPLOAD_MAX_BYTES || 50 * 1024 * 1024)

const rowSchema = z.object({
  rowNo: z.number().int().positive().optional(),
  refdes: z.string().optional(),
  customerPartNumber: z.string().optional(),
  manufacturerPN: z.string().optional(),
  description: z.string().optional(),
  packageRaw: z.string().optional(),
  qty: z.number().nullable().optional(),
  layer: z.string().optional(),
  externalLineId: z.string().optional(),
})

const asyncConvertSchema = z
  .object({
    customerId: z.string().trim().optional(),
    customerCode: z.string().trim().optional(),
    versionLabel: z.string().trim().max(200).optional(),
    conversionProfileId: z.string().trim().nullable().optional(),
    matchingProfileId: z.string().trim().nullable().optional(),
    materialLibraryId: z.string().trim().nullable().optional(),
    exportTemplateId: z.string().trim().nullable().optional(),
    projectId: z.string().trim().nullable().optional(),
    carryOverFromBomId: z.string().trim().nullable().optional(),
    rows: z.array(rowSchema).min(1),
  })
  .refine((v) => Boolean(v.customerId || v.customerCode), '请提供 customerId 或 customerCode')

// Headless 异步 JSON 转化（POST /api/v1/convert/async，v0.34.0）：
// 同步接口单次最多 500 行且在请求里跑完匹配；这里受理后交给 Worker 跑与 Excel 上传相同的流水线，
// 返回 202 Accepted 与轮询地址 GET /api/v1/jobs/{jobId}，完成时发出站 Webhook bom.import.completed。
// 同一客户下内容相同（或 Idempotency-Key 相同）的请求返回 200 与既有任务，不重复受理
export async function POST(request: Request) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'boms:write')
    const headers = rateLimitHeaders(auth.rateLimit)
    const read = await readJsonBody(request, { maxBytes: maxBodyBytes, headers })
    if (!read.ok) return read.response
    const body = asyncConvertSchema.parse(read.body)

    // 每日转化额度：受理一次记一次，内容相同或 Idempotency-Key 相同的重放不占（modules/platform/services/apiUsage.ts）
    const result = await withConversionQuota({
      auth,
      run: (reserve) =>
        enqueueAsyncConvert(payload, {
          customerId: body.customerId,
          customerCode: body.customerCode,
          versionLabel: body.versionLabel,
          rows: body.rows.map((row) => ({
            rowNo: row.rowNo,
            refdes: row.refdes,
            customerPartNumber: row.customerPartNumber,
            manufacturerPN: row.manufacturerPN,
            description: row.description,
            packageRaw: row.packageRaw,
            qty: row.qty,
            layer: row.layer,
            externalLineId: row.externalLineId,
          })),
          idempotencyKey: request.headers.get('idempotency-key'),
          conversionProfileId: body.conversionProfileId,
          matchingProfileId: body.matchingProfileId,
          materialLibraryId: body.materialLibraryId,
          exportTemplateId: body.exportTemplateId,
          projectId: body.projectId,
          carryOverFromBomId: body.carryOverFromBomId,
          beforeAccept: reserve,
          actor: auth.actor,
        }),
      isReplay: (outcome) => outcome.duplicate,
      rowsOf: (outcome) => (outcome.duplicate ? 0 : outcome.rowCount),
    })

    const response = buildAsyncConvertResponse(result, { exportFormat: 'json', maxRows: ASYNC_CONVERT_MAX_ROWS })
    return NextResponse.json(response.body, { status: response.status, headers })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
