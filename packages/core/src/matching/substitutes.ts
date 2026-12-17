import type { CoreCandidate, SubstituteSource } from './types'

// 候选是不是「替代料」——客户偏好「替代料策略」的判定口径（平台蓝图 4.4、阶段 5 N5-01）。
// 纯函数、零依赖：匹配运行写标记、复核结论的拦截与界面上的提示共用同一个口径，不会各说各话。
//
// 原厂料号的物料只来自三处：真值表历史确认、PN 精确命中、PN 别名精确命中（别名库记的是同一个物料的其它叫法：
// 制造商 PN / 供应商 PN / 客户 PN / 历史名称）。其余来源找到的物料可以替换，但不是同一个料号：
// - pn_fuzzy   料号模糊命中（相似度过了阈值，字符串并不相同）
// - param_match 参数匹配（规格一致）
// - gear       档位回退（取最邻近的标准档位）
// - descriptor 描述关键词（器件类型 + 封装）

type SubstituteLike = {
  // 集合里的候选这两项都是可选的（旧数据可能没有）；来源认不出来时按「不算替代料」处理
  matchSource?: string | null
  // 任意形状都行：集合里的 JSON 字段、管线里的对象都直接传进来
  scoreBreakdown?: unknown
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

export const substituteSourceOf = (candidate: SubstituteLike): SubstituteSource | null => {
  const bd = asRecord(candidate.scoreBreakdown)
  // 先看候选的来源，再看得分明细里的键（后置评分只加分，不改来源与这几个键）
  switch (candidate.matchSource ?? '') {
    case 'precise':
      return 'param_match'
    case 'gear':
      return 'gear'
    case 'rule':
      return 'descriptor'
    case 'pn':
      return bd.pnFuzzy !== undefined ? 'pn_fuzzy' : null
    case 'truth':
      return null
    default:
      break
  }
  // 来源认不出来时只认明细：明细里没有替代来源的键就不算替代料（宁可漏标，不误标）
  if (bd.parameterMatch !== undefined) return 'param_match'
  if (bd.gear !== undefined) return 'gear'
  if (bd.descriptor !== undefined) return 'descriptor'
  if (bd.pnFuzzy !== undefined) return 'pn_fuzzy'
  return null
}

export const isSubstituteCandidate = (candidate: SubstituteLike): boolean => substituteSourceOf(candidate) !== null

// 这一行的首选是不是替代料：取排第一的候选。没有候选时为空
export const topSubstituteSource = (candidates: ReadonlyArray<Pick<CoreCandidate, 'matchSource' | 'scoreBreakdown'>>): SubstituteSource | null =>
  candidates.length > 0 ? substituteSourceOf(candidates[0]) : null
