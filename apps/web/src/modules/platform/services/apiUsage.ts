import { getDbPool } from '@/lib/db/pool'
import { dayKeyInTimeZone, nextDayStartInTimeZone, recentDayKeysInTimeZone, usageTimeZoneFromEnv } from '@/lib/utils/datetime'

import type { V1AuthContext } from './apiKeys'

// 开放 API 用量与每日转化额度（v0.41.0）。数据在 api_usage_daily：每个 API 密钥每天一行（「一天」按
// API_USAGE_TIMEZONE 的自然日，默认 Asia/Shanghai），全部由这里用 SQL 原子累加：
// - 请求数、各接口请求数、被限流与被拒绝的次数：网关（authenticateV1Request）在鉴权的各个出口记；
// - 转化次数与行数：五个转化接口经 withConversionQuota 受理一次转化记一次，幂等重放与失败的请求不占额度。
//   名额在转化逻辑确认「不是重放」之后才占（额度用完时重放照样拿得到既有结果）：有限额的密钥原子地占名额、超了回 429，
//   受理成功后补行数，占了名额之后失败把名额还回去。
// 密钥持有人在 GET /api/v1/usage 看自己的用量，管理人员在 /admin/integrations 看全体的。

export const DEFAULT_USAGE_DAYS = 7
export const USAGE_HISTORY_MAX_DAYS = 90
export const DAILY_QUOTA_MAX = 1_000_000

export const QUOTA_EXCEEDED_MESSAGE = '这把 API 密钥今天的转化额度已用完，等到下个自然日恢复，或请管理员调整额度。'

// 读环境变量里的统计时区（每次调用都读：测试里会改它）；变量名只有一个定义，与启动校验用的是同一个
export const usageTimeZone = (): string => usageTimeZoneFromEnv().timeZone

const toCount = (value: unknown): number => {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}

// numeric 列经 pg 驱动回来是字符串
const toWholeNumber = (value: unknown): number => Math.floor(toCount(value))

// 每日转化额度：空表示不限；给了就取 1 ~ DAILY_QUOTA_MAX 之间的整数
export const normalizeDailyQuota = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return null
  return Math.max(1, Math.min(DAILY_QUOTA_MAX, Math.floor(parsed)))
}

const endpointsOf = (value: unknown): Record<string, number> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const endpoints: Record<string, number> = {}
  for (const [name, count] of Object.entries(value as Record<string, unknown>)) {
    const hits = toCount(count)
    if (hits > 0) endpoints[name] = hits
  }
  return endpoints
}

const addEndpoints = (into: Record<string, number>, endpoints: Record<string, number>): Record<string, number> => {
  for (const [name, count] of Object.entries(endpoints)) into[name] = (into[name] ?? 0) + count
  return into
}

