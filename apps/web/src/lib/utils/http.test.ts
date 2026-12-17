import { describe, expect, it, vi } from 'vitest'
import { type ZodError, z } from 'zod'

import type { RecordOutcome, RecordRequestErrorInput } from '@/lib/errors/record'

import type { FailurePlan } from './errors'
import { handleRouteError, jsonError, type PublicRouteError, PublicError, readJsonBody } from './http'

vi.mock('@/i18n/server', () => ({ getLocale: async () => 'en' }))
// 落库有自己的一组用例（lib/errors/record.test.ts）；这里只看错误出口把什么交给了它
const recordState = vi.hoisted(() => ({
  recordRequestError: vi.fn<(input: RecordRequestErrorInput) => Promise<RecordOutcome>>(async () => 'recorded'),
}))
vi.mock('@/lib/errors/record', () => ({ recordRequestError: recordState.recordRequestError }))

// 接口失败的统一出口（2026-12-07）：公开错误原样回；其余 4xx 回文案；没有状态码或 5xx 没标 expose 的一律按意外错误处理——
// 不回原文（SQL、内部路径可能就在里面），回通用文案与追踪号
describe('handleRouteError 对公开错误', () => {
  const quotaError = (): PublicRouteError => ({
    status: 429,
    code: 'quota_exceeded',
    expose: true,
    details: { limit: 5, used: 5, resetsAt: '2026-12-05T16:00:00.000Z' },
    retryAfterSec: 3599.4,
  })

  it('顶层带 code，明细在 details 里，Retry-After 向上取整', async () => {
    const response = await handleRouteError(quotaError())
    expect(response.status).toBe(429)
    expect(response.headers.get('Retry-After')).toBe('3600')
    const body = (await response.json()) as Record<string, unknown>
    expect(body).toMatchObject({
      success: false,
      code: 'quota_exceeded',
      details: { limit: 5, used: 5, resetsAt: '2026-12-05T16:00:00.000Z' },
    })
    expect(typeof body.message).toBe('string')
  })

  it('没有等待时间就不带 Retry-After，没有明细时 details 是空对象', async () => {
    const response = await handleRouteError({ status: 409, code: 'conflict', expose: true })
    expect(response.status).toBe(409)
    expect(response.headers.get('Retry-After')).toBeNull()
    const body = (await response.json()) as Record<string, unknown>
    // 没有 message 文本的对象按通用文案回（会按请求语言取词），顶层只有这四个键
    expect(Object.keys(body).sort()).toEqual(['code', 'details', 'message', 'success'])
    expect(body).toMatchObject({ success: false, details: {}, code: 'conflict' })
  })

  it('5xx 的公开错误（PublicError 带 code，例如上游系统不可用）按原状态码回文案、code 与明细', async () => {
    const response = await handleRouteError(new PublicError('Jira 连通性检测失败（HTTP 401）。', 502, { code: 'upstream_error' }))
    expect(response.status).toBe(502)
    const body = (await response.json()) as Record<string, unknown>
    expect(Object.keys(body).sort()).toEqual(['code', 'details', 'message', 'success'])
    expect(body).toMatchObject({ success: false, code: 'upstream_error', details: {} })
    expect(String(body.message)).toContain('Jira')
  })

  it('公开错误的文案里即使有 not found，也按它自己的状态码回，不改成 404', async () => {
    const response = await handleRouteError(new PublicError('Upstream said the issue was not found.', 502, { code: 'upstream_error' }))
    expect(response.status).toBe(502)
    expect(await response.json()).toMatchObject({ success: false, code: 'upstream_error' })
  })
})

