import { z } from 'zod'

// BOM 导出模板的结构定义、字段数据源全集、Zod 校验与开箱即用预设（零 Node / Payload 依赖，浏览器端与服务端共用）。
// 设计原则：每一列由「主数据源 + 可选回退源 + 默认值 / 模板表达式」构成，
// 同一个模板既用来生成真正的 Excel 工作簿，也用来在工作台实时预览前 N 行，所见即所得。

export const EXPORT_ROW_MODES = ['one_per_row', 'expand_candidates', 'unmatched_only', 'summary'] as const
export type ExportRowMode = (typeof EXPORT_ROW_MODES)[number]

export const EXPORT_SORT_OPTIONS = ['rowNo', 'refdes', 'category', 'status', 'qty_desc'] as const
export type ExportSortBy = (typeof EXPORT_SORT_OPTIONS)[number]

export const EXPORT_ALIGNMENTS = ['left', 'center', 'right'] as const
export type ExportAlignment = (typeof EXPORT_ALIGNMENTS)[number]

export const EXPORT_ROW_STATUSES = ['unprocessed', 'parsed', 'matched', 'needs_review', 'confirmed', 'rejected', 'ignored'] as const
export type ExportRowStatus = (typeof EXPORT_ROW_STATUSES)[number]

export const EXPORT_FIELD_GROUPS = ['row', 'raw', 'resolved', 'review', 'candidate', 'meta', 'custom'] as const
export type ExportFieldGroup = (typeof EXPORT_FIELD_GROUPS)[number]

export type ExportFieldOption = {
  key: string
  group: ExportFieldGroup
  labelZh: string
  labelEn: string
  // 附带参数提示：rawKey 需要填原始列名，paramKey 需要填物料扩展参数名，template 需要填拼接模板，constant 需要填固定值
  extra?: 'rawKey' | 'paramKey' | 'template' | 'constant' | 'candidateRank'
}

