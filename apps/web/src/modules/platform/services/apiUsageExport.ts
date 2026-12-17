import {
  OTHER_ENDPOINT,
  V1_USAGE_ROUTES,
  type ApiUsageDailyRow,
  type ApiUsageDay,
  type OwnedApiKeysUsageReport,
} from './apiUsage'

// 开放 API 用量的 CSV 导出（v0.42.0）：给表格软件与对账脚本用。
// UTF-8 带 BOM（Excel 直接双击打开不乱码），换行用 CRLF，一行一条记录，没有记录的日子不补 0
export const CSV_MEDIA_TYPE = 'text/csv; charset=utf-8'
const BOM = '\uFEFF'

// 以 = + - @ 或制表符、回车开头的文本，表格软件会当成公式执行：前面补一个单引号，表格软件就按文本显示。
// 密钥名称、绑定账号的邮箱是使用者自己填的，导出时不能替他们执行公式
const FORMULA_PREFIX = /^[=+\-@\t\r]/

export const csvCell = (value: string | number | boolean | null | undefined): string => {
  if (value === null || value === undefined) return ''
  let text = typeof value === 'string' ? value : String(value)
  if (typeof value === 'string' && FORMULA_PREFIX.test(text)) text = `'${text}`
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export const csvDocument = (
  header: string[],
  rows: ReadonlyArray<ReadonlyArray<string | number | boolean | null | undefined>>,
): string => [BOM + header.map(csvCell).join(','), ...rows.map((row) => row.map(csvCell).join(','))].join('\r\n') + '\r\n'

const endpointsOfDays = (days: Iterable<ApiUsageDay>): Record<string, number> => {
  const merged: Record<string, number> = {}
  for (const day of days) for (const [name, count] of Object.entries(day.endpoints)) merged[name] = (merged[name] ?? 0) + count
  return merged
}

// 各接口一列：手写路由表里的顺序在前，其次 other，表里没有的接口名（正常情况下不会有）按字母序排在最后
export const endpointColumns = (endpoints: Record<string, number>): string[] => {
  const known = V1_USAGE_ROUTES.map(([method, path]) => `${method} ${path}`)
  const seen = Object.keys(endpoints)
  const ordered = [...known, OTHER_ENDPOINT].filter((name) => seen.includes(name))
  const extra = seen.filter((name) => !known.includes(name) && name !== OTHER_ENDPOINT).sort()
  return [...ordered, ...extra]
}

// 某一把密钥逐日的用量（没有记录的日子补 0）
export const usageHistoryCsv = (history: ApiUsageDay[]): string => {
  const columns = endpointColumns(endpointsOfDays(history))
  return csvDocument(
    ['day', 'requests', 'conversions', 'converted_rows', 'rate_limited', 'denied', ...columns],
    history.map((day) => [
      day.day,
      day.requests,
      day.conversions,
      day.convertedRows,
      day.rateLimited,
      day.denied,
      ...columns.map((column) => day.endpoints[column] ?? 0),
    ]),
  )
}

// 某个人名下全部密钥、每一个有记录的日子一行
export const ownedApiKeysUsageCsv = (report: OwnedApiKeysUsageReport): string =>
  csvDocument(
    ['key_prefix', 'key_name', 'is_active', 'daily_conversion_quota', 'day', 'requests', 'conversions', 'converted_rows', 'rate_limited', 'denied'],
    report.keys.flatMap((key) =>
      key.recordedDays.map((day) => [
        key.keyPrefix,
        key.name,
        key.isActive,
        key.dailyConversionQuota,
        day.day,
        day.requests,
        day.conversions,
        day.convertedRows,
        day.rateLimited,
        day.denied,
      ]),
    ),
  )

// 全体密钥（含已删除的）每一个有记录的日子一行，管理人员导出用
export const apiUsageDailyRowsCsv = (rows: ApiUsageDailyRow[]): string =>
  csvDocument(
    ['key_prefix', 'key_name', 'owner_email', 'is_active', 'daily_conversion_quota', 'day', 'requests', 'conversions', 'converted_rows', 'rate_limited', 'denied'],
    rows.map((row) => [
      row.keyPrefix,
      row.name,
      row.ownerEmail,
      row.isActive,
      row.dailyConversionQuota,
      row.usage.day,
      row.usage.requests,
      row.usage.conversions,
      row.usage.convertedRows,
      row.usage.rateLimited,
      row.usage.denied,
    ]),
  )

// scope 是 key（一把密钥）、mine（自己名下的）或 all（全体）
export const usageCsvFilename = (scope: string, days: number): string => `autobom-api-usage-${scope}-${days}d.csv`