// 用量按接口汇总时的接口名：只认得开放 API 自己经过网关的路由（方法 + 路径，动态段换成占位符），
// 认不出来的一律记到 other。写死一张路由表是为了不让汇总里冒出任意多的键——密钥持有人乱拼路径也只落在已知的接口名上。
// 单元用例对着 src/app/api/v1 下的路由文件核对这张表既没有漏、也没有多
export const V1_USAGE_ROUTES: ReadonlyArray<readonly [method: string, path: string]> = [
  ['POST', '/api/v1/convert'],
  ['POST', '/api/v1/convert/async'],
  ['GET', '/api/v1/boms'],
  ['POST', '/api/v1/boms/import'],
  // 对比那几条要排在 /boms/:id 的前面：按顺序匹配，先碰到的算
  ['GET', '/api/v1/boms/compare'],
  ['GET', '/api/v1/boms/compare/sessions'],
  ['POST', '/api/v1/boms/compare/sessions'],
  ['GET', '/api/v1/boms/compare/sessions/:id'],
  ['POST', '/api/v1/boms/compare/sessions/:id/decisions'],
  ['DELETE', '/api/v1/boms/compare/sessions/:id/decisions/:decisionId'],
  ['POST', '/api/v1/boms/compare/sessions/:id/finalize'],
  // 文件管理与对比的两个缺口（清单第 194 节）。每条路由只登记一次：
  // 重复条目不影响请求计数（按顺序匹配取第一个命中的），但用量导出的 CSV 会把同一个接口排成两列
  ['GET', '/api/v1/files'],
  ['GET', '/api/v1/files/:id'],
  ['GET', '/api/v1/files/:id/download'],
  ['DELETE', '/api/v1/files/:id'],
  ['POST', '/api/v1/boms/compare/files'],
  ['GET', '/api/v1/boms/compare/sessions/:id/export'],
  ['POST', '/api/v1/boms/compare/sessions/:id/decisions/revoke-batch'],
  // BOM焊接经开放接口开放（清单第 194 节）
  ['GET', '/api/v1/solder/boards'],
  ['POST', '/api/v1/solder/boards'],
  ['GET', '/api/v1/solder/boards/:id'],
  ['DELETE', '/api/v1/solder/boards/:id'],
  ['GET', '/api/v1/solder/boards/:id/pcbdata'],
  ['GET', '/api/v1/solder/boards/:id/progress'],
  ['PUT', '/api/v1/solder/boards/:id/progress'],
  ['POST', '/api/v1/solder/boards/:id/embed-token'],
  ['GET', '/api/v1/boms/:id'],
  ['GET', '/api/v1/boms/:id/export'],
  ['POST', '/api/v1/boms/:id/carry-over'],
  ['GET', '/api/v1/deliveries'],
  ['POST', '/api/v1/deliveries'],
  ['GET', '/api/v1/materials'],
  ['POST', '/api/v1/materials/match'],
  // 一只物料的使用记录（清单第 196 节）：段数与上面两条不同，按顺序匹配不会撞
  ['GET', '/api/v1/materials/:id/usage'],
  // 物料库与客户列表（清单第 206 节）
  ['GET', '/api/v1/material-libraries'],
  ['POST', '/api/v1/material-libraries'],
  ['GET', '/api/v1/material-libraries/:id'],
  ['PATCH', '/api/v1/material-libraries/:id'],
  ['DELETE', '/api/v1/material-libraries/:id'],
  ['POST', '/api/v1/material-libraries/:id/import'],
  // 成员共享、修订历史与导出，客户的写入与项目（清单第 207 节）
  ['GET', '/api/v1/material-libraries/:id/members'],
  ['POST', '/api/v1/material-libraries/:id/members'],
  ['DELETE', '/api/v1/material-libraries/:id/members'],
  ['GET', '/api/v1/material-libraries/:id/revisions'],
  ['POST', '/api/v1/material-libraries/:id/revisions'],
  ['GET', '/api/v1/material-libraries/:id/export'],
  ['GET', '/api/v1/customers'],
  ['POST', '/api/v1/customers'],
  ['GET', '/api/v1/customers/:id'],
  ['PATCH', '/api/v1/customers/:id'],
  ['GET', '/api/v1/projects'],
  ['POST', '/api/v1/projects'],
  ['GET', '/api/v1/reports/analytics'],
  ['GET', '/api/v1/jobs/:id'],
  ['POST', '/api/v1/jobs/:id/retry-auto-sync'],
  ['GET', '/api/v1/usage'],
  ['GET', '/api/v1/usage/export'],
  ['POST', '/api/v1/integrations/sync-all'],
  ['POST', '/api/v1/integrations/odoo/convert-bom'],
  ['POST', '/api/v1/integrations/odoo/convert-bom/async'],
  ['POST', '/api/v1/integrations/odoo/push'],
  ['POST', '/api/v1/integrations/odoo/eco-diff'],
  ['POST', '/api/v1/integrations/jira/issues'],
  ['POST', '/api/v1/integrations/confluence/publish'],
]

export const OTHER_ENDPOINT = 'other'

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const V1_USAGE_ROUTE_MATCHERS = V1_USAGE_ROUTES.map(([method, path]) => ({
  method,
  label: `${method} ${path}`,
  pattern: new RegExp(
    `^${path
      .split('/')
      .map((segment) => (segment.startsWith(':') ? '[^/]+' : escapeRegExp(segment)))
      .join('/')}$`,
  ),
}))

const pathnameOf = (url: string): string => {
  let path = String(url || '/')
  // 路由里拿到的是完整地址（https://…/api/v1/convert?x=1），只留路径
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path)) {
    try {
      path = new URL(path).pathname
    } catch {
      // 不是合法地址时退回到按字符串截
    }
  }
  const query = path.indexOf('?')
  if (query >= 0) path = path.slice(0, query)
  const hash = path.indexOf('#')
  if (hash >= 0) path = path.slice(0, hash)
  return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path
}

// 接口名，例如「POST /api/v1/convert」；不在路由表里的记到 other
export const v1EndpointName = (method: string, url: string): string => {
  const upper = String(method || '').toUpperCase()
  const path = pathnameOf(url)
  for (const route of V1_USAGE_ROUTE_MATCHERS) {
    if (route.method === upper && route.pattern.test(path)) return route.label
  }
  return OTHER_ENDPOINT
}

export interface ApiUsageTarget {
  apiKeyId: string
  keyPrefix: string
}

