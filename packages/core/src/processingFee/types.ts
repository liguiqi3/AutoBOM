// 加工费与可制造性评审（DFM）的核心契约（PRD R2 / 第 194 节，维护人 2026-12-19）。
// 纯数据与纯函数，零框架依赖：物料导入、规则库存储、DFM 面板与报价都按这里的口径用。
//
// 口径（开发的读法，维护人 2026-12-19 答复按开发的理解做）：
//   - 每只物料的总成本 = 采购成本（供应链采购的成本价） + 加工费；
//   - 加工费没有真实数据，第一版由开发按规则生成，标明「生成」（source: 'generated'）；
//   - 「现有加工费统一上调 0.3 元」落在单件加工费上（uplift），基线本身不含上调；
//   - DFM 评审按一次生产（一份 BOM 的组成）算，调整额在报价里按行加，不落在物料上。

// 工序类别：物料库工作簿「安装方式」一列的六种取值（贴片、机插、径向插件、轴向插件、其它、铆钉）。
// 认不出时归一结果用 'unknown'（不是六种之一，只在归一结果里出现）。
export type ProcessCategory = 'smt' | 'mi' | 'ri' | 'ai' | 'rivet' | 'other'
export type ProcessCategoryOrUnknown = ProcessCategory | 'unknown'

// 加工费数据的来源：generated 是开发生成的第一版；referenced 是带公开出处的引用版；
// manual 是人工在后台录入/替换的；import 是从工作簿的加工费用代码读进来后归出来的。
export type ProcessingFeeSourceKind = 'generated' | 'referenced' | 'manual' | 'import'

// 一条公开出处：url / title / date 是出处本身（date 是检索或发布日期，ISO 文字）；
// usedFor 说明它用在哪一条（基线的哪一档或哪个检查项的口径）。
export type ProcessingFeeSourceRef = {
  url: string
  title: string
  date: string
  usedFor: string
}

// 一条基线：某工序类别（可选：再按封装族收窄）的单件加工费（元/件）。
// packageFamily 是 packageFamilyOf 给出的族名：尺寸码的规则填尺寸码（如 '0402'），
// 字母族的规则填族名（如 'SOT'）；不填表示这一工序的默认档。
export type ProcessingFeeBaseRule = {
  id: string
  processCategory: ProcessCategory
  packageFamily?: string
  feeCNY: number
}

// DFM 风险等级。
export type DfmRisk = 'low' | 'medium' | 'high'

// 一个可制造性评审检查项：条件写在 assessDfm 的函数里，id 对应（'tiny-package'、'bga' 这些）。
// message 是默认中文文案（界面按语言取词的事在应用里做，这里给稳定 id 与默认文案）。
// adjustmentPerPieceCNY 是每件调整额（元/件）；不调金额的检查项（如 manual-insertion）不填。
export type DfmCheck = {
  id: string
  risk: DfmRisk
  title: string
  message: string
  adjustmentPerPieceCNY?: number
}

// 单件加工费的统一上调：基线之上的加价（元/件）与原因（为什么上调，进版本记录）。
export type ProcessingFeeUplift = {
  perPieceCNY: number
  reason: string
}

// 一份加工费规则（规则库里按版本存整份替换；带版本的发布与回溯由应用侧做）。
export type ProcessingFeeList = {
  version: string
  note: string
  source: ProcessingFeeSourceKind
  sources: ProcessingFeeSourceRef[]
  baseFees: ProcessingFeeBaseRule[]
  dfmChecks: DfmCheck[]
  uplift?: ProcessingFeeUplift
}

// 工序类别的中英叫法表：界面与文档用；其它语言的应用侧词典按这里的语义取词。
export const PROCESS_CATEGORY_LABELS: Record<ProcessCategoryOrUnknown, { zh: string; en: string }> = {
  smt: { zh: '贴片', en: 'SMT (surface mount)' },
  mi: { zh: '机插', en: 'Machine insertion' },
  ri: { zh: '径向插件', en: 'Radial insertion' },
  ai: { zh: '轴向插件', en: 'Axial insertion' },
  rivet: { zh: '铆钉', en: 'Rivet' },
  other: { zh: '其它', en: 'Other' },
  unknown: { zh: '认不出', en: 'Unknown' },
}
