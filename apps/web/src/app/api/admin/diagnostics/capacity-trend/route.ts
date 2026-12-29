import { headers as getHeaders } from 'next/headers'

import { can, deniedMessage } from '@/lib/access/policy'
import { capacityTrendCsv, clampTrendDays } from '@/lib/capacityTrend'
import { loadCapacityTrendReport } from '@/lib/capacityTrendStore'
import { getPayloadClient } from '@/lib/payload'
import { DEFAULT_SYSTEM_SETTINGS, loadSystemSettings } from '@/lib/settings'
import { handleRouteError, jsonError } from '@/lib/utils/http'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// 容量趋势 CSV 导出（v2.39.0）：GET /api/admin/diagnostics/capacity-trend?days=14&format=csv（要「进入后台」权限点），
// 运维台「容量与会话趋势」面板的导出链接。UTF-8 带 BOM，Excel 直接打开
export const GET = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再查看系统诊断。', 401)
    if (!can(auth.user, 'admin.access')) return jsonError(deniedMessage('admin.access'), 403)
    const settings = await loadSystemSettings().catch(() => DEFAULT_SYSTEM_SETTINGS)
    const days = clampTrendDays(new URL(request.url).searchParams.get('days') || undefined)
    const report = await loadCapacityTrendReport({
      days,
      alertSettings: { warnPct: settings.capacityAlertWarnPct, criticalPct: settings.capacityAlertCriticalPct },
    })
    return new Response('\uFEFF' + capacityTrendCsv(report.points), {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="autobom-capacity-trend-${report.days}d.csv"`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
