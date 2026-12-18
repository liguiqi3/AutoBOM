import { z } from 'zod'

import type { ParsedRecord } from './types'

// 结构化 BOM 导入规格（v0.18.0，BOM 转化自定义第二段）：描述「一份客户 BOM 怎么被读成行」。
// 这是 bom-import-profiles 上原有五个 JSON 列（sheetRules / headerMappings / rowStartRules / requiredFields /
// preprocessRules）的升级版：旧的写法原样兼容，新写法多出行过滤、列拼接回退、正则清洗与推导字段。
// 零 Node / ExcelJS 依赖：Worker 的导入链路、上传前的实时预览与工作台的设计器共用这一份。

export const IMPORT_SPEC_VERSION = 1 as const

// 标准字段全集：列映射的目标、必填字段的可选值、设计器的下拉框共用这一份
export const IMPORT_TARGET_FIELDS = [
  'manufacturerPN',
  'customerPN',
  'description',
  'category',
  'manufacturer',
  'supplier',
  'refdes',
  'qty',
  'package',
  'layer',
  'customerGrade',
] as const
export type ImportTargetField = (typeof IMPORT_TARGET_FIELDS)[number]

export const IMPORT_FIELD_LABELS: Record<ImportTargetField, { zh: string; en: string }> = {
  manufacturerPN: { zh: '制造商 PN', en: 'Manufacturer PN' },
  customerPN: { zh: '客户编码 / 料号', en: 'Customer PN' },
  description: { zh: '描述 / 规格参数', en: 'Description / parameters' },
  category: { zh: '类别', en: 'Category' },
  manufacturer: { zh: '制造商', en: 'Manufacturer' },
  supplier: { zh: '供应商', en: 'Supplier' },
  refdes: { zh: '位号', en: 'RefDes' },
  qty: { zh: '数量', en: 'Quantity' },
  package: { zh: '封装', en: 'Package' },
  layer: { zh: 'PCB 板层', en: 'PCB layer' },
  customerGrade: { zh: '客户物料等级', en: 'Customer grade' },
}

// 一条列映射：目标字段 ← 多个原始列按顺序取第一个非空的（拼接模式则用连接符合成一段），可选正则清洗
const headerRegex = /^[\s\S]{1,200}$/
export const importColumnMappingSchema = z.object({
  id: z.string().trim().min(1).max(64),
  target: z.enum(IMPORT_TARGET_FIELDS),
  // 优先级从高到低；与内置的列头别名叠加（别名优先于内置正则匹配）
  sources: z.array(z.string().regex(headerRegex)).min(1, '至少选择一个原始列').max(10),
  // concat：把全部来源列合成一段；priority：按顺序取第一个非空值（默认）
  mode: z.enum(['priority', 'concat']).optional(),
  joiner: z.string().max(10).optional(),
  // 清洗：find 必填（正则），replace 可空（即删除匹配内容）
  find: z.string().max(400).optional(),
  replace: z.string().max(400).optional(),
  // 空值时的固定回退
  fallback: z.string().max(200).optional(),
})

// 行过滤：命中任意一条规则的行被跳过（不进暂存、不进正式行）
export const IMPORT_ROW_FILTER_TYPES = ['always', 'empty_columns', 'contains', 'regex', 'dnp'] as const
export type ImportRowFilterType = (typeof IMPORT_ROW_FILTER_TYPES)[number]

export const importRowFilterSchema = z.object({
  id: z.string().trim().min(1).max(64),
  // always：来源列全部为空时跳过；empty_columns：指定列全部为空；contains：任一来源列包含关键字（忽略大小写）；
  // regex：任一来源列匹配正则；dnp：来源列命中 DNP / NC / 不贴 / 不装 等不贴件标记
  type: z.enum(IMPORT_ROW_FILTER_TYPES),
  sources: z.array(z.string().regex(headerRegex)).max(10).optional(),
  // contains 的关键字（多个用竖线分开）或 regex 的表达式
  value: z.string().max(400).optional(),
})