// 全部支持的数据源（40 项）：工作台设计器的下拉框、纯函数求值器与 Zod 校验共用这一份目录
export const EXPORT_FIELD_CATALOG: readonly ExportFieldOption[] = [
  // BOM 行原始标准化字段
  { key: 'row.rowNo', group: 'row', labelZh: '行号', labelEn: 'Row No.' },
  { key: 'row.refdes', group: 'row', labelZh: '位号', labelEn: 'RefDes' },
  { key: 'row.customerPN', group: 'row', labelZh: '客户编码 / 料号', labelEn: 'Customer PN' },
  { key: 'row.manufacturerPN', group: 'row', labelZh: '原始厂商 PN', labelEn: 'Raw Manufacturer PN' },
  { key: 'row.description', group: 'row', labelZh: '原始描述', labelEn: 'Raw Description' },
  { key: 'row.qty', group: 'row', labelZh: '数量', labelEn: 'Quantity' },
  { key: 'row.packageRaw', group: 'row', labelZh: '原始封装', labelEn: 'Raw Package' },
  { key: 'row.layer', group: 'row', labelZh: 'PCB 板层', labelEn: 'PCB Layer' },
  // 贴装层的层号与叫法（清单第 193 节）：从「层」一栏归出来，认法在核心包
  { key: 'row.layerNo', group: 'row', labelZh: '层号', labelEn: 'Layer No.' },
  { key: 'row.layerLabel', group: 'row', labelZh: '层（按导出语言）', labelEn: 'Layer (in export language)' },
  { key: 'row.status', group: 'row', labelZh: '行状态（按导出语言）', labelEn: 'Row Status (in export language)' },
  { key: 'row.statusCode', group: 'row', labelZh: '行状态（代码）', labelEn: 'Row Status (Code)' },
  { key: 'row.unmatchedReason', group: 'row', labelZh: '未匹配原因分类', labelEn: 'Unmatched Reason' },

  // 原始列与标准化参数
  { key: 'raw.column', group: 'raw', labelZh: '原始 BOM 指定列', labelEn: 'Raw BOM Column', extra: 'rawKey' },
  { key: 'norm.category', group: 'raw', labelZh: '识别类别', labelEn: 'Recognized Category' },
  { key: 'norm.package', group: 'raw', labelZh: '标准封装', labelEn: 'Normalized Package' },
  { key: 'norm.signature', group: 'raw', labelZh: '标准化性能参数', labelEn: 'Normalized Parameters' },
  { key: 'norm.hints', group: 'raw', labelZh: '提取参数汇总', labelEn: 'Extracted Parameter Hints' },
  { key: 'norm.manufacturerPNs', group: 'raw', labelZh: '提取厂商 PN 列表', labelEn: 'Extracted Manufacturer PNs' },

  // 智能交付物料（优先取人工确认物料，没有确认时自动回退第 1 候选）
  { key: 'resolved.materialCode', group: 'resolved', labelZh: '交付物料编码（优先人工确认）', labelEn: 'Resolved Material Code (Review → Top 1)' },
  { key: 'resolved.materialName', group: 'resolved', labelZh: '交付物料名称（优先人工确认）', labelEn: 'Resolved Material Name' },
  { key: 'resolved.manufacturerPN', group: 'resolved', labelZh: '交付制造商 PN（优先人工确认）', labelEn: 'Resolved Manufacturer PN' },
  { key: 'resolved.manufacturer', group: 'resolved', labelZh: '交付制造商（优先人工确认）', labelEn: 'Resolved Manufacturer' },
  { key: 'resolved.lifecycleStatus', group: 'resolved', labelZh: '交付生命周期', labelEn: 'Resolved Lifecycle' },
  { key: 'resolved.category', group: 'resolved', labelZh: '交付物料类别', labelEn: 'Resolved Category' },
  { key: 'resolved.source', group: 'resolved', labelZh: '交付来源（人工确认 / 手工绑定 / 候选推荐 / 未匹配）', labelEn: 'Resolved Source' },
  { key: 'resolved.score', group: 'resolved', labelZh: '匹配得分', labelEn: 'Match Score' },
  { key: 'resolved.confidence', group: 'resolved', labelZh: '置信分级（高 / 中 / 低）', labelEn: 'Confidence Level (High / Medium / Low)' },
  { key: 'resolved.reason', group: 'resolved', labelZh: '匹配依据说明', labelEn: 'Match Reason' },

  // 人工确认结论专用
  { key: 'review.materialCode', group: 'review', labelZh: '人工确认物料编码', labelEn: 'Confirmed Material Code' },
  { key: 'review.materialName', group: 'review', labelZh: '人工确认物料名称', labelEn: 'Confirmed Material Name' },
  { key: 'review.manufacturerPN', group: 'review', labelZh: '人工确认制造商 PN', labelEn: 'Confirmed Manufacturer PN' },
  { key: 'review.action', group: 'review', labelZh: '人工确认动作', labelEn: 'Review Action' },
  { key: 'review.reviewer', group: 'review', labelZh: '确认人', labelEn: 'Reviewer' },
  { key: 'review.reviewedAt', group: 'review', labelZh: '确认时间', labelEn: 'Reviewed At' },
  { key: 'review.comment', group: 'review', labelZh: '人工备注', labelEn: 'Review Note' },

  // 候选料（在「展开候选」模式下取当前候选，在「每行一条」模式下按 candidateRank 取第 N 候选，默认第 1）
  { key: 'candidate.rank', group: 'candidate', labelZh: '候选名次', labelEn: 'Candidate Rank', extra: 'candidateRank' },
  { key: 'candidate.materialCode', group: 'candidate', labelZh: '候选物料编码', labelEn: 'Candidate Material Code', extra: 'candidateRank' },
  { key: 'candidate.materialName', group: 'candidate', labelZh: '候选物料名称', labelEn: 'Candidate Material Name', extra: 'candidateRank' },
  { key: 'candidate.manufacturerPN', group: 'candidate', labelZh: '候选制造商 PN', labelEn: 'Candidate Manufacturer PN', extra: 'candidateRank' },
  { key: 'candidate.manufacturer', group: 'candidate', labelZh: '候选制造商', labelEn: 'Candidate Manufacturer', extra: 'candidateRank' },
  { key: 'candidate.lifecycleStatus', group: 'candidate', labelZh: '候选生命周期', labelEn: 'Candidate Lifecycle', extra: 'candidateRank' },
  { key: 'candidate.score', group: 'candidate', labelZh: '候选得分', labelEn: 'Candidate Score', extra: 'candidateRank' },
  { key: 'candidate.matchSource', group: 'candidate', labelZh: '候选来源（PN / 参数 / 档位 / 真值）', labelEn: 'Candidate Source', extra: 'candidateRank' },
  { key: 'candidate.reason', group: 'candidate', labelZh: '候选匹配依据', labelEn: 'Candidate Match Basis', extra: 'candidateRank' },
  { key: 'candidate.param', group: 'candidate', labelZh: '物料扩展参数指定项', labelEn: 'Material Extra Parameter', extra: 'paramKey' },

  // BOM 与运行元数据
  { key: 'meta.customerName', group: 'meta', labelZh: '客户名称', labelEn: 'Customer Name' },
  { key: 'meta.bomName', group: 'meta', labelZh: 'BOM 文件 / 版本名', labelEn: 'BOM Name / Version' },
  { key: 'meta.projectName', group: 'meta', labelZh: '项目 / 机型', labelEn: 'Project / Model' },
  { key: 'meta.exportDate', group: 'meta', labelZh: '导出日期', labelEn: 'Export Date' },
  { key: 'meta.candidateCount', group: 'meta', labelZh: '候选数量', labelEn: 'Candidate Count' },

  // 自定义常量与模板拼接
  { key: 'custom.constant', group: 'custom', labelZh: '固定常量', labelEn: 'Constant Value', extra: 'constant' },
  { key: 'custom.template', group: 'custom', labelZh: '模板表达式拼接', labelEn: 'Template Expression', extra: 'template' },
] as const

