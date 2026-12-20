// 可制造性评审（DFM）：按一次生产（一份 BOM 的组成）算的检查，不落在物料上（维护人 2026-12-19 的读法：
// 评审的调整额在报价里按行加）。每个检查项的条件写在这里，id 对应基线 dfmChecks 里的条目；
// 风险等级、默认文案与每件调整额从传入的 ProcessingFeeList 里读，自定义的规则库可以改金额、去掉检查项。
//
// 顺序稳定：命中的检查项按下面 CHECK_IDS 的次序出，同一检查项里的行按传入次序；没命中的不出现。
// 双面回流与贴片插件混装这两条要看全部行才能判断（按整份 BOM），其余按行判断。
import { BOTTOM_LAYER, TOP_LAYER } from '../bom/layers'
import { packageFamilyOf } from './packageFamily'
import { normalizeProcessCategory } from './processCategory'
import { roundMoney } from './money'
import type { DfmCheck, DfmRisk, ProcessCategoryOrUnknown, ProcessingFeeList } from './types'

// 检查项的固定次序（与生成的第一版 dfmChecks 同序）
const CHECK_IDS = [
  'tiny-package',
  'fine-pitch-ic',
  'bga',
  'double-sided',
  'mixed-technology',
  'manual-insertion',
  'connector',
  'large-heavy',
] as const
export type DfmCheckId = (typeof CHECK_IDS)[number]

// 一行 BOM 评审需要的字段：lineKey 由调用方给（BOM 行的键），其余可选、认不出的留空。
// layer 是贴装层号（顶面 1、底面 2，与 bom/layers 的口径一致）；category 是物料类别（连接器检查用）。
export type DfmAssessmentLine = {
  lineKey: string
  quantity: number
  processCategory?: unknown
  packageKey?: unknown
  category?: unknown
  layer?: number | null
}

export type DfmFinding = {
  checkId: string
  // 这个检查项命中的行（lineKey，去重、保持传入次序）
  lineKeys: string[]
  risk: DfmRisk
  // 每件调整额（元/件）；不调金额的检查项是 0
  adjustmentPerPieceCNY: number
  // 命中行的数量合计
  quantity: number
  // 本检查项的调整合计（每件调整额 × 数量合计，保留 4 位小数）
  adjustmentCNY: number
}

export type DfmAssessment = {
  findings: DfmFinding[]
  // 全部命中的调整合计（元）
  adjustmentTotalCNY: number
  // 每行的每件调整额（元/件，多检查项命中同一行时累加）；没有调整的行不在表里
  perLine: Record<string, number>
  // 各风险档命中的检查项数（findings 计数）
  byRisk: { low: number; medium: number; high: number }
}

// 行上的预归一：每行只归一一次，检查项之间共用
type LineFacts = {
  key: string
  quantity: number
  processCategory: ProcessCategoryOrUnknown
  family: ReturnType<typeof packageFamilyOf>
  isConnector: boolean
  layer: number | null
}

// 连接器的认法：物料类别文字里带「连接器」或 connector（不分大小写）就算。
// 类别是调用方给的文字（物料库的分类名），认不出连接器的不参与这条检查。
const isConnectorCategory = (category: unknown): boolean => {
  const text = String(category ?? '')
    .trim()
    .toLowerCase()
  if (!text) return false
  return text.includes('连接器') || text.includes('connector')
}

// 大尺寸的尺寸码：1210 及以上（按 01005 < 0201 < 0402 < 0603 < 0805 < 1206 < 1210 < 1812 < 2010 < 2512 的次序）
const LARGE_SIZES = new Set(['1210', '1812', '2010', '2512'])
// 细间距集成电路的族
const FINE_PITCH_FAMILIES = new Set(['QFP', 'LQFP', 'TSSOP', 'SSOP'])
// 大而重的族（贴装偏移与自对准要留意的功率件与直插/贴装三极管外形）
const LARGE_HEAVY_FAMILIES = new Set(['DPAK', 'D2PAK', 'TO'])

