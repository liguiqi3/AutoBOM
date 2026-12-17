import { readFile } from 'fs/promises'

import type { NormalizedRecord, ParsedRecord, ProbeResult } from '../../shared/types'
import { summarizeRecords } from '../../shared/normalizers'

export type PackageRuleRow = {
  normalizedPackage: string
  aliases: string[]
  dimensions: Record<string, unknown>
  priority: number
  enabled: boolean
}

export const probe = async (filePath: string): Promise<ProbeResult> => {
  if (!filePath.endsWith('.json')) return { matched: false, reason: '封装规则只支持 JSON 文件' }
  JSON.parse(await readFile(filePath, 'utf8'))
  return { matched: true }
}

export const parse = async (filePath: string): Promise<ParsedRecord[]> => {
  const parsed = JSON.parse(await readFile(filePath, 'utf8')) as Record<string, unknown>
  const packages = Array.isArray(parsed['封装总库']) ? (parsed['封装总库'] as unknown[]) : []

  return packages.map((value, index) => ({
    rowNo: index + 1,
    raw: { value },
  }))
}

export const normalize = (records: ParsedRecord[]): NormalizedRecord<PackageRuleRow>[] =>
  records.map((record, index) => {
    const value = String(record.raw.value ?? '').trim()
    return {
      ...record,
      normalized: {
        normalizedPackage: value,
        aliases: [value],
        dimensions: {},
        priority: (index + 1) * 10,
        enabled: value.length > 0,
      },
      dedupeKey: value || `row:${record.rowNo}`,
      validationErrors: [],
    }
  })

export const validate = (
  records: NormalizedRecord<PackageRuleRow>[],
): NormalizedRecord<PackageRuleRow>[] =>
  records.map((record) => ({
    ...record,
    validationErrors: record.normalized.normalizedPackage
      ? record.validationErrors
      : [...record.validationErrors, { rowNo: record.rowNo, field: 'normalizedPackage', message: '标准封装为空' }],
  }))

export const summarize = summarizeRecords

export const packageRulesImporter = {
  probe,
  parse,
  normalize,
  validate,
  summarize,
}
