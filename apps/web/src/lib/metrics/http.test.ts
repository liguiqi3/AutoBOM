import { channel } from 'node:diagnostics_channel'
import { performance } from 'node:perf_hooks'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { HTTP_METRICS, httpRegistry } from './registry'
import {
  handleRequestStart,
  handleResponseFinish,
  installHttpMetrics,
  MAX_ROUTE_TEMPLATES,
  normalizeRoute,
  readEventLoopLag,
  resetHttpMetricsForTests,
  routeTemplate,
} from './http'

const UUID = '3f2a9c1e-7b4d-4e8a-9c21-5d6f7a8b9c0d'

describe('normalizeRoute', () => {
  it('去掉查询串与锚点；UUID、纯数字段、长十六进制串、超长段换成占位符', () => {
    expect(normalizeRoute(`/api/bom-files/${UUID}/detail?tab=1`)).toBe('/api/bom-files/:id/detail')
    expect(normalizeRoute('/api/import-jobs/12')).toBe('/api/import-jobs/:n')
    expect(normalizeRoute('/api/media/file/0123456789abcdef0123456789abcdef')).toBe('/api/media/file/:hash')
    expect(normalizeRoute(`/reset/${'x'.repeat(40)}`)).toBe('/reset/:token')
    expect(normalizeRoute('/login#top')).toBe('/login')
    expect(normalizeRoute('/')).toBe('/')
    // 不以 / 开头的当根路径；整条路径太长的折叠成一个占位符
    expect(normalizeRoute('api/health')).toBe('/')
    expect(normalizeRoute(`/${Array.from({ length: 12 }, (_, i) => `segment-${i}`).join('/')}`)).toBe('/:long')
  })

  it('Next 的静态与内部资源整段折叠，路径里不放具体文件名', () => {
    expect(normalizeRoute('/_next/static/chunks/main-abc123.js')).toBe('/_next/*')
    expect(normalizeRoute('/_next/image?url=%2Flogo.png&w=64')).toBe('/_next/*')
  })
})

describe('routeTemplate 的标签上限', () => {
  beforeEach(() => resetHttpMetricsForTests())

  it('已知路由保持原样；模板数到了上限之后新路径一律归到 other', () => {
    // 段名用短串（不超过 24 个字符，也不全是数字），否则会被归一成占位符而互相合并
    for (let index = 0; index < MAX_ROUTE_TEMPLATES - 1; index += 1) {
      expect(routeTemplate(`/known/k${index.toString(36)}`)).not.toBe('other')
    }
    expect(routeTemplate('/brand-new-route')).toBe('other')
    // 已经登记过的照常输出
    expect(routeTemplate('/known/k5')).toBe('/known/k5')
  })
})

describe('请求开始与响应结束的记账', () => {
  beforeEach(() => resetHttpMetricsForTests())

  it('开始时在途加一；同一个响应对象的重复开始只记一次；结束时按方法、路由模板、状态码累计并记录耗时', () => {
    // 时钟由这里控制：实现在请求开始时自己读一次 performance.now()。用例若在外面另读一次当起点，
    // 两次读数之间隔着调度延迟，机器负载高时能差出几毫秒，50 毫秒的耗时就被记成 44 毫秒（曾因此偶发失败）
    let now = 1_000
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
    try {
      const res = { statusCode: 200 }
      handleRequestStart({ method: 'get', url: '/api/health?probe=1' }, res)
      handleRequestStart({ method: 'post', url: '/api/other' }, res)
      expect(httpRegistry.get(HTTP_METRICS.inFlight)).toBe(1)

      now += 50
      handleResponseFinish(res)
      expect(httpRegistry.get(HTTP_METRICS.inFlight)).toBe(0)
      expect(httpRegistry.get(HTTP_METRICS.requests, { method: 'GET', route: '/api/health', status: 200 })).toBe(1)
      const samples = httpRegistry.snapshot()
      expect(samples.find((s) => s.name === `${HTTP_METRICS.duration}_count`)?.value).toBe(1)
      expect(samples.find((s) => s.name === `${HTTP_METRICS.duration}_sum`)?.value).toBe(0.05)
    } finally {
      clock.mockRestore()
    }
  })

  it('没登记过的响应对象结束时什么都不做；不常见的方法归到 OTHER，状态码缺失记 0', () => {
    handleResponseFinish({ statusCode: 200 })
    expect(httpRegistry.snapshot()).toEqual([])

    const res = {}
    handleRequestStart({ method: 'PROPFIND', url: '/x' }, res)
    handleResponseFinish(res)
    expect(httpRegistry.get(HTTP_METRICS.requests, { method: 'OTHER', route: '/x', status: 0 })).toBe(1)
  })
})

