// HTTP 服务器层采集（v0.40.0，平台基础设施层）：订阅 Node 的 diagnostics_channel，在「请求开始」记下起点、
// 在「响应结束」累计次数与耗时。不经过任何路由代码，所以 Next 页面、REST、后台、静态资源都算在内。
// 路径归一成路由模板（UUID / 数字段 / 长串 → 占位符），模板总数有上限，超出的一律归到 other，守住标签数量。
// 这里只依赖 Node 内置模块：instrumentation.ts 在服务启动时引入它，不能把 BullMQ 这类重依赖拖进启动路径。

import { subscribe, unsubscribe } from 'node:diagnostics_channel'
import { monitorEventLoopDelay, performance } from 'node:perf_hooks'

import { HTTP_METRICS, httpRegistry } from './registry'

// 路由模板的上限：超过之后新路径一律归到 other
export const MAX_ROUTE_TEMPLATES = 300

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'])

// 把请求路径归一成路由模板：去掉查询串，逐段替换标识符；Next 的静态与内部资源整段折叠
export const normalizeRoute = (url: string): string => {
  let path = String(url || '/')
  const query = path.indexOf('?')
  if (query >= 0) path = path.slice(0, query)
  const hash = path.indexOf('#')
  if (hash >= 0) path = path.slice(0, hash)
  if (!path.startsWith('/')) return '/'
  const segments = path.split('/').filter(Boolean)
  if (segments[0] === '_next') return '/_next/*'
  const mapped = segments.map((segment) => {
    if (UUID_RE.test(segment)) return ':id'
    if (/^\d+$/.test(segment)) return ':n'
    if (/^[0-9a-f]{24,}$/i.test(segment)) return ':hash'
    if (segment.length > 24) return ':token'
    return segment
  })
  const route = `/${mapped.join('/')}`
  return route.length > 120 ? '/:long' : route
}

type TrackedRequest = { startedAt: number; method: string; route: string }

type LoopHistogram = ReturnType<typeof monitorEventLoopDelay>

// 采集的全部状态挂在 globalThis 上（进程级单例）：Next 把 instrumentation 入口与各路由入口分别打包，
// 这个源文件会在同一个进程里出现两份——采集跑在 instrumentation 那一份里，/api/metrics 读的是路由那一份，
// 模块级变量各是各的，端点里永远是一条 HTTP 指标都没有（2026-12-04 生产模式实测）。注册表同理，见 registry.ts
type HttpMetricsState = {
  inFlight: WeakMap<object, TrackedRequest>
  knownRoutes: Set<string>
  loopHistogram: LoopHistogram | undefined
  installed: boolean
}

const globalWithHttpMetrics = globalThis as typeof globalThis & { __autobomHttpMetrics?: HttpMetricsState }

const state = (): HttpMetricsState => {
  globalWithHttpMetrics.__autobomHttpMetrics ??= {
    inFlight: new WeakMap<object, TrackedRequest>(),
    knownRoutes: new Set<string>(['other']),
    loopHistogram: undefined,
    installed: false,
  }
  return globalWithHttpMetrics.__autobomHttpMetrics
}

export const routeTemplate = (url: string): string => {
  const { knownRoutes } = state()
  const route = normalizeRoute(url)
  if (knownRoutes.has(route)) return route
  if (knownRoutes.size >= MAX_ROUTE_TEMPLATES) return 'other'
  knownRoutes.add(route)
  return route
}

// 请求开始（单元测试直接调这两个函数；生产由下面的订阅触发）
export const handleRequestStart = (req: { method?: string; url?: string }, res: object): void => {
  // 「请求创建」与「请求开始」两个通道都会来一次，只记第一次
  const { inFlight } = state()
  if (inFlight.has(res)) return
  const method = String(req.method || '').toUpperCase()
  inFlight.set(res, {
    startedAt: performance.now(),
    method: HTTP_METHODS.has(method) ? method : 'OTHER',
    route: routeTemplate(String(req.url || '/')),
  })
  httpRegistry.inc(HTTP_METRICS.inFlight)
}

// 响应结束：按方法、路由模板与状态码累计次数，并记录耗时。
// 连接被对方掐断时响应不会 finish，只 close：那种情况经 statusOverride 记成 499（连接在响应完成之前断开）
export const handleResponseFinish = (res: { statusCode?: number }, now: number = performance.now(), statusOverride?: number): void => {
  const inFlight = state().inFlight
  const tracked = inFlight.get(res)
  // finish 之后还会再来一次 close：只记第一次
  if (!tracked) return
  inFlight.delete(res)
  httpRegistry.add(HTTP_METRICS.inFlight, undefined, -1)
  const labels = { method: tracked.method, route: tracked.route }
  httpRegistry.inc(HTTP_METRICS.requests, { ...labels, status: statusOverride ?? Number(res.statusCode || 0) })
  httpRegistry.observe(HTTP_METRICS.duration, labels, Math.max(0, (now - tracked.startedAt) / 1000))
}

// 事件循环延迟（纳秒级直方图，自上一次读取以来）：P99 与最大值给采集器输出，读完即清零
export const readEventLoopLag = (): { p99Seconds: number; maxSeconds: number } => {
  const loopHistogram = state().loopHistogram
  if (!loopHistogram) return { p99Seconds: 0, maxSeconds: 0 }
  const result = { p99Seconds: loopHistogram.percentile(99) / 1e9, maxSeconds: loopHistogram.max / 1e9 }
  loopHistogram.reset()
  return result
}

type ChannelMessage = { req?: unknown; request?: unknown; res?: unknown; response?: unknown }

const pick = (message: unknown): { req?: { method?: string; url?: string }; res?: object } => {
  const msg = (message ?? {}) as ChannelMessage
  // Node 22.7 起字段名从 req / res 改成 request / response，两种都认
  const req = (msg.request ?? msg.req) as { method?: string; url?: string } | undefined
  const res = (msg.response ?? msg.res) as object | undefined
  return { req, res }
}

// 服务启动时调用一次（instrumentation.ts）；重复调用无效果。返回卸载函数（测试用）
export const installHttpMetrics = (): (() => void) => {
  if (state().installed) return () => undefined
  state().installed = true
  const onStart = (message: unknown) => {
    const { req, res } = pick(message)
    if (!req || !res) return
    handleRequestStart(req, res)
    // 正常的响应先 finish 再 close（close 那次什么都不做）；连接被掐断时只有 close，在途数要靠它回落
    const response = res as { once?: (event: string, listener: () => void) => unknown }
    response.once?.('close', () => handleResponseFinish(res, performance.now(), 499))
  }
  const onFinish = (message: unknown) => {
    const { res } = pick(message)
    if (res) handleResponseFinish(res)
  }
  subscribe('http.server.request.start', onStart)
  subscribe('http.server.response.finish', onFinish)
  const histogram = monitorEventLoopDelay({ resolution: 20 })
  histogram.enable()
  state().loopHistogram = histogram
  return () => {
    unsubscribe('http.server.request.start', onStart)
    unsubscribe('http.server.response.finish', onFinish)
    histogram.disable()
    state().loopHistogram = undefined
    state().installed = false
  }
}

export const resetHttpMetricsForTests = (): void => {
  httpRegistry.reset()
  state().knownRoutes.clear()
  state().knownRoutes.add('other')
}
