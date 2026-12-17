import path from 'path'

import { firstText, summarizeRecords } from '../../shared/normalizers'
import { readWorkbook, worksheetToRecords } from '../../shared/excel'
import { getFileExtension, isSupportedWorkbookExtension } from '../../shared/workbookSupport'
import type { NormalizedRecord, ParsedRecord, ProbeResult, TruthNormalizedRow } from '../../shared/types'

export const probe = async (filePath: string): Promise<ProbeResult> => {
  const ext = getFileExtension(path.basename(filePath))
  if (!isSupportedWorkbookExtension(ext)) return { matched: false, reason: `不支持的真值表文件扩展名：${ext}` }
  return { matched: true }
}

export const parse = async (filePath: string): Promise<ParsedRecord[]> => {
  const workbook = await readWorkbook(filePath)
  const worksheet = workbook.worksheets[0]
  if (!worksheet) return []
  return worksheetToRecords(worksheet, 1)
}

export const normalize = (records: ParsedRecord[]): NormalizedRecord<TruthNormalizedRow>[] =>
  records.map((record) => {
    const clientName = firstText(record.raw, ['客户名'])
    const refdesPattern = firstText(record.raw, ['位号RE', '位号'])
    const category = firstText(record.raw, ['类别确认', '类别识别结果', '类别'])
    const packageName = firstText(record.raw, ['封装', '客户封装'])
    // 可选的一列：写物料编码，或物料库里只对应一只物料的制造商 PN。换成物料要查物料库，
    // 在应用的导入服务里做（apps/web 的 conversion 模块）；这里只把写的原文留下
    const expectedMaterialText = firstText(record.raw, ['期望物料', '期望物料编码'])
    const inputSignature = [clientName, refdesPattern, category, packageName].filter(Boolean).join('|')

    return {
      ...record,
      normalized: {
        inputSignature,
        category,
        package: packageName,
        expectedParams: record.raw,
        notes: firstText(record.raw, ['备注']),
        // 没有这一列（或这一格是空的）时不带这个键：归一化的数据里不留空的占位
        ...(expectedMaterialText ? { expectedMaterialText } : {}),
      },
      dedupeKey: inputSignature || `row:${record.rowNo}`,
      validationErrors: [],
    }
  })

export const validate = (
  records: NormalizedRecord<TruthNormalizedRow>[],
): NormalizedRecord<TruthNormalizedRow>[] =>
  records.map((record) => {
    const validationErrors = [...record.validationErrors]
    if (!record.normalized.inputSignature) {
      validationErrors.push({ rowNo: record.rowNo, field: 'inputSignature', message: '缺少真值输入签名' })
    }
    return { ...record, validationErrors }
  })

export const summarize = summarizeRecords

export const truthRecordsImporter = {
  probe,
  parse,
  normalize,
  validate,
  summarize,
}
