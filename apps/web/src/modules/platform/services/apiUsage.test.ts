import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  addConvertedRows,
  ApiQuotaExceededError,
  clampUsageDays,
  DEFAULT_USAGE_DAYS,
  getApiKeyUsage,
  getApiUsageDailyRows,
  getApiUsageOverview,
  getOwnedApiKeysUsage,
  isApiKeyUsageTarget,
  normalizeDailyQuota,
  OTHER_ENDPOINT,
  recordApiRejection,
  recordApiRequest,
  USAGE_HISTORY_MAX_DAYS,
  usageTimeZone,
  v1EndpointName,
  V1_USAGE_ROUTES,
  withConversionQuota,
} from './apiUsage'

// 开放 API 用量与每日转化额度（v0.41.0）：不连库，用替身连接池记下每条 SQL 与参数，
// 验证计数的口径（会话不计、重放与失败不占额度、超限回滚）与读出来的报表形状

const db = vi.hoisted(() => ({
  queries: [] as Array<{ text: string; params: unknown[] }>,
  // 占名额的那条语句读回来的当日累计（服务端是 INSERT … RETURNING conversions）
  reserved: 1,
  released: 0,
  connect: vi.fn(),
  resultFor: null as null | ((text: string) => Array<Record<string, unknown>>),
}))

vi.mock('@/lib/db/pool', () => ({
  getDbPool: () => ({
    query: async (text: string, params: unknown[] = []) => {
      db.queries.push({ text, params })
      const rows = db.resultFor ? db.resultFor(text) : []
      return { rows, rowCount: rows.length }
    },
    connect: async () => ({
      query: async (text: string, params: unknown[] = []) => {
        db.queries.push({ text, params })
        return /RETURNING conversions/.test(text) ? { rows: [{ conversions: db.reserved }] } : { rows: [], rowCount: 0 }
      },
      release: () => {
        db.released += 1
      },
    }),
  }),
}))

const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const

const queriesMatching = (fragment: string) => db.queries.filter((query) => query.text.includes(fragment))

const keyAuth = (dailyConversionQuota: number | null = null) => ({
  authType: 'api_key' as const,
  apiKeyId: '11111111-1111-4111-8111-111111111111',
  keyPrefix: 'abk_live_111111',
  dailyConversionQuota,
})

