import { describe, expect, it } from 'vitest'

import { formatValue, MetricsRegistry, renderPrometheus, type MetricSample } from './registry'

describe('MetricsRegistry', () => {
  it('计数累加、仪表覆盖，标签组合各记各的（键的书写顺序不影响）', () => {
    const registry = new MetricsRegistry()
    registry.inc('r').inc('r', undefined, 4).inc('r', { route: '/a' })
    expect(registry.get('r')).toBe(5)
    expect(registry.get('r', { route: '/a' })).toBe(1)
    expect(registry.get('missing')).toBeUndefined()

    registry.set('g', { state: 'idle' }, 3).set('g', { state: 'idle' }, 7)
    expect(registry.get('g', { state: 'idle' })).toBe(7)

    expect(registry.labelCount('x')).toBe(0)
    registry.inc('x', { a: 1, b: 2 }).inc('x', { b: 2, a: 1 })
    expect(registry.get('x', { b: 2, a: 1 })).toBe(2)
    expect(registry.labelCount('x')).toBe(1)
  })

  it('负数增量、NaN 与无穷大：只记有限的值', () => {
    const registry = new MetricsRegistry()
    registry.inc('r', undefined, -2).inc('r', undefined, Number.NaN).set('g', undefined, Number.POSITIVE_INFINITY)
    expect(registry.get('r')).toBe(-2)
    expect(registry.get('g')).toBeUndefined()
  })

  it('直方图按桶累计，展开成 _bucket（含 +Inf）/ _sum / _count', () => {
    const registry = new MetricsRegistry().define('h', { help: 'h', type: 'histogram', buckets: [0.1, 1, 5] })
    registry
      .observe('h', { route: '/a' }, 0.05)
      .observe('h', { route: '/a' }, 0.5)
      .observe('h', { route: '/a' }, 7)
      // 负数与 NaN 的观测丢弃
      .observe('h', { route: '/a' }, -1)
      .observe('h', { route: '/a' }, Number.NaN)

    const samples = registry.snapshot()
    const bucket = (le: string) => samples.find((s) => s.name === 'h_bucket' && s.labels?.le === le)?.value
    expect(bucket('0.1')).toBe(1)
    expect(bucket('1')).toBe(2)
    expect(bucket('5')).toBe(2)
    expect(bucket('+Inf')).toBe(3)
    expect(samples.find((s) => s.name === 'h_sum')?.value).toBeCloseTo(7.55, 9)
    expect(samples.find((s) => s.name === 'h_count')?.value).toBe(3)
    // 全部样本都是直方图类型，标签里带着路由
    expect(samples.every((s) => s.type === 'histogram')).toBe(true)
    expect(samples.find((s) => s.name === 'h_count')?.labels).toEqual({ route: '/a' })
  })

  it('没声明过的指标按默认桶与仪表类型处理；reset 清空', () => {
    const registry = new MetricsRegistry()
    registry.observe('h', undefined, 1.5)
    // 默认 10 个桶加 +Inf
    expect(registry.snapshot().filter((s) => s.name === 'h_bucket')).toHaveLength(11)
    registry.inc('c')
    expect(registry.snapshot().find((s) => s.name === 'c')?.type).toBe('gauge')
    registry.reset()
    expect(registry.snapshot()).toEqual([])
  })
})

describe('renderPrometheus', () => {
  it('同族连续输出、HELP 与 TYPE 每族一次、按族名排序；直方图的桶按 le 升序、+Inf 在最后', () => {
    const samples: MetricSample[] = [
      { name: 'z_total', type: 'counter', labels: { code: '500' }, value: 2 },
      { name: 'a_gauge', type: 'gauge', value: 1 },
      { name: 'z_total', type: 'counter', labels: { code: '200' }, value: 8 },
      { name: 'h_bucket', type: 'histogram', labels: { le: '+Inf' }, value: 3 },
      { name: 'h_sum', type: 'histogram', value: 1.5 },
      { name: 'h_count', type: 'histogram', value: 3 },
      { name: 'h_bucket', type: 'histogram', labels: { le: '1' }, value: 2 },
      { name: 'h_bucket', type: 'histogram', labels: { le: '0.5' }, value: 1 },
    ]
    const text = renderPrometheus(samples, {
      z_total: { help: 'Z help', type: 'counter' },
      h: { help: 'H help', type: 'histogram' },
    })
    expect(text.endsWith('\n')).toBe(true)
    expect(text.trimEnd().split('\n')).toEqual([
      '# HELP a_gauge a_gauge',
      '# TYPE a_gauge gauge',
      'a_gauge 1',
      '# HELP h H help',
      '# TYPE h histogram',
      'h_bucket{le="0.5"} 1',
      'h_bucket{le="1"} 2',
      'h_bucket{le="+Inf"} 3',
      'h_count 3',
      'h_sum 1.5',
      '# HELP z_total Z help',
      '# TYPE z_total counter',
      'z_total{code="200"} 8',
      'z_total{code="500"} 2',
    ])
  })

  it('标签按键名排序输出；标签值里的引号、反斜杠与换行要转义', () => {
    const text = renderPrometheus([
      { name: 'm', type: 'gauge', labels: { route: 'a"b\\c\nd', method: 'GET' }, value: 1 },
    ])
    expect(text).toBe('# HELP m m\n# TYPE m gauge\nm{method="GET",route="a\\"b\\\\c\\nd"} 1\n')
  })

  it('没有样本时输出空串；不改动传入的数组', () => {
    const samples: MetricSample[] = [
      { name: 'b', type: 'gauge', value: 1 },
      { name: 'a', type: 'gauge', value: 2 },
    ]
    expect(renderPrometheus([])).toBe('')
    renderPrometheus(samples)
    expect(samples.map((s) => s.name)).toEqual(['b', 'a'])
  })
})

describe('formatValue', () => {
  it('整数原样，小数保留 9 位有效数字，NaN 输出 NaN', () => {
    expect(formatValue(1)).toBe('1')
    expect(formatValue(0.1 + 0.2)).toBe('0.3')
    expect(formatValue(1e-7)).toBe('1e-7')
    expect(formatValue(Number.NaN)).toBe('NaN')
  })
})
