import { readFile } from 'fs/promises'

import type { NormalizedRecord, ParsedRecord, ProbeResult } from '../../shared/types'
import { summarizeRecords } from '../../shared/normalizers'
import { inferParamType } from '../../shared/paramTypes'

export type RegexPatternRow = {
  name: string
  pattern: string
  flags: string
  targetField: string
  extractType: string
  priority: number
  enabled: boolean
}

export const probe = async (filePath: string): Promise<ProbeResult> => {
  if (!filePath.endsWith('.json')) return { matched: false, reason: '正则规则只支持 JSON 文件' }
  JSON.parse(await readFile(filePath, 'utf8'))
  return { matched: true }
}

export const parse = async (filePath: string): Promise<ParsedRecord[]> => {
  const parsed = JSON.parse(await readFile(filePath, 'utf8')) as Record<string, unknown>
  return Object.entries(parsed).flatMap(([key, value], index) => {
    const patterns = Array.isArray(value) ? value : [value]
    return patterns.map((pattern, patternIndex) => ({
      rowNo: index + patternIndex + 1,
      raw: { key, pattern },
    }))
  })
}

export const normalize = (records: ParsedRecord[]): NormalizedRecord<RegexPatternRow>[] =>
  records.map((record, index) => {
    const key = String(record.raw.key)
    const pattern = Array.isArray(record.raw.pattern)
      ? String(record.raw.pattern[0] ?? '')
      : String(record.raw.pattern ?? '')

    return {
      ...record,
      normalized: {
        name: key,
        pattern,
        flags: 'i',
        targetField: key,
        // 算子名携带参数类型语义（电阻阻值标准化 → resistance），供运行期提取与页面分组展示
        extractType: inferParamType(key),
        priority: (index + 1) * 10,
        enabled: pattern.length > 0,
      },
      dedupeKey: `${key}:${pattern}`,
      validationErrors: [],
    }
  })

export const validate = (records: NormalizedRecord<RegexPatternRow>[]): NormalizedRecord<RegexPatternRow>[] =>
  records.map((record) => {
    const validationErrors = [...record.validationErrors]
    if (!record.normalized.pattern) {
      validationErrors.push({ rowNo: record.rowNo, field: 'pattern', message: '正则表达式为空' })
    } else {
      try {
        new RegExp(record.normalized.pattern, record.normalized.flags)
      } catch (error) {
        validationErrors.push({
          rowNo: record.rowNo,
          field: 'pattern',
          message: `正则表达式非法：${(error as Error).message}`,
        })
      }
    }
    return { ...record, validationErrors }
  })

export const summarize = summarizeRecords

export const regexPatternsImporter = {
  probe,
  parse,
  normalize,
  validate,
  summarize,
}
