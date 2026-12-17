import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { LOCALES } from '@/i18n/config'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonOk } from '@/lib/utils/http'
import { setNotificationLocale } from '@/modules/identity'

export const runtime = 'nodejs'

// 改自己的通知语言（账号安全页）：六种语言之一；空串或 null 表示「跟随系统默认」。不在六种之里的回 422
const schema = z.object({
  locale: z.union([z.enum(LOCALES), z.literal(''), z.null()]).optional(),
})

export const PATCH = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const body = schema.parse(await request.json().catch(() => ({})))
    const result = await setNotificationLocale({ actor: auth.user, locale: body.locale ?? null })
    return jsonOk(result)
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