// 推导字段：从其它列算出来的值。refdes_count：位号按分隔符拆开后的个数（按位号推导用量）
export const IMPORT_DERIVED_TYPES = ['refdes_count', 'constant'] as const
export type ImportDerivedType = (typeof IMPORT_DERIVED_TYPES)[number]

export const importDerivedFieldSchema = z.object({
  id: z.string().trim().min(1).max(64),
  type: z.enum(IMPORT_DERIVED_TYPES),
  target: z.enum(IMPORT_TARGET_FIELDS),
  source: z.string().regex(headerRegex).optional(),
  value: z.string().max(200).optional(),
})

const cellRegexSchema = z
  .string()
  .max(400)
  .optional()
  .refine(
    (value) => {
      if (!value) return true
      try {
        return new RegExp(value) instanceof RegExp
      } catch {
        return false
      }
    },
    { message: '正则表达式不合法。' },
  )

export const importSpecSchema = z.object({
  version: z.literal(IMPORT_SPEC_VERSION).default(IMPORT_SPEC_VERSION),
  sheet: z
    .object({
      // 名称（精确匹配）或正则；都为空时沿用内置的「客户BOM 优先 + 全 sheet 探测」
      name: z.string().trim().max(100).optional(),
      pattern: cellRegexSchema,
      // 表头行号；为空时自动识别
      headerRow: z.number().int().min(1).max(200).optional(),
      // 数据从表头行之后第几行开始（默认 1 = 紧接表头）
      dataOffset: z.number().int().min(1).max(50).optional(),
    })
    .optional(),
  arrangement: z.enum(['行', '列', '列，有合并']).optional(),
  columns: z.array(importColumnMappingSchema).max(40).optional(),
  // 字段级别的必填：这些标准字段为空的行标为 invalid
  requiredFields: z.array(z.enum(IMPORT_TARGET_FIELDS)).max(11).optional(),
  rowFilters: z.array(importRowFilterSchema).max(30).optional(),
  derivedFields: z.array(importDerivedFieldSchema).max(20).optional(),
  // 旧的预处理写法（renameHeaders / cellReplacements）原样保留，与 columns 叠加生效
  preprocessRules: z
    .object({
      renameHeaders: z.record(z.string(), z.string()).optional(),
      cellReplacements: z.array(z.object({ header: z.string(), find: z.string(), replace: z.string() })).optional(),
    })
    .optional(),
})

export type ImportColumnMapping = z.infer<typeof importColumnMappingSchema>
export type ImportRowFilter = z.infer<typeof importRowFilterSchema>
export type ImportDerivedField = z.infer<typeof importDerivedFieldSchema>
export type ImportSpec = z.infer<typeof importSpecSchema>

// ── 旧写法 → 新规格的兼容转换 ──

export type LegacyImportProfileFields = {
  sheetRules?: unknown
  headerMappings?: unknown
  rowStartRules?: unknown
  requiredFields?: unknown
  preprocessRules?: unknown
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

const asStringArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.trim() !== '') : []