// 记一次请求：请求数加一、该接口的计数加一，一条原子 upsert（同一个密钥同一天靠唯一索引 key_day_idx 并成一行）
export const recordApiRequest = async (target: ApiUsageTarget, endpoint: string, now: Date = new Date()): Promise<void> => {
  await getDbPool().query(
    // 接口名在语句里先出现在 jsonb_build_object 的不定参数位置上，PostgreSQL 推不出它的类型：每一处都显式写成 text
    `INSERT INTO api_usage_daily (key_id, key_prefix, day, requests, endpoints)
     VALUES ($1, $2, $3, 1, jsonb_build_object($4::text, 1))
     ON CONFLICT (key_id, day) DO UPDATE SET
       requests = api_usage_daily.requests + 1,
       endpoints = jsonb_set(
         CASE WHEN jsonb_typeof(api_usage_daily.endpoints) = 'object' THEN api_usage_daily.endpoints ELSE '{}'::jsonb END,
         ARRAY[$4::text],
         to_jsonb(
           CASE WHEN jsonb_typeof(api_usage_daily.endpoints -> $4::text) = 'number'
                THEN (api_usage_daily.endpoints ->> $4::text)::integer + 1
                ELSE 1 END
         ),
         true
       )`,
    [target.apiKeyId, target.keyPrefix, dayKeyInTimeZone(now, usageTimeZone()), endpoint],
  )
}

export type ApiUsageRejection = 'rateLimited' | 'denied'

const REJECTION_COLUMNS: Record<ApiUsageRejection, string> = { rateLimited: 'rate_limited', denied: 'denied' }

// 记一次被拒绝的请求：被限流（429）或缺作用域、密钥已吊销 / 已过期（401 / 403）
export const recordApiRejection = async (target: ApiUsageTarget, kind: ApiUsageRejection, now: Date = new Date()): Promise<void> => {
  const column = REJECTION_COLUMNS[kind]
  await getDbPool().query(
    `INSERT INTO api_usage_daily (key_id, key_prefix, day, ${column})
     VALUES ($1, $2, $3, 1)
     ON CONFLICT (key_id, day) DO UPDATE SET ${column} = api_usage_daily.${column} + 1`,
    [target.apiKeyId, target.keyPrefix, dayKeyInTimeZone(now, usageTimeZone())],
  )
}

// 额度超限时回给调用方的明细（放在响应体的 details 里，code 在顶层）
// 每分钟限流（网关里两处 429）：也是带 code 的公开错误，把 Retry-After 与每分钟的限额一起回给调用方，
// SDK 与「额度超限」一样按 code 分辨、不必解析文案
export class ApiRateLimitedError extends Error {
  readonly status = 429
  readonly code = 'rate_limited' as const
  readonly expose = true as const
  readonly details: { limit: number; windowSec: number }
  readonly retryAfterSec: number

  constructor(message: string, limit: number, retryAfterSec: number, windowSec = 60) {
    super(message)
    this.name = 'ApiRateLimitedError'
    this.details = { limit, windowSec }
    this.retryAfterSec = retryAfterSec
  }
}

export interface ApiQuotaDetails {
  limit: number
  used: number
  day: string
  timeZone: string
  resetsAt: string
  retryAfterSec: number
}

// 额度超限：status 让 handleRouteError 按 429 回，expose 与 code 让它把 code、明细和 Retry-After 一起带给调用方（lib/utils/http.ts）
export class ApiQuotaExceededError extends Error {
  readonly status = 429
  readonly code = 'quota_exceeded' as const
  readonly expose = true as const
  readonly details: ApiQuotaDetails
  readonly retryAfterSec: number

  constructor(details: ApiQuotaDetails) {
    super(QUOTA_EXCEEDED_MESSAGE)
    this.name = 'ApiQuotaExceededError'
    this.details = details
    this.retryAfterSec = details.retryAfterSec
  }
}

interface ConversionReservation {
  day: string
  // 有限额的密钥已经占了一个名额，失败或重放时要还回去；不限额的密钥没有占
  limited: boolean
}

