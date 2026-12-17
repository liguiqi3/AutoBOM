import { HeadBucketCommand, S3Client } from '@aws-sdk/client-s3'
import IORedis from 'ioredis'
import { Client } from 'pg'

// 依赖健康探测：数据库、Redis、对象存储。/api/health 与 Payload 后台总览共用这一份。
// 每项探测都带超时；对象存储未配置时视为通过（退化为本地目录存储）
//
// 探测失败的原因归类。两个健康检查接口不需要登录：回给调用方的只有通没通与这一类原因（publicHealthChecks），
// 不回依赖驱动的原始报错——原始报错里可能有内网地址、端口与账号（connect ECONNREFUSED 10.0.0.5:5432、
// password authentication failed for user "autobom"）。后台总览与诊断导出要登录，照旧拿原文
export type HealthCheckReason = 'timeout' | 'unreachable' | 'dns' | 'tls' | 'auth' | 'misconfigured' | 'unknown'
export type HealthCheck = { ok: true } | { ok: false; reason: HealthCheckReason; message: string }
export type PublicHealthCheck = { ok: true } | { ok: false; reason: HealthCheckReason }
export type HealthReport = { ok: boolean; checks: { database: HealthCheck; redis: HealthCheck; objectStorage: HealthCheck } }

const healthTimeoutMs = 2_000

// 探测自己掐掉的（2 秒内没有结果）与缺环境变量的，各用一个错误类，归类时不靠猜报错文字
class HealthCheckTimeout extends Error {
  constructor(name: string) {
    super(`${name} 检查超时（${healthTimeoutMs}ms）`)
    this.name = 'HealthCheckTimeout'
  }
}
class HealthCheckMisconfigured extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'HealthCheckMisconfigured'
  }
}

// 对象存储的 SDK 带的 HTTP 状态码（认不出响应体时它只给一个「UnknownError」，状态码是唯一可靠的线索）
const httpStatusOf = (error: unknown): number | undefined => {
  const metadata = typeof error === 'object' && error !== null ? (error as { $metadata?: { httpStatusCode?: unknown } }).$metadata : undefined
  return typeof metadata?.httpStatusCode === 'number' ? metadata.httpStatusCode : undefined
}

// 把驱动的报错归到一类。先把它身上的代码（Node 的系统错误 ECONNREFUSED 这类、PostgreSQL 的 SQLSTATE、
// 对象存储的 SDK 放在 name 上的错误名）与报错文字合起来认；都认不出时再看对象存储的 HTTP 状态码。
// 归不进任何一类的记成 unknown，原文留给后台总览。下面用例里的报错写法多数是在本机对着真实的驱动取的（清单第 146 节）
export const healthCheckReasonOf = (error: unknown): HealthCheckReason => {
  if (error instanceof HealthCheckTimeout) return 'timeout'
  if (error instanceof HealthCheckMisconfigured) return 'misconfigured'
  const record = typeof error === 'object' && error !== null ? (error as { code?: unknown; name?: unknown }) : {}
  const code = typeof record.code === 'string' ? record.code : typeof record.name === 'string' ? record.name : 'Error'
  const text = `${code} ${error instanceof Error ? error.message : typeof error === 'string' ? error : ''}`
  // 名字解析不出来
  if (/\b(?:ENOTFOUND|EAI_AGAIN)\b|getaddrinfo/i.test(text)) return 'dns'
  // 证书：自签名、过期、主机名对不上、对方不支持 SSL
  if (/\bCERT_|_CERT\b|SIGNATURE|certificate|self[- ]signed|\bSSL\b|\bTLS\b|EPROTO/i.test(text)) return 'tls'
  // 配置不对：连接串里的库不存在（SQLSTATE 3D000）、对象存储的桶或区域不对
  if (/\b3D000\b|NoSuchBucket|PermanentRedirect|AuthorizationHeaderMalformed|RegionMismatch/i.test(text)) return 'misconfigured'
  // 认证与授权：数据库口令不对（SQLSTATE 28P01 / 28000）、Redis 的 NOAUTH / WRONGPASS、对象存储拒绝访问或密钥不对
  if (
    /\b28P01\b|\b28000\b|authentication failed|invalid authorization|\bNOAUTH\b|\bWRONGPASS\b|AccessDenied|InvalidAccessKeyId|SignatureDoesNotMatch|\bForbidden\b|\bUnauthorized\b/i.test(
      text,
    )
  ) {
    return 'auth'
  }
  // 连不上或被掐断：拒连、重置、网络或主机不可达、连接超时（ioredis 的 connect() 自己回的那一句是「Connection is closed.」）
  if (
    /\bETIMEDOUT\b|\bECONNREFUSED\b|\bECONNRESET\b|\bEHOSTUNREACH\b|\bENETUNREACH\b|\bENETDOWN\b|\bEPIPE\b|\bECONNABORTED\b|socket hang up|connection (?:is )?(?:refused|closed|terminated|reset|ending)|timeout/i.test(
      text,
    )
  ) {
    return 'unreachable'
  }
  // 对象存储的 SDK 认不出响应体时只有一个「UnknownError」与状态码：401 / 403 是密钥或权限不对，
  // 404 是桶不存在（探桶时 S3 就这么回），5xx 是服务那头不可用
  const status = httpStatusOf(error)
  if (status === 401 || status === 403) return 'auth'
  if (status === 404) return 'misconfigured'
  if (status !== undefined && status >= 500) return 'unreachable'
  return 'unknown'
}

