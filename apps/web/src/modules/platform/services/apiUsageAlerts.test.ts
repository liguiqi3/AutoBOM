import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  claimDueQuotaAlerts,
  claimQuotaAlerts,
  decideQuotaAlert,
  DEFAULT_QUOTA_ALERT_THRESHOLDS,
  DEFAULT_USAGE_RETENTION_DAYS,
  parseQuotaAlertThresholds,
  parseUsageRetentionDays,
  pruneApiUsage,
  quotaAlertThresholds,
  type QuotaAlerts,
  usageForThreshold,
  usageRetentionCutoff,
  usageRetentionDays,
} from './apiUsageAlerts'

// 额度提醒与保留期（v0.42.0）：不连库，用替身连接池记下每条 SQL 与参数。
// 纯函数（阈值解析、某一档对应的次数、要不要提醒）直接验证；扫描与认领、清理看它们发出的语句与参数

const db = vi.hoisted(() => ({
  queries: [] as Array<{ text: string; params: unknown[] }>,
  // 按语句片段给出返回行；没有匹配的片段时返回空
  rowsFor: null as null | Record<string, Array<Record<string, unknown>>>,
  // 查 ID 的语句连续调用时一批一批地给出的返回行（最后一批之后一直是空）；没有设置时用 rowsFor
  selectBatches: null as Array<Array<Record<string, unknown>>> | null,
  // UPDATE（认领）与 DELETE 影响的行数；默认按语句的参数如实回报
  rowCount: null as number | null,
}))

vi.mock('@/lib/db/pool', () => ({
  getDbPool: () => ({
    query: async (text: string, params: unknown[] = []) => {
      db.queries.push({ text, params })
      if (/^UPDATE api_usage_daily/.test(text)) return { rows: [], rowCount: db.rowCount ?? 1 }
      if (/^DELETE FROM api_usage_daily/.test(text)) return { rows: [], rowCount: db.rowCount ?? (params[0] as string[]).length }
      let rows: Array<Record<string, unknown>> = []
      if (db.selectBatches && /^SELECT id FROM api_usage_daily/.test(text)) {
        rows = db.selectBatches.length > 1 ? (db.selectBatches.shift() as Array<Record<string, unknown>>) : (db.selectBatches[0] ?? [])
      } else if (db.rowsFor) {
        rows = Object.entries(db.rowsFor).find(([fragment]) => text.includes(fragment))?.[1] ?? []
      }
      return { rows, rowCount: rows.length }
    },
  }),
}))

type Query = { text: string; params: unknown[] }

const queriesMatching = (fragment: string) => db.queries.filter((query) => query.text.includes(fragment))

const NOW = new Date('2026-12-05T02:00:00.000Z')

beforeEach(() => {
  db.queries = []
  db.rowsFor = null
  db.selectBatches = null
  db.rowCount = null
  vi.unstubAllEnvs()
  vi.stubEnv('API_USAGE_TIMEZONE', 'Asia/Shanghai')
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('提醒阈值', () => {
  it('没配、或者配得不成规矩，都用默认的 80 与 100', () => {
    expect(DEFAULT_QUOTA_ALERT_THRESHOLDS).toEqual([80, 100])
    expect(parseQuotaAlertThresholds(undefined)).toEqual([80, 100])
    expect(parseQuotaAlertThresholds('')).toEqual([80, 100])
    expect(parseQuotaAlertThresholds('   ')).toEqual([80, 100])
    for (const bad of ['abc', '0', '101', '2.5', '-10', '80;100']) expect(parseQuotaAlertThresholds(bad)).toEqual([80, 100])
    // 结尾多一个逗号不算配错：空的那一段丢掉
    expect(parseQuotaAlertThresholds('80,')).toEqual([80])
  })

  it('重复的去掉、从小到大排、两头的空格不算', () => {
    expect(parseQuotaAlertThresholds('50,90')).toEqual([50, 90])
    expect(parseQuotaAlertThresholds(' 90 , 50 ,50 ')).toEqual([50, 90])
    expect(parseQuotaAlertThresholds('100')).toEqual([100])
    expect(parseQuotaAlertThresholds('1,100')).toEqual([1, 100])
  })

  it('读环境变量：配错了回退默认值，并且只告警一次', () => {
    vi.stubEnv('API_USAGE_QUOTA_ALERT_THRESHOLDS', '60,95')
    expect(quotaAlertThresholds()).toEqual([60, 95])

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.stubEnv('API_USAGE_QUOTA_ALERT_THRESHOLDS', 'eighty')
    expect(quotaAlertThresholds()).toEqual([80, 100])
    expect(quotaAlertThresholds()).toEqual([80, 100])
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]?.[0])).toContain('API_USAGE_QUOTA_ALERT_THRESHOLDS')
  })
})

