// 日期时间展示：按界面语言本地化；空值与非法值统一显示破折号，不向页面抛 RangeError
export const formatDateTime = (value: string | number | Date | null | undefined, locale: string) => {
  if (value === null || value === undefined || value === '') return '—'
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString(locale, { hour12: false })
}

// 自然日（按时区）：开放 API 的用量统计与每日转化额度按它算「一天」（v0.41.0）。
// 默认 Asia/Shanghai，环境变量 API_USAGE_TIMEZONE 可以改；写错了回退 UTC，启动时由 assertRequiredEnv 告警
export const DEFAULT_USAGE_TIME_ZONE = 'Asia/Shanghai'
export const USAGE_TIME_ZONE_FALLBACK = 'UTC'

// 统计时区的环境变量名只在这里定义：启动校验（lib/env.ts）与服务（apiUsage.ts）都经这里读，不会各读各的名字。
// v0.41.0 里启动校验写成了 API_USAGE_TIME_ZONE（多一个下划线），文档说的「写错了启动时告警」一直没有触发过（服务照常回退）
export const USAGE_TIME_ZONE_ENV_KEY = 'API_USAGE_TIMEZONE'
export const usageTimeZoneFromEnv = (env: Record<string, string | undefined> = process.env): ResolvedTimeZone =>
  resolveTimeZone(env[USAGE_TIME_ZONE_ENV_KEY])

const DAY_MS = 24 * 60 * 60 * 1000

// 一个时区一个格式器：格式器的构造比取词贵得多，日界要用它做二分
const dayFormatters = new Map<string, Intl.DateTimeFormat>()
const dayFormatter = (timeZone: string): Intl.DateTimeFormat => {
  let formatter = dayFormatters.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    dayFormatters.set(timeZone, formatter)
  }
  return formatter
}

// 是不是 Intl 认识的时区名（IANA 名，例如 Asia/Shanghai）。空串在 Intl 里表示「本机默认时区」，不算
export const isValidTimeZone = (timeZone: string): boolean => {
  if (!timeZone) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone })
    return true
  } catch {
    return false
  }
}

export type ResolvedTimeZone =
  | { timeZone: string; source: 'env' | 'default' }
  // 配了但 Intl 不认识：回退 UTC，带上原来的写法给告警用
  | { timeZone: string; source: 'fallback'; configured: string }

export const resolveTimeZone = (configured: string | null | undefined): ResolvedTimeZone => {
  const wanted = String(configured ?? '').trim()
  if (!wanted) return { timeZone: DEFAULT_USAGE_TIME_ZONE, source: 'default' }
  if (isValidTimeZone(wanted)) return { timeZone: wanted, source: 'env' }
  return { timeZone: USAGE_TIME_ZONE_FALLBACK, source: 'fallback', configured: wanted }
}

// 某一刻在给定时区下的日期，形如 2026-12-05
export const dayKeyInTimeZone = (date: Date, timeZone: string): string => {
  const parts = dayFormatter(timeZone).formatToParts(date)
  const pick = (type: Intl.DateTimeFormatPartTypes): string => parts.find((part) => part.type === type)?.value ?? ''
  return `${pick('year')}-${pick('month')}-${pick('day')}`
}

// 「是否仍在某一天」对时刻是单调的，二分找日界。48 小时足够：任何时刻离上一个、下一个本地零点都不超过 25 小时
// （夏令时切换那两天，一天可能是 23 或 25 小时，按日键判断而不是按 24 小时推，才不会漏掉或重复一天）
const DAY_SEARCH_SPAN_MS = 2 * DAY_MS

const firstMomentOfDay = (time: number, timeZone: string): number => {
  const key = dayKeyInTimeZone(new Date(time), timeZone)
  let lo = time - DAY_SEARCH_SPAN_MS
  let hi = time
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2)
    if (dayKeyInTimeZone(new Date(mid), timeZone) === key) hi = mid
    else lo = mid
  }
  return hi
}

const firstMomentAfterDay = (time: number, timeZone: string): number => {
  const key = dayKeyInTimeZone(new Date(time), timeZone)
  let lo = time
  let hi = time + DAY_SEARCH_SPAN_MS
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2)
    if (dayKeyInTimeZone(new Date(mid), timeZone) === key) lo = mid
    else hi = mid
  }
  return hi
}

// 这一刻所在自然日的起点
export const dayStartInTimeZone = (date: Date, timeZone: string): Date =>
  new Date(firstMomentOfDay(date.getTime(), timeZone))

// 下一个自然日的起点：每日额度在这个时刻清零
export const nextDayStartInTimeZone = (date: Date, timeZone: string): Date =>
  new Date(firstMomentAfterDay(date.getTime(), timeZone))

// 截至这一刻最近 n 天的日键，从旧到新，最后一个是当天
export const recentDayKeysInTimeZone = (date: Date, timeZone: string, days: number): string[] => {
  const keys: string[] = []
  let cursor = dayStartInTimeZone(date, timeZone)
  for (let index = 0; index < days; index += 1) {
    keys.unshift(dayKeyInTimeZone(cursor, timeZone))
    cursor = dayStartInTimeZone(new Date(cursor.getTime() - 1), timeZone)
  }
  return keys
}
