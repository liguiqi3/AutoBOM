// 对比之后的取舍（纯函数，零依赖）：页面按它算「还剩几处没定」，导出时服务端用同一份逻辑算最终结果。
// 两个文件对比（清单第 188 节）时每一条差异都由人定：base = 保留左侧（旧文件的那一行），target = 采用右侧（新文件的那一行）；
// 未变化的行不用定。转换对比（原始 BOM ↔ 转换后）的取舍走复核结论，这里只提供每一行的状态判定（conversionStateOf）

import type { BomDiffEntry, BomDiffKind, BomDiffResult, BomDiffRowInput } from './diff'

export type DiffChoice = 'base' | 'target'

// 一行进合并结果的方式：未变化、采用右侧、保留左侧；没定的只出现在页面与校验里，不进导出
export type DiffResolution = 'unchanged' | 'target' | 'base' | 'undecided'

export type MergedBomRow = BomDiffRowInput & {
  kind: BomDiffKind
  resolution: DiffResolution
  baseRowNo: number | null
  targetRowNo: number | null
}

export type DiffMergeSummary = {
  total: number
  unchanged: number
  taken: number
  kept: number
  undecided: number
}

// 一条差异的键：新版有的按新版行，没有的（被删除的行）按旧版行
export const diffEntryKey = (entry: Pick<BomDiffEntry, 'base' | 'target'>): string => entry.target?.rowId || entry.base?.rowId || ''

// 未变化的行不用人定；位号移动、变更、新增、删除都要定
export const entryNeedsChoice = (entry: Pick<BomDiffEntry, 'kind'>): boolean => entry.kind !== 'unchanged'

// 取舍给的是「保留左侧」而这一条只有右侧（新增的行）：等于把这一行从结果里去掉，仍是有效的取舍；反过来同理
export const resolutionOf = (entry: Pick<BomDiffEntry, 'kind' | 'base' | 'target'>, choices: Record<string, DiffChoice>): DiffResolution => {
  if (!entryNeedsChoice(entry)) return 'unchanged'
  const choice = choices[diffEntryKey(entry)]
  return choice === 'base' || choice === 'target' ? choice : 'undecided'
}

// 合并：按取舍从两侧取行。新文件里有的行按新文件的行号排，保留下来的被删除行插回原来的位置（见下面 positionOf）
export const mergeBomDiff = (diff: Pick<BomDiffResult, 'entries'>, choices: Record<string, DiffChoice>): { rows: MergedBomRow[]; summary: DiffMergeSummary } => {
  const rows: MergedBomRow[] = []
  const summary: DiffMergeSummary = { total: 0, unchanged: 0, taken: 0, kept: 0, undecided: 0 }
  for (const entry of diff.entries) {
    const resolution = resolutionOf(entry, choices)
    if (resolution === 'undecided') {
      summary.undecided += 1
      continue
    }
    // 未变化与采用右侧取新版的行，保留左侧取旧版的行；该取的一侧没有行（新增的行保留左侧、删除的行采用右侧）就是不要这一行
    const source = resolution === 'base' ? entry.base : entry.target
    if (!source) continue
    if (resolution === 'unchanged') summary.unchanged += 1
    else if (resolution === 'base') summary.kept += 1
    else summary.taken += 1
    summary.total += 1
    rows.push({ ...source, kind: entry.kind, resolution, baseRowNo: entry.base?.rowNo ?? null, targetRowNo: entry.target?.rowNo ?? null })
  }
  // 新文件里有的行按新文件的行号排。只在旧文件里的行（保留下来的被删除行）插回原来的位置：排在旧文件里它后面第一行
  // 还在新文件里的那一行之前，后面都没有了就排在最后。不能直接拿旧行号去和新行号比——前面有行被删掉之后两种行号不是同一个坐标系
  const surviving = diff.entries
    .filter((entry) => entry.base && entry.target)
    .map((entry) => ({ old: entry.base?.rowNo ?? 0, new: entry.target?.rowNo ?? 0 }))
    .sort((a, b) => a.old - b.old)
  let lastNew = 0
  for (const entry of diff.entries) lastNew = Math.max(lastNew, entry.target?.rowNo ?? 0)
  const positionOf = (item: MergedBomRow): number => {
    if (item.targetRowNo !== null) return item.targetRowNo
    // 旧文件里它后面第一行还在新文件里的那一行（surviving 已按旧行号排好，二分找第一个比它靠后的）
    const baseRowNo = item.baseRowNo ?? 0
    let low = 0
    let high = surviving.length
    while (low < high) {
      const mid = (low + high) >> 1
      if (surviving[mid].old <= baseRowNo) low = mid + 1
      else high = mid
    }
    const after = surviving[low]
    return after ? after.new - 0.5 : lastNew + baseRowNo + 0.5
  }
  // 同一个位置上（挨着的几行被删除后又都保留下来）按旧文件的行号
  rows.sort((a, b) => positionOf(a) - positionOf(b) || (a.baseRowNo ?? 0) - (b.baseRowNo ?? 0))
  return { rows, summary }
}

// 转换对比里一行的状态。原始料号是客户文件里的，转换后的料号是人工结论选定的物料的：
//   waiting     还没匹配（行还没有跑过匹配）
//   pending     待定：有候选，还没有人工结论
//   unmatched   未匹配：跑过匹配，一个候选都没有
//   substituted 已替代：人工确认了一只与原始料号不同的物料
//   kept        保留原厂：人工驳回了全部候选，或确认的物料就是原始的那只料
//   ignored     已忽略
export type ConversionState = 'waiting' | 'pending' | 'substituted' | 'kept' | 'unmatched' | 'ignored'

export const CONVERSION_STATES: readonly ConversionState[] = ['waiting', 'pending', 'substituted', 'kept', 'unmatched', 'ignored']

const normPart = (value?: string | null): string => String(value ?? '').trim().replace(/\s+/g, ' ').toUpperCase()

// 两只料号是不是同一只料：两边都有料号、忽略大小写与空白之后相同
export const isSamePart = (left?: string | null, right?: string | null): boolean => {
  const a = normPart(left)
  const b = normPart(right)
  return a !== '' && a === b
}

export const conversionStateOf = (input: {
  currentStatus: string
  originalManufacturerPN?: string | null
  decidedManufacturerPN?: string | null
  candidateCount: number
  action?: string | null
}): ConversionState => {
  const status = input.currentStatus
  const action = input.action || ''
  if (status === 'ignored' || action === 'ignore_row') return 'ignored'
  if (status === 'rejected' || action === 'reject_all') return 'kept'
  if (status === 'confirmed') return isSamePart(input.originalManufacturerPN, input.decidedManufacturerPN) ? 'kept' : 'substituted'
  if (status === 'unprocessed' || status === 'parsed') return 'waiting'
  return input.candidateCount > 0 ? 'pending' : 'unmatched'
}
