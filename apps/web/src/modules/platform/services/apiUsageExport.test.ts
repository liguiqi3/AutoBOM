import { describe, expect, it } from 'vitest'

import type { ApiUsageDailyRow, ApiUsageDay, OwnedApiKeysUsageReport } from './apiUsage'
import { apiUsageDailyRowsCsv, CSV_MEDIA_TYPE, csvCell, csvDocument, endpointColumns, ownedApiKeysUsageCsv, usageCsvFilename, usageHistoryCsv } from './apiUsageExport'

// 用量的 CSV 导出（v0.42.0）：纯函数。单元格的转义与公式注入的防护、各接口一列的顺序、三种范围的表头与行

const day = (key: string, endpoints: Record<string, number> = {}, overrides: Partial<ApiUsageDay> = {}): ApiUsageDay => ({
  day: key,
  requests: 0,
  conversions: 0,
  convertedRows: 0,
  rateLimited: 0,
  denied: 0,
  endpoints,
  ...overrides,
})

// 去掉开头的 BOM、按 CRLF 拆行，最后一个是结尾换行留下的空串
const linesOf = (csv: string) => {
  expect(csv.startsWith('\uFEFF')).toBe(true)
  expect(csv.endsWith('\r\n')).toBe(true)
  expect(csv).not.toMatch(/[^\r]\n/)
  const lines = csv.slice(1).split('\r\n')
  expect(lines.at(-1)).toBe('')
  return lines.slice(0, -1)
}

describe('单元格', () => {
  it('空值是空单元格；数字与布尔值按字面写', () => {
    expect(csvCell(null)).toBe('')
    expect(csvCell(undefined)).toBe('')
    expect(csvCell(12)).toBe('12')
    expect(csvCell(0)).toBe('0')
    expect(csvCell(true)).toBe('true')
    expect(csvCell(false)).toBe('false')
    expect(csvCell('abk_live_9f3a')).toBe('abk_live_9f3a')
  })

  it('带逗号、双引号、换行的文本加引号，里面的双引号写两个', () => {
    expect(csvCell('生产, 测试')).toBe('"生产, 测试"')
    expect(csvCell('他说"好"')).toBe('"他说""好"""')
    expect(csvCell('两行\n文字')).toBe('"两行\n文字"')
    expect(csvCell('回车\r')).toBe('"回车\r"')
  })

  it('以 = + - @ 或制表符、回车开头的文本前面补单引号，表格软件不会当成公式', () => {
    expect(csvCell('=HYPERLINK("http://evil.example","点我")')).toBe('"\'=HYPERLINK(""http://evil.example"",""点我"")"')
    expect(csvCell('+1|1')).toBe("'+1|1")
    expect(csvCell('-2+3')).toBe("'-2+3")
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)")
    expect(csvCell('\t=1')).toBe("'\t=1")
    // 回车开头的文本补单引号之后带着回车，整格再加引号
    expect(csvCell('\r=1')).toBe("\"'\r=1\"")
  })

  it('数字不补单引号：负数与以减号开头的数字照常是数', () => {
    expect(csvCell(-5)).toBe('-5')
    // 文本里的负数也是使用者填的内容，一样防护
    expect(csvCell('-5')).toBe("'-5")
  })

  it('只在开头才防护，中间出现不处理', () => {
    expect(csvCell('A=B')).toBe('A=B')
    expect(csvCell('a+b')).toBe('a+b')
    expect(csvCell('x@y.z')).toBe('x@y.z')
  })
})

describe('整份文档', () => {
  it('带 BOM、CRLF 换行、结尾也有换行', () => {
    const csv = csvDocument(['a', 'b'], [
      ['1', '2'],
      ['3', '4'],
    ])
    expect(csv).toBe('\uFEFFa,b\r\n1,2\r\n3,4\r\n')
  })

  it('只有表头时也只有一行', () => {
    expect(csvDocument(['day', 'requests'], [])).toBe('\uFEFFday,requests\r\n')
  })

  it('媒体类型是带 charset 的 text/csv', () => {
    expect(CSV_MEDIA_TYPE).toBe('text/csv; charset=utf-8')
  })
})

