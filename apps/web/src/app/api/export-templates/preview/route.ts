import { headers as getHeaders } from 'next/headers'

import { isLocale } from '@/i18n/config'
import { localeOfRequest } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonOk } from '@/lib/utils/http'
import { previewExportTemplate } from '@/modules/bom'

export const runtime = 'nodejs'

// 预览语言：请求里带了合法的 locale 就用它，否则取界面语言（前后台语言 cookie → 默认中文）
export const POST = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const body = (await request.json().catch(() => ({}))) as { template?: unknown; bomFileId?: string; locale?: unknown }
    const preview = await previewExportTemplate(payload, auth.user, {
      template: body.template,
      bomFileId: typeof body.bomFileId === 'string' && body.bomFileId.trim() ? body.bomFileId.trim() : undefined,
      locale: typeof body.locale === 'string' && isLocale(body.locale) ? body.locale : await localeOfRequest(request),
    })
    return jsonOk({ preview })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