export const EXPORT_FIELD_KEYS = new Set(EXPORT_FIELD_CATALOG.map((item) => item.key))

// 内部数据源（清单第 194 节，维护人框选的「自用列」对应的模板数据源，逐个对着目录与取值函数核过）：
//   客户名 → meta.customerName；标准化性能参数 → norm.signature（与 30 列同一句求值：parameterSignature，空时退描述）；
//   厂商PN列 → norm.manufacturerPNs（提取厂商 PN 列表，30 列里同样先取它再退原始 PN）；物料编号 → resolved.materialCode；
//   物料名称(第二页) → resolved.materialName（都取成交物料 / 候选的 normalizedName）。
// 品牌/规格没有专属数据源：它的值来自物料扩展参数（candidate.param + paramKey='品牌/规格'），参数键随使用场景变，不能按数据源判断。
// candidate.* / review.* 的物料编码与名称与「物料编号 / 物料名称」同值，但对应「候选展开」「人工确认」场景列，不在框选范围，不按内部源默认隐藏。
// 这份清单放在这里（而不是 exportLabels.ts）：本文件零 Node / Payload 依赖，浏览器端的设计器也要用它给「隐藏此列」默认值；
// exportLabels.ts 把它再导出，服务端照常从那里取——定义只有这一份
export const INTERNAL_EXPORT_SOURCES = ['meta.customerName', 'norm.signature', 'norm.manufacturerPNs', 'resolved.materialCode', 'resolved.materialName'] as const

// 按数据源键判断是不是内部数据源：模板列没写 hidden 时，引擎按它决定要不要默认隐藏
export const isInternalExportSource = (source: string): boolean => (INTERNAL_EXPORT_SOURCES as readonly string[]).includes(source)

export const EXPORT_FILENAME_VARIABLES = [
  { token: '{bomName}', labelZh: 'BOM 文件名（不含扩展名）', labelEn: 'BOM base name' },
  { token: '{customer}', labelZh: '客户名称', labelEn: 'Customer name' },
  { token: '{template}', labelZh: '导出模板名称', labelEn: 'Template name' },
  { token: '{date}', labelZh: '导出日期（YYYYMMDD）', labelEn: 'Export date (YYYYMMDD)' },
] as const