// 把旧的五个 JSON 列翻译成规格：列头别名 → priority 列映射；sheet / 表头行 → sheet；其余原样带过
export const legacyProfileToSpec = (legacy: LegacyImportProfileFields): ImportSpec => {
  const sheetRules = asRecord(legacy.sheetRules)
  const rowStartRules = asRecord(legacy.rowStartRules)
  const headerMappings = asRecord(legacy.headerMappings)
  const columns: ImportColumnMapping[] = []
  for (const target of IMPORT_TARGET_FIELDS) {
    const aliases = asStringArray(headerMappings[target])
    if (aliases.length > 0) columns.push({ id: `legacy_${target}`, target, sources: aliases, mode: 'priority' })
  }
  const headerRow = typeof rowStartRules.headerRow === 'number' && rowStartRules.headerRow > 0 ? rowStartRules.headerRow : undefined
  const dataOffset = typeof rowStartRules.dataOffset === 'number' && rowStartRules.dataOffset >= 1 ? rowStartRules.dataOffset : undefined
  const sheetName = typeof sheetRules.sheetName === 'string' && sheetRules.sheetName.trim() ? sheetRules.sheetName.trim() : undefined
  const sheetPattern = typeof sheetRules.sheetPattern === 'string' && sheetRules.sheetPattern.trim() ? sheetRules.sheetPattern.trim() : undefined

  const requiredFields = Array.isArray(legacy.requiredFields)
    ? legacy.requiredFields.filter((item): item is ImportTargetField => typeof item === 'string' && (IMPORT_TARGET_FIELDS as readonly string[]).includes(item))
    : undefined
  const preprocess = legacy.preprocessRules
  const preprocessRules = preprocess && typeof preprocess === 'object'
    ? ({
        ...(asRecord(preprocess).renameHeaders ? { renameHeaders: asRecord(asRecord(preprocess).renameHeaders) as Record<string, string> } : {}),
        ...(Array.isArray(asRecord(preprocess).cellReplacements) ? { cellReplacements: asRecord(preprocess).cellReplacements as never } : {}),
      } as ImportSpec['preprocessRules'])
    : undefined

  return {
    version: IMPORT_SPEC_VERSION,
    ...(sheetName || sheetPattern || headerRow || dataOffset
      ? { sheet: { ...(sheetName ? { name: sheetName } : {}), ...(sheetPattern ? { pattern: sheetPattern } : {}), ...(headerRow ? { headerRow } : {}), ...(dataOffset ? { dataOffset } : {}) } }
      : {}),
    ...(columns.length > 0 ? { columns } : {}),
    ...(requiredFields && requiredFields.length > 0 ? { requiredFields } : {}),
    ...(preprocessRules && Object.keys(preprocessRules).length > 0 ? { preprocessRules } : {}),
  }
}

// 规格里用户自己写的正则可能在运行期才暴露问题（例如回溯过长）：编译失败时按「不匹配」处理并记一条提示
type Compiled = { regex: RegExp | null; error?: string }
const compileRegex = (pattern: string | undefined): Compiled => {
  if (!pattern) return { regex: null }
  try {
    return { regex: new RegExp(pattern, 'i') }
  } catch (error) {
    return { regex: null, error: error instanceof Error ? error.message : String(error) }
  }
}

const cellText = (value: unknown): string => {
  if (value === null || value === undefined) return ''
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString()
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    if (Array.isArray(record.richText)) return record.richText.map((part) => (part && typeof part === 'object' ? String((part as { text?: unknown }).text ?? '') : '')).join('')
    if ('result' in record) return cellText(record.result)
    if ('text' in record) return String(record.text ?? '')
    if ('hyperlink' in record && 'display' in record) return String(record.display ?? '')
    return String(value)
  }
  return String(value)
}

const isEmptyCell = (value: unknown) => cellText(value).trim() === ''

// ── 行过滤 ──

const DNP_PATTERN = /(^|[^a-z])(dnp|dnpm|nc|n\/c|not[ _-]?fitted|not[ _-]?placed|不贴|不装|不焊接|缺省|预留)([^a-z]|$)/i

export type RowFilterVerdict = { skip: boolean; filterId?: string }

// 一条规则是否命中；返回命中的规则 ID（便于预览里告诉用户「因为哪条规则被跳过」）
export const matchRowFilter = (raw: Record<string, unknown>, filter: ImportRowFilter): boolean => {
  const sources = filter.sources ?? []
  switch (filter.type) {
    case 'always':
      return true
    case 'empty_columns': {
      // 来源列在这一行里一个都没出现（表里根本没这几列）时不算命中，否则「空列」规则会退化成「全部跳过」
      const present = sources.filter((key) => Object.prototype.hasOwnProperty.call(raw, key))
      return present.length > 0 && present.every((key) => isEmptyCell(raw[key]))
    }
    case 'contains': {
      const keywords = (filter.value || '')
        .split('|')
        .map((item) => item.trim().toLowerCase())
        .filter(Boolean)
      if (keywords.length === 0) return false
      const targets = sources.length > 0 ? sources : Object.keys(raw)
      return targets.some((key) => {
        const text = cellText(raw[key]).toLowerCase()
        return keywords.some((keyword) => text.includes(keyword))
      })
    }
    case 'regex': {
      const { regex } = compileRegex(filter.value)
      if (!regex) return false
      const targets = sources.length > 0 ? sources : Object.keys(raw)
      return targets.some((key) => regex.test(cellText(raw[key])))
    }
    case 'dnp': {
      const targets = sources.length > 0 ? sources : Object.keys(raw)
      return targets.some((key) => {
        const text = cellText(raw[key]).trim()
        return text.length > 0 && text.length <= 40 && DNP_PATTERN.test(text)
      })
    }
    default:
      return false
  }
}

