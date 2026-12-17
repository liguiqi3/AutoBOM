import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonOk } from '@/lib/utils/http'
import { revokeApiKey, setApiKeyDailyQuota } from '@/modules/platform'

export const runtime = 'nodejs'

const quotaSchema = z.object({
  // null 表示不限
  dailyConversionQuota: z.number().int().min(1).max(1000000).nullable(),
})

export const DELETE = async (_request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const { id } = await context.params
    const updated = await revokeApiKey(payload, { id, actor: auth.user })
    return jsonOk({ id: String(updated.id), isActive: false })
  } catch (err) {
    return handleRouteError(err, undefined, _request)
  }
}

// 调整一把密钥的每日转化额度（PATCH /api/admin/api-keys/{id}，v0.41.0）：签发之后放宽或收紧走这里，留审计
export const PATCH = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const { id } = await context.params
    const body = quotaSchema.parse(await request.json().catch(() => ({})))
    const updated = await setApiKeyDailyQuota(payload, {
      id,
      dailyConversionQuota: body.dailyConversionQuota,
      actor: auth.user,
    })
    return jsonOk({ id: String(updated.id), dailyConversionQuota: updated.dailyConversionQuota ?? null })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
