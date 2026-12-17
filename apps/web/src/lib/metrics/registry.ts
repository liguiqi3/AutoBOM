// 进程内指标注册表与 Prometheus 文本输出（v0.40.0，平台基础设施层）：
// 只放最常用的三种类型（计数、仪表、直方图）。标签数量由调用方保证有上限（路径归一成路由模板、任务名取固定集合）。
// 计数在进程重启后从 0 开始，Prometheus 的 rate() 自己处理。

export type Labels = Record<string, string | number>

export type MetricType = 'counter' | 'gauge' | 'histogram'

export type MetricSample = {
  name: string
  type: MetricType
  labels?: Labels
  value: number
}

export type MetricMeta = {
  help: string
  type: MetricType
  buckets?: number[]
}

export const DEFAULT_BUCKETS = [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10]

type Entry = { labels?: Labels; value: number }
type HistogramState = { labels?: Labels; buckets: number[]; cumulative: number[]; sum: number; count: number }

const labelKey = (labels?: Labels): string => {
  if (!labels) return ''
  const keys = Object.keys(labels)
  if (keys.length === 0) return ''
  return keys
    .sort()
    .map((key) => `${key}=${JSON.stringify(String(labels[key]))}`)
    .join(',')
}

export class MetricsRegistry {
  private readonly meta = new Map<string, MetricMeta>()
  private readonly values = new Map<string, Map<string, Entry>>()
  private readonly histograms = new Map<string, Map<string, HistogramState>>()

  // 声明一个指标（HELP、TYPE、直方图的桶）；重复声明以第一次为准
  define(name: string, meta: MetricMeta): this {
    if (!this.meta.has(name)) this.meta.set(name, { ...meta, buckets: meta.buckets ?? DEFAULT_BUCKETS })
    return this
  }

  inc(name: string, labels?: Labels, delta = 1): this {
    this.add(name, labels, delta)
    return this
  }

  set(name: string, labels: Labels | undefined, value: number): this {
    if (!Number.isFinite(value)) return this
    this.family(name).set(labelKey(labels), { labels, value })
    return this
  }

  add(name: string, labels: Labels | undefined, value: number): this {
    if (!Number.isFinite(value)) return this
    const family = this.family(name)
    const key = labelKey(labels)
    family.set(key, { labels, value: (family.get(key)?.value ?? 0) + value })
    return this
  }

  get(name: string, labels?: Labels): number | undefined {
    return this.values.get(name)?.get(labelKey(labels))?.value
  }

  // 某个指标当前的标签组合数（采集器据此把新路由归到 other，守住标签上限）
  labelCount(name: string): number {
    return this.values.get(name)?.size ?? 0
  }

  observe(name: string, labels: Labels | undefined, value: number): this {
    if (!Number.isFinite(value) || value < 0) return this
    const buckets = this.meta.get(name)?.buckets ?? DEFAULT_BUCKETS
    const family = this.histograms.get(name) ?? new Map<string, HistogramState>()
    this.histograms.set(name, family)
    const key = labelKey(labels)
    let state = family.get(key)
    if (!state) {
      state = { labels, buckets, cumulative: buckets.map(() => 0), sum: 0, count: 0 }
      family.set(key, state)
    }
    // cumulative[i] 是落在第 i 个桶上限以内的观测数（含更小的桶），输出时直接作为 le 的值
    state.buckets.forEach((upper, index) => {
      if (value <= upper) state.cumulative[index] += 1
    })
    state.sum += value
    state.count += 1
    return this
  }

  // 当前进程里登记过的全部样本；直方图展开成 _bucket（含 +Inf）/ _sum / _count
  snapshot(): MetricSample[] {
    const out: MetricSample[] = []
    const typeOf = (name: string): MetricType => this.meta.get(name)?.type ?? 'gauge'
    for (const [name, family] of this.values) {
      for (const entry of family.values()) out.push({ name, type: typeOf(name), labels: entry.labels, value: entry.value })
    }
    for (const [name, family] of this.histograms) {
      for (const state of family.values()) {
        const labels = state.labels
        state.buckets.forEach((upper, index) => {
          out.push({ name: `${name}_bucket`, type: 'histogram', labels: { ...labels, le: formatValue(upper) }, value: state.cumulative[index] })
        })
        out.push({ name: `${name}_bucket`, type: 'histogram', labels: { ...labels, le: '+Inf' }, value: state.count })
        out.push({ name: `${name}_sum`, type: 'histogram', labels, value: state.sum })
        out.push({ name: `${name}_count`, type: 'histogram', labels, value: state.count })
      }
    }
    return out
  }

