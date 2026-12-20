import type { ImportIssue, ImportSummary, NormalizedRecord } from './types'

export const normalizeHeader = (value: unknown): string =>
  String(value ?? '')
    .replace(/\s+/g, '')
    .replace(/\u00a0/g, '')
    .trim()

export const normalizeText = (value: unknown): string | undefined => {
  const text = String(value ?? '').trim()
  return text.length > 0 ? text : undefined
}

// 「这一格没有内容」的占位写法：旧系统约定的记号，加上 BOM 里常见的「无」。只认整格就是它自己的
// （去掉首尾空白之后、拉丁字母不分大小写）；「10K/1%」「1/16W」这类带斜杠的描述不是占位符。
// 料号格里写「/」「无」「N/A」表示这一行没有给料号，不能当成一个料号去找
const PLACEHOLDER_TEXTS = new Set([
  'no_value',
  'no_package',
  'null',
  'undefined',
  'none',
  'nil',
  'na',
  'n/a',
  'n.a.',
  'tbd',
  'tba',
  '/',
  '//',
  '-',
  '--',
  '—',
  '——',
  '–',
  '－',
  '无',
  '暂无',
  '没有',
  '待定',
  '不适用',
  '空',
])

export const isPlaceholderText = (value: unknown): boolean => {
  const text = String(value ?? '').trim()
  return text.length > 0 && PLACEHOLDER_TEXTS.has(text.toLowerCase())
}

export const normalizeNumber = (value: unknown): number | undefined => {
  if (value === null || value === undefined || value === '') return undefined
  const numeric = Number(String(value).replace(/,/g, '').trim())
  return Number.isFinite(numeric) ? numeric : undefined
}

// 「总成本」一格 → 数字：空格子或不是数字（含 '0.35元' 这类带字的写法）→ null；文本格带千分位逗号时先去
// 逗号（与 normalizeNumber 同一口径，评审 P3-7：此前按 null 记、状态记 none，原值也丢了）。导入器包的
// 物料归一、应用侧的物料读取与成本回填都用这一份，三处口径一致
export const totalCostOrNull = (value: unknown): number | null => {
  const numeric = normalizeNumber(value)
  return numeric === undefined ? null : numeric
}

export const firstText = (row: Record<string, unknown>, candidates: string[]): string | undefined => {
  for (const key of candidates) {
    const value = normalizeText(row[key])
    if (value) return value
  }
  return undefined
}

export const firstNumber = (row: Record<string, unknown>, candidates: string[]): number | undefined => {
  for (const key of candidates) {
    const value = normalizeNumber(row[key])
    if (value !== undefined) return value
  }
  return undefined
}

export const summarizeRecords = <T>(records: NormalizedRecord<T>[], skipped = 0): ImportSummary => {
  const issues: ImportIssue[] = []
  let valid = 0

  for (const record of records) {
    if (record.validationErrors.length > 0) {
      issues.push(...record.validationErrors)
    } else {
      valid += 1
    }
  }

  return {
    total: records.length,
    valid,
    invalid: records.length - valid,
    skipped,
    issues,
  }
}