describe('handleRouteError 对 4xx', () => {
  it('带 4xx status 的错误按它回，不带明细也不带 code', async () => {
    // 没有 expose 标记：对象上挂着 code 与 details 也不外带
    const error = Object.assign(new Error('某个不会收录进词典的拒绝原因。'), { status: 404, code: 'internal_code', details: { secret: 1 } })
    const response = await handleRouteError(error)
    expect(response.status).toBe(404)
    expect(response.headers.get('Retry-After')).toBeNull()
    expect(await response.json()).toEqual({ success: false, message: '某个不会收录进词典的拒绝原因。' })
  })

  it('4xx 的 PublicError 回文案与状态码（文案按请求的语言取词），没有给 code 就不带 code 与明细', async () => {
    const response = await handleRouteError(new PublicError('匹配只能使用已发布的规则版本。', 422))
    expect(response.status).toBe(422)
    const body = (await response.json()) as Record<string, unknown>
    expect(Object.keys(body).sort()).toEqual(['message', 'success'])
    expect(body.success).toBe(false)
    expect(typeof body.message).toBe('string')
  })

  it('没有标 expose 的 4xx，消息含 not found 的一律 404「资源不存在」（Payload 的 NotFound 走的就是这条）', async () => {
    const response = await handleRouteError(Object.assign(new Error('Something was not found in the database'), { status: 400 }))
    expect(response.status).toBe(404)
    const body = (await response.json()) as Record<string, unknown>
    expect(body.success).toBe(false)
    expect(typeof body.message).toBe('string')
    expect(body.message).not.toContain('database')
  })

  it('ZodError 是 422，明细是字段错误', async () => {
    const parsed = z.object({ name: z.string().min(3) }).safeParse({ name: 'a' })
    if (parsed.success) throw new Error('expected the zod parse to fail')
    const response = await handleRouteError(parsed.error as unknown as ZodError)
    expect(response.status).toBe(422)
    const body = (await response.json()) as { success: boolean; details: { formErrors: string[]; fieldErrors: Record<string, string[]> } }
    expect(body.success).toBe(false)
    expect(body.details.fieldErrors.name).toHaveLength(1)
  })
})