describe('各接口一列', () => {
  it('手写路由表里的顺序在前，其次 other，表里没有的接口名按字母序排在最后', () => {
    const columns = endpointColumns({ other: 2, 'GET /api/v1/zzz': 1, 'POST /api/v1/convert': 3, 'GET /api/v1/usage/export': 4, 'GET /api/v1/aaa': 5 })
    expect(columns).toEqual(['POST /api/v1/convert', 'GET /api/v1/usage/export', 'other', 'GET /api/v1/aaa', 'GET /api/v1/zzz'])
  })

  it('没有记录的日子补 0；窗口内出现过的接口每天都有一格', () => {
    const csv = usageHistoryCsv([
      day('2026-12-04', { 'POST /api/v1/convert': 2 }, { requests: 5, conversions: 2, convertedRows: 40, rateLimited: 1 }),
      day('2026-12-05', { 'GET /api/v1/usage': 3, other: 1 }, { requests: 4, denied: 1 }),
      day('2026-12-06'),
    ])
    expect(linesOf(csv)).toEqual([
      'day,requests,conversions,converted_rows,rate_limited,denied,POST /api/v1/convert,GET /api/v1/usage,other',
      '2026-12-04,5,2,40,1,0,2,0,0',
      '2026-12-05,4,0,0,0,1,0,3,1',
      '2026-12-06,0,0,0,0,0,0,0,0',
    ])
  })

  it('表里没有的接口名排在 other 之后', () => {
    const columns = linesOf(usageHistoryCsv([day('2026-12-05', { 'GET /api/v1/zzz': 1, other: 1, 'POST /api/v1/convert': 1 })]))[0]
    expect(columns).toBe('day,requests,conversions,converted_rows,rate_limited,denied,POST /api/v1/convert,other,GET /api/v1/zzz')
  })

  it('窗口内没有任何接口记录时只有前六列', () => {
    expect(linesOf(usageHistoryCsv([day('2026-12-05')]))).toEqual(['day,requests,conversions,converted_rows,rate_limited,denied', '2026-12-05,0,0,0,0,0'])
  })
})

describe('自己名下的密钥', () => {
  const report: OwnedApiKeysUsageReport = {
    timeZone: 'Asia/Shanghai',
    today: '2026-12-05',
    quotaResetsAt: '2026-12-05T16:00:00.000Z',
    days: 7,
    totals: { requests: 9, conversions: 2, convertedRows: 40, rateLimited: 1, denied: 1 },
    history: [day('2026-12-05')],
    keys: [
      {
        keyId: 'k1',
        name: '=HYPERLINK("http://evil.example","点我")',
        keyPrefix: 'abk_live_0001',
        isActive: true,
        dailyConversionQuota: 100,
        todayUsage: day('2026-12-05'),
        totals: { requests: 5, conversions: 2, convertedRows: 40, rateLimited: 1, denied: 0 },
        recordedDays: [day('2026-12-04', {}, { requests: 5, conversions: 2, convertedRows: 40, rateLimited: 1 }), day('2026-12-05')],
        quotaAlerts: ['80'],
      },
      {
        keyId: 'k2',
        name: '已停用',
        keyPrefix: 'abk_live_0002',
        isActive: false,
        dailyConversionQuota: null,
        todayUsage: day('2026-12-05'),
        totals: { requests: 4, conversions: 0, convertedRows: 0, rateLimited: 0, denied: 1 },
        recordedDays: [day('2026-12-05', {}, { requests: 4, denied: 1 })],
        quotaAlerts: [],
      },
    ],
  }

  it('每个有记录的日子一行：密钥名里的公式被防护，没有额度的留空，不限额不是「不限」两个字', () => {
    expect(linesOf(ownedApiKeysUsageCsv(report))).toEqual([
      'key_prefix,key_name,is_active,daily_conversion_quota,day,requests,conversions,converted_rows,rate_limited,denied',
      'abk_live_0001,"\'=HYPERLINK(""http://evil.example"",""点我"")",true,100,2026-12-04,5,2,40,1,0',
      'abk_live_0001,"\'=HYPERLINK(""http://evil.example"",""点我"")",true,100,2026-12-05,0,0,0,0,0',
      'abk_live_0002,已停用,false,,2026-12-05,4,0,0,0,1',
    ])
  })

  it('名下没有密钥时只有表头', () => {
    expect(linesOf(ownedApiKeysUsageCsv({ ...report, keys: [] }))).toEqual([
      'key_prefix,key_name,is_active,daily_conversion_quota,day,requests,conversions,converted_rows,rate_limited,denied',
    ])
  })
})

describe('全体密钥', () => {
  it('带着绑定账号的邮箱；已删除的密钥名称与状态为空', () => {
    const rows: ApiUsageDailyRow[] = [
      {
        keyPrefix: 'abk_live_0001',
        name: '生产同步',
        ownerEmail: '=cmd|calc!A1',
        isActive: true,
        dailyConversionQuota: 50,
        usage: day('2026-12-05', {}, { requests: 7, conversions: 3, convertedRows: 60, rateLimited: 0, denied: 2 }),
      },
      {
        keyPrefix: 'abk_live_gone',
        name: null,
        ownerEmail: null,
        isActive: null,
        dailyConversionQuota: null,
        usage: day('2026-12-04', {}, { requests: 1 }),
      },
    ]
    expect(linesOf(apiUsageDailyRowsCsv(rows))).toEqual([
      'key_prefix,key_name,owner_email,is_active,daily_conversion_quota,day,requests,conversions,converted_rows,rate_limited,denied',
      'abk_live_0001,生产同步,\'=cmd|calc!A1,true,50,2026-12-05,7,3,60,0,2',
      'abk_live_gone,,,,,2026-12-04,1,0,0,0,0',
    ])
  })
})

describe('文件名', () => {
  it('带着范围与天数', () => {
    expect(usageCsvFilename('key', 7)).toBe('autobom-api-usage-key-7d.csv')
    expect(usageCsvFilename('mine', 30)).toBe('autobom-api-usage-mine-30d.csv')
    expect(usageCsvFilename('all', 90)).toBe('autobom-api-usage-all-90d.csv')
  })
})