const fieldKeySchema = z.string().refine((value) => EXPORT_FIELD_KEYS.has(value), { message: '不支持的字段数据源。' })

export const exportColumnSchema = z.object({
  id: z.string().trim().min(1).max(64),
  header: z.string().trim().min(1, '列标题不能为空。').max(80, '列标题不能超过 80 个字符。'),
  source: fieldKeySchema,
  fallback: z
    .string()
    .trim()
    .optional()
    .refine((value) => !value || EXPORT_FIELD_KEYS.has(value), { message: '不支持的回退数据源。' }),
  defaultValue: z.string().max(200).optional(),
  rawKey: z.string().trim().max(100).optional(),
  paramKey: z.string().trim().max(100).optional(),
  constant: z.string().max(200).optional(),
  template: z.string().max(500).optional(),
  candidateRank: z.number().int().min(1).max(20).optional(),
  width: z.number().int().min(6).max(80).optional(),
  align: z.enum(EXPORT_ALIGNMENTS).optional(),
  numberFormat: z.string().trim().max(40).optional(),
  // 内部列开关（清单第 194 节）：true 时这一列写成 Excel 隐藏列（数据还在文件里，可取消隐藏）。
  // 没写时引擎按「数据源是内部的就隐藏」理解（isInternalExportSource），不迁移已存的模板
  hidden: z.boolean().optional(),
})

export const exportSheetSchema = z
  .object({
    id: z.string().trim().min(1).max(64),
    name: z.string().trim().min(1, '工作表名称不能为空。').max(31, 'Excel 工作表名称不能超过 31 个字符。'),
    rowMode: z.enum(EXPORT_ROW_MODES),
    excludeStatuses: z.array(z.enum(EXPORT_ROW_STATUSES)).max(10).optional(),
    sortBy: z.enum(EXPORT_SORT_OPTIONS).optional(),
    freezeHeader: z.boolean().optional(),
    autoFilter: z.boolean().optional(),
    zebraStripes: z.boolean().optional(),
    maxCandidates: z.number().int().min(1).max(20).optional(),
    columns: z.array(exportColumnSchema).max(60),
  })
  .superRefine((sheet, ctx) => {
    if (sheet.rowMode !== 'summary' && sheet.columns.length === 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `工作表「${sheet.name}」至少需要配置 1 列。`, path: ['columns'] })
    }
  })

export const exportTemplatePayloadSchema = z.object({
  name: z.string().trim().min(1, '模板名称不能为空。').max(80, '模板名称不能超过 80 个字符。'),
  code: z
    .string()
    .trim()
    .max(60, '模板编码不能超过 60 个字符。')
    .regex(/^[a-z0-9_-]*$/i, '模板编码只能包含字母、数字、连字符和下划线。')
    .optional(),
  customerId: z.string().trim().nullable().optional(),
  description: z.string().trim().max(500).optional(),
  isDefault: z.boolean().optional(),
  status: z.enum(['active', 'archived']).optional(),
  fileNamePattern: z.string().trim().min(1, '文件名模板不能为空。').max(160).optional(),
  includeLegacySheet: z.boolean().optional(),
  includeReviewSheet: z.boolean().optional(),
  sheets: z.array(exportSheetSchema).min(1, '至少需要配置 1 张工作表。').max(12, '最多支持 12 张工作表。'),
})

export type ExportColumnConfig = z.infer<typeof exportColumnSchema>
export type ExportSheetConfig = z.infer<typeof exportSheetSchema>
export type ExportTemplateInput = z.infer<typeof exportTemplatePayloadSchema>

export type ExportTemplateView = {
  id: string
  name: string
  code: string
  customerId: string
  customerName: string
  description: string
  isDefault: boolean
  status: 'active' | 'archived'
  fileNamePattern: string
  includeLegacySheet: boolean
  includeReviewSheet: boolean
  sheets: ExportSheetConfig[]
  updatedAt: string
  createdAt: string
}

export type ExportTemplateSummary = Pick<ExportTemplateView, 'id' | 'name' | 'code' | 'customerId' | 'customerName' | 'isDefault' | 'status' | 'description' | 'fileNamePattern' | 'updatedAt'> & {
  sheetCount: number
  columnCount: number
}

