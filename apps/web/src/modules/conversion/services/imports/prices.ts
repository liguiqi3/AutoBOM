import type { Job } from 'bullmq'
import { APIError } from 'payload'
import type { Payload } from 'payload'

import {
  priceColumnLabel,
  priceDataImporter,
  type ImportIssue,
  type NormalizedRecord,
  type PriceSheet,
  type PriceWorkbookParsed,
  type PriceWorkbookRecords,
} from '@autobom/importers'

import { getPayloadClient } from '@/lib/payload'
import { recordAudit } from '@/modules/platform'
import { BASE_CURRENCY, CURRENCIES, commitPriceWorkbook, type PriceCommitIssue, type PriceCommitResult, type PriceRowOutcome } from '@/modules/quotation'

import { mapInChunks, markImportCompleted, markImportFailed, markImportRunning, materializeStoredFile } from './shared'
import type { AdminImportJobData } from './rules'

// 价格数据导入（v0.44.0，平台蓝图 4.11 第二轮）：价格表、价格条目、汇率三张表，每一行先落暂存，通过校验的再写正式记录。
// 认表、认列、格式校验在导入器（packages/importers），「已有没有」的核对与写入在报价模块（quotation/services/priceImport.ts）。
// 只新增、不改动：同一个任务重跑、同一个文件再导一遍，结果都一样。没有回滚（与真值表、物料导入一致）：
// 导进去的记录在后台改或删即可。

const SHEETS: PriceSheet[] = ['priceLists', 'priceItems', 'exchangeRates']
const SHEET_LABEL: Record<PriceSheet, string> = { priceLists: '价格表', priceItems: '价格条目', exchangeRates: '汇率' }
// 任务结果里最多留多少条问题、多少条提醒（全部的逐行结果在暂存记录里）
const ISSUE_LIMIT = 200
const WARNING_LIMIT = 50

export type PriceSheetSummary = { rows: number; total: number; committed: number; skipped: number; invalid: number }
export type PriceImportSummary = {
  total: number
  committed: number
  skipped: number
  invalid: number
  sheets: Record<PriceSheet, PriceSheetSummary>
  issues: ImportIssue[]
  warnings: PriceCommitIssue[]
}

const rowsOf = (records: PriceWorkbookRecords, sheet: PriceSheet) => records[sheet] as NormalizedRecord<unknown>[]

// 一行的校验错误 + 写库时记下的问题（「已存在」「编码找不到」）。
// 价格条目按条算：后面的行有校验错误时第一行的结果也是无效，给第一行指一句错在哪一行
const issuesOf = (record: NormalizedRecord<unknown>, sheet: PriceSheet, commit: PriceCommitResult, records: PriceWorkbookRecords): ImportIssue[] => {
  const siblings =
    sheet === 'priceItems'
      ? rowsOf(records, sheet)
          .filter((other) => other.dedupeKey === record.dedupeKey && other.rowNo !== record.rowNo && other.validationErrors.length > 0)
          .map((other) => ({ rowNo: record.rowNo, message: `同一条价格的第 ${other.rowNo} 行没有通过校验` }))
      : []
  return [
    ...record.validationErrors,
    ...siblings,
    ...commit.issues.filter((issue) => issue.sheet === sheet && issue.rowNo === record.rowNo).map(({ message }) => ({ rowNo: record.rowNo, message })),
  ]
}

export const buildPriceImportSummary = (parsed: PriceWorkbookParsed, records: PriceWorkbookRecords, commit: PriceCommitResult): PriceImportSummary => {
  const sheets = {} as Record<PriceSheet, PriceSheetSummary>
  const issues: ImportIssue[] = [...parsed.sheetIssues]
  for (const sheet of SHEETS) {
    const rows = rowsOf(records, sheet)
    // 「价格条目」里同一个物料占几行是一条：条数按去重键算，结果跟着第一行走
    const units = sheet === 'priceItems' ? [...new Set(rows.map((record) => record.dedupeKey))].map((key) => rows.find((record) => record.dedupeKey === key)!) : rows
    const outcomeOf = (record: NormalizedRecord<unknown>): PriceRowOutcome => commit.outcomes.get(record) ?? 'invalid'
    sheets[sheet] = {
      rows: rows.length,
      total: units.length,
      committed: units.filter((record) => outcomeOf(record) === 'committed').length,
      skipped: units.filter((record) => outcomeOf(record) === 'skipped').length,
      invalid: units.filter((record) => outcomeOf(record) === 'invalid').length,
    }
    for (const record of rows) {
      // 字段写成模板里的列名（写库时记下的问题没有字段，只带表名）
      for (const issue of issuesOf(record, sheet, commit, records)) {
        issues.push({ rowNo: issue.rowNo, field: `${SHEET_LABEL[sheet]}.${issue.field ? priceColumnLabel(sheet, issue.field) : ''}`, message: issue.message })
      }
    }
  }
  const sum = (key: 'total' | 'committed' | 'skipped' | 'invalid') => SHEETS.reduce((count, sheet) => count + sheets[sheet][key], 0)
  return {
    total: sum('total'),
    committed: sum('committed'),
    skipped: sum('skipped'),
    invalid: sum('invalid'),
    sheets,
    issues: issues.slice(0, ISSUE_LIMIT),
    warnings: commit.warnings.slice(0, WARNING_LIMIT),
  }
}

