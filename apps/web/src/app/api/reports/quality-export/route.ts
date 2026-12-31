import { headers as getHeaders } from 'next/headers'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError } from '@/lib/utils/http'
import { loadAnalyticsReport, qualityBreakdownCsv, qualityBreakdownLabels, qualityExportLabels, qualityTrendCsv, replenishmentCsv } from '@/modules/conversion'
import { localeOfRequest } from '@/i18n/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// 匹配质量趋势与补料建议的 CSV 导出（v2.40.0）：
//   GET /api/reports/quality-export?kind=trend|replenishment|by-customer|by-rule-version&windowDays=30&customerId=…
// 要「BOM：查看」，返回与 /reports?tab=quality 同一份报表数据；kind=trend 是逐日匹配质量趋势，kind=replenishment 是补料建议，
// kind=by-customer / by-rule-version 是按客户 / 按规则版本拆分的匹配质量（v2.41.0）。
// UTF-8 带 BOM，Excel 直接打开；表头按请求的界面语言取（cookie autobom-locale）
export async function GET(request: Request) {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const url = new URL(request.url)
    const rawKind = url.searchParams.get('kind') || 'trend'
    const kind = ['trend', 'replenishment', 'by-customer', 'by-rule-version'].includes(rawKind) ? rawKind : 'trend'
    const windowDays = Number(url.searchParams.get('windowDays') || 30)
    const customerId = url.searchParams.get('customerId')?.trim() || undefined
    if (!auth.user) return jsonError('请先登录后再查看统计报表。', 401)
    const report = await loadAnalyticsReport(payload, {
      user: auth.user,
      windowDays: Number.isFinite(windowDays) ? windowDays : 30,
      customerId,
    })
    const locale = await localeOfRequest(request)
    const labels = qualityExportLabels(locale)
    const breakdownLabels = qualityBreakdownLabels(locale)
    const body =
      kind === 'replenishment'
        ? replenishmentCsv(report.quality.topUnmatchedItems, labels)
        : kind === 'by-customer'
          ? qualityBreakdownCsv(report.quality.breakdown.byCustomer, breakdownLabels)
          : kind === 'by-rule-version'
            ? qualityBreakdownCsv(report.quality.breakdown.byRuleVersion, breakdownLabels)
            : qualityTrendCsv(report.quality.dailyTrend, labels)
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="autobom-quality-${kind}-${report.windowDays}d.csv"`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