describe('handleRouteError 对意外错误', () => {
  const secret = 'insert into "rule_versions" (version_code) values ($1) — duplicate key value violates unique constraint "rule_versions_version_code_key"'

  const readId = (response: Response) => response.headers.get('x-request-id') ?? ''

  it('没有 status 的错误：500、通用文案、追踪号在正文与响应头，原文不回', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const response = await handleRouteError(new Error(secret))
      expect(response.status).toBe(500)
      const body = (await response.json()) as Record<string, unknown>
      expect(Object.keys(body).sort()).toEqual(['code', 'message', 'requestId', 'success'])
      expect(body.success).toBe(false)
      expect(body.code).toBe('internal_error')
      expect(body.requestId).toMatch(/^[0-9A-F]{12}$/)
      expect(readId(response)).toBe(body.requestId)
      expect(String(body.message)).not.toContain('duplicate key')
      expect(String(body.message)).toContain(String(body.requestId))
      // 服务端按追踪号记了日志，原始错误在日志里
      expect(logged).toHaveBeenCalledTimes(1)
      const [line, error] = logged.mock.calls[0] as [string, unknown]
      expect(line).toBe(`[api] internal error ${String(body.requestId)}`)
      expect(error).toBeInstanceOf(Error)
      expect((error as Error).message).toBe(secret)
    } finally {
      logged.mockRestore()
    }
  })

  it('5xx 没标 expose 的（哪怕是服务自己抛的 502 / 503）同样按意外错误处理，状态码是 500', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      for (const status of [500, 502, 503]) {
        const response = await handleRouteError(Object.assign(new Error(secret), { status }))
        expect(response.status).toBe(500)
        const body = (await response.json()) as Record<string, unknown>
        expect(body).toMatchObject({ success: false, code: 'internal_error' })
        expect(JSON.stringify(body)).not.toContain('duplicate key')
      }
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('没有状态码、消息里碰巧有 not found 的，也按意外错误处理（此前一律回 404）', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const response = await handleRouteError(new Error('relation "secret_table" was not found'))
      expect(response.status).toBe(500)
      expect(JSON.stringify(await response.json())).not.toContain('secret_table')
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('不是 Error 的值（字符串、对象）也按意外错误处理', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      for (const thrown of ['plain string with a secret', { message: secret, status: 200 }, undefined]) {
        const response = await handleRouteError(thrown)
        expect(response.status).toBe(500)
        const body = (await response.json()) as Record<string, unknown>
        expect(body.code).toBe('internal_error')
        expect(JSON.stringify(body)).not.toContain('secret')
      }
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('两次意外的追踪号各不相同', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const first = await handleRouteError(new Error('a'))
      const second = await handleRouteError(new Error('b'))
      expect(readId(first)).not.toBe(readId(second))
      expect(readId(first)).toHaveLength(12)
    } finally {
      vi.restoreAllMocks()
    }
  })

  // 清单第 141 节：意外错误落库，运维台凭追踪号查得到
  it('带请求对象时，把它连同响应里的那个追踪号交给落库；没有请求对象就不带', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    recordState.recordRequestError.mockClear()
    try {
      const request = new Request('https://autobom.example/api/projects')
      const error = new Error(secret)
      const response = await handleRouteError(error, undefined, request)
      const requestId = String((await response.json() as { requestId: string }).requestId)
      expect(recordState.recordRequestError).toHaveBeenCalledTimes(1)
      expect(recordState.recordRequestError).toHaveBeenCalledWith({ requestId, error, request })

      await handleRouteError(new Error('without a request'))
      expect(recordState.recordRequestError).toHaveBeenCalledTimes(2)
      const second = recordState.recordRequestError.mock.calls[1]?.[0]
      expect(second?.request).toBeUndefined()
      expect(second?.requestId).toMatch(/^[0-9A-F]{12}$/)
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('落库自己出错也不影响响应：照样 500、带追踪号、不回原文', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    recordState.recordRequestError.mockRejectedValueOnce(new Error('the recorder blew up'))
    try {
      const response = await handleRouteError(new Error(secret), undefined, new Request('https://autobom.example/api/x'))
      expect(response.status).toBe(500)
      expect(readId(response)).toMatch(/^[0-9A-F]{12}$/)
      expect(JSON.stringify(await response.json())).not.toContain('duplicate key')
    } finally {
      vi.restoreAllMocks()
    }
  })
})

describe('落库只针对意外错误', () => {
  it('公开错误与 4xx 不落库（哪怕是给了 code 的 5xx）', async () => {
    recordState.recordRequestError.mockClear()
    const request = new Request('https://autobom.example/api/x')
    await handleRouteError(new PublicError('匹配只能使用已发布的规则版本。', 422), undefined, request)
    await handleRouteError(Object.assign(new Error('nope'), { status: 409 }), undefined, request)
    await handleRouteError(new PublicError('Jira 连通性检测失败（HTTP 401）。', 502, { code: 'upstream_error' }), undefined, request)
    expect(recordState.recordRequestError).not.toHaveBeenCalled()
  })
})