// 留给后台总览的一句话。对象存储的 SDK 认不出响应体时只有「UnknownError」，把状态码带上，否则看不出是密钥不对还是桶不存在
const messageOf = (error: unknown): string => {
  if (!(error instanceof Error)) return '检查失败'
  const status = httpStatusOf(error)
  return status !== undefined && error.message === 'UnknownError' ? `${error.name}（HTTP ${status}）` : error.message
}

const publicOf = (check: HealthCheck): PublicHealthCheck => (check.ok ? { ok: true } : { ok: false, reason: check.reason })

// 回给没登录的调用方的那一份：每一项只有通没通与原因归类
export const publicHealthChecks = (checks: HealthReport['checks']): Record<keyof HealthReport['checks'], PublicHealthCheck> => ({
  database: publicOf(checks.database),
  redis: publicOf(checks.redis),
  objectStorage: publicOf(checks.objectStorage),
})

const withTimeout = async (name: string, check: () => Promise<void>) => {
  let timer: ReturnType<typeof setTimeout> | undefined

  try {
    await Promise.race([
      check(),
      new Promise<void>((_, reject) => {
        timer = setTimeout(() => reject(new HealthCheckTimeout(name)), healthTimeoutMs)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

const checkDatabase = async () => {
  if (!process.env.DATABASE_URL) throw new HealthCheckMisconfigured('DATABASE_URL 未配置')
  const client = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: healthTimeoutMs, query_timeout: healthTimeoutMs })
  try {
    await client.connect()
    await client.query('SELECT 1')
  } finally {
    await client.end().catch(() => undefined)
  }
}

const checkRedis = async () => {
  // 健康探测使用独立的短连接，避免队列连接无限重试使接口悬挂。
  const redis = new IORedis(process.env.REDIS_URL || 'redis://127.0.0.1:6379', {
    lazyConnect: true,
    connectTimeout: healthTimeoutMs,
    maxRetriesPerRequest: 1,
    retryStrategy: () => null,
  })
  // connect() 回的只有「Connection is closed.」；真正的报错（拒连、名字解析不出来）在 error 事件里，记下来，
  // 探测失败时把它抛出去，归类与后台总览才看得到原因
  let lastError: unknown
  redis.on('error', (error: unknown) => {
    lastError = error
  })

  try {
    await redis.connect()
    await redis.ping()
  } catch (error) {
    throw lastError ?? error
  } finally {
    redis.disconnect()
  }
}

const checkObjectStorage = async () => {
  if (!process.env.S3_ENDPOINT || !process.env.S3_ACCESS_KEY_ID || !process.env.S3_SECRET_ACCESS_KEY) {
    return
  }

  const client = new S3Client({
    region: process.env.S3_REGION || 'us-east-1',
    endpoint: process.env.S3_ENDPOINT,
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE !== 'false',
    credentials: {
      accessKeyId: process.env.S3_ACCESS_KEY_ID,
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
    },
  })

  try {
    await client.send(new HeadBucketCommand({ Bucket: process.env.S3_BUCKET || 'autobom' }), {
      abortSignal: AbortSignal.timeout(healthTimeoutMs),
    })
  } finally {
    client.destroy()
  }
}

export const runHealthChecks = async (): Promise<HealthReport> => {
  const checks = await Promise.allSettled([
    withTimeout('数据库', checkDatabase),
    withTimeout('Redis', checkRedis),
    withTimeout('对象存储', checkObjectStorage),
  ])
  const report = checks.map((check): HealthCheck =>
    check.status === 'fulfilled'
      ? { ok: true }
      : {
          ok: false,
          reason: healthCheckReasonOf(check.reason),
          message: messageOf(check.reason),
        },
  )
  const [database, redis, objectStorage] = report as [HealthCheck, HealthCheck, HealthCheck]
  return { ok: checks.every((check) => check.status === 'fulfilled'), checks: { database, redis, objectStorage } }
}
