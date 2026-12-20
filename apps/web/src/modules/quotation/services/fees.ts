// 报价与加工费 / 可制造性评审（DFM）的对接层（清单第 197 节）：把来源行拼成核心包的评审输入，
// 从 processingFee 模块取现行规则库与人工映射，给每一行解析单件加工费，按整份 BOM 评审可制造性。
// 这里的输出全是可序列化的纯数据（不带函数），报价单、计价记录与导出都按它存。
// 口径：加工费按「确认的物料」解析（人工映射优先，见 processingFee 模块的 resolveMaterialFee）；
// DFM 按一次生产算（进报价的叶子行，含子 BOM 展开出来的行；引用子 BOM 的行不评，见 dfmAssessmentLinesOf），
// 调整额在报价里按行加，不落在物料上。
// 没有现行规则库时上下文是 hasLibrary: false——报价照常算，只是没有加工费与可制造性调整这两项
import { assessDfm, packageKeyOf, type DfmAssessment, type DfmAssessmentLine, type ProcessingFeeList } from '@autobom/core'
import type { Payload } from 'payload'

import { loadFeeResolutionContext, resolveMaterialFee } from '@/modules/processingFee'

import type { SourceLine } from './source'

// 一行的加工费解析结果（feeStatus 进明细，页面上标出解析不出的行）
export type LineFee = {
  // 单件加工费（元/件，含统一上调）；解析不出或没有规则库时是 null
  feePerPiece: number | null
  // resolved 取到了 / unmapped 人工确认对不上 / no-rule 自动解析也对不上 / no-library 没有现行规则库
  status: 'resolved' | 'unmapped' | 'no-rule' | 'no-library'
  // 命中的基线规则 id（人工映射的也算）
  ruleId: string | null
  // 人工映射（map）还是规则自动解析（rule）
  via: 'map' | 'rule' | null
}

// 一份 BOM 的加工费上下文：每行的解析结果 + 整份 BOM 的评审结果
export type QuotationFeeContext = {
  hasLibrary: boolean
  // 现行版本（报价单上记着这次计价按哪一版评的）
  feeListId: string | null
  feeVersion: string | null
  feeNote: string
  // 每行（按 BOM 行的键）的加工费
  feeByLine: Map<string, LineFee>
  // 整份 BOM 的可制造性评审（核心包 assessDfm 的结果）；没有现行规则库时是 null
  dfm: DfmAssessment | null
  // 现行规则库本体（评审结果的检查项标题与提示从它的 dfmChecks 里按 id 对上）
  list: ProcessingFeeList | null
}

// 评审行的输入：贴装层是文本时按行现算（layerNumbersOf 的口径与按层筛选一致）；「两面都贴」的行取第一层
// （核心包的评审按行带一个层号，两面都贴的行不能拆成两行——拆了会把同一行的调整额累加两次）
const dfmLineOf = (line: SourceLine): DfmAssessmentLine => ({
  lineKey: line.rowId,
  quantity: line.qty,
  processCategory: line.processCategory || undefined,
  // 封装键：物料参数里记的优先，没有参数记录时按行上的原始封装现算（与匹配同一个归一）
  packageKey: line.paramPackageKey || (packageKeyOf(line.packageRaw) || undefined),
  category: line.category || undefined,
  layer: line.layerNo,
})

// 评审输入的行：进报价的叶子行。驳回、忽略的行不算（它们不生产）；引用子 BOM 的行也不算——评审结果按行落钱时
// 子装配行不用 perLine（build.ts 的 walk 对它按子行之和滚上去），引用行自己命中检查项的话评审记录就与实际加的钱对不上。
// 与 buildQuotation 的遍历口径一致
export const dfmAssessmentLinesOf = (lines: readonly SourceLine[]): SourceLine[] => lines.filter((line) => !line.excluded && !line.subBomId)