beforeEach(() => {
  db.queries = []
  db.reserved = 1
  db.released = 0
  db.resultFor = null
  vi.unstubAllEnvs()
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('接口名', () => {
  it('按方法与路径认路由，动态段换成占位符，去掉查询串与末尾斜杠', () => {
    expect(v1EndpointName('POST', 'https://autobom.test/api/v1/convert?dryRun=1')).toBe('POST /api/v1/convert')
    expect(v1EndpointName('GET', 'https://autobom.test/api/v1/boms/123e4567-e89b-12d3-a456-426614174000')).toBe(
      'GET /api/v1/boms/:id',
    )
    expect(v1EndpointName('POST', 'https://autobom.test/api/v1/jobs/abc/retry-auto-sync/')).toBe('POST /api/v1/jobs/:id/retry-auto-sync')
    expect(v1EndpointName('get', '/api/v1/usage')).toBe('GET /api/v1/usage')
  })

  it('不在路由表里的一律记到 other：乱拼的路径、多出来的段、方法不对', () => {
    expect(v1EndpointName('GET', 'https://autobom.test/api/v1/boms/not-a-real-id/whatever')).toBe(OTHER_ENDPOINT)
    expect(v1EndpointName('POST', 'https://autobom.test/api/v1/convert/extra')).toBe(OTHER_ENDPOINT)
    expect(v1EndpointName('DELETE', 'https://autobom.test/api/v1/convert')).toBe(OTHER_ENDPOINT)
    expect(v1EndpointName('GET', 'https://autobom.test/api/v1/boms/x1/export?format=csv')).not.toBe(OTHER_ENDPOINT)
    // 密钥持有人控制不了汇总里的键：随机路径只会落到 other
    const random = Array.from({ length: 50 }, (_, index) => v1EndpointName('GET', `/api/v1/anything/${index}-${Math.random()}`))
    expect(new Set(random)).toEqual(new Set([OTHER_ENDPOINT]))
  })
})

// 路由表是手写的：每新增一条经过网关的 /api/v1 路由都要登记，否则它的请求会被记到 other；
// 路由删掉了表里也要跟着删，不留过期条目
describe('接口名的路由表与磁盘上的路由一致', () => {
  const toUsagePath = (segment: string) => segment.replace(/\[+/g, ':').replace(/\]+/g, '').replace(/\.\.\./g, '')
  const collectRoutes = (dir: string, prefix = ''): Array<{ path: string; source: string }> =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) return collectRoutes(full, `${prefix}/${toUsagePath(entry.name)}`)
      if (entry.name !== 'route.ts') return []
      return [{ path: prefix, source: readFileSync(full, 'utf8') }]
    })
  const routes = collectRoutes(path.resolve(process.cwd(), 'src/app/api/v1'), '/api/v1')
  const exportedMethods = (source: string) =>
    HTTP_METHODS.filter((method) =>
      new RegExp(String.raw`^export\s+(?:async\s+)?function\s+${method}\b|^export\s+const\s+${method}\s*=`, 'm').test(source),
    )

  it('磁盘上确实找到了经过网关的路由', () => {
    expect(routes.length).toBeGreaterThan(10)
    const gated = routes.filter((route) => /authenticateV1Request\(/.test(route.source))
    expect(gated.length).toBeGreaterThanOrEqual(19)
  })

  it('每条经过网关的路由的每个方法都登记在路由表里', () => {
    const missing = routes
      .filter((route) => /authenticateV1Request\(/.test(route.source))
      .flatMap((route) => exportedMethods(route.source).map((method) => `${method} ${route.path}`))
      .filter((label) => !V1_USAGE_ROUTES.some(([method, routePath]) => `${method} ${routePath}` === label))
    expect(missing).toEqual([])
  })

  it('路由表里没有磁盘上已不存在的路由，也没有不经过网关的路由', () => {
    const gated = new Set(
      routes
        .filter((route) => /authenticateV1Request\(/.test(route.source))
        .flatMap((route) => exportedMethods(route.source).map((method) => `${method} ${route.path}`)),
    )
    const stale = V1_USAGE_ROUTES.filter(([method, routePath]) => !gated.has(`${method} ${routePath}`)).map(
      ([method, routePath]) => `${method} ${routePath}`,
    )
    expect(stale).toEqual([])
  })

  // 请求计数不受重复条目影响（按顺序匹配取第一个命中的），但用量导出 CSV 的列按这张表生成，
  // 重复条目会把同一个接口排成两列。前两条守护用的是 some 与 Set，查不出重复，这里单独守
  it('路由表里没有重复的条目', () => {
    const seen = new Set<string>()
    const duplicates = V1_USAGE_ROUTES.map(([method, routePath]) => `${method} ${routePath}`).filter((label) => {
      if (seen.has(label)) return true
      seen.add(label)
      return false
    })
    expect(duplicates).toEqual([])
  })

  // 名额由转化逻辑在确认「不是重放」之后调用 reserve 来占。路由要是漏接了，包装只能在受理之后按不限额补记——
  // 计数不丢，但有限额的密钥拦不住超限。新增转化路由时这里会提醒
  it('每个套了额度包装的转化路由都把 reserve 交给了转化逻辑', () => {
    const wrapped = routes.filter((route) => /withConversionQuota\(/.test(route.source))
    expect(wrapped.length).toBeGreaterThanOrEqual(5)
    const missing = wrapped
      .filter((route) => !/beforeAccept: reserve\b/.test(route.source) && !/await reserve\(\)/.test(route.source))
      .map((route) => route.path)
    expect(missing).toEqual([])
  })
})

describe('每日转化额度的取值', () => {
  it('空表示不限；给了就取 1 到 1000000 之间的整数', () => {
    expect(normalizeDailyQuota(null)).toBeNull()
    expect(normalizeDailyQuota(undefined)).toBeNull()
    expect(normalizeDailyQuota('')).toBeNull()
    expect(normalizeDailyQuota('7')).toBe(7)
    expect(normalizeDailyQuota(3.7)).toBe(3)
    expect(normalizeDailyQuota(0)).toBe(1)
    expect(normalizeDailyQuota(-5)).toBe(1)
    expect(normalizeDailyQuota(5_000_000)).toBe(1_000_000)
    expect(normalizeDailyQuota('abc')).toBeNull()
  })
})

describe('统计时区', () => {
  it('没配用 Asia/Shanghai；配了用配的；配错了回退 UTC', () => {
    vi.stubEnv('API_USAGE_TIMEZONE', '')
    expect(usageTimeZone()).toBe('Asia/Shanghai')
    vi.stubEnv('API_USAGE_TIMEZONE', 'Europe/Berlin')
    expect(usageTimeZone()).toBe('Europe/Berlin')
    vi.stubEnv('API_USAGE_TIMEZONE', 'Mars/Olympus_Mons')
    expect(usageTimeZone()).toBe('UTC')
  })
})

describe('网关计数', () => {
  it('记一次请求：一条原子 upsert，带上密钥、前缀、日键与接口名', async () => {
    await recordApiRequest({ apiKeyId: 'k1', keyPrefix: 'abk_live_111111' }, 'POST /api/v1/convert', new Date('2026-12-04T16:00:00.000Z'))
    const [query] = db.queries
    expect(query.text).toMatch(/INSERT INTO api_usage_daily \(key_id, key_prefix, day, requests, endpoints\)/)
    expect(query.text).toMatch(/ON CONFLICT \(key_id, day\) DO UPDATE/)
    expect(query.text).toMatch(/requests \+ 1/)
    expect(query.params).toEqual(['k1', 'abk_live_111111', '2026-12-05', 'POST /api/v1/convert'])
  })

  it('被限流与被拒绝各记各的列', async () => {
    await recordApiRejection({ apiKeyId: 'k1', keyPrefix: 'p' }, 'rateLimited', new Date('2026-12-04T15:59:59.000Z'))
    await recordApiRejection({ apiKeyId: 'k1', keyPrefix: 'p' }, 'denied')
    expect(queriesMatching('rate_limited)')[0]?.text).toMatch(/\(key_id, key_prefix, day, rate_limited\)/)
    expect(queriesMatching('rate_limited)')[0]?.params).toEqual(['k1', 'p', '2026-12-04'])
    expect(queriesMatching('(key_id, key_prefix, day, denied)')[0]?.text).toMatch(/denied = api_usage_daily\.denied \+ 1/)
  })

  it('Excel 导入完成后回填行数：记在受理那一天的用量行上，只加行数、不动转化次数', async () => {
    await addConvertedRows({ apiKeyId: 'k1', keyPrefix: 'abk_live_111111', day: '2026-12-03' }, 37)
    const [query] = db.queries
    expect(query.text).toMatch(/INSERT INTO api_usage_daily \(key_id, key_prefix, day, converted_rows\)/)
    expect(query.text).toMatch(/ON CONFLICT \(key_id, day\) DO UPDATE SET converted_rows = api_usage_daily\.converted_rows \+ \$4/)
    expect(query.text).not.toMatch(/conversions/)
    expect(query.params).toEqual(['k1', 'abk_live_111111', '2026-12-03', 37])
  })

  it('回填的行数不是正整数时不写', async () => {
    const target = { apiKeyId: 'k1', keyPrefix: 'p', day: '2026-12-05' }
    for (const rows of [0, -3, Number.NaN, Number.POSITIVE_INFINITY]) await addConvertedRows(target, rows)
    expect(db.queries).toEqual([])
  })

  it('任务上记的用量归属：三个字段都是非空的字符串才算', () => {
    expect(isApiKeyUsageTarget({ apiKeyId: 'k1', keyPrefix: 'p', day: '2026-12-05' })).toBe(true)
    for (const bad of [null, undefined, 'x', 7, [], {}, { apiKeyId: 'k1' }, { apiKeyId: 'k1', keyPrefix: 'p' }, { apiKeyId: '', keyPrefix: 'p', day: '2026-12-05' }, { apiKeyId: 'k1', keyPrefix: 5, day: '2026-12-05' }]) {
      expect(isApiKeyUsageTarget(bad)).toBe(false)
    }
  })
})

describe('查用量的窗口天数', () => {
  it('没给、空的、不是数字用默认的 7；其余夹在 1 到 90、向下取整', () => {
    for (const blank of [undefined, null, '', '   ']) expect(clampUsageDays(blank)).toBe(DEFAULT_USAGE_DAYS)
    for (const junk of ['abc', '12abc', Number.NaN, {}]) expect(clampUsageDays(junk)).toBe(DEFAULT_USAGE_DAYS)
    expect(clampUsageDays('3')).toBe(3)
    expect(clampUsageDays('2.9')).toBe(2)
    expect(clampUsageDays('0')).toBe(1)
    expect(clampUsageDays('-3')).toBe(1)
    expect(clampUsageDays('500')).toBe(USAGE_HISTORY_MAX_DAYS)
  })
})

describe('转化接口的额度包装', () => {
  // 固定「现在」，断言里的日键才不随跑用例的时刻变
  const now = new Date('2026-12-05T10:00:00+08:00')
  type Outcome = { idempotentReplay: boolean }
  // 真实的路由与服务就是这样调用 reserve 的：查完重放、确认要做新的转化，才占名额
  const accepted = async (reserve: () => Promise<void>): Promise<Outcome> => {
    await reserve()
    return { idempotentReplay: false }
  }
  const replayed = async (): Promise<Outcome> => ({ idempotentReplay: true })
  const isReplay = (outcome: Outcome) => outcome.idempotentReplay
  const statements = () => db.queries.map((query) => query.text.trim().split(/\s+/)[0])

  it('会话鉴权没有密钥：直接执行，给它的 reserve 是空的，不碰用量表', async () => {
    const result = await withConversionQuota({
      auth: { ...keyAuth(), authType: 'session', apiKeyId: undefined },
      run: accepted,
      isReplay,
      rowsOf: () => 10,
    })
    expect(result.idempotentReplay).toBe(false)
    expect(db.queries).toEqual([])
  })

  it('不限额度的密钥：不占名额，成功后转化次数与行数各加一次', async () => {
    const at = new Date('2026-12-04T15:59:59.999Z')
    await withConversionQuota({ auth: keyAuth(null), run: accepted, isReplay, rowsOf: () => 12, now: at })
    expect(db.connect).not.toHaveBeenCalled()
    const [commit] = db.queries
    expect(commit.text).toMatch(/INSERT INTO api_usage_daily \(key_id, key_prefix, day, conversions, converted_rows\)/)
    expect(commit.text).toMatch(/conversions = api_usage_daily\.conversions \+ 1/)
    // 默认时区 Asia/Shanghai：UTC 15:59:59 还是 12-04
    expect(commit.params).toEqual([keyAuth().apiKeyId, keyAuth().keyPrefix, '2026-12-04', 12])
  })

  it('不限额度的密钥重放：什么也不写', async () => {
    await withConversionQuota({ auth: keyAuth(null), run: replayed, isReplay, rowsOf: () => 12 })
    expect(db.queries).toEqual([])
  })

  it('有限额的密钥：转化逻辑调用 reserve 时才在事务里占名额，成功后只补行数', async () => {
    db.reserved = 3
    await withConversionQuota({ auth: keyAuth(5), run: accepted, isReplay, rowsOf: () => 4, now })
    expect(statements()).toEqual(['BEGIN', 'INSERT', 'COMMIT', 'UPDATE'])
    expect(db.queries[1]?.text).toMatch(/ON CONFLICT \(key_id, day\) DO UPDATE SET conversions = api_usage_daily\.conversions \+ 1/)
    expect(db.queries[3]?.text).toMatch(/SET converted_rows = converted_rows \+ \$3/)
    expect(db.queries[3]?.params).toEqual([keyAuth().apiKeyId, '2026-12-05', 4])
    expect(db.released).toBe(1)
  })

  it('有限额的密钥重放：转化逻辑不调用 reserve，用量表一下都不碰', async () => {
    await withConversionQuota({ auth: keyAuth(5), run: replayed, isReplay, rowsOf: () => 4, now })
    expect(db.connect).not.toHaveBeenCalled()
    expect(db.queries).toEqual([])
  })

  it('reserve 可以重复调用，只占一次名额', async () => {
    await withConversionQuota({
      auth: keyAuth(5),
      run: async (reserve) => {
        await reserve()
        await reserve()
        return { idempotentReplay: false }
      },
      isReplay,
      rowsOf: () => 4,
      now,
    })
    expect(statements()).toEqual(['BEGIN', 'INSERT', 'COMMIT', 'UPDATE'])
  })

  it('占了名额之后转化失败：名额还回去，错误原样抛出，不补行数', async () => {
    const failure = new Error('匹配方案不存在')
    await expect(
      withConversionQuota({
        auth: keyAuth(5),
        run: async (reserve) => {
          await reserve()
          throw failure
        },
        isReplay: () => false,
        rowsOf: () => 4,
      }),
    ).rejects.toBe(failure)
    expect(statements()).toEqual(['BEGIN', 'INSERT', 'COMMIT', 'UPDATE'])
    expect(db.queries[3]?.text).toMatch(/GREATEST\(conversions - 1, 0\)/)
    expect(db.released).toBe(1)
  })

  it('还没占名额就失败（例如客户不存在）：错误原样抛出，用量表不动', async () => {
    const failure = new Error('客户不存在')
    await expect(withConversionQuota({ auth: keyAuth(5), run: async () => Promise.reject(failure), isReplay: () => false, rowsOf: () => 4 })).rejects.toBe(
      failure,
    )
    expect(db.queries).toEqual([])
  })

  it('额度用完：reserve 抛出时累加已回滚，占名额之后的转化不再执行，错误带着额度明细与等待秒数', async () => {
    db.reserved = 6
    let converted = false
    let caught: unknown
    try {
      await withConversionQuota({
        auth: keyAuth(5),
        run: async (reserve) => {
          await reserve()
          converted = true
          return { idempotentReplay: false }
        },
        isReplay,
        rowsOf: () => 4,
        now,
      })
    } catch (error) {
      caught = error
    }
    expect(converted).toBe(false)
    expect(statements()).toEqual(['BEGIN', 'INSERT', 'ROLLBACK'])
    expect(caught).toBeInstanceOf(ApiQuotaExceededError)
    const quotaError = caught as ApiQuotaExceededError
    expect(quotaError.status).toBe(429)
    expect(quotaError.code).toBe('quota_exceeded')
    expect(quotaError.expose).toBe(true)
    expect(quotaError.details).toEqual({
      limit: 5,
      used: 5,
      day: '2026-12-05',
      timeZone: 'Asia/Shanghai',
      // 上海 12-06 的 0 点；受理时是 12-05 10:00（UTC+8）
      resetsAt: '2026-12-05T16:00:00.000Z',
      retryAfterSec: 14 * 60 * 60,
    })
    expect(quotaError.retryAfterSec).toBe(14 * 60 * 60)
    expect(db.released).toBe(1)
  })

  it('正好用到额度不算超限', async () => {
    db.reserved = 5
    await withConversionQuota({ auth: keyAuth(5), run: accepted, isReplay: () => false, rowsOf: () => 1, now })
    expect(statements()).toEqual(['BEGIN', 'INSERT', 'COMMIT', 'UPDATE'])
  })

  it('转化逻辑漏接 reserve：受理成功后按不限额补记一次，并留一行告警', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await withConversionQuota({ auth: keyAuth(5), run: async () => ({ idempotentReplay: false }), isReplay, rowsOf: () => 4, now })
    expect(db.connect).not.toHaveBeenCalled()
    expect(statements()).toEqual(['INSERT'])
    expect(db.queries[0]?.text).toMatch(/conversions = api_usage_daily\.conversions \+ 1/)
    expect(db.queries[0]?.params).toEqual([keyAuth().apiKeyId, keyAuth().keyPrefix, '2026-12-05', 4])
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/没有在受理前占名额/)
    warn.mockRestore()
  })

  it('名额记在受理那一刻的那一天：按 API_USAGE_TIMEZONE 算', async () => {
    vi.stubEnv('API_USAGE_TIMEZONE', 'America/New_York')
    await withConversionQuota({
      auth: keyAuth(5),
      run: accepted,
      isReplay: () => false,
      rowsOf: () => 1,
      now: new Date('2026-12-05T03:30:00.000Z'),
    })
    // 纽约这时候还是 12-04 22:30
    expect(db.queries[1]?.params).toEqual([keyAuth().apiKeyId, keyAuth().keyPrefix, '2026-12-04'])
    expect(db.queries[3]?.params).toEqual([keyAuth().apiKeyId, '2026-12-04', 1])
  })
})

const usageRow = (day: string, overrides: Record<string, unknown> = {}) => ({
  day,
  requests: '10',
  conversions: '2',
  converted_rows: '40',
  rate_limited: '1',
  denied: '0',
  endpoints: { 'POST /api/v1/convert': 8, 'GET /api/v1/usage': 2 },
  ...overrides,
})

const keyRow = { rate_limit_per_minute: '120', daily_conversion_quota: '500' }

describe('用量报表', () => {
  const now = new Date('2026-12-05T10:00:00+08:00')

  beforeEach(() => {
    vi.stubEnv('API_USAGE_TIMEZONE', 'Asia/Shanghai')
  })

  it('密钥自己的：没有记录的日子补 0，numeric 按整数读，各接口的请求数并起来，带限额', async () => {
    db.resultFor = (text) => {
      if (text.includes('FROM api_keys')) return [keyRow]
      if (text.includes('FROM api_usage_daily')) return [usageRow('2026-12-03', { requests: '3' }), usageRow('2026-12-05')]
      return []
    }
    const report = await getApiKeyUsage('k1', { days: 4, now })
    expect(report?.timeZone).toBe('Asia/Shanghai')
    expect(report?.today).toBe('2026-12-05')
    expect(report?.quotaResetsAt).toBe('2026-12-05T16:00:00.000Z')
    expect(report?.days).toBe(4)
    expect(report?.limits).toEqual({ rateLimitPerMinute: 120, dailyConversionQuota: 500 })
    expect(report?.history.map((day) => [day.day, day.requests, day.conversions, day.convertedRows, day.rateLimited])).toEqual([
      ['2026-12-02', 0, 0, 0, 0],
      ['2026-12-03', 3, 2, 40, 1],
      ['2026-12-04', 0, 0, 0, 0],
      ['2026-12-05', 10, 2, 40, 1],
    ])
    expect(report?.todayUsage.endpoints).toEqual({ 'POST /api/v1/convert': 8, 'GET /api/v1/usage': 2 })
    expect(report?.totals).toEqual({ requests: 13, conversions: 4, convertedRows: 80, rateLimited: 2, denied: 0 })
    expect(report?.endpoints).toEqual({ 'POST /api/v1/convert': 16, 'GET /api/v1/usage': 4 })
    // 窗口只要这四天，按日键取
    expect(queriesMatching('FROM api_usage_daily')[0]?.params).toEqual([
      'k1',
      ['2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05'],
    ])
  })

  it('密钥自己的：密钥已经不存在返回 null；窗口夹在 1 到 90 天', async () => {
    db.resultFor = () => []
    expect(await getApiKeyUsage('gone', { now })).toBeNull()
    await getApiKeyUsage('k1', { days: 1000, now })
    expect(queriesMatching('FROM api_usage_daily').at(-1)?.params?.[1]).toHaveLength(90)
    await getApiKeyUsage('k1', { days: 0, now })
    expect(queriesMatching('FROM api_usage_daily').at(-1)?.params?.[1]).toEqual(['2026-12-05'])
  })

  it('登录后的：名下的密钥都列出来，按今日转化次数从多到少，合计是全体的', async () => {
    db.resultFor = (text) => {
      // 用量那条语句的子查询里也有 FROM api_keys WHERE owner_id，先认用量表
      if (text.includes('FROM api_usage_daily')) {
        return [
          { key_id: 'k-a', ...usageRow('2026-12-05', { conversions: '1', rate_limited: '0', endpoints: { other: 1 } }) },
          { key_id: 'k-b', ...usageRow('2026-12-05', { conversions: '3' }) },
          { key_id: 'k-a', ...usageRow('2026-12-04', { requests: '1', conversions: '0', converted_rows: '0', rate_limited: '0', endpoints: {} }) },
        ]
      }
      if (text.includes('FROM api_keys WHERE owner_id')) {
        return [
          { id: 'k-b', name: 'B', key_prefix: 'abk_live_b', is_active: true, daily_conversion_quota: null },
          { id: 'k-a', name: 'A', key_prefix: 'abk_live_a', is_active: false, daily_conversion_quota: '20' },
          { id: 'k-c', name: 'C', key_prefix: 'abk_live_c', is_active: true, daily_conversion_quota: null },
        ]
      }
      if (text.includes('FROM api_usage_daily')) {
        return [
          { key_id: 'k-a', ...usageRow('2026-12-05', { conversions: '1', rate_limited: '0', endpoints: { other: 1 } }) },
          { key_id: 'k-b', ...usageRow('2026-12-05', { conversions: '3' }) },
          { key_id: 'k-a', ...usageRow('2026-12-04', { requests: '1', conversions: '0', converted_rows: '0', rate_limited: '0', endpoints: {} }) },
        ]
      }
      return []
    }
    const report = await getOwnedApiKeysUsage('u1', { days: 2, now })
    expect(report.keys.map((key) => [key.keyId, key.name, key.isActive, key.dailyConversionQuota])).toEqual([
      ['k-b', 'B', true, null],
      ['k-a', 'A', false, 20],
      ['k-c', 'C', true, null],
    ])
    expect(report.keys[2].totals).toEqual({ requests: 0, conversions: 0, convertedRows: 0, rateLimited: 0, denied: 0 })
    expect(report.history.map((day) => [day.day, day.requests, day.conversions])).toEqual([
      ['2026-12-04', 1, 0],
      ['2026-12-05', 20, 4],
    ])
    expect(report.totals).toEqual({ requests: 21, conversions: 4, convertedRows: 80, rateLimited: 1, denied: 0 })
  })

  it('全体的：按密钥汇总，已删除的密钥排最后，每天的合计与各接口的请求数并起来', async () => {
    db.resultFor = (text) => {
      if (text.includes('LEFT JOIN api_keys')) {
        return [
          {
            key_id: 'k-a',
            key_prefix: 'abk_live_a',
            name: 'A',
            owner_email: 'a@example.com',
            is_active: true,
            daily_conversion_quota: '50',
            rate_limit_per_minute: '120',
            requests: '100',
            conversions: '9',
            converted_rows: '900',
            rate_limited: '2',
            denied: '1',
            today_requests: '10',
            today_conversions: '1',
            today_converted_rows: '100',
            today_rate_limited: '0',
            today_denied: '0',
            today_quota_alerts: { 100: 50, 80: 50 },
          },
          {
            key_id: null,
            key_prefix: 'abk_live_gone',
            name: null,
            owner_email: null,
            is_active: null,
            daily_conversion_quota: null,
            rate_limit_per_minute: null,
            requests: '5',
            conversions: '50',
            converted_rows: '500',
            rate_limited: '0',
            denied: '0',
            today_requests: '5',
            today_conversions: '50',
            today_converted_rows: '500',
            today_rate_limited: '0',
            today_denied: '0',
            today_quota_alerts: null,
          },
          {
            key_id: 'k-b',
            key_prefix: 'abk_live_b',
            name: 'B',
            owner_email: 'b@example.com',
            is_active: true,
            daily_conversion_quota: null,
            rate_limit_per_minute: '60',
            requests: '200',
            conversions: '4',
            converted_rows: '400',
            rate_limited: '0',
            denied: '0',
            today_requests: '20',
            today_conversions: '2',
            today_converted_rows: '200',
            today_rate_limited: '1',
            today_denied: '1',
          },
        ]
      }
      if (text.includes('SELECT key_id, day, requests')) {
        return [
          { key_id: 'k-a', ...usageRow('2026-12-05', { endpoints: { 'POST /api/v1/convert': 10 } }) },
          { key_id: 'k-b', ...usageRow('2026-12-05', { endpoints: { 'GET /api/v1/jobs/:id': 20 } }) },
          { key_id: 'k-a', ...usageRow('2026-12-03', { endpoints: { 'POST /api/v1/convert': 3 } }) },
        ]
      }
      return []
    }
    const overview = await getApiUsageOverview({ days: 3, now })
    // 今日转化 50 次的已删除密钥排在最后，其余按今日转化次数从多到少
    expect(overview.keys.map((key) => [key.keyId, key.name, key.dailyConversionQuota, key.rateLimitPerMinute])).toEqual([
      ['k-b', 'B', null, 60],
      ['k-a', 'A', 50, 120],
      [null, null, null, null],
    ])
    expect(overview.keys[1].ownerEmail).toBe('a@example.com')
    expect(overview.keys[0].todayUsage).toEqual({
      day: '2026-12-05',
      requests: 20,
      conversions: 2,
      convertedRows: 200,
      rateLimited: 1,
      denied: 1,
      endpoints: { 'GET /api/v1/jobs/:id': 20 },
    })
    expect(overview.history.map((day) => [day.day, day.requests, day.conversions])).toEqual([
      ['2026-12-03', 10, 2],
      ['2026-12-04', 0, 0],
      ['2026-12-05', 20, 4],
    ])
    expect(overview.endpoints).toEqual({ 'POST /api/v1/convert': 13, 'GET /api/v1/jobs/:id': 20 })
    // 今天提醒过的阈值只看今天那一行：按数值从小到大，没有提醒过是空数组
    expect(overview.keys.map((key) => key.quotaAlerts)).toEqual([[], ['80', '100'], []])
  })

  it('密钥自己的：今天已经提醒过的阈值从小到大列出来，没有提醒过是空数组', async () => {
    const withRows = (rows: Array<Record<string, unknown>>) => {
      db.resultFor = (text) => {
        if (text.includes('FROM api_keys')) return [keyRow]
        if (text.includes('FROM api_usage_daily')) return rows
        return []
      }
    }
    // 昨天提醒过的与今天无关（今天还没有用量行）
    withRows([usageRow('2026-12-04', { quota_alerts: { 100: 10, 80: 10 } })])
    expect((await getApiKeyUsage('k1', { days: 2, now }))?.quotaAlerts).toEqual([])
    // 记录不成规矩时当作没有提醒过
    withRows([usageRow('2026-12-05', { quota_alerts: 'garbage' })])
    expect((await getApiKeyUsage('k1', { days: 2, now }))?.quotaAlerts).toEqual([])
    withRows([usageRow('2026-12-04', { quota_alerts: null }), usageRow('2026-12-05', { quota_alerts: { 100: 50, 80: 50 } })])
    expect((await getApiKeyUsage('k1', { days: 2, now }))?.quotaAlerts).toEqual(['80', '100'])
    withRows([])
    expect((await getApiKeyUsage('k1', { days: 2, now }))?.quotaAlerts).toEqual([])
  })

  it('登录后的：每把密钥带着今天已提醒的阈值与窗口内有记录的日子（从旧到新，不补 0）', async () => {
    db.resultFor = (text) => {
      if (text.includes('FROM api_usage_daily')) {
        return [
          { key_id: 'k-a', quota_alerts: null, ...usageRow('2026-12-05', { conversions: '1', rate_limited: '0', endpoints: { other: 1 } }) },
          { key_id: 'k-a', quota_alerts: { 80: 10 }, ...usageRow('2026-12-04', { requests: '1', conversions: '0', converted_rows: '0', rate_limited: '0', endpoints: {} }) },
        ]
      }
      if (text.includes('FROM api_keys WHERE owner_id')) {
        return [
          { id: 'k-a', name: 'A', key_prefix: 'abk_live_a', is_active: true, daily_conversion_quota: '20' },
          { id: 'k-c', name: 'C', key_prefix: 'abk_live_c', is_active: true, daily_conversion_quota: null },
        ]
      }
      return []
    }
    const report = await getOwnedApiKeysUsage('u1', { days: 3, now })
    expect(report.keys.map((key) => key.quotaAlerts)).toEqual([[], []])
    expect(report.keys[0]?.recordedDays.map((recorded) => [recorded.day, recorded.requests])).toEqual([
      ['2026-12-04', 1],
      ['2026-12-05', 10],
    ])
    // 窗口里没有记录的密钥：有记录的日子是空的
    expect(report.keys[1]?.recordedDays).toEqual([])

    db.resultFor = (text) => {
      if (text.includes('FROM api_usage_daily')) {
        return [{ key_id: 'k-a', quota_alerts: { 100: 20, 80: 20 }, ...usageRow('2026-12-05', { conversions: '1', rate_limited: '0', endpoints: { other: 1 } }) }]
      }
      if (text.includes('FROM api_keys WHERE owner_id')) {
        return [{ id: 'k-a', name: 'A', key_prefix: 'abk_live_a', is_active: true, daily_conversion_quota: '20' }]
      }
      return []
    }
    expect((await getOwnedApiKeysUsage('u1', { days: 3, now })).keys[0]?.quotaAlerts).toEqual(['80', '100'])
  })

  it('全体密钥每一天的记录（管理人员导出用）：已删除的密钥名称、邮箱、状态都是空', async () => {
    db.resultFor = (text) => {
      if (text.includes('ORDER BY d.key_prefix, d.day')) {
        return [
          { key_prefix: 'abk_live_a', name: 'A', owner_email: 'a@example.com', is_active: true, daily_conversion_quota: '50', ...usageRow('2026-12-05') },
          {
            key_prefix: 'abk_live_gone',
            name: null,
            owner_email: null,
            is_active: null,
            daily_conversion_quota: null,
            ...usageRow('2026-12-04', { requests: '1', conversions: '0', converted_rows: '0', rate_limited: '0', endpoints: {} }),
          },
        ]
      }
      return []
    }
    const rows = await getApiUsageDailyRows({ days: 3, now })
    expect(rows).toEqual([
      {
        keyPrefix: 'abk_live_a',
        name: 'A',
        ownerEmail: 'a@example.com',
        isActive: true,
        dailyConversionQuota: 50,
        usage: {
          day: '2026-12-05',
          requests: 10,
          conversions: 2,
          convertedRows: 40,
          rateLimited: 1,
          denied: 0,
          endpoints: { 'POST /api/v1/convert': 8, 'GET /api/v1/usage': 2 },
        },
      },
      {
        keyPrefix: 'abk_live_gone',
        name: null,
        ownerEmail: null,
        isActive: null,
        dailyConversionQuota: null,
        usage: { day: '2026-12-04', requests: 1, conversions: 0, convertedRows: 0, rateLimited: 0, denied: 0, endpoints: {} },
      },
    ])
    expect(queriesMatching('ORDER BY d.key_prefix, d.day')[0]?.params).toEqual([['2026-12-03', '2026-12-04', '2026-12-05']])
  })
})