const writeStaging = async (
  payload: Payload,
  input: { importJobId: string; storedFileId: string; records: PriceWorkbookRecords; commit: PriceCommitResult },
) => {
  for (const sheet of SHEETS) {
    await mapInChunks(rowsOf(input.records, sheet), 200, async (record) => {
      const outcome = input.commit.outcomes.get(record) ?? 'invalid'
      await payload.create({
        collection: 'staging-price-records',
        data: {
          importJob: input.importJobId,
          sourceFile: input.storedFileId,
          rowNo: record.rowNo,
          rawPayload: record.raw,
          normalizedPayload: { sheet, ...(record.normalized as Record<string, unknown>) },
          validationStatus: outcome === 'committed' ? 'committed' : outcome === 'skipped' ? 'skipped' : 'invalid',
          validationErrors: issuesOf(record, sheet, input.commit, input.records),
          dedupeKey: `${SHEET_LABEL[sheet]}:${record.dedupeKey}`,
        },
        overrideAccess: true,
      })
    })
  }
}

export const processPriceImport = async (job: Job<AdminImportJobData>) => {
  const payload: Payload = await getPayloadClient()
  const { importJobId, storedFileId, triggeredBy } = job.data
  try {
    await markImportRunning(importJobId)
    const materialized = await materializeStoredFile(payload, storedFileId)
    const { tempFile } = materialized
    try {
      // 幂等：清掉上一次尝试留下的暂存。正式记录不删——写库只新增，重跑时已经写进去的会被认成「已存在」而跳过
      await payload.delete({ collection: 'staging-price-records', where: { importJob: { equals: importJobId } }, overrideAccess: true })

      const parsed = await priceDataImporter.parse(tempFile)
      // 一张表都没认出来（表名或表头对不上）时不当作「导入完成、0 行」：任务直接失败，并说明要哪些表。
      // 认出了其中几张就照常导入，没认出来的表列在任务结果的问题里
      if (SHEETS.every((sheet) => !parsed.sheets[sheet].found)) {
        throw new APIError(`文件里没有认识的工作表：至少要有「${SHEET_LABEL.priceLists}」「${SHEET_LABEL.priceItems}」「${SHEET_LABEL.exchangeRates}」中的一张，第一行是表头（可以先用「下载模板」拿一份）。`, 422)
      }
      const records = priceDataImporter.validate(priceDataImporter.normalize(parsed), { currencies: CURRENCIES, baseCurrency: BASE_CURRENCY })
      const commit = await commitPriceWorkbook(payload, records)
      await writeStaging(payload, { importJobId, storedFileId, records, commit })
      const summary = buildPriceImportSummary(parsed, records, commit)
      await markImportCompleted(importJobId, summary)

      // 审计记任务一条：写库时逐行的钩子关掉了（一次导入几千行）
      await recordAudit(payload, {
        actor: triggeredBy ?? null,
        module: 'quotation',
        action: 'import_price_data',
        targetType: 'import-jobs',
        targetId: importJobId,
        afterData: {
          priceLists: summary.sheets.priceLists.committed,
          priceItems: summary.sheets.priceItems.committed,
          exchangeRates: summary.sheets.exchangeRates.committed,
          skipped: summary.skipped,
          invalid: summary.invalid,
        },
        meta: { source: 'data-import' },
      })
      return summary
    } finally {
      await materialized.cleanup()
    }
  } catch (error) {
    await markImportFailed(importJobId, error, job.attemptsMade + 1)
    throw error
  }
}