export const verdictOfRow = (raw: Record<string, unknown>, filters: ImportRowFilter[] | undefined): RowFilterVerdict => {
  for (const filter of filters ?? []) {
    if (matchRowFilter(raw, filter)) return { skip: true, filterId: filter.id }
  }
  return { skip: false }
}

// ── 列映射 ──

const REFDES_SPLIT = /[\s,;，；、|\/]+/

const splitRefdes = (value: string): string[] =>
  value
    .split(REFDES_SPLIT)
    .map((item) => item.trim())
    .filter(Boolean)

// 按位号推数量时的常见写法：R1-R5、R1~R5、R1…R5 展开；不展开时 R1-R5 只算 1 个
const expandRefdesRange = (token: string): number => {
  const match = token.match(/^([A-Za-z]+_?)(\d+)\s*[-~…]\s*(?:\1)?(\d+)$/i)
  if (!match) return 1
  const from = Number(match[2])
  const to = Number(match[3])
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from || to - from > 500) return 1
  return to - from + 1
}

export const countRefdes = (value: string): number => {
  if (!value.trim()) return 0
  return splitRefdes(value).reduce((sum, token) => sum + expandRefdesRange(token), 0)
}

// 取一列的值：priority 取第一个非空来源；concat 用连接符合成。再按 find → replace 做正则清洗，空了用 fallback
export const resolveColumnMapping = (raw: Record<string, unknown>, mapping: ImportColumnMapping): string => {
  const { regex } = compileRegex(mapping.find)
  const pick = (key: string) => {
    const text = cellText(raw[key]).trim()
    if (!text) return ''
    if (regex) return text.replace(regex, mapping.replace ?? '')
    return text
  }
  let value = ''
  if (mapping.mode === 'concat') {
    const parts = mapping.sources.map((key) => cellText(raw[key]).trim()).filter(Boolean)
    value = parts.join(mapping.joiner ?? ' ')
    if (regex) value = value.replace(regex, mapping.replace ?? '')
  } else {
    for (const key of mapping.sources) {
      const text = pick(key)
      if (text) {
        value = text
        break
      }
    }
  }
  return value.trim() || (mapping.fallback ?? '')
}

// 标准字段对应的「内置列头名」：列映射的结果写到这些键上，normalize 阶段的内置表就能直接读到。
// 旧写法的 headerMappings 就是往这些内置表里追加别名，所以写到内置表的第一个列头名上最稳妥
export const IMPORT_TARGET_KEY: Record<ImportTargetField, string> = {
  manufacturerPN: '制造商零件编号',
  customerPN: '客户编码',
  description: '性能参数合并',
  category: '类别识别结果',
  manufacturer: '制造商',
  supplier: '供应商',
  refdes: '位号',
  qty: '数量',
  package: '客户封装',
  layer: 'PCB板层',
  customerGrade: '客户物料等级',
}

export type ImportSpecApplyResult = {
  records: ParsedRecord[]
  skipped: Array<{ rowNo: number; filterId: string }>
  // 用户正则编译失败之类的提示（不影响导入，但预览里要给人看）
  warnings: string[]
}