// 开放接口的异步入口、认证限流与两步验证（2026-12-11 之前这些地方是自己拼的响应，词典里收了译文、运行时取不到）：
// 失败照旧带着限流头回，两步验证那一步照旧带 requires2FA
describe('jsonError 带响应头、额外字段与已经算好的失败；readJsonBody', () => {
  it('jsonError 的第五个参数里是响应头：状态码、取词后的文案与限流头一起回', async () => {
    const response = await jsonError('请求体不是合法的 JSON。', 400, undefined, 'ja', { headers: { 'x-ratelimit-remaining': '3' } })
    expect(response.status).toBe(400)
    expect(response.headers.get('x-ratelimit-remaining')).toBe('3')
    expect(await response.json()).toEqual({ success: false, message: 'リクエスト本文が有効な JSON ではありません。' })
  })

  it('不给语言时按请求的语言取词（这里替身成英文），不给响应头时没有多出来的响应头', async () => {
    const response = await jsonError('缺少 file 字段（请使用 multipart/form-data 上传 Excel BOM）。', 422)
    expect(response.status).toBe(422)
    expect(response.headers.has('x-ratelimit-remaining')).toBe(false)
    expect(await response.json()).toEqual({ success: false, message: 'The file field is missing (upload the Excel BOM as multipart/form-data).' })
  })

  it('额外的顶层字段跟着回（两步验证那一步的 requires2FA 与凭据），不顶掉 success 与文案', async () => {
    const response = await jsonError('该账号已开启双因素认证，请输入 6 位动态码或备用恢复码。', 401, undefined, undefined, {
      headers: { 'Retry-After': '300' },
      extra: { requires2FA: true, pendingToken: 'ticket', success: true },
    })
    expect(response.status).toBe(401)
    expect(response.headers.get('Retry-After')).toBe('300')
    expect(await response.json()).toEqual({
      success: false,
      message: 'This account has two-factor authentication. Enter the 6-digit code or a backup code.',
      requires2FA: true,
      pendingToken: 'ticket',
    })
  })

  it('不引 Next 与词典的小函数算好的失败整个交给第一个参数：状态码、文案、响应头与额外字段都用它的', async () => {
    const limited: FailurePlan = { status: 429, message: '动态码尝试次数过多，请在 12 秒后重试。', headers: { 'Retry-After': '12' }, extra: { requires2FA: true } }
    const response = await jsonError(limited)
    expect(response.status).toBe(429)
    expect(response.headers.get('Retry-After')).toBe('12')
    expect(await response.json()).toEqual({ success: false, message: 'Too many two-factor code attempts. Try again in 12 seconds.', requires2FA: true })
    // 另给的状态码不顶掉它自己带的
    const ignored = await jsonError({ status: 404, message: 'API 密钥不存在。' }, 500)
    expect(ignored.status).toBe(404)
    expect(await ignored.json()).toEqual({ success: false, message: 'The API key does not exist.' })
  })

  it('readJsonBody：请求体不是合法 JSON 时 400，文案按语言取词，限流头照带', async () => {
    const read = await readJsonBody(new Request('http://localhost/api/v1/convert/async', { method: 'POST', body: '{bad json' }), {
      maxBytes: 1024 * 1024,
      headers: { 'x-ratelimit-limit': '60' },
    })
    expect(read.ok).toBe(false)
    if (read.ok) throw new Error('应当读不出来')
    expect(read.response.status).toBe(400)
    expect(read.response.headers.get('x-ratelimit-limit')).toBe('60')
    expect(await read.response.json()).toEqual({ success: false, message: 'The request body is not valid JSON.' })
  })

  it('readJsonBody：超过上限时 413（声明长度先看，实际字节数再复核），空请求体读成空对象', async () => {
    const headers = { 'x-ratelimit-limit': '60' }
    const declared = await readJsonBody(
      new Request('http://localhost/api/v1/convert/async', { method: 'POST', headers: { 'content-length': '99999999' }, body: '{}' }),
      { maxBytes: 2 * 1024 * 1024, headers },
    )
    expect(declared.ok).toBe(false)
    if (declared.ok) throw new Error('应当被声明长度拦下')
    expect(declared.response.status).toBe(413)
    expect(declared.response.headers.get('x-ratelimit-limit')).toBe('60')
    expect(await declared.response.json()).toEqual({ success: false, message: 'The request body exceeds the limit (2 MB).' })

    const actual = await readJsonBody(
      new Request('http://localhost/api/v1/convert/async', { method: 'POST', body: JSON.stringify({ rows: ['x'.repeat(3 * 1024 * 1024)] }) }),
      { maxBytes: 2 * 1024 * 1024 },
    )
    expect(actual.ok).toBe(false)
    if (actual.ok) throw new Error('应当被实际字节数拦下')
    expect(actual.response.status).toBe(413)

    const empty = await readJsonBody(new Request('http://localhost/api/v1/convert/async', { method: 'POST' }), { maxBytes: 1024 })
    expect(empty).toEqual({ ok: true, body: {} })
  })
})
