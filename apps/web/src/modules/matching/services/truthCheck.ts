// 拿真值表核对匹配结果（清单第 140 节）：真值表对得上这一行的位号时，首选候选与真值表说的对不对。
// 这里只有纯函数，不查库：真值命中由 pickTruthMatch 给出（与匹配器同一个口径），物料类别由调用方查好传进来。
// 三种对不上：绑了期望物料而首选不是它（expected_mismatch）；真值给了类别、首选物料的类别与它冲突（category_conflict）；
// 真值给了类别而这一行没有候选（no_candidate）。对得上的行不列出来
import { truthCategoryRelation, type TruthMatch } from './simpleMatcher'

export const TRUTH_CHECK_KINDS = ['expected_mismatch', 'category_conflict', 'no_candidate'] as const
export type TruthCheckKind = (typeof TRUTH_CHECK_KINDS)[number]

// 越靠前越该先看
const SEVERITY: Record<TruthCheckKind, number> = { expected_mismatch: 0, category_conflict: 1, no_candidate: 2 }

// 一份匹配结果里某一行的首选：没有候选时物料是空的
export type TruthCheckedSide = { topMaterialId: string | null; topMaterialCategory: string | null }

export type TruthCheckInput = {
  rowId: string
  rowNo: number
  refdes: string
  description: string
  // 这一行命中的真值记录（没有命中时是 null）
  truth: TruthMatch | null
  // 要核对的那几份结果：真实匹配是一份，发布前仿真是基线与草稿两份
  sides: Record<string, TruthCheckedSide>
}

// uncertain：真值给了类别、首选物料也有，但物料没有类别（或者物料已经不在库里），两边比不了
export type TruthCheckRowSide = TruthCheckedSide & { kind: TruthCheckKind | null; uncertain: boolean }

export type TruthCheckRow = {
  rowId: string
  rowNo: number
  refdes: string
  description: string
  // 命中的真值记录说了什么；「未知 / 待定」这类不算类别的类别是空的
  truthCategory: string | null
  expectedMaterialId: string | null
  // 期望物料的编码与名称：查库的那一步补上（纯函数不查库）
  expectedMaterialCode?: string
  expectedMaterialName?: string
  sides: Record<string, TruthCheckRowSide>
}

export type TruthCheckKindCounts = Record<TruthCheckKind, number>

export type TruthCheckResult = {
  // 真值表里有东西可以核对的行：命中了真值记录，并且这条记录带了类别或期望物料
  expected: number
  withCategory: number
  withExpectedMaterial: number
  // 命中了真值记录、但它既没有类别也没有期望物料：无从核对，不计入上面
  uncheckable: number
  // 每一份结果里对得上的行数、核对不了的行数与三种对不上的行数（三者相加等于 expected）
  consistent: Record<string, number>
  uncertain: Record<string, number>
  counts: Record<string, TruthCheckKindCounts>
  // 任一份结果里对不上的行：先按最严重的那种、再按行号
  rows: TruthCheckRow[]
}

const emptyCounts = (): TruthCheckKindCounts => ({ expected_mismatch: 0, category_conflict: 0, no_candidate: 0 })

// 这一行在这一份结果里对不对得上：kind 是对不上的那一种，对得上（或者真值没给可以核对的东西）时是 null。
// 绑了期望物料时以它为准：首选就是期望物料就算对得上（物料类别与真值类别对不上是物料库的事，不算匹配没对上）
export const truthCheckStateOf = (truth: TruthMatch | null, side: TruthCheckedSide): { kind: TruthCheckKind | null; uncertain: boolean } => {
  if (!truth || (!truth.expectedMaterialId && !truth.category)) return { kind: null, uncertain: false }
  if (truth.expectedMaterialId) return { kind: side.topMaterialId === truth.expectedMaterialId ? null : 'expected_mismatch', uncertain: false }
  if (!side.topMaterialId) return { kind: 'no_candidate', uncertain: false }
  const relation = truthCategoryRelation(truth.category, side.topMaterialCategory)
  return { kind: relation === 'conflict' ? 'category_conflict' : null, uncertain: relation === 'unknown' }
}

export const truthCheckKindOf = (truth: TruthMatch | null, side: TruthCheckedSide): TruthCheckKind | null => truthCheckStateOf(truth, side).kind

export const checkRowsAgainstTruth = (rows: TruthCheckInput[], sideKeys: string[]): TruthCheckResult => {
  const result: TruthCheckResult = {
    expected: 0,
    withCategory: 0,
    withExpectedMaterial: 0,
    uncheckable: 0,
    consistent: Object.fromEntries(sideKeys.map((key) => [key, 0])),
    uncertain: Object.fromEntries(sideKeys.map((key) => [key, 0])),
    counts: Object.fromEntries(sideKeys.map((key) => [key, emptyCounts()])),
    rows: [],
  }
  const listed: Array<{ row: TruthCheckRow; severity: number }> = []
  for (const row of rows) {
    const truth = row.truth
    if (!truth) continue
    if (!truth.category && !truth.expectedMaterialId) {
      result.uncheckable += 1
      continue
    }
    result.expected += 1
    if (truth.category) result.withCategory += 1
    if (truth.expectedMaterialId) result.withExpectedMaterial += 1
    const sides: Record<string, TruthCheckRowSide> = {}
    let severity = Number.POSITIVE_INFINITY
    for (const key of sideKeys) {
      const side = row.sides[key] ?? { topMaterialId: null, topMaterialCategory: null }
      const { kind, uncertain } = truthCheckStateOf(truth, side)
      sides[key] = { ...side, kind, uncertain }
      if (kind) {
        result.counts[key][kind] += 1
        severity = Math.min(severity, SEVERITY[kind])
      } else if (uncertain) {
        result.uncertain[key] += 1
      } else {
        result.consistent[key] += 1
      }
    }
    if (!Number.isFinite(severity)) continue
    listed.push({
      severity,
      row: {
        rowId: row.rowId,
        rowNo: row.rowNo,
        refdes: row.refdes,
        description: row.description,
        truthCategory: truth.category ?? null,
        expectedMaterialId: truth.expectedMaterialId ?? null,
        sides,
      },
    })
  }
  listed.sort((left, right) => left.severity - right.severity || left.row.rowNo - right.row.rowNo)
  result.rows = listed.map((item) => item.row)
  return result
}