export type ExportPreviewSheet = {
  id: string
  name: string
  rowMode: ExportRowMode
  headers: string[]
  rows: Array<Array<string | number>>
  totalRows: number
}

export type ExportPreviewResult = {
  filename: string
  sheets: ExportPreviewSheet[]
  sampleSource: 'bom' | 'mock'
  bomLabel?: string
}

// 预置模板的工作表与列：表头、工作表名、默认值与文件名里要翻译的词都写成词典键，presetTemplate()（exportLabels.ts）
// 按界面语言换成文字。结构字段与 ExportSheetConfig / ExportColumnConfig 同名同义；本文件只依赖 zod 与词典，浏览器端与服务端都能用
export type ExportPresetColumn = {
  id: string
  // 表头的词典键
  headerKey: string
  source: ExportColumnConfig['source']
  fallback?: ExportColumnConfig['fallback']
  // 默认值：要翻译的写词典键，不需要翻译的（「—」这类符号）直接写 defaultValue
  defaultValueKey?: string
  defaultValue?: string
  template?: string
  width?: number
  align?: ExportAlignment
  numberFormat?: string
  // 内部数据源的列不写 hidden 也会被 presetTemplate() 默认成 true（清单第 194 节）；写明 false 可以压住这个默认
  hidden?: boolean
}

export type ExportPresetSheet = {
  id: string
  // 工作表名的词典键
  nameKey: string
  rowMode: ExportRowMode
  excludeStatuses?: readonly ExportRowStatus[]
  sortBy?: ExportSortBy
  freezeHeader?: boolean
  autoFilter?: boolean
  zebraStripes?: boolean
  maxCandidates?: number
  columns: readonly ExportPresetColumn[]
}

export type ExportTemplatePreset = {
  id: string
  nameZh: string
  nameEn: string
  descriptionZh: string
  descriptionEn: string
  // 文件名模板：里面有要翻译的词（如「ERP交付」）时给词典键，否则直接写
  fileNamePattern?: string
  fileNamePatternKey?: string
  includeLegacySheet: boolean
  includeReviewSheet: boolean
  sheets: readonly ExportPresetSheet[]
}

