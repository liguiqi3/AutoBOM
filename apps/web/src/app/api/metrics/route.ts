import { can, deniedMessage } from '@/lib/access/policy'
import { collectPlatformMetrics, METRICS_META, runCollector } from '@/lib/metrics/collect'
import { renderPrometheus } from '@/lib/metrics/registry'
import { readBearerToken, verifyMetricsToken } from '@/lib/metrics/token'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'
import { getIntegrationHealthMetrics, INTEGRATION_METRICS_META, integrationMetricSamples } from '@/modules/integrations'

// 监控指标端点（v0.40.0）：GET /api/metrics 默认输出 Prometheus 文本格式，?format=json 输出 JSON。
// 内容是进程内的 HTTP / 事件循环指标、连接池与队列计数、Worker 心跳与任务统计（Worker 经 Redis 汇总过来），
// 外加集成与开放 API 的 24 小时聚合。单个采集器失败只把它自己标成不可用（autobom_metrics_collector_ok = 0），
// 其余指标照常输出，HTTP 状态始终是 200：Prometheus 把非 200 当成抓取失败，会让整批指标断掉。
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Prometheus 文本格式 0.0.4；带版本与字符集的写法是 Prometheus 的约定
const PROMETHEUS_TYPE = 'text/plain; version=0.0.4; charset=utf-8'
const SCRAPE_HEADERS = { 'Cache-Control': 'no-store' }

// 鉴权：先看抓取令牌（给 Prometheus 这类没有会话的抓取方），令牌不成立再看登录会话。
// 没登录 401、登录了但没有「进入后台」权限点 403。令牌路径在 METRICS_TOKEN 没配或不足 16 位时整个关闭。
// 查会话时去掉 authorization 头：Payload 会优先把 Bearer 头当成会话令牌去验，带着一个错的抓取令牌就不肯再看 cookie 了
const authorize = async (request: Request): Promise<Response | null> => {
  const token = readBearerToken(request.headers.get('authorization'))
  if (token && verifyMetricsToken(token)) return null
  const sessionHeaders = new Headers(request.headers)
  sessionHeaders.delete('authorization')
  const payload = await getPayloadClient()
  const auth = await payload.auth({ headers: sessionHeaders })
  if (!auth.user) return jsonError('请先登录，或带上有效的指标抓取令牌。', 401)
  if (!can(auth.user, 'admin.access')) return jsonError(deniedMessage('admin.access'), 403)
  return null
}

export const GET = async (request: Request) => {
  try {
    const denied = await authorize(request)
    if (denied) return denied

    const { samples, errors } = await collectPlatformMetrics({
      extra: [
        // 业务口径（集成与开放 API 的 24 小时聚合）由业务模块算，这里只负责接入：lib 不引用业务模块
        runCollector('integrations', async () => integrationMetricSamples(await getIntegrationHealthMetrics(24))),
      ],
    })

    const url = new URL(request.url)
    if (url.searchParams.get('format') === 'json') {
      return jsonOk({ generatedAt: new Date().toISOString(), samples, errors }, { headers: SCRAPE_HEADERS })
    }
    return new Response(renderPrometheus(samples, { ...METRICS_META, ...INTEGRATION_METRICS_META }), {
      headers: { ...SCRAPE_HEADERS, 'Content-Type': PROMETHEUS_TYPE },
    })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