// 逐项评审一份 BOM。检查项只在 list.dfmChecks 里有的才跑（自定义规则库可以去掉检查项）；
// 金额取该检查项的 adjustmentPerPieceCNY（没填按 0）。
export const assessDfm = (list: ProcessingFeeList, lines: ReadonlyArray<DfmAssessmentLine>): DfmAssessment => {
  const facts: LineFacts[] = lines.map((line) => ({
    key: line.lineKey,
    quantity: line.quantity,
    processCategory: normalizeProcessCategory(line.processCategory),
    family: packageFamilyOf(line.packageKey),
    isConnector: isConnectorCategory(line.category),
    layer: typeof line.layer === 'number' ? line.layer : null,
  }))

  const checksById = new Map<string, DfmCheck>(list.dfmChecks.map((check) => [check.id, check]))

  // 双面回流（按整份 BOM）：贴片件顶面与底面都有，底面的贴片行每件加
  const smtOn = (layer: number) =>
    facts.filter((fact) => fact.processCategory === 'smt' && fact.layer === layer)
  const doubleSided = smtOn(TOP_LAYER).length > 0 && smtOn(BOTTOM_LAYER).length > 0

  // 混装（按整份 BOM）：贴片与插件（机插 / 径向 / 轴向）都有，插件行每件加
  const THROUGH_HOLE = new Set<ProcessCategoryOrUnknown>(['mi', 'ri', 'ai'])
  const hasSmt = facts.some((fact) => fact.processCategory === 'smt')
  const hasThroughHole = facts.some((fact) => THROUGH_HOLE.has(fact.processCategory))

  const findings: DfmFinding[] = []
  const perLine: Record<string, number> = {}
  const byRisk: { low: number; medium: number; high: number } = { low: 0, medium: 0, high: 0 }

  for (const checkId of CHECK_IDS) {
    const check = checksById.get(checkId)
    if (!check) continue
    let hit: LineFacts[]
    switch (checkId) {
      case 'tiny-package':
        hit = facts.filter(
          (fact) => fact.processCategory === 'smt' && fact.family.kind === 'size' && (fact.family.family === '01005' || fact.family.family === '0201'),
        )
        break
      case 'fine-pitch-ic':
        hit = facts.filter((fact) => fact.family.kind === 'family' && FINE_PITCH_FAMILIES.has(fact.family.family))
        break
      case 'bga':
        hit = facts.filter((fact) => fact.family.kind === 'family' && fact.family.family === 'BGA')
        break
      case 'double-sided':
        // 底面（层 2）的贴片行
        hit = doubleSided ? smtOn(BOTTOM_LAYER) : []
        break
      case 'mixed-technology':
        hit = hasSmt && hasThroughHole ? facts.filter((fact) => THROUGH_HOLE.has(fact.processCategory)) : []
        break
      case 'manual-insertion':
        hit = facts.filter((fact) => fact.processCategory === 'mi')
        if (hit.length < 10) hit = []
        break
      case 'connector':
        hit = facts.filter((fact) => fact.isConnector)
        break
      case 'large-heavy':
        hit = facts.filter(
          (fact) =>
            fact.processCategory === 'smt' &&
            ((fact.family.kind === 'size' && LARGE_SIZES.has(fact.family.family)) ||
              (fact.family.kind === 'family' && LARGE_HEAVY_FAMILIES.has(fact.family.family))),
        )
        break
    }
    if (hit.length === 0) continue
    const adjustment = check.adjustmentPerPieceCNY ?? 0
    const quantity = hit.reduce((sum, fact) => sum + fact.quantity, 0)
    const lineKeys: string[] = []
    for (const fact of hit) {
      if (!lineKeys.includes(fact.key)) lineKeys.push(fact.key)
      // 同一行被多个检查项命中时每件的调整额累加
      perLine[fact.key] = roundMoney((perLine[fact.key] ?? 0) + adjustment)
    }
    findings.push({
      checkId,
      lineKeys,
      risk: check.risk,
      adjustmentPerPieceCNY: adjustment,
      quantity,
      adjustmentCNY: roundMoney(adjustment * quantity),
    })
    byRisk[check.risk] += 1
  }

  const adjustmentTotalCNY = roundMoney(findings.reduce((sum, finding) => sum + finding.adjustmentCNY, 0))
  return { findings, adjustmentTotalCNY, perLine, byRisk }
}