// 三套开箱即用的预设模板骨架：用户无需从空白搭起，一键导入后按客户习惯增删改列即可。
// 模板名与说明的词典键是 et.preset.<id>.name / .about；这里的工作表名、表头与默认值同样走词典，所以按界面语言建出来
export const EXPORT_TEMPLATE_PRESETS: readonly ExportTemplatePreset[] = [
  {
    id: 'erp-delivery',
    nameZh: 'ERP 精简交付表',
    nameEn: 'ERP Clean Delivery BOM',
    descriptionZh: '每行一条，优先取人工确认物料并回退第 1 候选，自动排除已忽略行；另附「未匹配清单」与「汇总统计」两张表。',
    descriptionEn: 'One row per BOM line using confirmed material with fallback to rank-1 candidate, excluding ignored rows, plus Unmatched and Summary sheets.',
    fileNamePatternKey: 'et.preset.erp-delivery.file',
    includeLegacySheet: false,
    includeReviewSheet: true,
    sheets: [
      {
        id: 'delivery',
        nameKey: 'et.preset.erp-delivery.sheet.delivery',
        rowMode: 'one_per_row',
        excludeStatuses: ['ignored'],
        sortBy: 'rowNo',
        freezeHeader: true,
        autoFilter: true,
        zebraStripes: true,
        columns: [
          { id: 'c1', headerKey: 'exp.col.lineNo', source: 'row.rowNo', width: 8, align: 'center' },
          { id: 'c2', headerKey: 'exp.col.customerPn', source: 'row.customerPN', defaultValue: '—', width: 18 },
          { id: 'c3', headerKey: 'field.refdes', source: 'row.refdes', width: 22 },
          { id: 'c4', headerKey: 'field.qty', source: 'row.qty', width: 10, align: 'right', numberFormat: '0' },
          // c5、c6 的数据源是内部数据源（resolved.materialCode / resolved.materialName，清单第 194 节）：
          // presetTemplate() 给它们默认 hidden: true——交付文件里默认不显示平台的物料编号与标准化名称，要给就取消隐藏
          { id: 'c5', headerKey: 'exp.col.internalCode', source: 'resolved.materialCode', defaultValueKey: 'exp.value.pendingCode', width: 18 },
          { id: 'c6', headerKey: 'field.materialName', source: 'resolved.materialName', fallback: 'row.description', width: 28 },
          { id: 'c7', headerKey: 'et.blank.headerManufacturerPN', source: 'resolved.manufacturerPN', fallback: 'row.manufacturerPN', width: 24 },
          { id: 'c8', headerKey: 'exp.col.manufacturer', source: 'resolved.manufacturer', width: 18 },
          { id: 'c9', headerKey: 'field.package', source: 'norm.package', fallback: 'row.packageRaw', width: 12, align: 'center' },
          { id: 'c10', headerKey: 'mat.col.lifecycle', source: 'resolved.lifecycleStatus', width: 12, align: 'center' },
          { id: 'c11', headerKey: 'exp.col.matchSource', source: 'resolved.source', width: 14, align: 'center' },
          { id: 'c12', headerKey: 'exp.col.rowStatus', source: 'row.status', width: 12, align: 'center' },
          { id: 'c13', headerKey: 'et.field.review.comment', source: 'review.comment', width: 26 },
        ],
      },
      {
        id: 'unmatched',
        nameKey: 'et.preset.erp-delivery.sheet.unmatched',
        rowMode: 'unmatched_only',
        excludeStatuses: ['ignored'],
        sortBy: 'rowNo',
        freezeHeader: true,
        autoFilter: true,
        zebraStripes: true,
        columns: [
          { id: 'u1', headerKey: 'et.field.row.rowNo', source: 'row.rowNo', width: 8, align: 'center' },
          { id: 'u2', headerKey: 'field.refdes', source: 'row.refdes', width: 20 },
          { id: 'u3', headerKey: 'exp.col.customerPn', source: 'row.customerPN', width: 18 },
          { id: 'u4', headerKey: 'et.field.row.manufacturerPN', source: 'row.manufacturerPN', width: 22 },
          { id: 'u5', headerKey: 'et.field.row.description', source: 'row.description', width: 38 },
          { id: 'u6', headerKey: 'et.field.norm.category', source: 'norm.category', width: 14 },
          { id: 'u7', headerKey: 'field.package', source: 'norm.package', fallback: 'row.packageRaw', width: 12 },
          { id: 'u8', headerKey: 'exp.col.currentStatus', source: 'row.status', width: 12, align: 'center' },
        ],
      },
      {
        id: 'summary',
        nameKey: 'et.preset.erp-delivery.sheet.summary',
        rowMode: 'summary',
        freezeHeader: true,
        columns: [],
      },
    ],
  },
  {
    id: 'engineering-candidates',
    nameZh: '研发多候选核对表',
    nameEn: 'Engineering Multi-Candidate Review',
    descriptionZh: '按行展开 Top 3 候选料与得分、匹配依据，方便研发对比替代料，同时保留人工确认结果页。',
    descriptionEn: 'Expands up to 3 candidates per row with scores and match basis for engineering comparison, keeping the manual review sheet.',
    fileNamePatternKey: 'et.preset.engineering-candidates.file',
    includeLegacySheet: false,
    includeReviewSheet: true,
    sheets: [
      {
        id: 'candidates',
        nameKey: 'et.preset.engineering-candidates.sheet.candidates',
        rowMode: 'expand_candidates',
        maxCandidates: 3,
        excludeStatuses: ['ignored'],
        sortBy: 'rowNo',
        freezeHeader: true,
        autoFilter: true,
        zebraStripes: true,
        columns: [
          { id: 'e1', headerKey: 'et.field.row.rowNo', source: 'row.rowNo', width: 8, align: 'center' },
          { id: 'e2', headerKey: 'field.refdes', source: 'row.refdes', width: 18 },
          { id: 'e3', headerKey: 'et.field.row.description', source: 'row.description', width: 32 },
          { id: 'e4', headerKey: 'et.field.candidate.rank', source: 'candidate.rank', defaultValueKey: 'exp.value.noCandidate', width: 10, align: 'center' },
          { id: 'e5', headerKey: 'field.score', source: 'candidate.score', width: 10, align: 'right' },
          // e6、e7 取的是候选的物料编码与名称：与「物料编号 / 物料名称」同值，但这是研发自己看的候选对比页，
          // 对应的 candidate.* 数据源不在内部数据源清单里（清单第 194 节），不默认隐藏
          { id: 'e6', headerKey: 'field.materialCode', source: 'candidate.materialCode', defaultValueKey: 'exp.value.noLocalMatch', width: 18 },
          { id: 'e7', headerKey: 'field.materialName', source: 'candidate.materialName', width: 26 },
          {
            id: 'e8',
            headerKey: 'exp.col.brandMfrPn',
            source: 'custom.template',
            template: '{candidate.manufacturer} / {candidate.manufacturerPN}',
            width: 32,
          },
          { id: 'e9', headerKey: 'mat.col.lifecycle', source: 'candidate.lifecycleStatus', width: 12, align: 'center' },
          { id: 'e10', headerKey: 'exp.col.matchMethod', source: 'candidate.matchSource', width: 12, align: 'center' },
          { id: 'e11', headerKey: 'exp.col.matchBasis', source: 'candidate.reason', width: 36 },
          { id: 'e12', headerKey: 'exp.col.rowStatus', source: 'row.status', width: 12, align: 'center' },
        ],
      },
      {
        id: 'summary',
        nameKey: 'et.preset.engineering-candidates.sheet.summary',
        rowMode: 'summary',
        freezeHeader: true,
        columns: [],
      },
    ],
  },
  {
    id: 'legacy-plus-delivery',
    nameZh: '标准 30 列 + 交付简表',
    nameEn: 'Legacy 30-Column + Clean Sheet',
    descriptionZh: '在保留系统原有 30 列「BOM转化结果」与「人工确认结果」两页的同时，追加一张客户精简交付页。',
    descriptionEn: 'Keeps both the legacy 30-column sheet and manual review sheet while prepending a clean customer delivery sheet.',
    fileNamePattern: '{bomName}_{template}_{date}',
    includeLegacySheet: true,
    includeReviewSheet: true,
    sheets: [
      {
        id: 'clean',
        nameKey: 'et.preset.legacy-plus-delivery.sheet.clean',
        rowMode: 'one_per_row',
        excludeStatuses: ['ignored'],
        sortBy: 'rowNo',
        freezeHeader: true,
        autoFilter: true,
        zebraStripes: true,
        columns: [
          { id: 'l1', headerKey: 'exp.col.no', source: 'row.rowNo', width: 8, align: 'center' },
          // l2、l5、l6 的数据源是内部数据源（meta.customerName / resolved.materialCode / resolved.materialName，清单第 194 节）：
          // presetTemplate() 给它们默认 hidden: true，与传统 30 列里隐藏「客户名 / 物料编号 / 物料名称(第二页)」同一个口径
          { id: 'l2', headerKey: 'exp.col.customer', source: 'meta.customerName', width: 18 },
          { id: 'l3', headerKey: 'field.refdes', source: 'row.refdes', width: 20 },
          { id: 'l4', headerKey: 'field.qty', source: 'row.qty', width: 10, align: 'right', numberFormat: '0' },
          { id: 'l5', headerKey: 'exp.col.materialCode', source: 'resolved.materialCode', defaultValueKey: 'et.blank.pendingValue', width: 18 },
          { id: 'l6', headerKey: 'field.materialName', source: 'resolved.materialName', width: 28 },
          { id: 'l7', headerKey: 'et.blank.headerManufacturerPN', source: 'resolved.manufacturerPN', width: 24 },
          { id: 'l8', headerKey: 'exp.col.manufacturer', source: 'resolved.manufacturer', width: 18 },
          { id: 'l9', headerKey: 'exp.col.reviewer', source: 'review.reviewer', width: 14 },
        ],
      },
    ],
  },
]
