// 纯日期（只有年月日、没有时刻）的存法与读法：生效日期、报价日、有效期、汇率日期都是这一类。
//
// 一律存成「这一天的 00:00 UTC」，读的时候取 ISO 串的前十位就是这一天，比较的时候把日期写成同样的 ISO 串。
// 不这样做会差一天：Payload 的日期字段收到 'YYYY-MM-DD' 会按服务器本地时间解析（东八区存成前一天 16:00），
// 后台表单提交的又是浏览器本地零点对应的时间戳——同一天的两种写法存进库后不同，再按前十位读出来一个对一个差一天。
// 2026-11-30 集成用例抓到：报价日写 2020-01-01、读出来是 2019-12-31（tests/int/quotations.int.spec.ts）
export const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/

const DAY_MS = 24 * 60 * 60 * 1000

// 读：库里存的是 UTC 零点，取前十位；已经是 'YYYY-MM-DD' 的原样返回；空值返回 null
export const dayOf = (value: unknown): string | null => {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'string' && DAY_PATTERN.test(value)) return value
  const instant = value instanceof Date ? value.getTime() : typeof value === 'string' || typeof value === 'number' ? new Date(value).getTime() : Number.NaN
  return Number.isFinite(instant) ? new Date(instant).toISOString().slice(0, 10) : null
}

// 写：'YYYY-MM-DD' → 这一天的 00:00 UTC 的 ISO 串（交给 Payload 的日期字段或用在查询条件里）
export const dayStartIso = (day: string): string => `${day}T00:00:00.000Z`

// 写入之前统一（挂在字段的 beforeValidate 上）：'YYYY-MM-DD' 原样认；时间戳按「离哪一天的 UTC 零点最近」归到那一天——
// 后台表单提交的是浏览器本地零点（东八区就是前一天 16:00 UTC），往后挪 12 小时再取日期正好落回原本那一天，
// 服务器与浏览器的时区不一样时也成立（时区偏移在 ±12 小时以内）
export const normalizeDay = (value: unknown): unknown => {
  if (value === null || value === undefined || value === '') return value
  if (typeof value === 'string' && DAY_PATTERN.test(value)) return dayStartIso(value)
  const instant = value instanceof Date ? value.getTime() : typeof value === 'string' || typeof value === 'number' ? new Date(value).getTime() : Number.NaN
  if (!Number.isFinite(instant)) return value
  return dayStartIso(new Date(instant + DAY_MS / 2).toISOString().slice(0, 10))
}

// 今天（UTC 日期）：报价日缺省用
export const todayDay = (): string => new Date().toISOString().slice(0, 10)

// 往后数 n 天
export const addDays = (day: string, days: number): string => {
  const base = new Date(dayStartIso(day)).getTime()
  return new Date(base + days * DAY_MS).toISOString().slice(0, 10)
}
