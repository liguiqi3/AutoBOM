// 意外错误落库的额度（清单第 141 节，只有纯函数）：出错的高峰不让库里一下多出成千上万行。
// 每个进程一份：令牌桶管「这一刻记多密」，当天的总数管「一天至多记多少」。超出额度的只进服务端日志。

// 桶里至多攒这么多令牌：出错的头几条每条都落库
export const RECORD_BURST = 20
// 之后每隔这么久补一个令牌（每分钟 12 条）
export const RECORD_REFILL_INTERVAL_MS = 5_000
// 每个进程每天（按 UTC 的日期）至多落库这么多条
export const RECORD_DAILY_CAP = 1_000

export type RecordBudget = {
  // 桶里的令牌，带小数
  tokens: number
  updatedAt: number
  day: string
  today: number
}

// ok：占一个额度；too_dense：桶是空的；daily_cap：今天的条数到了上限
export type BudgetVerdict = 'ok' | 'too_dense' | 'daily_cap'

export const newRecordBudget = (): RecordBudget => ({ tokens: RECORD_BURST, updatedAt: 0, day: '', today: 0 })

const dayKey = (now: number): string => new Date(now).toISOString().slice(0, 10)

export const takeRecordBudget = (budget: RecordBudget, now: number): BudgetVerdict => {
  const day = dayKey(now)
  if (budget.day !== day) {
    budget.day = day
    budget.today = 0
  }
  // 令牌带小数：没占到额度的那几次也照常计时，不足一个令牌的零头留到下一次
  const elapsed = Math.max(0, now - budget.updatedAt)
  budget.tokens = Math.min(RECORD_BURST, budget.tokens + elapsed / RECORD_REFILL_INTERVAL_MS)
  budget.updatedAt = now
  if (budget.today >= RECORD_DAILY_CAP) return 'daily_cap'
  if (budget.tokens + 1e-9 < 1) return 'too_dense'
  budget.tokens -= 1
  budget.today += 1
  return 'ok'
}
