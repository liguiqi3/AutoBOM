import path from 'path'

import type ExcelJS from 'exceljs'

import {
  firstNumber,
  firstText,
  isPlaceholderText,
  normalizeNumber,
  normalizeText,
  summarizeRecords,
} from '../../shared/normalizers'
import { inputError } from '../../shared/inputError'
import { findHeaderRow, readWorkbook, worksheetToRecords } from '../../shared/excel'
import { getFileExtension, isSupportedWorkbookExtension } from '../../shared/workbookSupport'
import {
  extractPackageFromDescription,
  extractParameterHints,
  normalizeLegacyParameterText,
  normalizePackage,
} from '../../shared/paramExtract'
import type { ParameterPattern } from '../../shared/paramExtract'
import type { BomNormalizedRow, NormalizedRecord, ParsedRecord, ProbeResult } from '../../shared/types'

// 参数提示提取已抽到无依赖的 shared/paramExtract（浏览器端的正则预览复用同一份实现）；这里保持原有导出不变
export { extractParameterHints, normalizeLegacyParameterText } from '../../shared/paramExtract'
export type { ParameterPattern } from '../../shared/paramExtract'

export type BomParseOptions = {
  arrangement?: '行' | '列' | '列，有合并'
  // 以下由 bom-import-profiles（P1-03 导入配置）驱动：指定 sheet 与表头行，追加列头别名
  sheetName?: string
  headerRow?: number
  headerMappings?: BomHeaderMappings
}

// 字段族 → 额外列头别名（叠加在内置映射之前，客户特有列头无需改代码）
export type BomHeaderMappings = Partial<{
  manufacturerPN: string[]
  customerPN: string[]
  description: string[]
  category: string[]
  manufacturer: string[]
  supplier: string[]
  refdes: string[]
  qty: string[]
  package: string[]
  layer: string[]
  customerGrade: string[]
}>

const manufacturerPNHeaders = [
  '制造商零件编号',
  '制造商零件编号(第二页)',
  '厂商PN列',
  '厂商PN',
  '制造商PN',
  'MPN',
  'PN',
  'PN列',
  'PN1',
  'PN2',
  'PN3',
  'PN4',
  'ManufacturerPN',
  'ManufacturerPartNumber',
  'ManufacturerP/N',
]
const customerPNHeaders = ['客户编码', '客户料号', '客户PN', 'CustomerPN', 'PartNumber', 'mt_pn']
const descriptionHeaders = ['性能参数合并', '品牌/规格', '描述', 'Description', '物料描述', '规格型号', '性能参数', '性能参数列']
const categoryHeaders = ['类别识别结果', '类别', '类别列', 'Category']
const manufacturerHeaders = ['制造商', '制造商列', '制造厂名称', '制造厂名称(第二页)', 'Manufacturer']
const supplierHeaders = ['供应商', '供应商列', 'Supplier']
const refdesHeaders = ['位号', '位号列', 'RefDes', 'ReferenceDesignator', 'Designator']
const qtyHeaders = ['数量', '数量列', 'Qty', 'QTY', '用量', 'Quantity']
const packageHeaders = ['客户封装', '封装', '封装列', 'Package']
// 层：常见写法的精确表头（不带导入配置时按它认；配置了别名时以别名为准）。只收本身在说层或贴装面的，质量说明栏不收
const layerHeaders = ['PCB板层', '客户PCB板层', '所属PCB层', 'PCB层', 'PCB Layer', '层', '层别', '层号', '贴装层', '贴装面', '装配面', '面别', 'Layer', 'Side']
const customerGradeHeaders = ['客户物料等级', '物料等级']

const headerBase = (key: string) => key.replace(/__\d+$/, '')

// 读一格文字：空白、换行并成「|」；占位符（/、无、N/A、- 这些）当作没有填
const cleanText = (value: unknown): string | undefined => {
  const text = normalizeText(value)
    ?.replace(/\t|\r?\n/g, '|')
    .replace(/^~\s*/, '')
    .replace(/\s*~$/, '')
    .trim()
  if (!text || isPlaceholderText(text)) return undefined
  return text
}