describe('某一档对应的次数', () => {
  it('额度乘百分比向上取整，至少 1', () => {
    expect(usageForThreshold(10, 80)).toBe(8)
    expect(usageForThreshold(10, 100)).toBe(10)
    expect(usageForThreshold(3, 80)).toBe(3)
    expect(usageForThreshold(1, 80)).toBe(1)
    expect(usageForThreshold(1, 100)).toBe(1)
    expect(usageForThreshold(999, 80)).toBe(800)
  })
})

describe('要不要提醒、提醒哪一档', () => {
  it('还没到任何一档时不提醒', () => {
    expect(decideQuotaAlert({ quota: 10, used: 7, alerts: null })).toBeNull()
    expect(decideQuotaAlert({ quota: 10, used: 0, alerts: null })).toBeNull()
  })

  it('到了 80% 提醒 80 这一档，并记下提醒当时的额度', () => {
    expect(decideQuotaAlert({ quota: 10, used: 8, alerts: null })).toEqual({ threshold: 80, alerts: { 80: 10 } })
    // 同一档、同一个额度：已经提醒过就不再提醒
    expect(decideQuotaAlert({ quota: 10, used: 9, alerts: { 80: 10 } })).toBeNull()
  })

  it('到了 100% 提醒「已用完」', () => {
    expect(decideQuotaAlert({ quota: 10, used: 10, alerts: { 80: 10 } })).toEqual({ threshold: 100, alerts: { 80: 10, 100: 10 } })
    expect(decideQuotaAlert({ quota: 10, used: 10, alerts: { 80: 10, 100: 10 } })).toBeNull()
  })

  it('一次跨过两档时只发最高的那一档，两档都记下', () => {
    // 额度 1：80% 与 100% 都是 1 次，同时到
    expect(decideQuotaAlert({ quota: 1, used: 1, alerts: null })).toEqual({ threshold: 100, alerts: { 80: 1, 100: 1 } })
    expect(decideQuotaAlert({ quota: 10, used: 10, alerts: null })).toEqual({ threshold: 100, alerts: { 80: 10, 100: 10 } })
  })

  it('额度调整之后同一档会再提醒：记录里记的是提醒当时的额度', () => {
    // 额度 10 时提醒过 80%；调到 20 之后 80% 是 16 次，到了再提醒一次
    expect(decideQuotaAlert({ quota: 20, used: 12, alerts: { 80: 10, 100: 10 } })).toBeNull()
    expect(decideQuotaAlert({ quota: 20, used: 16, alerts: { 80: 10, 100: 10 } })).toEqual({ threshold: 80, alerts: { 80: 20, 100: 10 } })
    expect(decideQuotaAlert({ quota: 20, used: 20, alerts: { 80: 20, 100: 10 } })).toEqual({ threshold: 100, alerts: { 80: 20, 100: 20 } })
    // 调低：已经用的达到了新的额度，两档都按新额度各记一次，只发「已用完」
    expect(decideQuotaAlert({ quota: 5, used: 12, alerts: { 80: 20, 100: 20 } })).toEqual({ threshold: 100, alerts: { 80: 5, 100: 5 } })
  })

  it('按配置的阈值来，不限于 80 与 100', () => {
    expect(decideQuotaAlert({ quota: 10, used: 5, alerts: null }, [50, 90])).toEqual({ threshold: 50, alerts: { 50: 10 } })
    expect(decideQuotaAlert({ quota: 10, used: 8, alerts: { 50: 10 } }, [50, 90])).toBeNull()
    expect(decideQuotaAlert({ quota: 10, used: 9, alerts: { 50: 10 } }, [50, 90])).toEqual({ threshold: 90, alerts: { 50: 10, 90: 10 } })
    // 阈值里不再有已经提醒过的那一档：记录原样留着，不会被清掉
    expect(decideQuotaAlert({ quota: 10, used: 10, alerts: { 80: 10 } }, [100])).toEqual({ threshold: 100, alerts: { 80: 10, 100: 10 } })
  })
})