// ── 主入口：对解析出来的原始行套用规格 ──
// 顺序：旧预处理（重命名 / 文本替换）→ 行过滤 → 列映射 → 推导字段。
// 写回 raw 时不覆盖来源列本身：结果写到标准键上（已有同名列且值不同时追加到 __spec 命名空间，由 normalize 的映射读取）
export const applyImportSpec = (records: ParsedRecord[], spec: ImportSpec | undefined): ImportSpecApplyResult => {
  const warnings: string[] = []
  if (!spec) return { records, skipped: [], warnings }
  const preprocess = spec.preprocessRules
  const renameHeaders = preprocess?.renameHeaders && Object.keys(preprocess.renameHeaders).length > 0 ? preprocess.renameHeaders : undefined
  const cellReplacements = preprocess?.cellReplacements && preprocess.cellReplacements.length > 0 ? preprocess.cellReplacements : undefined

  // 规格里的正则先全部编译一遍，坏的记成提示（运行时按不匹配处理）
  for (const filter of spec.rowFilters ?? []) {
    if (filter.type === 'regex') {
      const compiled = compileRegex(filter.value)
      if (!compiled.regex) warnings.push(`行过滤规则 ${filter.id} 的正则不合法，已忽略。`)
    }
  }
  for (const column of spec.columns ?? []) {
    if (column.find) {
      const compiled = compileRegex(column.find)
      if (!compiled.regex) warnings.push(`列「${IMPORT_FIELD_LABELS[column.target].zh}」的清洗正则不合法，已忽略。`)
    }
  }

  const skipped: ImportSpecApplyResult['skipped'] = []
  const out: ParsedRecord[] = []

  for (const record of records) {
    let raw: Record<string, unknown> = { ...record.raw }

    if (renameHeaders) {
      raw = Object.fromEntries(Object.entries(raw).map(([key, value]) => [renameHeaders[key] ?? key, value]))
    }
    if (cellReplacements) {
      raw = Object.fromEntries(
        Object.entries(raw).map(([key, value]) => {
          const replacement = cellReplacements.find((item) => item.header === key)
          if (!replacement || typeof value !== 'string') return [key, value]
          return [key, value.split(replacement.find).join(replacement.replace)]
        }),
      )
    }

    // 行过滤看的是清洗前（旧预处理之后）的值；__sheetName / __arrangement 是内部键，不参与「全部为空」判断
    const visibleKeys = Object.keys(raw).filter((key) => !key.startsWith('__'))
    const probe = visibleKeys.length > 0 ? raw : {}
    const verdict = verdictOfRow(probe, spec.rowFilters)
    if (verdict.skip && verdict.filterId) {
      skipped.push({ rowNo: record.rowNo, filterId: verdict.filterId })
      continue
    }

    // 列映射的结果先攒到 __spec 命名空间（不直接覆盖来源列）；materializeSpecValues 再把它们落到标准键上。
    // 不直接写标准键的原因：客户自己的表头可能恰好叫「数量」，直接覆盖会让后面的列映射读到被改过的值
    const specValues: Record<string, string> = {}
    for (const mapping of spec.columns ?? []) {
      const value = resolveColumnMapping(raw, mapping)
      if (value) specValues[mapping.target] = value
    }
    for (const derived of spec.derivedFields ?? []) {
      if (derived.type === 'refdes_count') {
        const source = derived.source ? cellText(raw[derived.source]).trim() : cellText(specValues.refdes ?? raw[IMPORT_TARGET_KEY.refdes]).trim()
        const count = countRefdes(source)
        if (count > 0) specValues[derived.target] = String(count)
      } else if (derived.type === 'constant' && derived.value !== undefined) {
        specValues[derived.target] = derived.value
      }
    }

    if (Object.keys(specValues).length > 0) raw = { ...raw, __spec: specValues }
    out.push({ ...record, raw })
  }

  return { records: out, skipped, warnings }
}

// normalize 之前把 __spec 里的值落到标准键上（normalize 读的是内置列头名，不认识 __spec）。
// 与 applyImportSpec 配对使用；没有 __spec 的行原样返回
export const materializeSpecValues = (records: ParsedRecord[]): ParsedRecord[] =>
  records.map((record) => {
    const spec = asRecord(record.raw.__spec)
    if (Object.keys(spec).length === 0) return record
    const raw: Record<string, unknown> = { ...record.raw }
    delete raw.__spec
    for (const [target, value] of Object.entries(spec)) {
      const key = IMPORT_TARGET_KEY[target as ImportTargetField]
      if (key) raw[key] = value
    }
    return { ...record, raw }
  })