const findTextByHeader = (row: Record<string, unknown>, matcher: (header: string) => boolean): string | undefined => {
  for (const [key, value] of Object.entries(row)) {
    const header = headerBase(key)
    if (!matcher(header)) continue
    const text = cleanText(value)
    if (text) return text
  }
  return undefined
}

const findTextsByHeader = (row: Record<string, unknown>, matcher: (header: string) => boolean): string[] => {
  const values: string[] = []
  for (const [key, value] of Object.entries(row)) {
    const header = headerBase(key)
    if (!matcher(header)) continue
    const text = cleanText(value)
    if (text) values.push(...splitPNs(text))
  }
  return [...new Set(values)]
}

const findJoinedTextsByHeader = (row: Record<string, unknown>, matcher: (header: string) => boolean): string | undefined => {
  const values: string[] = []
  for (const [key, value] of Object.entries(row)) {
    const header = headerBase(key)
    if (!matcher(header)) continue
    const text = cleanText(value)
    if (text) values.push(text)
  }
  return values.length > 0 ? values.join(' ') : undefined
}

const splitPNs = (value: string): string[] =>
  value
    .split(/\n|\||,|，|;/)
    .map((item) => item.replace(/["'‘’“”]/g, '').trim())
    .filter((item) => item.length > 0 && !isPlaceholderText(item))

const extractPNsFromStructuredText = (value?: string): string[] => {
  if (!value) return []
  const candidates: string[] = []
  const normalized = value.replace(/[“”]/g, '"').replace(/[‘’]/g, "'")
  const regex = /["']?(PN\d*|PN列|制造商PN|制造商零件编号)["']?\s*:\s*["']?([^"',}\n|]+)/gi
  for (const match of normalized.matchAll(regex)) candidates.push(...splitPNs(match[2]))
  return [...new Set(candidates)]
}

const manufacturerPNHeaderMatcher = (header: string) =>
  /^PN\d+$/i.test(header) ||
  /^(PN|PN列)$/i.test(header) ||
  // 性能参数+PN列：Aurora 等客户的“参数与 PN 组合列”；Supplier P/N：Aurora-B 样本英文供应商料号列
  /制造商.*(零件编号|PN)|厂商PN|MPN|供应商.*PN|性能参数.*PN列|(Supplier|Manufacturer).*(PartNumber|P\/?N)/i.test(header)

const customerPNHeaderMatcher = (header: string) =>
  !manufacturerPNHeaderMatcher(header) && /(客户.*(编码|料号|PN)|Customer.*PN|mt_pn|PartNumber)/i.test(header)

const descriptionHeaderMatcher = (header: string) => /(性能参数|品牌\/规格|描述|Description|规格型号)/i.test(header)

const refdesHeaderMatcher = (header: string) => /(位号|RefDes|ReferenceDesignator|Designator)/i.test(header)

const quantityHeaderMatcher = (header: string) => /(数量|Qty|QTY|用量|Quantity)/i.test(header)

const packageHeaderMatcher = (header: string) => /(客户封装|封装|Package)/i.test(header)

const inferDesignatorPrefix = (refdes?: string) => refdes?.match(/[A-Z]+/i)?.[0]?.toUpperCase()

// 描述里的拉丁文关键词按「词」匹配：前后不能紧挨着字母（数字可以，10uF、4.7mH 都算）
const keyword = (alternatives: string) => new RegExp(`(?<![a-z])(?:${alternatives})(?![a-z])`)

type CategoryPattern = readonly [RegExp, string]

const categoryOf = (patterns: readonly CategoryPattern[], description: string) =>
  patterns.find(([pattern]) => pattern.test(description))?.[1]

// 位号前缀是最强的信号：认得的前缀直接定类别
// （J3 不会因为描述里的 Micro-B 被当成集成电路，Q3 不会因为描述里写着「内置电阻」被当成电阻）
// RN、RA、RR 是排阻：描述里常常只写制造商和阻值（ROHM\RN 0603 4*100R），没有「电阻」两个字可认
const RESISTOR_PREFIXES = ['R', 'RN', 'RA', 'RR']
const categoryOfPrefix = (prefix?: string): string | undefined => {
  if (prefix && RESISTOR_PREFIXES.includes(prefix)) return '电阻类'
  if (prefix === 'C') return '电容类'
  if (prefix === 'L' || prefix === 'FB') return '电感类'
  if (prefix && ['D', 'ZD', 'LED', 'Q'].includes(prefix)) return '分立式'
  if (prefix === 'U' || prefix === 'IC') return '集成电路'
  if (prefix && ['J', 'P', 'CN', 'CON'].includes(prefix)) return '连接器'
  return undefined
}

// 认不出位号前缀时看描述，先找写明的器件种类，顺序照老规矩：电阻 → 电容 → 电感 → 分立 → 集成电路 → 连接器。
// 以前把位号和描述拼在一起做子串匹配：MHz 里的 mh 被当成电感、Micro 里的 ic 被当成集成电路、Sealed 里的 led 被当成分立器件
const categoryWords: readonly CategoryPattern[] = [
  [/电阻/, '电阻类'],
  [keyword('resistors?'), '电阻类'],
  [/电容/, '电容类'],
  [keyword('capacitors?'), '电容类'],
  [/电感|磁珠/, '电感类'],
  [keyword('inductors?|ferrite|beads?'), '电感类'],
  [/二极管|三极管/, '分立式'],
  [keyword('(?:[np]-?)?mosfets?|(?:[np]-?)?mos|bjts?|leds?|diodes?|transistors?'), '分立式'],
  [/芯片|集成电路/, '集成电路'],
  [keyword('ics?|mcus?|microcontrollers?'), '集成电路'],
  [/连接器|端子/, '连接器'],
  [keyword('connectors?'), '连接器'],
]

// 种类没写、只写了单位（10uF 25V、4.7mH、60Ω）：按单位归到阻容感，排在种类之后
// （磁珠的阻抗写成 60Ω，先看种类就不会把它当成电阻）
const categoryUnits: readonly CategoryPattern[] = [
  // 描述在比较前转成小写，大写的 Ω 会变成 ω：两种都要认
  [/Ω/i, '电阻类'],
  [keyword('ohms?'), '电阻类'],
  [keyword('(?:u|n|p|µ|μ)f'), '电容类'],
  [keyword('(?:u|µ|μ|m)h'), '电感类'],
]

// 不属于阻容感、分立、集成电路、连接器这几类的器件（晶振）：描述里出现的单位（负载电容 20pF）不能拿来推断
const nonCategoryPattern = /晶振|谐振器|crystal|resonator|oscillator/

const categoryOfDescription = (description: string): string | undefined => {
  const byWord = categoryOf(categoryWords, description)
  if (byWord) return byWord
  if (nonCategoryPattern.test(description)) return undefined
  return categoryOf(categoryUnits, description)
}

const inferCategory = (input: { rawCategory?: string; refdes?: string; description?: string }) => {
  if (input.rawCategory) return input.rawCategory
  const byPrefix = categoryOfPrefix(inferDesignatorPrefix(input.refdes))
  if (byPrefix) return byPrefix
  return categoryOfDescription((input.description || '').toLowerCase())
}

// 一行是不是 BOM 表头：含位号列，且含描述列或制造商 PN 列。parse 自动识别表头行与预览探测共用这一个判定
export const looksLikeBomHeader = (headers: string[]) =>
  headers.some((header) => refdesHeaderMatcher(header)) &&
  (headers.some((header) => descriptionHeaderMatcher(header)) || headers.some((header) => manufacturerPNHeaderMatcher(header)))

const hasCellValue = (value: unknown) => value !== null && value !== undefined && String(value).trim() !== ''

const fillDownWorksheet = (worksheet: ExcelJS.Worksheet, headerRow: number) => {
  for (let column = 1; column <= worksheet.actualColumnCount; column += 1) {
    let previous: unknown
    for (let row = headerRow + 1; row <= worksheet.actualRowCount; row += 1) {
      const cell = worksheet.getCell(row, column)
      if (!hasCellValue(cell.value) && hasCellValue(previous)) {
        cell.value = previous as ExcelJS.CellValue
        continue
      }
      if (hasCellValue(cell.value)) previous = cell.value
    }
  }
}

export const probe = async (filePath: string): Promise<ProbeResult> => {
  const ext = getFileExtension(path.basename(filePath))
  if (!isSupportedWorkbookExtension(ext)) {
    return { matched: false, reason: `不支持的 BOM 文件扩展名：${ext}` }
  }
  return { matched: true }
}

export const parse = async (filePath: string, options: BomParseOptions = {}): Promise<ParsedRecord[]> => {
  const workbook = await readWorkbook(filePath)
  const records: ParsedRecord[] = []
  const arrangement = options.arrangement || '列'

  // 导入配置指定 sheet 时只解析该 sheet；未指定则保持“客户BOM 优先 + 全 sheet 探测”
  if (options.sheetName) {
    const target = workbook.getWorksheet(options.sheetName)
    if (!target) throw inputError(`导入配置指定的工作表不存在：${options.sheetName}（可用：${workbook.worksheets.map((sheet) => sheet.name).join('、')}）`)
    const headerRow = options.headerRow ?? findHeaderRow(target, looksLikeBomHeader)
    if (headerRow) {
      if (arrangement === '列') fillDownWorksheet(target, headerRow)
      records.push(
        ...worksheetToRecords(target, headerRow).map((record) => ({
          ...record,
          raw: { ...record.raw, __sheetName: target.name, __arrangement: arrangement },
        })),
      )
    }
    return records
  }

  const customerBomWorksheet = workbook.getWorksheet('客户BOM')
  const worksheets = customerBomWorksheet
    ? [customerBomWorksheet, ...workbook.worksheets.filter((worksheet) => worksheet.id !== customerBomWorksheet.id)]
    : workbook.worksheets

  for (const worksheet of worksheets) {
    const headerRow = options.headerRow ?? findHeaderRow(worksheet, looksLikeBomHeader)
    if (!headerRow) continue
    if (arrangement === '列') fillDownWorksheet(worksheet, headerRow)
    records.push(
      ...worksheetToRecords(worksheet, headerRow).map((record) => ({
        ...record,
        raw: {
          ...record.raw,
          __sheetName: worksheet.name,
          __arrangement: arrangement,
        },
      })),
    )
  }

  return records
}

// 将客户配置的列头别名叠加到内置精确表（别名优先）与正则匹配器
const withAliases = (base: string[], extra?: string[]) =>
  extra && extra.length > 0 ? [...new Set([...extra.map((item) => item.trim()).filter(Boolean), ...base])] : base

const matcherWithAliases = (base: (header: string) => boolean, extra?: string[]) => {
  const aliases = (extra || []).map((item) => item.trim()).filter(Boolean)
  if (aliases.length === 0) return base
  return (header: string) => base(header) || aliases.includes(header)
}

export type BomNormalizeOptions = {
  headerMappings?: BomHeaderMappings
  // 运行期参数算子（regex_patterns 启用行）：内置提取未命中时按算子找片段再归一化
  parameterPatterns?: ParameterPattern[]
}

// 预处理规则（bom-import-profiles.preprocessRules）：重命名列头 + 按列做文本替换
export type BomPreprocessRules = {
  renameHeaders?: Record<string, string>
  cellReplacements?: Array<{ header: string; find: string; replace: string }>
}

// requiredFields 取值为标准化字段名（manufacturerPN/customerPartNumber/description/refdes/qty/packageRaw）
export type BomValidateOptions = {
  requiredFields?: string[]
}

const preprocessRecord = (raw: Record<string, unknown>, rules: BomPreprocessRules): Record<string, unknown> => {
  let entries = Object.entries(raw)
  if (rules.renameHeaders && Object.keys(rules.renameHeaders).length > 0) {
    entries = entries.map(([key, value]) => [rules.renameHeaders![key] ?? key, value])
  }
  if (rules.cellReplacements && rules.cellReplacements.length > 0) {
    entries = entries.map(([key, value]) => {
      const replacement = rules.cellReplacements!.find((item) => item.header === key)
      if (!replacement || typeof value !== 'string') return [key, value]
      return [key, value.split(replacement.find).join(replacement.replace)]
    })
  }
  return Object.fromEntries(entries)
}

// P1-03 预处理阶段：在 parse 与 normalize 之间按导入配置调整原始行
export const preprocess = (records: ParsedRecord[], rules: BomPreprocessRules = {}): ParsedRecord[] => {
  if (!rules.renameHeaders && !rules.cellReplacements) return records
  return records.map((record) => ({ ...record, raw: preprocessRecord(record.raw, rules) }))
}

export const normalize = (
  records: ParsedRecord[],
  options: BomNormalizeOptions = {},
): NormalizedRecord<BomNormalizedRow>[] => {
  const mappings = options.headerMappings || {}
  const manufacturerPNList = withAliases(manufacturerPNHeaders, mappings.manufacturerPN)
  const customerPNList = withAliases(customerPNHeaders, mappings.customerPN)
  const descriptionList = withAliases(descriptionHeaders, mappings.description)
  const categoryList = withAliases(categoryHeaders, mappings.category)
  const manufacturerList = withAliases(manufacturerHeaders, mappings.manufacturer)
  const supplierList = withAliases(supplierHeaders, mappings.supplier)
  const refdesList = withAliases(refdesHeaders, mappings.refdes)
  const qtyList = withAliases(qtyHeaders, mappings.qty)
  const packageList = withAliases(packageHeaders, mappings.package)
  const layerList = withAliases(layerHeaders, mappings.layer)
  const customerGradeList = withAliases(customerGradeHeaders, mappings.customerGrade)

  return records.map((record) => {
    const customerPartNumber =
      cleanText(firstText(record.raw, customerPNList)) ??
      findTextByHeader(record.raw, matcherWithAliases(customerPNHeaderMatcher, mappings.customerPN))
    const manufacturerPNText =
      cleanText(firstText(record.raw, manufacturerPNList)) ??
      findTextByHeader(record.raw, matcherWithAliases(manufacturerPNHeaderMatcher, mappings.manufacturerPN))
    const looseManufacturerPNs = findTextsByHeader(
      record.raw,
      matcherWithAliases(manufacturerPNHeaderMatcher, mappings.manufacturerPN),
    ).filter((value) => !value.includes(':') && !value.startsWith('{') && !value.startsWith('}'))
    const manufacturerPNs = [...extractPNsFromStructuredText(manufacturerPNText), ...looseManufacturerPNs]
    const manufacturerPN = manufacturerPNs[0] ?? splitPNs(manufacturerPNText || '')[0]
    const manufacturer =
      cleanText(firstText(record.raw, manufacturerList)) ??
      findTextByHeader(record.raw, (header) => /制造商|制造厂|Manufacturer/i.test(header))
    const supplier =
      cleanText(firstText(record.raw, supplierList)) ??
      findTextByHeader(record.raw, (header) => /供应商|Supplier/i.test(header))
    const description =
      cleanText(firstText(record.raw, descriptionList)) ??
      findJoinedTextsByHeader(record.raw, matcherWithAliases(descriptionHeaderMatcher, mappings.description))
    const refdes =
      cleanText(firstText(record.raw, refdesList)) ??
      findTextByHeader(record.raw, matcherWithAliases(refdesHeaderMatcher, mappings.refdes))
    const qty =
      firstNumber(record.raw, qtyList) ??
      normalizeNumber(findTextByHeader(record.raw, matcherWithAliases(quantityHeaderMatcher, mappings.qty)))
    const packageRaw =
      normalizePackage(firstText(record.raw, packageList)) ??
      normalizePackage(findTextByHeader(record.raw, matcherWithAliases(packageHeaderMatcher, mappings.package))) ??
      extractPackageFromDescription(description)
    const layer = firstText(record.raw, layerList)
    const customerGrade = firstText(record.raw, customerGradeList)
    const rawCategory =
      cleanText(firstText(record.raw, categoryList)) ??
      findTextByHeader(record.raw, (header) => /类别|Category/i.test(header))
    const category = inferCategory({ rawCategory, refdes, description })
    const designatorPrefix = inferDesignatorPrefix(refdes)
    const parameterSignature = normalizeLegacyParameterText(
      [packageRaw ? `封装:{ ${packageRaw} }` : '', description, manufacturerPNText ? `厂商PN: ${manufacturerPNText}` : '']
        .filter(Boolean)
        .join(' '),
    )
    const parameterHints = extractParameterHints({
      text: parameterSignature,
      category,
      packageRaw,
      patterns: options.parameterPatterns,
    })

    const normalized: BomNormalizedRow = {
      customerPartNumber,
      manufacturerPN,
      manufacturerPNs: manufacturerPNs.length > 0 ? manufacturerPNs : manufacturerPN ? [manufacturerPN] : [],
      manufacturer,
      supplier,
      description,
      refdes,
      qty,
      packageRaw,
      layer,
      customerGrade,
      normalizedData: {
        category,
        designatorPrefix,
        parameterSignature,
        parameterHints,
        manufacturerPNs: manufacturerPNs.length > 0 ? manufacturerPNs : manufacturerPN ? [manufacturerPN] : [],
        manufacturer,
        supplier,
        customerGrade,
        sourceSheet: cleanText(record.raw.__sheetName),
      },
    }

    return {
      ...record,
      normalized,
      dedupeKey: [refdes, customerPartNumber, manufacturerPN, description].filter(Boolean).join('|') || `row:${record.rowNo}`,
      validationErrors: [],
    }
  })
}

export const validate = (
  records: NormalizedRecord<BomNormalizedRow>[],
  options: BomValidateOptions = {},
): NormalizedRecord<BomNormalizedRow>[] =>
  records.map((record) => {
    const validationErrors = [...record.validationErrors]
    const hasMatchableField =
      record.normalized.manufacturerPN || record.normalized.description || record.normalized.customerPartNumber

    if (!hasMatchableField) {
      validationErrors.push({
        rowNo: record.rowNo,
        message: 'BOM 行缺少最小可匹配字段：制造商 PN、描述、客户编码至少需要一个',
      })
    }

    // 导入配置要求的必填字段（客户级严格校验）
    for (const field of options.requiredFields || []) {
      const value = (record.normalized as unknown as Record<string, unknown>)[field]
      if (value === undefined || value === null || String(value).trim() === '') {
        validationErrors.push({
          rowNo: record.rowNo,
          message: `导入配置要求字段必填，但该行为空：${field}`,
        })
      }
    }

    return { ...record, validationErrors }
  })

export const summarize = summarizeRecords

// ── 结构化 JSON 行（Headless API：外部系统直接给标准化字段的 BOM 行）──
// 不需要解析表格，但后面的 normalize / validate / summarize 要与 Excel 走同一条（参数提取、去重键、校验的口径一致）：
// 把字段名换成内置列头认得的英文列头，再交给同一条流水线。列头名取自上面各自的列表，bom.test.ts 有用例守住这层对应
export type JsonBomRowInput = {
  rowNo?: number | null
  refdes?: string | null
  customerPartNumber?: string | null
  manufacturerPN?: string | null
  description?: string | null
  packageRaw?: string | null
  qty?: number | null
  layer?: string | null
  // 外部系统给的行引用（例如 Odoo mrp.bom.line 的 id）：原样留在原始行数据里，导出结果时带回给调用方
  externalLineId?: string | null
}

export const jsonBomHeaderMap = {
  refdes: 'RefDes',
  customerPartNumber: 'CustomerPN',
  manufacturerPN: 'MPN',
  description: 'Description',
  packageRaw: 'Package',
  qty: 'Qty',
  layer: 'Layer',
} as const

export const fromJsonRows = (rows: JsonBomRowInput[]): ParsedRecord[] =>
  rows.map((row, index) => {
    const raw: Record<string, unknown> = {}
    for (const field of Object.keys(jsonBomHeaderMap) as Array<keyof typeof jsonBomHeaderMap>) {
      const header = jsonBomHeaderMap[field]
      const value = row[field]
      // 空串与 null 一样当成没给：留空键会让「按键取第一个非空值」的列头匹配多扫一遍
      if (value === null || value === undefined || value === '') continue
      raw[header] = value
    }
    if (row.externalLineId) raw.externalLineId = String(row.externalLineId)
    const rowNo = Number(row.rowNo)
    return { rowNo: Number.isInteger(rowNo) && rowNo > 0 ? rowNo : index + 1, raw }
  })

export const bomImporter = {
  probe,
  parse,
  preprocess,
  normalize,
  validate,
  summarize,
  fromJsonRows,
}

export { previewBomFile, probeWorkbook, type BomPreviewResult, type BomPreviewRow, type BomPreviewSheet } from './preview'
