import path from 'path'

import { firstText, summarizeRecords } from '../../shared/normalizers'
import { readWorkbook, worksheetToRecords } from '../../shared/excel'
import { getFileExtension, isSupportedWorkbookExtension } from '../../shared/workbookSupport'
import type { MaterialNormalizedRow, NormalizedRecord, ParsedRecord, ProbeResult } from '../../shared/types'

export const probe = async (filePath: string): Promise<ProbeResult> => {
  const ext = getFileExtension(path.basename(filePath))
  if (!isSupportedWorkbookExtension(ext)) return { matched: false, reason: `不支持的物料库文件扩展名：${ext}` }
  return { matched: true }
}

export const parse = async (filePath: string): Promise<ParsedRecord[]> => {
  const workbook = await readWorkbook(filePath)
  const worksheet = workbook.worksheets[0]
  if (!worksheet) return []
  return worksheetToRecords(worksheet, 1)
}

export const normalize = (records: ParsedRecord[]): NormalizedRecord<MaterialNormalizedRow>[] =>
  records.map((record) => {
    const materialCode = firstText(record.raw, ['物料编号', '物料编码', 'MaterialCode']) ?? ''
    const normalizedName = firstText(record.raw, ['物料名称(第二页)', '物料名称', '标准名称', 'MaterialName']) ?? ''
    const manufacturerPN = firstText(record.raw, ['制造商零件编号', '厂商PN列', '制造商PN', 'MPN'])

    return {
      ...record,
      normalized: {
        materialCode,
        normalizedName,
        category: firstText(record.raw, ['物料组(第三页)', '类别识别结果', '类别', 'Category']),
        manufacturer: firstText(record.raw, ['制造厂名称(第二页)', '制造厂名称', 'Manufacturer']),
        manufacturerPN,
        defaultPackage: firstText(record.raw, ['封装', '客户封装', 'Package']),
        lifecycleStatus: firstText(record.raw, ['生命周期阶段', 'Lifecycle']) ?? 'unknown',
        rawParameters: record.raw,
      },
      dedupeKey: materialCode || manufacturerPN || `row:${record.rowNo}`,
      validationErrors: [],
    }
  })

export const validate = (
  records: NormalizedRecord<MaterialNormalizedRow>[],
): NormalizedRecord<MaterialNormalizedRow>[] =>
  records.map((record) => {
    const validationErrors = [...record.validationErrors]
    if (!record.normalized.materialCode) {
      validationErrors.push({ rowNo: record.rowNo, field: 'materialCode', message: '缺少物料编码' })
    }
    if (!record.normalized.normalizedName) {
      validationErrors.push({ rowNo: record.rowNo, field: 'normalizedName', message: '缺少物料名称' })
    }
    return { ...record, validationErrors }
  })

export const summarize = summarizeRecords

export const materialsImporter = {
  probe,
  parse,
  normalize,
  validate,
  summarize,
}