// 占一个当天的转化名额。同一条语句里累加并读回结果，并发的请求在这一行上排队，读到的都是排在自己之前的累计值；
// 超过额度的那次累加回滚，名额不占。不限额度的密钥不占名额（成功后直接累加）
const reserveConversion = async (
  target: ApiUsageTarget,
  quota: number | null,
  day: string,
  now: Date,
): Promise<ConversionReservation> => {
  if (quota === null) return { day, limited: false }

  const client = await getDbPool().connect()
  let exceeded: ApiQuotaExceededError | null = null
  try {
    await client.query('BEGIN')
    const { rows } = await client.query<{ conversions: string | number }>(
      `INSERT INTO api_usage_daily (key_id, key_prefix, day, conversions)
       VALUES ($1, $2, $3, 1)
       ON CONFLICT (key_id, day) DO UPDATE SET conversions = api_usage_daily.conversions + 1
       RETURNING conversions`,
      [target.apiKeyId, target.keyPrefix, day],
    )
    const used = toWholeNumber(rows[0]?.conversions)
    if (used > quota) {
      await client.query('ROLLBACK')
      const timeZone = usageTimeZone()
      const resetsAt = nextDayStartInTimeZone(now, timeZone)
      exceeded = new ApiQuotaExceededError({
        limit: quota,
        // 回滚之后今天已受理的还是 used - 1 次
        used: used - 1,
        day,
        timeZone,
        resetsAt: resetsAt.toISOString(),
        retryAfterSec: Math.max(1, Math.ceil((resetsAt.getTime() - now.getTime()) / 1000)),
      })
    } else {
      await client.query('COMMIT')
    }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
  if (exceeded) throw exceeded
  return { day, limited: true }
}

const commitConversion = async (target: ApiUsageTarget, reservation: ConversionReservation, rows: number): Promise<void> => {
  const rowDelta = Math.max(0, toWholeNumber(rows))
  if (reservation.limited) {
    // 名额已经占了，只补行数
    await getDbPool().query(
      'UPDATE api_usage_daily SET converted_rows = converted_rows + $3 WHERE key_id = $1 AND day = $2',
      [target.apiKeyId, reservation.day, rowDelta],
    )
    return
  }
  await getDbPool().query(
    `INSERT INTO api_usage_daily (key_id, key_prefix, day, conversions, converted_rows)
     VALUES ($1, $2, $3, 1, $4)
     ON CONFLICT (key_id, day) DO UPDATE SET
       conversions = api_usage_daily.conversions + 1,
       converted_rows = api_usage_daily.converted_rows + $4`,
    [target.apiKeyId, target.keyPrefix, reservation.day, rowDelta],
  )
}

const releaseConversion = async (target: ApiUsageTarget, reservation: ConversionReservation): Promise<void> => {
  if (!reservation.limited) return
  await getDbPool().query(
    'UPDATE api_usage_daily SET conversions = GREATEST(conversions - 1, 0) WHERE key_id = $1 AND day = $2',
    [target.apiKeyId, reservation.day],
  )
}

// Excel 导入受理时还不知道行数（按 0 计）：Worker 跑完之后把实际转化的行数补到受理那一天的用量上（v0.42.0）。
// 只加行数、不动转化次数——那一次转化在受理时已经记过了；任务失败就不会走到这里
export const addConvertedRows = async (target: ApiUsageTarget & { day: string }, rows: number): Promise<void> => {
  const delta = Math.max(0, toWholeNumber(rows))
  if (delta === 0) return
  await getDbPool().query(
    `INSERT INTO api_usage_daily (key_id, key_prefix, day, converted_rows)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (key_id, day) DO UPDATE SET converted_rows = api_usage_daily.converted_rows + $4`,
    [target.apiKeyId, target.keyPrefix, target.day, delta],
  )
}

// 受理那一次记在导入任务上的用量归属（import_jobs.stagingStats.apiKeyUsage）：Worker 完成时按它回填行数
export interface ApiKeyUsageTarget {
  apiKeyId: string
  keyPrefix: string
  day: string
}

export const isApiKeyUsageTarget = (value: unknown): value is ApiKeyUsageTarget => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const target = value as Record<string, unknown>
  return typeof target.apiKeyId === 'string' && target.apiKeyId.length > 0 && typeof target.keyPrefix === 'string' && typeof target.day === 'string'
}

export interface ConversionQuotaInput<T> {
  // 会话鉴权没有密钥，也就没有额度，直接执行
  auth: Pick<V1AuthContext, 'authType' | 'apiKeyId' | 'keyPrefix' | 'dailyConversionQuota'> | null | undefined
  // 转化本身。它拿到一个 reserve：确认这次不是幂等重放、马上要做一次新的转化之前调用（额度不够时它抛
  // ApiQuotaExceededError，转化随即中止、什么都不创建）。可以重复调用，只有第一次占名额
  run: (reserve: () => Promise<void>) => Promise<T>
  // 结果是不是幂等重放（没有做新的转化，不占额度）
  isReplay: (result: T) => boolean
  // 这次转化受理了多少行
  rowsOf: (result: T) => number
  now?: Date
}

const noop = async (): Promise<void> => undefined

