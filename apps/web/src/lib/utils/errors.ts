// 有意为之的失败：文案是写给调用方看的，路由经 handleRouteError（lib/utils/http.ts）把状态码与文案回给调用方。
// 这个文件不引 Next 与词典，服务、Worker、脚本都可以引。
//   4xx   只回文案（与此前带 status 的 4xx 错误一样）；给了 code 的再带 code、明细与建议等待的秒数
//   5xx   必须给 code 才回文案——上游系统不可用、队列不可用这类，管理员靠原因判断该改什么；
//         没给 code 的 5xx 在路由里一律按意外错误处理，不回原文，回通用文案与追踪号（见 handleRouteError）
// details 与 retryAfterSec 只跟 code 一起给：没有 code 时路由不回它们，构造时就报错，免得写了不生效的配置
export type PublicErrorOptions = {
  code?: string
  details?: Record<string, unknown>
  retryAfterSec?: number
}

export class PublicError extends Error {
  readonly status: number
  // 公开错误的标记（与额度、限流那两类错误同一个写法）：响应体顶层带 code 与明细。给了 code 才置
  readonly expose?: true
  readonly code?: string
  readonly details?: Record<string, unknown>
  readonly retryAfterSec?: number

  constructor(message: string, status = 400, options: PublicErrorOptions = {}) {
    super(message)
    this.name = 'PublicError'
    if (!Number.isInteger(status) || status < 400 || status > 599) {
      throw new RangeError(`PublicError 的状态码应当在 400–599 之间，收到 ${String(status)}`)
    }
    if (status >= 500 && !options.code) {
      throw new RangeError('状态码是 5xx 的 PublicError 必须给 code：没有 code 的 5xx 按意外错误处理，不回原文')
    }
    if (!options.code && (options.details !== undefined || options.retryAfterSec !== undefined)) {
      throw new RangeError('PublicError 的 details 与 retryAfterSec 只跟 code 一起给：没有 code 时路由不回它们')
    }
    this.status = status
    if (options.code) {
      this.code = options.code
      this.expose = true
      if (options.details) this.details = options.details
      if (options.retryAfterSec !== undefined) this.retryAfterSec = options.retryAfterSec
    }
  }
}

// 带在错误对象上的状态码（Payload 的错误、各服务里 Object.assign(new Error(…), { status }) 的写法）；没有或不是整数就是没有
export const statusCodeOf = (error: unknown): number | undefined => {
  if (typeof error !== 'object' || error === null || !('status' in error)) return undefined
  const code = Number((error as { status?: unknown }).status)
  return Number.isInteger(code) ? code : undefined
}

// 一个已经算好的失败：状态码、文案、响应头与额外的顶层字段。不引 Next 与词典的小函数（认证限流、两步验证）把它交给路由，
// 路由用 jsonError 渲染（lib/utils/http.ts）——文案在渲染的时候才按请求的语言取词。
// 2026-12-11 之前这两个小函数自己拼响应：词典里收了这几句的译文，运行时却取不到，五种语言下都是中文
export type FailurePlan = {
  status: number
  message: string
  headers?: Record<string, string>
  extra?: Record<string, unknown>
}
