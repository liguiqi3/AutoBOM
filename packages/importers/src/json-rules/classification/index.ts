import { readFile } from 'fs/promises'

import type { NormalizedRecord, ParsedRecord, ProbeResult } from '../../shared/types'
import { summarizeRecords } from '../../shared/normalizers'

export type ClassificationRuleRow = {
  name: string
  priority: number
  conditions: Record<string, unknown>
  outputs: Record<string, unknown>
  enabled: boolean
}

export const probe = async (filePath: string): Promise<ProbeResult> => {
  if (!filePath.endsWith('.json')) return { matched: false, reason: '分类规则只支持 JSON 文件' }
  const content = await readFile(filePath, 'utf8')
  const parsed = JSON.parse(content)
  return { matched: typeof parsed === 'object' && !Array.isArray(parsed) }
}

export const parse = async (filePath: string): Promise<ParsedRecord[]> => {
  const content = await readFile(filePath, 'utf8')
  const parsed = JSON.parse(content) as Record<string, unknown>

  return Object.entries(parsed).map(([key, value], index) => ({
    rowNo: index + 1,
    raw: { key, value },
  }))
}

export const normalize = (records: ParsedRecord[]): NormalizedRecord<ClassificationRuleRow>[] =>
  records.map((record) => {
    const key = String(record.raw.key)
    const value = record.raw.value
    return {
      ...record,
      normalized: {
        name: key,
        priority: record.rowNo * 10,
        conditions: typeof value === 'object' && value ? { source: value } : { value },
        outputs: { category: key },
        enabled: !key.includes('候选料数目') && !key.endsWith('_档位'),
      },
      dedupeKey: key,
      validationErrors: [],
    }
  })

export const validate = (
  records: NormalizedRecord<ClassificationRuleRow>[],
): NormalizedRecord<ClassificationRuleRow>[] =>
  records.map((record) => ({
    ...record,
    validationErrors: record.normalized.name
      ? record.validationErrors
      : [...record.validationErrors, { rowNo: record.rowNo, field: 'name', message: '规则名称为空' }],
  }))

export const summarize = summarizeRecords

export const classificationRulesImporter = {
  probe,
  parse,
  normalize,
  validate,
  summarize,
}