// 转化接口的额度包装。「是不是重放」要到转化逻辑里查了才知道，所以名额不在入口占，而是由转化逻辑在确认
// 「这次要做新的转化」的那一刻调用 reserve 来占——额度用完之后，重放照样拿得到既有结果。
// 受理成功补上行数；占了名额之后失败的把名额还回去。受理即计数——异步接口在 Worker 里后来失败，名额不退
// （受理时已经做了解析与入库）
export const withConversionQuota = async <T>(input: ConversionQuotaInput<T>): Promise<T> => {
  const { auth } = input
  if (!auth || auth.authType !== 'api_key' || !auth.apiKeyId) return input.run(noop)

  const now = input.now ?? new Date()
  const day = dayKeyInTimeZone(now, usageTimeZone())
  const target: ApiUsageTarget = { apiKeyId: auth.apiKeyId, keyPrefix: auth.keyPrefix ?? '' }
  // 名额记在 holder 上：它是 reserve 里异步赋的值，直接用局部变量会被类型收窄成「始终为空」
  const holder: { reservation: ConversionReservation | null } = { reservation: null }
  let reserving: Promise<void> | null = null
  const reserve = (): Promise<void> => {
    if (!reserving) {
      reserving = reserveConversion(target, normalizeDailyQuota(auth.dailyConversionQuota), day, now).then((taken) => {
        holder.reservation = taken
      })
    }
    return reserving
  }
  const warnLeak = (error: unknown, what: string) => {
    // 写失败不能影响请求本身，但也不能悄无声息：名额可能没记上或没还回去，排查「用量对不上」时要查得到这一行
    console.warn(`[api-usage] ${what}失败（不影响请求本身）`, error)
  }
  try {
    const result = await input.run(reserve)
    const replay = input.isReplay(result)
    if (!holder.reservation && !replay) {
      // 转化逻辑没有调用 reserve 就受理成功了（漏接）：按不限额补记一次，免得这次转化不计；这一行告警就是漏接的线索
      console.warn('[api-usage] 转化已受理，但转化逻辑没有在受理前占名额，按不限额补记一次（不影响请求本身）')
      holder.reservation = { day, limited: false }
    }
    const reservation = holder.reservation ?? { day, limited: false }
    await (replay ? releaseConversion(target, reservation) : commitConversion(target, reservation, input.rowsOf(result))).catch((error: unknown) =>
      warnLeak(error, replay ? '归还名额' : '记一次转化'),
    )
    return result
  } catch (error) {
    if (holder.reservation) await releaseConversion(target, holder.reservation).catch((reason: unknown) => warnLeak(reason, '归还名额'))
    throw error
  }
}

export interface ApiUsageDay {
  day: string
  requests: number
  conversions: number
  convertedRows: number
  rateLimited: number
  denied: number
  endpoints: Record<string, number>
}

export interface ApiUsageTotals {
  requests: number
  conversions: number
  convertedRows: number
  rateLimited: number
  denied: number
}

interface UsageRow {
  day: string
  requests: string | number
  conversions: string | number
  converted_rows: string | number
  rate_limited: string | number
  denied: string | number
  endpoints: unknown
}

const USAGE_COLUMNS = 'day, requests, conversions, converted_rows, rate_limited, denied, endpoints'

const rowToDay = (row: UsageRow): ApiUsageDay => ({
  day: row.day,
  requests: toWholeNumber(row.requests),
  conversions: toWholeNumber(row.conversions),
  convertedRows: toWholeNumber(row.converted_rows),
  rateLimited: toWholeNumber(row.rate_limited),
  denied: toWholeNumber(row.denied),
  endpoints: endpointsOf(row.endpoints),
})

const emptyDay = (day: string): ApiUsageDay => ({
  day,
  requests: 0,
  conversions: 0,
  convertedRows: 0,
  rateLimited: 0,
  denied: 0,
  endpoints: {},
})

const totalsOf = (days: Iterable<ApiUsageDay>): ApiUsageTotals => {
  const totals: ApiUsageTotals = { requests: 0, conversions: 0, convertedRows: 0, rateLimited: 0, denied: 0 }
  for (const day of days) {
    totals.requests += day.requests
    totals.conversions += day.conversions
    totals.convertedRows += day.convertedRows
    totals.rateLimited += day.rateLimited
    totals.denied += day.denied
  }
  return totals
}

const endpointsOfDays = (days: Iterable<ApiUsageDay>): Record<string, number> => {
  const endpoints: Record<string, number> = {}
  for (const day of days) addEndpoints(endpoints, day.endpoints)
  return endpoints
}

export interface UsageWindowOptions {
  days?: number
  now?: Date
}

interface UsageWindow {
  days: number
  dayKeys: string[]
  today: string
  timeZone: string
  quotaResetsAt: string
}

// 查用量的窗口：没给、空的、或给得不成规矩时用默认值，夹在 1 到 90 天（向下取整）
export const clampUsageDays = (value: unknown): number => {
  const blank = value === undefined || value === null || (typeof value === 'string' && value.trim() === '')
  const requested = blank ? Number.NaN : Number(value)
  return Math.max(1, Math.min(USAGE_HISTORY_MAX_DAYS, Number.isFinite(requested) ? Math.floor(requested) : DEFAULT_USAGE_DAYS))
}

const usageWindow = (options: UsageWindowOptions = {}): UsageWindow => {
  const days = clampUsageDays(options.days)
  const now = options.now ?? new Date()
  const timeZone = usageTimeZone()
  const dayKeys = recentDayKeysInTimeZone(now, timeZone, days)
  return {
    days,
    dayKeys,
    today: dayKeys[dayKeys.length - 1],
    timeZone,
    quotaResetsAt: nextDayStartInTimeZone(now, timeZone).toISOString(),
  }
}

