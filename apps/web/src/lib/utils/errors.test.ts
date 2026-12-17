import { describe, expect, it } from 'vitest'

import { PublicError, statusCodeOf } from './errors'

// 有意为之的失败（2026-12-07）：4xx 只回文案；5xx 必须给 code 才回文案——没有 code 的 5xx 在路由里按意外错误处理
describe('PublicError', () => {
  it('默认 400，是 Error，名字是 PublicError', () => {
    const error = new PublicError('某个原因。')
    expect(error).toBeInstanceOf(Error)
    expect(error.name).toBe('PublicError')
    expect(error.status).toBe(400)
    expect(error.message).toBe('某个原因。')
    expect(error.code).toBeUndefined()
    expect(error.expose).toBeUndefined()
  })

  it('4xx 可以带 code 与明细：带了 code 才是公开错误（expose），明细与等待时间只跟 code 一起给', () => {
    expect(() => new PublicError('版本号已存在：rules-c', 409, { details: { hidden: true } })).toThrow(RangeError)
    expect(() => new PublicError('慢一点。', 429, { retryAfterSec: 3 })).toThrow(RangeError)

    const exposed = new PublicError('请求过于频繁。', 429, { code: 'flood', details: { limit: 3 }, retryAfterSec: 9.2 })
    expect(exposed).toMatchObject({ status: 429, code: 'flood', expose: true, details: { limit: 3 }, retryAfterSec: 9.2 })
    const codedOnly = new PublicError('x', 422, { code: 'reason' })
    expect(codedOnly.details).toBeUndefined()
    expect(codedOnly.retryAfterSec).toBeUndefined()
  })

  it('5xx 必须给 code', () => {
    expect(() => new PublicError('上游不可用。', 502)).toThrow(RangeError)
    expect(() => new PublicError('上游不可用。', 503)).toThrow(/code/)
    const upstream = new PublicError('上游不可用。', 502, { code: 'upstream_error' })
    expect(upstream).toMatchObject({ status: 502, code: 'upstream_error', expose: true })
    expect(new PublicError('维护中。', 503, { code: 'maintenance' }).status).toBe(503)
    expect(new PublicError('内部但公开。', 599, { code: 'edge' }).status).toBe(599)
  })

  it('状态码只收 400–599 的整数', () => {
    for (const status of [0, 200, 302, 399, 600, 601, 400.5, Number.NaN]) {
      expect(() => new PublicError('x', status, { code: 'c' })).toThrow(RangeError)
    }
    expect(() => new PublicError('x', 500, { code: '' })).toThrow(RangeError)
  })
})

describe('statusCodeOf', () => {
  it('只认对象上的整数状态码；数字字符串也算，别的都算没有', () => {
    expect(statusCodeOf(undefined)).toBeUndefined()
    expect(statusCodeOf('boom')).toBeUndefined()
    expect(statusCodeOf(new Error('boom'))).toBeUndefined()
    expect(statusCodeOf({})).toBeUndefined()
    expect(statusCodeOf({ status: 'abc' })).toBeUndefined()
    expect(statusCodeOf({ status: 404 })).toBe(404)
    expect(statusCodeOf({ status: '503' })).toBe(503)
    expect(statusCodeOf(new PublicError('x', 422))).toBe(422)
  })
})
