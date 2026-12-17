import { headers as getHeaders } from 'next/headers'

import { can, deniedMessage } from '@/lib/access/policy'
import { getImportTemplate } from '@/modules/conversion'
import { getPayloadClient } from '@/lib/payload'
import { getAdminAwareLocale } from '@/i18n/server'
import { handleRouteError, jsonError } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 后台数据导入的模板下载（v0.44.0）：GET /api/admin/imports/template?type=<导入类型>。
// 模板由导入器按表头与示例行现生成，里面没有业务数据，所以只要登录、有导入任务的权限点；
// 模板有哪些类型、怎么生成在模块服务里（见 modules/conversion/services/imports/templates.ts）
export const GET = async (request: Request) => {
  const locale = await getAdminAwareLocale().catch(() => undefined)
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401, undefined, locale)
    if (!can(auth.user, 'jobs.import')) return jsonError(deniedMessage('jobs.import'), 403, undefined, locale)

    const type = new URL(request.url).searchParams.get('type') || ''
    const template = await getImportTemplate(type)
    if (!template) return jsonError('这个导入类型没有模板。', 404, undefined, locale)
    return new Response(new Uint8Array(template), {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="autobom-${type}-template.xlsx"`,
      },
    })
  } catch (error) {
    return handleRouteError(error, locale, request)
  }
}