export interface ApiKeyUsageReport {
  timeZone: string
  today: string
  quotaResetsAt: string
  days: number
  limits: { rateLimitPerMinute: number; dailyConversionQuota: number | null }
  todayUsage: ApiUsageDay
  totals: ApiUsageTotals
  // 从旧到新，没有记录的日子补 0
  history: ApiUsageDay[]
  // 统计窗口内各接口的请求数
  endpoints: Record<string, number>
  // 今天已经提醒过主人的额度阈值（百分比，从小到大），没有提醒过是空数组
  quotaAlerts: string[]
}

// 某一把密钥的用量（密钥持有人看自己的）。密钥已经不存在时返回 null
export const getApiKeyUsage = async (apiKeyId: string, options: UsageWindowOptions = {}): Promise<ApiKeyUsageReport | null> => {
  const window = usageWindow(options)
  const pool = getDbPool()
  const [keyRes, rowsRes] = await Promise.all([
    pool.query<{ rate_limit_per_minute: string | number; daily_conversion_quota: string | number | null }>(
      'SELECT rate_limit_per_minute, daily_conversion_quota FROM api_keys WHERE id = $1',
      [apiKeyId],
    ),
    pool.query<UsageRow & { quota_alerts: unknown }>(
      `SELECT quota_alerts, ${USAGE_COLUMNS} FROM api_usage_daily WHERE key_id = $1 AND day = ANY($2::text[])`,
      [apiKeyId, window.dayKeys],
    ),
  ])
  if (keyRes.rowCount === 0) return null

  const byDay = new Map(rowsRes.rows.map((row) => [row.day, rowToDay(row)]))
  const history = window.dayKeys.map((day) => byDay.get(day) ?? emptyDay(day))
  return {
    timeZone: window.timeZone,
    today: window.today,
    quotaResetsAt: window.quotaResetsAt,
    days: window.days,
    limits: {
      rateLimitPerMinute: toWholeNumber(keyRes.rows[0].rate_limit_per_minute),
      dailyConversionQuota: normalizeDailyQuota(keyRes.rows[0].daily_conversion_quota),
    },
    todayUsage: history[history.length - 1],
    totals: totalsOf(history),
    history,
    endpoints: endpointsOfDays(history),
    quotaAlerts: alertThresholdsOf(rowsRes.rows.find((row) => row.day === window.today)?.quota_alerts),
  }
}

export interface OwnedApiKeyUsage {
  keyId: string
  name: string
  keyPrefix: string
  isActive: boolean
  dailyConversionQuota: number | null
  todayUsage: ApiUsageDay
  totals: ApiUsageTotals
  // 统计窗口内有记录的那些天（没有记录的日子不补 0），从旧到新；导出按它出
  recordedDays: ApiUsageDay[]
  // 今天已经提醒过的额度阈值（百分比，从小到大），见 apiUsageAlerts.ts；没有提醒过是空数组
  quotaAlerts: string[]
}

export interface OwnedApiKeysUsageReport {
  timeZone: string
  today: string
  quotaResetsAt: string
  days: number
  totals: ApiUsageTotals
  history: ApiUsageDay[]
  // 这个人名下的全部密钥（没有用量的也列出来）
  keys: OwnedApiKeyUsage[]
}

// 某个账号名下全部密钥的用量（登录后看自己的）
export const getOwnedApiKeysUsage = async (ownerId: string, options: UsageWindowOptions = {}): Promise<OwnedApiKeysUsageReport> => {
  const window = usageWindow(options)
  const pool = getDbPool()
  const [keysRes, rowsRes] = await Promise.all([
    pool.query<{ id: string; name: string; key_prefix: string; is_active: boolean; daily_conversion_quota: string | number | null }>(
      'SELECT id, name, key_prefix, is_active, daily_conversion_quota FROM api_keys WHERE owner_id = $1 ORDER BY created_at DESC',
      [ownerId],
    ),
    pool.query<UsageRow & { key_id: string; quota_alerts: unknown }>(
      `SELECT key_id, quota_alerts, ${USAGE_COLUMNS} FROM api_usage_daily WHERE key_id IN (SELECT id FROM api_keys WHERE owner_id = $1) AND day = ANY($2::text[])`,
      [ownerId, window.dayKeys],
    ),
  ])

  const rowsByKey = new Map<string, ApiUsageDay[]>()
  const alertsByKey = new Map<string, string[]>()
  for (const row of rowsRes.rows) {
    const list = rowsByKey.get(row.key_id) ?? []
    list.push(rowToDay(row))
    rowsByKey.set(row.key_id, list)
    if (row.day === window.today) alertsByKey.set(row.key_id, alertThresholdsOf(row.quota_alerts))
  }

  const keys: OwnedApiKeyUsage[] = keysRes.rows.map((key) => {
    const recorded = (rowsByKey.get(key.id) ?? []).slice().sort((a, b) => a.day.localeCompare(b.day))
    const byDay = new Map(recorded.map((day) => [day.day, day]))
    const history = window.dayKeys.map((day) => byDay.get(day) ?? emptyDay(day))
    return {
      keyId: key.id,
      name: key.name,
      keyPrefix: key.key_prefix,
      isActive: key.is_active,
      dailyConversionQuota: normalizeDailyQuota(key.daily_conversion_quota),
      todayUsage: history[history.length - 1],
      totals: totalsOf(history),
      recordedDays: recorded,
      quotaAlerts: alertsByKey.get(key.id) ?? [],
    }
  })
  keys.sort((a, b) => b.todayUsage.conversions - a.todayUsage.conversions || b.totals.requests - a.totals.requests || a.name.localeCompare(b.name))

  const perDay = new Map<string, ApiUsageDay>()
  for (const key of keys) {
    for (const day of rowsByKey.get(key.keyId) ?? []) {
      const merged = perDay.get(day.day) ?? emptyDay(day.day)
      merged.requests += day.requests
      merged.conversions += day.conversions
      merged.convertedRows += day.convertedRows
      merged.rateLimited += day.rateLimited
      merged.denied += day.denied
      addEndpoints(merged.endpoints, day.endpoints)
      perDay.set(day.day, merged)
    }
  }
  const history = window.dayKeys.map((day) => perDay.get(day) ?? emptyDay(day))
  return {
    timeZone: window.timeZone,
    today: window.today,
    quotaResetsAt: window.quotaResetsAt,
    days: window.days,
    totals: totalsOf(history),
    history,
    keys,
  }
}