// 给一份 BOM（含它的子 BOM）读加工费上下文。没有现行规则库时全部行的 feeStatus 是 no-library、评审是空
export const loadQuotationFeeContext = async (payload: Payload, lines: readonly SourceLine[]): Promise<QuotationFeeContext> => {
  const ctx = await loadFeeResolutionContext(payload)
  const list: ProcessingFeeList | null = ctx.list
  const feeByLine = new Map<string, LineFee>()
  if (!list) {
    for (const line of lines) feeByLine.set(line.rowId, { feePerPiece: null, status: 'no-library', ruleId: null, via: null })
    return { hasLibrary: false, feeListId: null, feeVersion: null, feeNote: '', feeByLine, dfm: null, list: null }
  }
  for (const line of lines) {
    const resolution = resolveMaterialFee(
      { processCategory: line.processCategory || undefined, packageKey: line.paramPackageKey || (packageKeyOf(line.packageRaw) || undefined), feeCodeKey: line.feeCodeKey || undefined },
      { list, maps: ctx.maps },
    )
    feeByLine.set(
      line.rowId,
      resolution.status === 'resolved'
        ? { feePerPiece: resolution.feePerPiece, status: 'resolved', ruleId: resolution.ruleId, via: resolution.via }
        : { feePerPiece: null, status: resolution.status, ruleId: null, via: null },
    )
  }
  // 顺序稳定（核心包按检查项的固定次序出）
  const dfm = assessDfm(list, dfmAssessmentLinesOf(lines).map(dfmLineOf))
  return { hasLibrary: true, feeListId: ctx.listId, feeVersion: list.version, feeNote: list.note, feeByLine, dfm, list }
}

// 进报价单（与计价记录、导出）的评审结果：可序列化，页面与导出按它画。
// findings 在核心包的基础上补上检查项的标题与提示（从现行库的 dfmChecks 按 id 对上）——
// 核心包只给稳定的 id，给操作人看的文字在规则库里
export type DfmFindingRecord = DfmAssessment['findings'][number] & { title: string; message: string }

export type DfmReviewRecord = {
  // 这次评审按哪一版规则库
  feeListId: string | null
  feeVersion: string | null
  feeNote: string
  // 命中的检查项（id、风险、标题、提示、每件调整额、涉及的行与数量）
  findings: DfmFindingRecord[]
  byRisk: DfmAssessment['byRisk']
  // 全部命中的调整合计（元）与每行的每件调整额。
  // 合计用报价的按行口径（build.ts 传进来的 dfmAdjustmentTotal：每行两位小数之和，与报价单上的列同源同值），
  // findings 里的 adjustmentCNY 是评审按检查项的小计（核心包 4 位舍入、按行的原始数量）——分组与舍入不同，
  // 与合计可能差出分位；页面的合计以按行合计为准
  adjustmentTotalCNY: number
  perLine: Record<string, number>
}

export const dfmReviewOf = (ctx: QuotationFeeContext, adjustmentTotalCNY: number): DfmReviewRecord | null => {
  if (!ctx.hasLibrary || !ctx.dfm) return null
  const byId = new Map((ctx.list?.dfmChecks ?? []).map((check) => [check.id, check]))
  return {
    feeListId: ctx.feeListId,
    feeVersion: ctx.feeVersion,
    feeNote: ctx.feeNote,
    findings: ctx.dfm.findings.map((finding) => ({
      ...finding,
      title: byId.get(finding.checkId)?.title ?? finding.checkId,
      message: byId.get(finding.checkId)?.message ?? '',
    })),
    byRisk: ctx.dfm.byRisk,
    adjustmentTotalCNY,
    perLine: ctx.dfm.perLine,
  }
}

// 没有加工费上下文时的空记录（旧的调用、没有规则库的库）
export const emptyFeeContext: QuotationFeeContext = {
  hasLibrary: false,
  feeListId: null,
  feeVersion: null,
  feeNote: '',
  feeByLine: new Map(),
  dfm: null,
  list: null,
}