describe('扫描与认领', () => {
  const row = (overrides: Record<string, unknown> = {}) => ({
    key_id: '11111111-1111-4111-8111-111111111111',
    key_prefix: 'abk_live_alert',
    name: '生产同步',
    conversions: '8',
    daily_conversion_quota: '10',
    quota_alerts: null,
    owner_id: '22222222-2222-4222-8222-222222222222',
    owner_status: 'active',
    owner_email: 'owner@autobom.test',
    ...overrides,
  })

  it('只看今天、启用的、设了额度的密钥；到了阈值就认领', async () => {
    db.rowsFor = { 'FROM api_usage_daily d': [row()] }
    const scan = await claimDueQuotaAlerts({ now: NOW })
    expect(scan.scanned).toBe(1)
    expect(scan.skipped).toBe(0)
    expect(scan.claimed).toEqual([
      {
        apiKeyId: '11111111-1111-4111-8111-111111111111',
        keyPrefix: 'abk_live_alert',
        name: '生产同步',
        threshold: 80,
        quota: 10,
        used: 8,
        day: '2026-12-05',
        resetsAt: '2026-12-05T16:00:00.000Z',
        ownerId: '22222222-2222-4222-8222-222222222222',
        ownerEmail: 'owner@autobom.test',
      },
    ])

    const list = queriesMatching('FROM api_usage_daily d')[0] as Query
    expect(list.text).toContain('k.is_active = true AND k.daily_conversion_quota IS NOT NULL')
    expect(list.params).toEqual(['2026-12-05'])

    // 认领是一条「比较并设置」：只有用量行上的记录还是读出来的那一份（null）时才写回去
    const claim = queriesMatching('IS NOT DISTINCT FROM')[0] as Query
    expect(claim.params?.[0]).toBe('11111111-1111-4111-8111-111111111111')
    expect(claim.params?.[1]).toBe('2026-12-05')
    expect(claim.params?.[2]).toBeNull()
    expect(JSON.parse(String(claim.params?.[3]))).toEqual({ 80: 10 })
  })

  it('还没到阈值、或者已经提醒过的密钥不认领', async () => {
    db.rowsFor = {
      'FROM api_usage_daily d': [
        row({ key_id: 'a', conversions: '7' }),
        row({ key_id: 'b', conversions: '9', quota_alerts: { 80: 10 } }),
        // 没设额度（或额度不成规矩）的不在认领之列
        row({ key_id: 'c', daily_conversion_quota: null }),
      ],
    }
    const scan = await claimDueQuotaAlerts({ now: NOW })
    expect(scan.scanned).toBe(3)
    expect(scan.claimed).toEqual([])
    expect(queriesMatching('IS NOT DISTINCT FROM')).toEqual([])
  })

  it('主人不存在或账号不是启用状态的都不提醒、也不占掉这一档', async () => {
    db.rowsFor = {
      'FROM api_usage_daily d': [
        row({ key_id: 'gone', owner_id: null, owner_status: null, owner_email: null }),
        row({ key_id: 'disabled', owner_status: 'disabled' }),
        row({ key_id: 'pending', owner_status: 'pending' }),
        row({ key_id: 'locked', owner_status: 'locked' }),
      ],
    }
    const scan = await claimDueQuotaAlerts({ now: NOW })
    expect(scan.skipped).toBe(4)
    expect(scan.claimed).toEqual([])
    // 没有发出认领：换了主人（或账号重新启用）之后这一档还会提醒
    expect(queriesMatching('IS NOT DISTINCT FROM')).toEqual([])
  })

  it('认领没成功（别的 Worker 先认领走了）就不算这一次的', async () => {
    db.rowsFor = { 'FROM api_usage_daily d': [row()] }
    db.rowCount = 0
    const scan = await claimDueQuotaAlerts({ now: NOW })
    expect(scan.claimed).toEqual([])
    expect(scan.skipped).toBe(0)
  })

  it('认领时的旧值原样带回去：记录里有什么就比较什么', async () => {
    db.rowsFor = { 'FROM api_usage_daily d': [row({ conversions: '10', quota_alerts: { 80: 10 } })] }
    const scan = await claimDueQuotaAlerts({ now: NOW })
    expect(scan.claimed.map((alert) => alert.threshold)).toEqual([100])
    const claim = queriesMatching('IS NOT DISTINCT FROM')[0] as Query
    expect(claim.params?.[2]).toBe(JSON.stringify({ 80: 10 }))
    expect(JSON.parse(String(claim.params?.[3]))).toEqual({ 80: 10, 100: 10 })
  })

  it('按传进来的阈值判断，不读环境变量', async () => {
    db.rowsFor = { 'FROM api_usage_daily d': [row({ conversions: '5' })] }
    expect((await claimDueQuotaAlerts({ now: NOW, thresholds: [50, 90] })).claimed.map((alert) => alert.threshold)).toEqual([50])
    vi.stubEnv('API_USAGE_QUOTA_ALERT_THRESHOLDS', '50,90')
    db.rowsFor = { 'FROM api_usage_daily d': [row({ conversions: '5' })] }
    expect((await claimDueQuotaAlerts({ now: NOW })).claimed.map((alert) => alert.threshold)).toEqual([50])
  })

  it('认领单条：只有记录还是旧的那一份时才写回去', async () => {
    expect(await claimQuotaAlerts({ apiKeyId: 'k1', day: '2026-12-05', previous: null, next: { 80: 10 } })).toBe(true)
    db.rowCount = 0
    expect(await claimQuotaAlerts({ apiKeyId: 'k1', day: '2026-12-05', previous: null, next: { 80: 10 } })).toBe(false)
    db.rowCount = null
    const previous: QuotaAlerts = { 80: 10 }
    await claimQuotaAlerts({ apiKeyId: 'k1', day: '2026-12-05', previous, next: { 80: 10, 100: 10 } })
    expect(queriesMatching('IS NOT DISTINCT FROM')[2]?.params).toEqual([
      'k1',
      '2026-12-05',
      JSON.stringify(previous),
      JSON.stringify({ 80: 10, 100: 10 }),
    ])
  })

  it('用量行上的记录不成规矩时当作还没有提醒过', async () => {
    db.rowsFor = { 'FROM api_usage_daily d': [row({ key_id: 'text', quota_alerts: 'not-an-object' }), row({ key_id: 'array', quota_alerts: [1, 2] })] }
    const scan = await claimDueQuotaAlerts({ now: NOW })
    expect(scan.claimed.map((alert) => alert.apiKeyId)).toEqual(['text', 'array'])
    for (const claim of queriesMatching('IS NOT DISTINCT FROM')) expect(claim.params?.[2]).toBeNull()
  })
})