export interface ApiUsageDailyRow {
  keyPrefix: string
  // 密钥已经删除时为 null（用量历史保留，靠前缀认）
  name: string | null
  ownerEmail: string | null
  isActive: boolean | null
  dailyConversionQuota: number | null
  usage: ApiUsageDay
}

// 统计窗口内每个密钥每一天的记录（只有有记录的日子），管理人员导出用。按密钥前缀、日期排
export const getApiUsageDailyRows = async (options: UsageWindowOptions = {}): Promise<ApiUsageDailyRow[]> => {
  const window = usageWindow(options)
  const { rows } = await getDbPool().query<
    UsageRow & { key_prefix: string; name: string | null; owner_email: string | null; is_active: boolean | null; daily_conversion_quota: string | number | null }
  >(
    `SELECT d.key_prefix, k.name, u.email AS owner_email, k.is_active, k.daily_conversion_quota, ${USAGE_COLUMNS}
       FROM api_usage_daily d
       LEFT JOIN api_keys k ON k.id = d.key_id
       LEFT JOIN users u ON u.id = k.owner_id
      WHERE d.day = ANY($1::text[])
      ORDER BY d.key_prefix, d.day`,
    [window.dayKeys],
  )
  return rows.map((row) => ({
    keyPrefix: row.key_prefix,
    name: row.name,
    ownerEmail: row.owner_email,
    isActive: row.is_active,
    dailyConversionQuota: normalizeDailyQuota(row.daily_conversion_quota),
    usage: rowToDay(row),
  }))
}

export interface ApiUsageKeyRow {
  // 密钥已经删除时为 null（用量历史保留，靠前缀认）
  keyId: string | null
  keyPrefix: string
  name: string | null
  ownerEmail: string | null
  isActive: boolean | null
  dailyConversionQuota: number | null
  rateLimitPerMinute: number | null
  todayUsage: ApiUsageDay
  totals: ApiUsageTotals
  // 今天已经提醒过的额度阈值（百分比，从小到大），见 apiUsageAlerts.ts；没有提醒过是空数组
  quotaAlerts: string[]
}

export interface ApiUsageOverview {
  timeZone: string
  today: string
  quotaResetsAt: string
  days: number
  totals: ApiUsageTotals
  // 全体密钥每天的合计，从旧到新
  history: ApiUsageDay[]
  endpoints: Record<string, number>
  // 统计窗口内有用量的密钥：先按今日转化次数、再按窗口内请求数从多到少；已删除的密钥排在最后
  keys: ApiUsageKeyRow[]
}

interface OverviewKeyRow extends UsageRow {
  key_id: string | null
  key_prefix: string
  name: string | null
  owner_email: string | null
  is_active: boolean | null
  daily_conversion_quota: string | number | null
  rate_limit_per_minute: string | number | null
  today_requests: string | number
  today_conversions: string | number
  today_converted_rows: string | number
  today_rate_limited: string | number
  today_denied: string | number
  today_quota_alerts: unknown
}

// 今天提醒过的阈值：用量行上的记录形如 { "80": 10, "100": 10 }，只取键、按数值从小到大
const alertThresholdsOf = (value: unknown): string[] => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return []
  return Object.keys(value as Record<string, unknown>)
    .filter((threshold) => /^\d{1,3}$/.test(threshold))
    .sort((a, b) => Number(a) - Number(b))
}

