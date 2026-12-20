// 加工费规则库的纯函数：集合文档 ↔ 核心包的 ProcessingFeeList、人工映射优先的取费、发布门槛、
// 登记加工费代码的幂等计划、草稿内容的校验。不碰数据库——连库的服务在 services/library.ts。
// 核心包的口径见 packages/core/src/processingFee/（总成本 = 采购成本 + 加工费；上调叠在单件上；
// DFM 评审按一份 BOM 算，调整额在报价里按行加）。
import { normalizeFeeCode, normalizeProcessCategory, processingFeePerPiece, resolveBaseFee, type DfmCheck, type DfmRisk, type ProcessingFeeBaseRule, type ProcessingFeeList, type ProcessingFeeSourceKind, type ProcessingFeeSourceRef, type ProcessingFeeUplift } from '@autobom/core'

// 集合文档里的字段按宽松形状读：json 字段可能是任意值（旧数据、绕过界面写入的值），逐项核对后再交给核心包。
// 只取类型不引实现：集合文档的类型在 payload-types.ts 里由另一段（手写）维护，这里不依赖它
export type FeeListDocLike = {
  version?: unknown
  note?: unknown
  source?: unknown
  sources?: unknown
  baseFees?: unknown
  dfmChecks?: unknown
  uplift?: unknown
}

const SOURCE_KINDS: readonly ProcessingFeeSourceKind[] = ['generated', 'referenced', 'manual', 'import']
const RISKS: readonly DfmRisk[] = ['low', 'medium', 'high']

const recordsOf = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter((entry): entry is Record<string, unknown> => entry !== null && typeof entry === 'object' && !Array.isArray(entry)) : []

const textOf = (value: unknown) => String(value ?? '').trim()
const finiteNumber = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)

// 基线规则：id 与金额要有；工序认不出的（归一是 unknown）不是六种工序之一，规则没有意义，丢掉
const baseFeeOf = (entry: Record<string, unknown>): ProcessingFeeBaseRule | null => {
  const id = textOf(entry.id)
  const feeCNY = finiteNumber(entry.feeCNY)
  const processCategory = normalizeProcessCategory(entry.processCategory)
  if (!id || feeCNY === null || processCategory === 'unknown') return null
  const packageFamily = textOf(entry.packageFamily)
  return packageFamily ? { id, processCategory: processCategory as ProcessingFeeBaseRule['processCategory'], packageFamily, feeCNY } : { id, processCategory: processCategory as ProcessingFeeBaseRule['processCategory'], feeCNY }
}

// DFM 检查项：id、风险、标题与提示要有；风险认不出按 low；每件调整额没有或不为有限数时不带（不调金额的检查项）
const dfmCheckOf = (entry: Record<string, unknown>): DfmCheck | null => {
  const id = textOf(entry.id)
  const risk = RISKS.includes(entry.risk as DfmRisk) ? (entry.risk as DfmRisk) : 'low'
  const title = textOf(entry.title)
  const message = typeof entry.message === 'string' ? entry.message : textOf(entry.message)
  if (!id || !title || !message) return null
  const adjustment = finiteNumber(entry.adjustmentPerPieceCNY)
  const check: DfmCheck = { id, risk, title, message }
  if (adjustment !== null) check.adjustmentPerPieceCNY = adjustment
  return check
}

// 出处：url、title、date、usedFor 都是文字，缺了哪样都还有意义，原样收（空串丢掉）
const sourceRefOf = (entry: Record<string, unknown>): ProcessingFeeSourceRef => ({
  url: typeof entry.url === 'string' ? entry.url : '',
  title: typeof entry.title === 'string' ? entry.title : '',
  date: typeof entry.date === 'string' ? entry.date : '',
  usedFor: typeof entry.usedFor === 'string' ? entry.usedFor : '',
})

// 上调：金额要是有限数（可为 0）；没有原因文字也收（界面上要求填，历史数据可能没有）
const upliftOf = (value: unknown): ProcessingFeeUplift | undefined => {
  const record = value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
  if (!record) return undefined
  const perPieceCNY = finiteNumber(record.perPieceCNY)
  if (perPieceCNY === null) return undefined
  return { perPieceCNY, reason: typeof record.reason === 'string' ? record.reason : '' }
}

// 文档 → 核心包的规则库。version 为空的文档（不该有）按没有规则库处理
export const feeListOf = (doc: FeeListDocLike): ProcessingFeeList | null => {
  const version = textOf(doc.version)
  if (!version) return null
  return {
    version,
    note: typeof doc.note === 'string' ? doc.note : '',
    source: SOURCE_KINDS.includes(doc.source as ProcessingFeeSourceKind) ? (doc.source as ProcessingFeeSourceKind) : 'manual',
    sources: recordsOf(doc.sources).map(sourceRefOf),
    baseFees: recordsOf(doc.baseFees).map(baseFeeOf).filter((rule): rule is ProcessingFeeBaseRule => rule !== null),
    dfmChecks: recordsOf(doc.dfmChecks).map(dfmCheckOf).filter((check): check is DfmCheck => check !== null),
    uplift: upliftOf(doc.uplift),
  }
}

