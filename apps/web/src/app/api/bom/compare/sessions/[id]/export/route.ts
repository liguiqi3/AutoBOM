import { headers as getHeaders } from 'next/headers'

import { localeOfRequest } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError } from '@/lib/utils/http'
import { recordAudit } from '@/modules/platform'
import { COMPARE_SESSION_MESSAGES, exportFilesSession } from '@/modules/bom'

export const runtime = 'nodejs'
export const maxDuration = 60

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

// 两个上传文件的对比记录导出合并结果（清单第 191 节）：POST /api/bom/compare/sessions/<id>/export。
// 服务器从对象存储取回保存的两个文件，按保存下来的取舍合并；还有没定的差异时拒绝（与不保存的那条导出同一个口径）
export const POST = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError(COMPARE_SESSION_MESSAGES.SIGN_IN_REQUIRED, 401)
    const exported = await exportFilesSession(payload, { sessionId: id, user: auth.user, locale: await localeOfRequest(request) })
    await recordAudit(payload, {
      actor: String(auth.user.id),
      module: 'export',
      action: 'export_bom_compare_files',
      targetType: 'compare-sessions',
      targetId: id,
      afterData: {
        leftFile: exported.leftName,
        rightFile: exported.rightName,
        leftRows: exported.leftRows,
        rightRows: exported.rightRows,
        differences: exported.differences,
        filename: exported.filename,
      },
    })
    return new Response(new Uint8Array(exported.buffer), {
      status: 200,
      headers: {
        'Content-Type': XLSX,
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(exported.filename)}`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