// 全体密钥的用量（管理人员看）。两步：按密钥汇总窗口内的合计与今日的数，再按天取出明细在内存里并成每天的合计
export const getApiUsageOverview = async (options: UsageWindowOptions = {}): Promise<ApiUsageOverview> => {
  const window = usageWindow(options)
  const pool = getDbPool()
  const [keysRes, daysRes] = await Promise.all([
    pool.query<OverviewKeyRow>(
      `SELECT d.key_id, d.key_prefix, k.name, u.email AS owner_email, k.is_active, k.daily_conversion_quota, k.rate_limit_per_minute,
              sum(d.requests) AS requests,
              sum(d.conversions) AS conversions,
              sum(d.converted_rows) AS converted_rows,
              sum(d.rate_limited) AS rate_limited,
              sum(d.denied) AS denied,
              sum(d.requests) FILTER (WHERE d.day = $2) AS today_requests,
              sum(d.conversions) FILTER (WHERE d.day = $2) AS today_conversions,
              sum(d.converted_rows) FILTER (WHERE d.day = $2) AS today_converted_rows,
              sum(d.rate_limited) FILTER (WHERE d.day = $2) AS today_rate_limited,
              sum(d.denied) FILTER (WHERE d.day = $2) AS today_denied,
              (array_agg(d.quota_alerts) FILTER (WHERE d.day = $2))[1] AS today_quota_alerts
         FROM api_usage_daily d
         LEFT JOIN api_keys k ON k.id = d.key_id
         LEFT JOIN users u ON u.id = k.owner_id
        WHERE d.day = ANY($1::text[])
        GROUP BY d.key_id, d.key_prefix, k.name, u.email, k.is_active, k.daily_conversion_quota, k.rate_limit_per_minute`,
      [window.dayKeys, window.today],
    ),
    pool.query<UsageRow & { key_id: string | null }>(`SELECT key_id, ${USAGE_COLUMNS} FROM api_usage_daily WHERE day = ANY($1::text[])`, [
      window.dayKeys,
    ]),
  ])

  const todayUsageOf = (row: OverviewKeyRow): ApiUsageDay => ({
    day: window.today,
    requests: toWholeNumber(row.today_requests),
    conversions: toWholeNumber(row.today_conversions),
    convertedRows: toWholeNumber(row.today_converted_rows),
    rateLimited: toWholeNumber(row.today_rate_limited),
    denied: toWholeNumber(row.today_denied),
    endpoints: {},
  })
  const totalsOfRow = (row: OverviewKeyRow): ApiUsageTotals => ({
    requests: toWholeNumber(row.requests),
    conversions: toWholeNumber(row.conversions),
    convertedRows: toWholeNumber(row.converted_rows),
    rateLimited: toWholeNumber(row.rate_limited),
    denied: toWholeNumber(row.denied),
  })

  const keys: ApiUsageKeyRow[] = keysRes.rows.map((row) => ({
    keyId: row.key_id,
    keyPrefix: row.key_prefix,
    name: row.name,
    ownerEmail: row.owner_email,
    isActive: row.is_active,
    dailyConversionQuota: normalizeDailyQuota(row.daily_conversion_quota),
    rateLimitPerMinute: row.rate_limit_per_minute === null ? null : toWholeNumber(row.rate_limit_per_minute),
    todayUsage: todayUsageOf(row),
    totals: totalsOfRow(row),
    quotaAlerts: alertThresholdsOf(row.today_quota_alerts),
  }))
  keys.sort(
    (a, b) =>
      Number(a.keyId === null) - Number(b.keyId === null) ||
      b.todayUsage.conversions - a.todayUsage.conversions ||
      b.totals.requests - a.totals.requests ||
      a.keyPrefix.localeCompare(b.keyPrefix),
  )

  // 每个密钥每天一行的今日明细（各接口的请求数只存在按天的行里）
  const todayEndpoints = new Map<string | null, Record<string, number>>()
  const perDay = new Map<string, ApiUsageDay>()
  for (const row of daysRes.rows) {
    const day = rowToDay(row)
    if (row.day === window.today) {
      const merged = todayEndpoints.get(row.key_id) ?? {}
      addEndpoints(merged, day.endpoints)
      todayEndpoints.set(row.key_id, merged)
    }
    const merged = perDay.get(row.day) ?? emptyDay(row.day)
    merged.requests += day.requests
    merged.conversions += day.conversions
    merged.convertedRows += day.convertedRows
    merged.rateLimited += day.rateLimited
    merged.denied += day.denied
    addEndpoints(merged.endpoints, day.endpoints)
    perDay.set(row.day, merged)
  }
  for (const key of keys) key.todayUsage.endpoints = todayEndpoints.get(key.keyId) ?? {}

  const history = window.dayKeys.map((day) => perDay.get(day) ?? emptyDay(day))
  return {
    timeZone: window.timeZone,
    today: window.today,
    quotaResetsAt: window.quotaResetsAt,
    days: window.days,
    totals: totalsOf(history),
    history,
    endpoints: endpointsOfDays(history),
    keys,
  }
}