// 集合文档按宽松形状交给上面这个函数（payload-types 的文档类型带着关系字段与时间戳，弱类型检查会拦；这里取它的本义）
export const feeListOfDoc = (doc: object): ProcessingFeeList | null => feeListOf(doc as FeeListDocLike)

// 代码映射集合的行 → 供取费用的映射表：键 → 规则 id。
//   ruleId 非空串   人工映射到某条规则（映射指向的规则不在现行版本里时按「对不上」处理）
//   ruleId 空串     人工确认对不上任何规则（不再走自动解析）
//   行上的 ruleId 为空且没有人映射过（mappedBy 空，只是登记过代码）不算映射：登记行不进这张表
export type FeeCodeMapRowLike = { feeCodeKey?: unknown; ruleId?: unknown; mappedBy?: unknown }
export const mapsOf = (rows: readonly FeeCodeMapRowLike[]): Record<string, string> => {
  const maps: Record<string, string> = {}
  for (const row of rows) {
    const key = normalizeFeeCode(row.feeCodeKey)
    if (!key) continue
    const mapped = row.mappedBy !== null && row.mappedBy !== undefined && row.mappedBy !== ''
    if (!mapped) continue
    maps[key] = String(row.ruleId ?? '')
  }
  return maps
}

// 一只物料的取费输入：字段都可能是空的（物料上另一路并行加的字段，读取处一律「有就用、没有就当没有」）
export type MaterialFeeInput = {
  processCategory?: unknown
  packageKey?: unknown
  feeCodeKey?: unknown
}

// 取费结果：
//   resolved   取到了（feePerPiece 已含统一上调）；via 说明是人工映射（map）还是规则自动解析（rule）
//   unmapped   人工确认对不上任何规则（不再自动解析）
//   no-rule    映射指向的规则不在现行版本里，或自动解析对不上——加工费留空、界面上标出来
//   no-library 没有现行规则库（报价里整个没有加工费这一项）
export type MaterialFeeResolution =
  | { status: 'resolved'; feePerPiece: number; ruleId: string; via: 'map' | 'rule' }
  | { status: 'unmapped' }
  | { status: 'no-rule' }
  | { status: 'no-library' }

// 取一只物料的单件加工费。人工映射优先：工作簿「加工费用代码」能归到键上的料，人指定哪条规则就按哪条算；
// 没有人决定过的（只登记过、或根本没有代码）才走核心包的 resolveBaseFee（从具体到宽：工序 + 封装族 → 工序默认档）。
// 上调已含在结果里（核心包的 processingFeePerPiece = 基线 + uplift）
export const resolveMaterialFee = (
  input: MaterialFeeInput,
  ctx: { list: ProcessingFeeList | null; maps?: Record<string, string> },
): MaterialFeeResolution => {
  if (!ctx.list) return { status: 'no-library' }
  const key = normalizeFeeCode(input.feeCodeKey)
  if (key) {
    const maps = ctx.maps ?? {}
    if (Object.prototype.hasOwnProperty.call(maps, key)) {
      const ruleId = maps[key]
      // 人工确认对不上：不再自动解析（自动解析可能碰巧取到一条，人说不算就是不算）
      if (ruleId === '') return { status: 'unmapped' }
      const rule = ctx.list.baseFees.find((candidate) => candidate.id === ruleId)
      if (!rule) return { status: 'no-rule' }
      const fee = processingFeePerPiece(ctx.list, { feeCNY: rule.feeCNY, ruleId: rule.id, processCategory: rule.processCategory, packageFamily: rule.packageFamily ?? '' })
      return fee === null ? { status: 'no-rule' } : { status: 'resolved', feePerPiece: fee, ruleId: rule.id, via: 'map' }
    }
  }
  const resolved = resolveBaseFee(ctx.list, { processCategory: input.processCategory, packageKey: input.packageKey, feeCodeKey: input.feeCodeKey })
  if (!resolved) return { status: 'no-rule' }
  const fee = processingFeePerPiece(ctx.list, resolved)
  return fee === null ? { status: 'no-rule' } : { status: 'resolved', feePerPiece: fee, ruleId: resolved.ruleId, via: 'rule' }
}

