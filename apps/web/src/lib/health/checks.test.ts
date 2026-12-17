import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { healthCheckReasonOf, publicHealthChecks, runHealthChecks, type HealthReport } from './checks'

// 清单第 146 节：两个健康检查接口不要登录，回给调用方的每一项只有通没通与原因归类，
// 不回依赖驱动的原始报错（里面可能有内网地址、端口与账号）。
// 标「实测」的报错写法是 2026-12-11 在本机对着真实的驱动取的（PostgreSQL、ioredis、AWS SDK 对着 RustFS）；
// 本机取不到的（本机的数据库是 trust 认证、没有带口令的 Redis、没有带 TLS 的服务）按驱动与 SDK 里广为已知的写法写
describe('健康探测失败的原因归类', () => {
  const cases: Array<{ title: string; error: unknown; reason: string }> = [
    { title: '数据库拒连（实测）', error: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5999'), { code: 'ECONNREFUSED' }), reason: 'unreachable' },
    { title: '数据库连接超时（实测：没有代码，只有这一句）', error: new Error('timeout expired'), reason: 'unreachable' },
    { title: 'Redis 拒连（实测：error 事件里给的那一个）', error: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:6399'), { code: 'ECONNREFUSED' }), reason: 'unreachable' },
    { title: 'Redis 的 connect() 自己回的（实测：只有这一句，没有代码）', error: new Error('Connection is closed.'), reason: 'unreachable' },
    { title: '对象存储拒连（实测）', error: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5999'), { code: 'ECONNREFUSED' }), reason: 'unreachable' },
    { title: '主机不可达', error: Object.assign(new Error('connect ENETUNREACH 10.0.0.5:5432'), { code: 'ENETUNREACH' }), reason: 'unreachable' },
    { title: '连接被对方掐断', error: new Error('Connection terminated due to connection timeout'), reason: 'unreachable' },
    { title: '对象存储回 5xx（形状同实测，状态码是设想的）', error: Object.assign(new Error('UnknownError'), { name: 'Unknown', $metadata: { httpStatusCode: 503 } }), reason: 'unreachable' },
    { title: '数据库的名字解析不出来（实测）', error: Object.assign(new Error('getaddrinfo ENOTFOUND no-such-host.invalid'), { code: 'ENOTFOUND' }), reason: 'dns' },
    { title: 'Redis 的名字解析不出来（实测：error 事件里给的那一个）', error: Object.assign(new Error('getaddrinfo ENOTFOUND no-such-host.invalid'), { code: 'ENOTFOUND' }), reason: 'dns' },
    { title: '名字解析暂时失败', error: Object.assign(new Error('getaddrinfo EAI_AGAIN redis'), { code: 'EAI_AGAIN' }), reason: 'dns' },
    { title: '数据库口令不对（SQLSTATE 28P01）', error: Object.assign(new Error('password authentication failed for user "autobom"'), { code: '28P01' }), reason: 'auth' },
    { title: '数据库口令不对（被包了一层，代码丢了，只剩文字）', error: new Error('password authentication failed for user "autobom"'), reason: 'auth' },
    { title: '数据库不允许这个用户连（SQLSTATE 28000）', error: Object.assign(new Error('no pg_hba.conf entry for host "10.0.0.5"'), { code: '28000' }), reason: 'auth' },
    { title: 'Redis 口令不对', error: new Error('WRONGPASS invalid username-password pair or user is disabled.'), reason: 'auth' },
    { title: 'Redis 要口令', error: new Error('NOAUTH Authentication required.'), reason: 'auth' },
    { title: '对象存储拒绝访问（AWS 与 MinIO 会写错误名）', error: Object.assign(new Error('Access Denied.'), { name: 'AccessDenied' }), reason: 'auth' },
    { title: '对象存储的密钥不对（SDK 把错误名放在 name 上）', error: Object.assign(new Error('The Access Key Id you provided does not exist in our records.'), { name: 'InvalidAccessKeyId' }), reason: 'auth' },
    { title: '对象存储的密钥不对（实测：RustFS 下 SDK 认不出响应体，只给 UnknownError 与 403）', error: Object.assign(new Error('UnknownError'), { name: 'Unknown', $metadata: { httpStatusCode: 403 } }), reason: 'auth' },
    { title: '证书是自签的', error: Object.assign(new Error('self signed certificate in certificate chain'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }), reason: 'tls' },
    { title: '证书过期', error: Object.assign(new Error('certificate has expired'), { code: 'CERT_HAS_EXPIRED' }), reason: 'tls' },
    { title: '证书过期（只有文字，没有代码）', error: new Error('certificate has expired'), reason: 'tls' },
    { title: '证书校验不过（代码里只有 SIGNATURE）', error: Object.assign(new Error('unable to verify the first certificate'), { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }), reason: 'tls' },
    { title: '数据库不支持 SSL', error: new Error('The server does not support SSL connections'), reason: 'tls' },
    { title: '连接串里的库不存在（实测，SQLSTATE 3D000）', error: Object.assign(new Error('database "no_such_db_probe" does not exist'), { code: '3D000' }), reason: 'misconfigured' },
    { title: '对象存储的桶不存在（AWS 与 MinIO 会写错误名）', error: Object.assign(new Error('The specified bucket does not exist'), { name: 'NoSuchBucket' }), reason: 'misconfigured' },
    { title: '对象存储的桶不存在（实测：RustFS 下 SDK 只给 UnknownError 与 404）', error: Object.assign(new Error('UnknownError'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } }), reason: 'misconfigured' },
    { title: '认不出来的报错', error: new Error('something odd happened at 10.0.0.5:5432 for user "autobom"'), reason: 'unknown' },
    { title: '认不出来、状态码也说明不了什么（形状同实测，状态码是设想的）', error: Object.assign(new Error('UnknownError'), { name: 'BadRequest', $metadata: { httpStatusCode: 400 } }), reason: 'unknown' },
    { title: '不是一个 Error 的值', error: 'a plain string', reason: 'unknown' },
    { title: '什么都没有', error: undefined, reason: 'unknown' },
  ]

  it.each(cases)('$title → $reason', ({ error, reason }) => {
    expect(healthCheckReasonOf(error)).toBe(reason)
  })

  it('归不进任何一类的报错不会因为文字里碰巧有某个词被归错', () => {
    // 文字里有「user」但没有 authentication failed：不是认证问题
    expect(healthCheckReasonOf(new Error('connection terminated by user'))).toBe('unreachable')
    expect(healthCheckReasonOf(new Error('too many connections for user "autobom"'))).toBe('unknown')
    // 没有 certificate 这个词的普通报错不会被当成证书问题
    expect(healthCheckReasonOf(new Error('certain value is out of range'))).toBe('unknown')
  })
})

describe('回给没登录的调用方的那一份', () => {
  const report: HealthReport['checks'] = {
    database: { ok: true },
    redis: { ok: false, reason: 'unreachable', message: 'connect ECONNREFUSED 10.0.0.9:6379' },
    objectStorage: { ok: false, reason: 'auth', message: 'password authentication failed for user "autobom"' },
  }

  it('每一项只有通没通与原因归类，不带原文', () => {
    const exported = publicHealthChecks(report)
    expect(exported).toEqual({
      database: { ok: true },
      redis: { ok: false, reason: 'unreachable' },
      objectStorage: { ok: false, reason: 'auth' },
    })
    expect(JSON.stringify(exported)).not.toContain('10.0.0.9')
    expect(JSON.stringify(exported)).not.toContain('autobom')
    // 传进去的那一份不动：后台总览还要显示原文
    expect(JSON.stringify(report)).toContain('connect ECONNREFUSED 10.0.0.9:6379')
  })
})

// 对象存储的 SDK 认不出响应体时（对着 RustFS 就是这样）只有一个「UnknownError」与状态码：
// 归类看状态码，留给后台总览的那句话把状态码带上，否则看不出是密钥不对还是桶不存在。
// 数据库与 Redis 用替身（探测那一段在 app/api/health/route.test.ts 里有用例），这里只看对象存储那一项与归类
const s3 = vi.hoisted(() => ({ send: vi.fn<() => Promise<unknown>>() }))
const drivers = vi.hoisted(() => ({
  database: { connect: vi.fn<() => Promise<void>>(), query: vi.fn<() => Promise<unknown>>(), end: vi.fn<() => Promise<void>>() },
  redis: { connect: vi.fn<() => Promise<void>>(), ping: vi.fn<() => Promise<string>>(), disconnect: vi.fn() },
}))
vi.mock('@aws-sdk/client-s3', () => ({
  HeadBucketCommand: class {
    constructor(readonly input: unknown) {}
  },
  S3Client: class {
    send = s3.send
    destroy() {}
  },
}))
vi.mock('pg', () => ({
  Client: class {
    connect() { return drivers.database.connect() }
    query() { return drivers.database.query() }
    end() { return drivers.database.end() }
  },
}))
vi.mock('ioredis', () => ({
  default: class {
    on() { return this }
    connect() { return drivers.redis.connect() }
    ping() { return drivers.redis.ping() }
    disconnect() { drivers.redis.disconnect() }
  },
}))

describe('探测报告留给后台总览的那一句话', () => {
  const saved: Record<string, string | undefined> = {}
  const keys = ['S3_ENDPOINT', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'S3_BUCKET', 'DATABASE_URL'] as const

  beforeEach(() => {
    for (const key of keys) {
      saved[key] = process.env[key]
      if (key !== 'DATABASE_URL') delete process.env[key]
    }
    drivers.database.connect.mockReset().mockResolvedValue(undefined)
    drivers.database.query.mockReset().mockResolvedValue({ rows: [] })
    drivers.database.end.mockReset().mockResolvedValue(undefined)
    drivers.redis.connect.mockReset().mockResolvedValue(undefined)
    drivers.redis.ping.mockReset().mockResolvedValue('PONG')
    drivers.redis.disconnect.mockReset()
    s3.send.mockReset()
  })
  afterEach(() => {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
  })

  it('缺 DATABASE_URL：归成配置问题，那句话是自己的说明', async () => {
    delete process.env.DATABASE_URL
    const report = await runHealthChecks()
    expect(report.ok).toBe(false)
    expect(report.checks.database).toEqual({ ok: false, reason: 'misconfigured', message: 'DATABASE_URL 未配置' })
  })

  it('对象存储只给 UnknownError 时，归类看状态码，那句话带上状态码', async () => {
    process.env.DATABASE_URL = 'postgres://unit:test@127.0.0.1:5432/unit'
    process.env.S3_ENDPOINT = 'http://127.0.0.1:19000'
    process.env.S3_ACCESS_KEY_ID = 'autobom-verify'
    process.env.S3_SECRET_ACCESS_KEY = 'autobom-verify-secret-0001'
    process.env.S3_BUCKET = 'autobom-ci'

    s3.send.mockRejectedValueOnce(Object.assign(new Error('UnknownError'), { name: 'Unknown', $metadata: { httpStatusCode: 403 } }))
    s3.send.mockRejectedValueOnce(Object.assign(new Error('UnknownError'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } }))
    s3.send.mockRejectedValueOnce(new Error('connect ECONNREFUSED 127.0.0.1:19000'))
    for (const expected of [
      { ok: false, reason: 'auth', message: 'Unknown（HTTP 403）' },
      { ok: false, reason: 'misconfigured', message: 'NotFound（HTTP 404）' },
      { ok: false, reason: 'unreachable', message: 'connect ECONNREFUSED 127.0.0.1:19000' },
    ]) {
      const report = await runHealthChecks()
      expect(publicHealthChecks(report.checks).objectStorage).toEqual({ ok: false, reason: expected.reason })
      expect(report.checks.objectStorage).toEqual(expected)
    }
  })
})
