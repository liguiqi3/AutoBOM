import path from 'path'

import { abMaterialCodeOf, normalizeFeeCode, normalizeProcessCategory, packageFamilyOf } from '@autobom/core'

import { firstText, summarizeRecords, totalCostOrNull } from '../../shared/normalizers'
import { MATERIAL_FEE_CODE_HEADERS, MATERIAL_INSTALLATION_HEADERS, MATERIAL_TOTAL_COST_HEADER } from '../../shared/materialColumns'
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
    // 物料库对外只用 AB 编号（清单第 194 节）：工作簿的「物料编号 / 物料编码 / MaterialCode」原文留在
    // sourceMaterialCode，materialCode 换成 AB 编号（规则见 @autobom/core 的 abMaterialCodeOf）。
    // 纯数字与已是 AB 编号的原文换得出；其它原文规则给不出，导入器是纯函数、查不了库，materialCode 留空，
    // 由 validate 按下面同一条「缺少物料编码」拦下（能查库的快速导入路径会对这种行分配 AB9 顺序号）
    const sourceMaterialCode = firstText(record.raw, ['物料编号', '物料编码', 'MaterialCode']) ?? ''
    const materialCode = (sourceMaterialCode && abMaterialCodeOf(sourceMaterialCode)) || ''
    const normalizedName = firstText(record.raw, ['物料名称(第二页)', '物料名称', '标准名称', 'MaterialName']) ?? ''
    const manufacturerPN = firstText(record.raw, ['制造商零件编号', '厂商PN列', '制造商PN', 'MPN'])
    // 加工费与成本（第 197 节 A 路）：三个列名的候选清单与总成本的读法用 shared 的同一份，归一规则用
    // @autobom/core 的同一份，不在这里另写
    const defaultPackage = firstText(record.raw, ['封装', '客户封装', 'Package'])
    const installation = firstText(record.raw, [...MATERIAL_INSTALLATION_HEADERS])
    const processingFeeCodeRaw = firstText(record.raw, [...MATERIAL_FEE_CODE_HEADERS])

    return {
      ...record,
      normalized: {
        materialCode,
        sourceMaterialCode: sourceMaterialCode || undefined,
        normalizedName,
        category: firstText(record.raw, ['物料组(第三页)', '类别识别结果', '类别', 'Category']),
        manufacturer: firstText(record.raw, ['制造厂名称(第二页)', '制造厂名称', 'Manufacturer']),
        manufacturerPN,
        defaultPackage,
        lifecycleStatus: firstText(record.raw, ['生命周期阶段', 'Lifecycle']) ?? 'unknown',
        installation,
        processCategory: normalizeProcessCategory(installation),
        packageFamily: packageFamilyOf(defaultPackage).family,
        processingFeeCode: { raw: processingFeeCodeRaw ?? '', key: normalizeFeeCode(processingFeeCodeRaw) },
        libraryTotalCost: totalCostOrNull(record.raw[MATERIAL_TOTAL_COST_HEADER]),
        rawParameters: record.raw,
      },
      // 去重仍按工作簿原文：两行原文相同才是同一只物料
      dedupeKey: sourceMaterialCode || manufacturerPN || `row:${record.rowNo}`,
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