describe('installHttpMetrics', () => {
  let uninstall: (() => void) | undefined
  beforeEach(() => {
    resetHttpMetricsForTests()
    uninstall = undefined
  })
  afterEach(() => uninstall?.())

  it('订阅 Node 的两个通道：新旧两种字段名都认；重复安装无效果；卸载后不再计数，还能重新安装', () => {
    uninstall = installHttpMetrics()
    // 重复安装只返回一个空操作，不再多订阅一次（下面 /api/a 的计数是 1 而不是 2）
    installHttpMetrics()
    const resA = {}
    channel('http.server.request.start').publish({ request: { method: 'GET', url: '/api/a' }, response: resA })
    channel('http.server.response.finish').publish({ response: resA })
    const resB = {}
    // Node 22.7 之前的字段名
    channel('http.server.request.start').publish({ req: { method: 'GET', url: '/api/b' }, res: resB })
    channel('http.server.response.finish').publish({ res: resB })
    expect(httpRegistry.get(HTTP_METRICS.requests, { method: 'GET', route: '/api/a', status: 0 })).toBe(1)
    expect(httpRegistry.get(HTTP_METRICS.requests, { method: 'GET', route: '/api/b', status: 0 })).toBe(1)

    uninstall()
    uninstall = undefined
    const resC = {}
    channel('http.server.request.start').publish({ request: { method: 'GET', url: '/api/c' }, response: resC })
    channel('http.server.response.finish').publish({ response: resC })
    expect(httpRegistry.get(HTTP_METRICS.requests, { method: 'GET', route: '/api/c', status: 0 })).toBeUndefined()

    uninstall = installHttpMetrics()
    const resD = { statusCode: 204 }
    channel('http.server.request.start').publish({ request: { method: 'GET', url: '/api/d' }, response: resD })
    channel('http.server.response.finish').publish({ response: resD })
    expect(httpRegistry.get(HTTP_METRICS.requests, { method: 'GET', route: '/api/d', status: 204 })).toBe(1)
  })

  it('事件循环延迟：安装后能读出数值（自上一次读取以来），读完清零', () => {
    uninstall = installHttpMetrics()
    expect(readEventLoopLag().maxSeconds).toBeGreaterThanOrEqual(0)
    expect(Number.isFinite(readEventLoopLag().p99Seconds)).toBe(true)
  })

  it('连接被掐断的请求：响应没有 finish 只有 close，在途数回落并记成 499；正常结束后再来 close 不重复计数', () => {
    uninstall = installHttpMetrics()
    const response = () => {
      const closeListeners: Array<() => void> = []
      return { statusCode: 200, closeListeners, once: (event: string, listener: () => void) => {
        if (event === 'close') closeListeners.push(listener)
      } }
    }

    const aborted = response()
    channel('http.server.request.start').publish({ request: { method: 'GET', url: '/api/slow' }, response: aborted })
    expect(httpRegistry.get(HTTP_METRICS.inFlight)).toBe(1)
    aborted.closeListeners.forEach((listener) => listener())
    expect(httpRegistry.get(HTTP_METRICS.inFlight)).toBe(0)
    expect(httpRegistry.get(HTTP_METRICS.requests, { method: 'GET', route: '/api/slow', status: 499 })).toBe(1)

    const finished = response()
    channel('http.server.request.start').publish({ request: { method: 'GET', url: '/api/ok' }, response: finished })
    channel('http.server.response.finish').publish({ response: finished })
    finished.closeListeners.forEach((listener) => listener())
    expect(httpRegistry.get(HTTP_METRICS.requests, { method: 'GET', route: '/api/ok', status: 200 })).toBe(1)
    expect(httpRegistry.get(HTTP_METRICS.requests, { method: 'GET', route: '/api/ok', status: 499 })).toBeUndefined()
    expect(httpRegistry.get(HTTP_METRICS.inFlight)).toBe(0)
  })

  // Next 把 instrumentation 入口与路由入口分别打包：同一个源文件在一个进程里会有两份，采集在一份里、读取在另一份里。
  // 2026-12-04 生产模式实测时端点里一条 HTTP 指标都没有，就是两份各记各的。这里重新加载模块模拟「另一份」
  it('同一个进程里出现两份模块时，注册表与采集状态是共用的一份', async () => {
    uninstall = installHttpMetrics()
    vi.resetModules()
    const otherCopy = await import('./http')
    const otherRegistry = (await import('./registry')).httpRegistry

    const res = { statusCode: 200 }
    channel('http.server.request.start').publish({ request: { method: 'GET', url: '/from-the-other-copy' }, response: res })
    channel('http.server.response.finish').publish({ response: res })

    expect(otherRegistry).toBe(httpRegistry)
    expect(otherRegistry.get(HTTP_METRICS.requests, { method: 'GET', route: '/from-the-other-copy', status: 200 })).toBe(1)
    // 路由模板登记与「已安装」也是共用的：另一份不会再去登记一次，也看得到同一个直方图
    expect(otherCopy.routeTemplate('/from-the-other-copy')).toBe('/from-the-other-copy')
    expect(otherCopy.readEventLoopLag().maxSeconds).toBeGreaterThanOrEqual(0)
  })
})