// 发布门槛：至少一条基线。返回拦下的原因（给调用方回给操作人），没有门槛问题时是空串。
// 其它的门槛（重复版本号、并发发布）由唯一索引与「同一时间只有一个 active」的约束兜着
export const publishBlocker = (list: ProcessingFeeList | null): string => {
  if (!list) return '加工费规则库的版本不存在。'
  if (list.baseFees.length === 0) return '这份规则一条基线都没有，不能发布。先补上至少一条基线，再发布。'
  return ''
}

// 登记加工费代码的幂等计划：归一、去重、去掉已经登记过的，返回需要新建的键（保持传入次序）。
// 空键（全是分隔符的格子）不算代码，跳过
export const keysToRegister = (keys: readonly unknown[], existing: readonly string[]): string[] => {
  const seen = new Set(existing.map(normalizeFeeCode).filter(Boolean))
  const plan: string[] = []
  for (const key of keys.map(normalizeFeeCode)) {
    if (!key || seen.has(key)) continue
    seen.add(key)
    plan.push(key)
  }
  return plan
}

// 草稿内容（整份替换）的校验：返回问题清单（空数组 = 可以写入）。金额必须是非负有限数；
// 检查项的 id 不能重复（评审按 id 对上核心包的条件）；基线的 id 也不能重复
export type DraftContent = {
  note?: unknown
  source?: unknown
  sources?: unknown
  baseFees?: unknown
  dfmChecks?: unknown
  uplift?: unknown
}

export const validateDraftContent = (content: DraftContent): string[] => {
  const problems: string[] = []
  const fees = recordsOf(content.baseFees)
  if (fees.length === 0) problems.push('基线至少要有一条规则。')
  const feeIds = new Set<string>()
  fees.forEach((entry, index) => {
    const where = `基线第 ${index + 1} 条`
    const id = textOf(entry.id)
    if (!id) problems.push(`${where}缺少 id。`)
    else if (feeIds.has(id)) problems.push(`${where}的 id「${id}」重复了。`)
    else feeIds.add(id)
    const feeCNY = finiteNumber(entry.feeCNY)
    if (feeCNY === null || feeCNY < 0) problems.push(`${where}的单件加工费要是 0 或正数。`)
    if (normalizeProcessCategory(entry.processCategory) === 'unknown') problems.push(`${where}的工序认不出来（贴片、机插、径向插件、轴向插件、铆钉、其它六种之一）。`)
  })
  const checkIds = new Set<string>()
  recordsOf(content.dfmChecks).forEach((entry, index) => {
    const where = `检查项第 ${index + 1} 条`
    const id = textOf(entry.id)
    if (!id) problems.push(`${where}缺少 id。`)
    else if (checkIds.has(id)) problems.push(`${where}的 id「${id}」重复了。`)
    else checkIds.add(id)
    if (!textOf(entry.title)) problems.push(`${where}缺少标题。`)
    if (!textOf(entry.message)) problems.push(`${where}缺少提示。`)
    const adjustment = finiteNumber(entry.adjustmentPerPieceCNY)
    if (entry.adjustmentPerPieceCNY !== undefined && entry.adjustmentPerPieceCNY !== null && (adjustment === null || adjustment < 0)) problems.push(`${where}的每件调整额要是 0 或正数。`)
  })
  const uplift = upliftOf(content.uplift)
  if (uplift && uplift.perPieceCNY < 0) problems.push('统一上调的金额不能是负数。')
  return problems
}

// 版本视图（列表页用）：集合文档里挑得出来的几个数
export type FeeListSummaryView = {
  id: string
  version: string
  status: string
  note: string
  source: string
  baseFeeCount: number
  dfmCheckCount: number
  upliftPerPieceCNY: number | null
  publishedAt: string | null
  createdAt: string
  createdFrom: string | null
}

export const summaryViewOf = (doc: Record<string, unknown> & { id: unknown }): FeeListSummaryView => {
  const list = feeListOfDoc(doc)
  const instant = (value: unknown): string | null => {
    if (!value) return null
    const time = value instanceof Date ? value.getTime() : new Date(String(value)).getTime()
    return Number.isFinite(time) ? new Date(time).toISOString() : null
  }
  return {
    id: String(doc.id),
    version: list?.version ?? '',
    status: typeof doc.status === 'string' ? doc.status : '',
    note: list?.note ?? '',
    source: list?.source ?? 'manual',
    baseFeeCount: list?.baseFees.length ?? 0,
    dfmCheckCount: list?.dfmChecks.length ?? 0,
    upliftPerPieceCNY: list?.uplift?.perPieceCNY ?? null,
    publishedAt: instant(doc.publishedAt),
    createdAt: instant(doc.createdAt) ?? '',
    createdFrom: doc.createdFrom ? String(typeof doc.createdFrom === 'object' && doc.createdFrom !== null && 'id' in (doc.createdFrom as object) ? (doc.createdFrom as { id: unknown }).id : doc.createdFrom) : null,
  }
}