// 「层」这一列的表头：表头本身在说层或贴装面才算（层 / 板层 / 层别 / Layer / Side……）。带「是否 / 正确 / 检查」这类字样的是
// 质量说明栏——例如「器件分层是否正确（顶层插件、底层插件……）」，认成层会把整段说明文字当成层写进行里（清单第 193 节）
const layerHeaderPattern = /层|layer|\bsides?\b|贴装面|装配面|面别/i
const noteHeaderPattern = /是否|正确|错误|检查|确认|判断|核对|备注|说明/
const isLayerHeader = (header: string): boolean => layerHeaderPattern.test(header) && !noteHeaderPattern.test(header)

// 上传前预览时建议配置：按表头给每个标准字段挑最像的列（与 normalize 的内置匹配器同一套口径）
export const suggestColumnsFromHeaders = (headers: string[]): ImportColumnMapping[] => {
  const rules: Array<[ImportTargetField, ...Array<RegExp | ((header: string) => boolean)>]> = [
    ['refdes', /位号|refdes|referenceDesignator|designator/i],
    ['qty', /数量|qty|用量|quantity/i],
    // 内置匹配器只认「厂商PN / 制造商零件编号」这类写法；推荐规则再放宽到「厂商料号 / 供应商料号 / 零件号」等常见表头
    ['manufacturerPN', /^PN\d+$|^(PN|PN列)$/i, /(制造商|厂商|供应|生产).*(零件编号|料号|料盘号|零件号|PN|PartNumber|P\/?N)|^MPN$|性能参数.*PN列|(Supplier|Manufacturer).*(PartNumber|P\/?N)/i],
    // 「客户料号 / 客户物料号」要先于上一条排除：上一条放宽后「物料号」也会被它命中
    ['customerPN', /客户.*(编码|料号|物料号|PN)|Customer.*PN|mt_pn|PartNumber/i],
    ['description', /性能参数|品牌\/规格|描述|Description|规格型号/i],
    ['category', /类别|Category/i],
    ['manufacturer', /制造商|制造厂|Manufacturer/i],
    ['supplier', /供应商|Supplier/i],
    ['package', /客户封装|封装|Package/i],
    ['layer', isLayerHeader],
    ['customerGrade', /客户物料等级|物料等级/i],
  ]
  const used = new Set<string>()
  const mappings: ImportColumnMapping[] = []
  // 客户料号先判：它的表头（如「客户物料号」）在放宽后的制造商 PN 规则里也会命中，先到先得
  const ordered = [...rules].sort((a, b) => (a[0] === 'customerPN' ? -1 : b[0] === 'customerPN' ? 1 : 0))
  for (const [target, ...patterns] of ordered) {
    const hit = headers.find((header) => !used.has(header) && patterns.some((pattern) => (pattern instanceof RegExp ? pattern.test(header) : pattern(header))))
    if (hit) {
      used.add(hit)
      mappings.push({ id: `auto_${target}`, target, sources: [hit], mode: 'priority' })
    }
  }
  // 输出按标准字段的固定顺序排列，与设计器的下拉顺序一致
  return IMPORT_TARGET_FIELDS.map((field) => mappings.find((mapping) => mapping.target === field)).filter((m): m is ImportColumnMapping => Boolean(m))
}

export const isImportTargetField = (value: unknown): value is ImportTargetField =>
  typeof value === 'string' && (IMPORT_TARGET_FIELDS as readonly string[]).includes(value)

// 给设计器用的「空规格」：打开新建页时的起点
export const emptyImportSpec = (): ImportSpec => ({ version: IMPORT_SPEC_VERSION })

export const isEmptyImportSpec = (spec: ImportSpec | undefined): boolean => {
  if (!spec) return true
  return (
    !spec.sheet &&
    !spec.arrangement &&
    (spec.columns ?? []).length === 0 &&
    (spec.requiredFields ?? []).length === 0 &&
    (spec.rowFilters ?? []).length === 0 &&
    (spec.derivedFields ?? []).length === 0 &&
    !spec.preprocessRules
  )
}
