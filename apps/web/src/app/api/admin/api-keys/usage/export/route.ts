import { headers as getHeaders } from 'next/headers'
import { APIError } from 'payload'

import { can, deniedMessage } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError } from '@/lib/utils/http'
import {
  apiUsageDailyRowsCsv,
  clampUsageDays,
  CSV_MEDIA_TYPE,
  getApiUsageDailyRows,
  usageCsvFilename,
} from '@/modules/platform'

export const runtime = 'nodejs'

// 全体密钥的用量导出成 CSV（GET /api/admin/api-keys/usage/export?days=30，v0.42.0）：每个密钥每一个有记录的日子一行，
// 含已删除的密钥（只有前缀）。后台 /admin/integrations 的「API 用量」面板上有入口
export async function GET(request: Request) {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) throw new APIError('请先登录。', 401)
    if (!can(auth.user, 'admin.access')) throw new APIError(deniedMessage('admin.access'), 403)

    const days = clampUsageDays(new URL(request.url).searchParams.get('days') || undefined)
    const rows = await getApiUsageDailyRows({ days })
    return new Response(apiUsageDailyRowsCsv(rows), {
      status: 200,
      headers: {
        'Content-Type': CSV_MEDIA_TYPE,
        'Content-Disposition': `attachment; filename="${usageCsvFilename('all', days)}"`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
