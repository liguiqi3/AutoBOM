import { localeOfRequest } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError } from '@/lib/utils/http'
import { exportCompareSessionForApi } from '@/modules/bom'
import { authenticateV1Request, recordAudit } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

// 对比记录的 Excel 导出（清单第 194 节）：GET /api/v1/boms/compare/sessions/{id}/export。
// 换版对比回「差异汇总 / 物料汇总 / 逐行差异」那份工作簿（与应用的导出服务同一份）；两个上传文件的记录回按
// 保存的取舍合并的结果；转换对比的记录没有 Excel 导出（422）。作用域：boms:read + deliveries:write
// （「BOM：查看」+「BOM：导出」，与应用里发起对比导出的两个权限点一致）。导出记审计
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, ['boms:read', 'deliveries:write'])
    const headers = rateLimitHeaders(auth.rateLimit)
    const { id } = await context.params
    const exported = await exportCompareSessionForApi(payload, { sessionId: id, user: auth.actor, locale: await localeOfRequest(request) })
    await recordAudit(payload, {
      actor: auth.actor.id ? String(auth.actor.id) : null,
      module: 'export',
      action: exported.kind === 'files' ? 'export_bom_compare_files' : 'export_bom_compare',
      targetType: 'compare-sessions',
      targetId: id,
      afterData:
        exported.kind === 'files'
          ? {
              leftFile: exported.leftName,
              rightFile: exported.rightName,
              leftRows: exported.leftRows,
              rightRows: exported.rightRows,
              differences: exported.differences,
              filename: exported.filename,
            }
          : { baseBomId: exported.baseBomId, targetBomId: exported.targetBomId, customerName: exported.customerName, filename: exported.filename },
    })
    return new Response(new Uint8Array(exported.buffer), {
      status: 200,
      headers: {
        ...headers,
        'Content-Type': XLSX,
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(exported.filename)}`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
