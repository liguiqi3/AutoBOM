// 轻量级 5 字段标准 Cron 匹配器（分 时 日 月 周），零外部依赖，用于后台定时报表自动调度。
// 支持 *、*/n、a-b、a-b/n、a,b,c；周几支持 0 或 7 代表周日。

const matchField = (expr: string, value: number, min: number, max: number, normalizeSevenToZero = false): boolean => {
  const parts = expr.trim().split(',')
  for (const rawPart of parts) {
    const part = rawPart.trim()
    if (!part) continue
    const [rangeStr, stepStr] = part.split('/')
    const step = stepStr ? Number(stepStr) : 1
    if (!Number.isInteger(step) || step <= 0) return false

    if (rangeStr === '*') {
      if ((value - min) % step === 0) return true
      continue
    }

    if (rangeStr!.includes('-')) {
      const [sStr, eStr] = rangeStr!.split('-')
      const start = Number(sStr)
      const end = Number(eStr)
      if (!Number.isInteger(start) || !Number.isInteger(end)) return false
      const target = normalizeSevenToZero && value === 0 && end === 7 ? 7 : value
      if (target >= start && target <= end && (target - start) % step === 0) return true
      continue
    }

    const exact = Number(rangeStr)
    if (!Number.isInteger(exact)) return false
    const normalizedExact = normalizeSevenToZero && exact === 7 ? 0 : exact
    if (normalizedExact >= min && normalizedExact <= max && value === normalizedExact) return true
  }
  return false
}

export const matchesCron = (cronExpression: string, date: Date): boolean => {
  const fields = cronExpression.trim().split(/\s+/)
  if (fields.length !== 5) return false
  const [minExpr, hourExpr, domExpr, monthExpr, dowExpr] = fields as [string, string, string, string, string]
  const minute = date.getMinutes()
  const hour = date.getHours()
  const dom = date.getDate()
  const month = date.getMonth() + 1
  const dow = date.getDay()

  return (
    matchField(minExpr, minute, 0, 59) &&
    matchField(hourExpr, hour, 0, 23) &&
    matchField(domExpr, dom, 1, 31) &&
    matchField(monthExpr, month, 1, 12) &&
    matchField(dowExpr, dow, 0, 6, true)
  )
}

// 判断某条定时报表在当前分钟是否到期且尚未在本分钟运行过
export const isCronDue = (cronExpression: string, now: Date, lastRunAt?: string | Date | null): boolean => {
  if (!matchesCron(cronExpression, now)) return false
  if (!lastRunAt) return true
  const last = lastRunAt instanceof Date ? lastRunAt : new Date(lastRunAt)
  if (Number.isNaN(last.getTime())) return true
  const nowMinute = Math.floor(now.getTime() / 60_000)
  const lastMinute = Math.floor(last.getTime() / 60_000)
  return nowMinute > lastMinute
}