  reset(): void {
    this.values.clear()
    this.histograms.clear()
  }

  private family(name: string): Map<string, Entry> {
    let family = this.values.get(name)
    if (!family) {
      family = new Map()
      this.values.set(name, family)
    }
    return family
  }
}

export const formatValue = (value: number): string => {
  if (!Number.isFinite(value)) return 'NaN'
  if (Number.isInteger(value)) return String(value)
  // 浮点保留 9 位有效数字：累计的耗时之和再精确也没有意义，顺便避免 0.30000000000000004
  return String(Number(value.toPrecision(9)))
}

const escapeLabelValue = (value: string): string => value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"')

const familyOf = (sample: MetricSample): string =>
  sample.type === 'histogram' ? sample.name.replace(/_(bucket|sum|count)$/, '') : sample.name

// 直方图的桶按 le 从小到大排、+Inf 放最后（与官方客户端的输出一致，人读起来也顺）；没有 le 的样本按标签排
const leRank = (sample: MetricSample): number | null => {
  const le = sample.labels?.le
  if (le === undefined) return null
  return le === '+Inf' ? Number.POSITIVE_INFINITY : Number(le)
}

// Prometheus 文本格式 0.0.4：同一族样本连续输出，族前带 # HELP / # TYPE；直方图的 _bucket / _sum / _count 归到同一族
export const renderPrometheus = (samples: MetricSample[], meta: Record<string, MetricMeta> = {}): string => {
  const ordered = [...samples].sort((a, b) => {
    const fa = familyOf(a)
    const fb = familyOf(b)
    if (fa !== fb) return fa < fb ? -1 : 1
    if (a.name !== b.name) return a.name < b.name ? -1 : 1
    const ra = leRank(a)
    const rb = leRank(b)
    if (ra !== null && rb !== null && ra !== rb) return ra < rb ? -1 : 1
    return labelKey(a.labels) < labelKey(b.labels) ? -1 : labelKey(a.labels) > labelKey(b.labels) ? 1 : 0
  })
  const lines: string[] = []
  let currentFamily = ''
  for (const sample of ordered) {
    const family = familyOf(sample)
    if (family !== currentFamily) {
      currentFamily = family
      const definition = meta[family]
      lines.push(`# HELP ${family} ${definition?.help ?? family}`)
      lines.push(`# TYPE ${family} ${definition?.type ?? sample.type}`)
    }
    const labelParts = sample.labels
      ? Object.keys(sample.labels)
          .filter((key) => sample.labels![key] !== undefined)
          .sort()
          .map((key) => `${key}="${escapeLabelValue(String(sample.labels![key]))}"`)
      : []
    lines.push(`${sample.name}${labelParts.length > 0 ? `{${labelParts.join(',')}}` : ''} ${formatValue(sample.value)}`)
  }
  return lines.length > 0 ? `${lines.join('\n')}\n` : ''
}

// HTTP 指标的定义集中放在这里，采集（lib/metrics/http.ts）与输出（采集器）共用同一份
export const HTTP_METRICS = {
  requests: 'autobom_http_requests_total',
  duration: 'autobom_http_request_duration_seconds',
  inFlight: 'autobom_http_requests_in_flight',
} as const

export const HTTP_METRICS_META: Record<string, MetricMeta> = {
  [HTTP_METRICS.requests]: { help: 'HTTP responses by method, route template and status code', type: 'counter' },
  [HTTP_METRICS.duration]: { help: 'HTTP request duration in seconds', type: 'histogram' },
  [HTTP_METRICS.inFlight]: { help: 'HTTP requests currently being processed', type: 'gauge' },
}

// HTTP 指标的注册表挂在 globalThis 上：Next 把 instrumentation 入口与各路由入口分别打包，同一个源文件会在一个进程里出现两份，
// 模块级变量各是各的（2026-12-04 生产模式实测：采集装在 instrumentation 那一份里，/api/metrics 读的是路由那一份，永远是空的）
const globalWithHttpRegistry = globalThis as typeof globalThis & { __autobomHttpMetricsRegistry?: MetricsRegistry }

export const httpRegistry: MetricsRegistry = (globalWithHttpRegistry.__autobomHttpMetricsRegistry ??= new MetricsRegistry()
  .define(HTTP_METRICS.requests, HTTP_METRICS_META[HTTP_METRICS.requests])
  .define(HTTP_METRICS.duration, HTTP_METRICS_META[HTTP_METRICS.duration])
  .define(HTTP_METRICS.inFlight, HTTP_METRICS_META[HTTP_METRICS.inFlight]))