describe('保留期', () => {
  it('默认 400 天；0 表示不清理；配错了回退默认值并只告警一次', () => {
    expect(DEFAULT_USAGE_RETENTION_DAYS).toBe(400)
    expect(parseUsageRetentionDays(undefined)).toBe(400)
    expect(parseUsageRetentionDays('')).toBe(400)
    expect(parseUsageRetentionDays('0')).toBe(0)
    expect(parseUsageRetentionDays(' 30 ')).toBe(30)
    for (const bad of ['-1', '1.5', 'abc', '1234567']) expect(parseUsageRetentionDays(bad)).toBe(400)

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.stubEnv('API_USAGE_RETENTION_DAYS', '30')
    expect(usageRetentionDays()).toBe(30)
    vi.stubEnv('API_USAGE_RETENTION_DAYS', '-5')
    expect(usageRetentionDays()).toBe(400)
    expect(usageRetentionDays()).toBe(400)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]?.[0])).toContain('API_USAGE_RETENTION_DAYS')
  })

  it('早于这一天的用量行过了保留期（按统计时区的日键）', () => {
    expect(usageRetentionCutoff(NOW, 400)).toBe('2025-10-31')
    expect(usageRetentionCutoff(NOW, 0)).toBe('2026-12-05')
    expect(usageRetentionCutoff(NOW, 1)).toBe('2026-12-04')
    vi.stubEnv('API_USAGE_TIMEZONE', 'UTC')
    expect(usageRetentionCutoff(new Date('2026-12-05T02:00:00.000Z'), 1)).toBe('2026-12-04')
  })

  it('不清理时不发任何语句', async () => {
    expect(await pruneApiUsage({ now: NOW, retentionDays: 0 })).toEqual({ retentionDays: 0, beforeDay: null, deleted: 0 })
    expect(db.queries).toEqual([])
  })

  it('先查出 ID、再按 ID 删：删除语句也带着日期条件，删不掉别人的行', async () => {
    db.selectBatches = [[{ id: '11111111-1111-4111-8111-111111111111' }, { id: '22222222-2222-4222-8222-222222222222' }]]
    const result = await pruneApiUsage({ now: NOW, retentionDays: 400 })
    expect(result).toEqual({ retentionDays: 400, beforeDay: '2025-10-31', deleted: 2 })
    expect(db.queries.map((query) => query.text.replace(/\s+/g, ' ').trim())).toEqual([
      'SELECT id FROM api_usage_daily WHERE day < $1::text ORDER BY day, id LIMIT $2',
      'DELETE FROM api_usage_daily WHERE id = ANY($1::uuid[]) AND day < $2::text',
    ])
    expect(db.queries[0]?.params).toEqual(['2025-10-31', 1000])
    expect(db.queries[1]?.params).toEqual([['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'], '2025-10-31'])
  })

  it('一批删满时接着删下一批，直到一批不满为止', async () => {
    db.selectBatches = [
      [{ id: 'a' }, { id: 'b' }],
      [{ id: 'c' }, { id: 'd' }],
      [{ id: 'e' }],
    ]
    const result = await pruneApiUsage({ now: NOW, retentionDays: 400, batchSize: 2 })
    expect(result.deleted).toBe(5)
    // 满一批 → 又满一批 → 不满的一批 → 停：三次查询、三次删除
    expect(db.queries.filter((query) => query.text.startsWith('SELECT'))).toHaveLength(3)
    expect(db.queries.filter((query) => query.text.startsWith('DELETE'))).toHaveLength(3)
    expect(db.queries[5]?.params).toEqual([['e'], '2025-10-31'])
  })

  it('窗口里没有过了保留期的行时只查不删', async () => {
    const result = await pruneApiUsage({ now: NOW, retentionDays: 400, batchSize: 500 })
    expect(result).toEqual({ retentionDays: 400, beforeDay: '2025-10-31', deleted: 0 })
    expect(db.queries).toHaveLength(1)
    expect(db.queries[0]?.params).toEqual(['2025-10-31', 500])
  })
})
