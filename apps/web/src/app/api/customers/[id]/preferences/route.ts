import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { can } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'
import { PROJECT_MESSAGES, getCustomerPreferences, updateCustomerPreferences } from '@/modules/customers'

export const runtime = 'nodejs'

const updateSchema = z.object({
  reviewSlaHours: z.number().positive().nullable().optional(),
  reviewApprovalRequired: z.boolean().optional(),
  preferredExportTemplateId: z.string().nullable().optional(),
  preferredMatchingProfileId: z.string().nullable().optional(),
  substitutePolicy: z.enum(['allow', 'require_approval', 'strict_pn']).optional(),
  preferredManufacturers: z.array(z.string().max(60)).max(20).optional(),
})

export const GET = async (_request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const preferences = await getCustomerPreferences(payload, id, auth.user)
    return jsonOk({ preferences })
  } catch (error) {
    return handleRouteError(error, undefined, _request)
  }
}

export const PATCH = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError(PROJECT_MESSAGES.SIGN_IN_REQUIRED, 401)
    if (!can(auth.user, 'customers.write')) return jsonError(PROJECT_MESSAGES.WRITE_DENIED, 403)
    const parsed = updateSchema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('客户偏好参数不合法。', 422, parsed.error.flatten())
    const preferences = await updateCustomerPreferences(payload, id, auth.user, parsed.data)
    return jsonOk({ preferences })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
