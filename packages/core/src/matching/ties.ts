import type { CandidateEvidence, ConfidenceLevel, CoreCandidate } from './types'
import { dielectricKeyOf } from './dielectric'
import { voltageKeyOf } from './voltage'

// 首选的并列候选（路线图第一组「并列候选时降置信」）。
// 置信分级只看首选自己的分数。别的候选与它同分时，它排在前面只是因为同分时的先后顺序（库序、物料编码或并入的先后），不是因为分数上有依据；
// 这时候仍然标成「高置信」、又被「确认全部首选候选」一并确认，等于替人随手挑了一只。
//
// 但同分不都要人来挑：物料库里同一个规格常有几个厂家的料，同一只料号也常重复建档，这些同分的候选可以互换，
// 按库序取排在前面的是既定规则。所以只有同分的候选里「规格不同」才算并列：
// - 参数匹配的候选带 scoreBreakdown.spec（物料库里这一条参数记录的全部字段），逐项比；
// - 料号命中的候选带 scoreBreakdown.candidatePN（候选自己的制造商料号），比料号；
// - 一边有参数记录、另一边只有料号时比料号；两样都比不了的（来源不同、明细里没有这些字段）按规格不同处理。
// 两类情形不算并列：
// - 真值表指定的物料不算：那是客户历史确认过的结论，别的候选与它同分也不降；
// - 行上写了多只料号、各自都满分命中的不算（客户在表里列了可以互换的几只料）：同分的那几只是行上不同料号的命中时，
//   谁排前面照既定顺序来。同一只料号被两只物料认领（本体与别名）时行上只有这一只料，哪只是对的说不好，照样算并列。
// 纯函数、零依赖：匹配管线写置信与依据用一个口径，批量确认读候选上记下的结果。

type TieLike = Pick<CoreCandidate, 'material' | 'score' | 'rank'> & { matchSource?: string | null; scoreBreakdown?: unknown }

export type TieMember = {
  material: string
  // 在这一行候选里的名次
  rank: number
  score: number
  // 给人看的标识：物料编码，其次候选自己的料号；都没有时为空
  code?: string
  candidatePN?: string
  // 与被比较的那个候选是不是同一个规格
  sameSpec: boolean
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

const text = (value: unknown): string => (value === undefined || value === null ? '' : String(value).trim())

// 料号的规范形：去掉分隔符、不分大小写（与 normalizePNForSimilarity 同一个写法；这里不引入 pipeline，免得两个文件互相引用）
const pnKey = (value: unknown) => text(value).toUpperCase().replace(/[^A-Z0-9]/g, '')

// 规格字段压成规范串：有空值的字段按键名排序，值去首尾空白、不分大小写。
// 温度特性按介质的规范写法比（NP0 与 C0G 是同一种介质）；耐压按耐压的规范写法比（100 VDC 与 100 VRRM 是同一种耐压，
// 认不出的写法——no_voltage 这类「没记」的记号——照原文比）
const specValue = (key: string, value: unknown) => {
  if (key === 'temperature') return dielectricKeyOf(value)
  if (key === 'voltage') return voltageKeyOf(value) || text(value).toUpperCase()
  return text(value).toUpperCase()
}

const specKey = (spec: Record<string, unknown>) =>
  Object.keys(spec)
    .filter((key) => text(spec[key]))
    .sort()
    .map((key) => `${key}=${specValue(key, spec[key])}`)
    .join('|')

const candidateSpecKey = (candidate: TieLike) => specKey(asRecord(asRecord(candidate.scoreBreakdown).spec))
const candidatePNOf = (candidate: TieLike) => pnKey(asRecord(candidate.scoreBreakdown).candidatePN)
const codeOf = (candidate: TieLike) => {
  const bd = asRecord(candidate.scoreBreakdown)
  return text(asRecord(bd.tieBreak).materialCode) || text(bd.materialCode) || text(bd.candidatePN)
}

// 两只候选是不是同一个规格
export const sameSpec = (left: TieLike, right: TieLike): boolean => {
  const leftSpec = candidateSpecKey(left)
  const rightSpec = candidateSpecKey(right)
  if (leftSpec && rightSpec) return leftSpec === rightSpec
  const leftPN = candidatePNOf(left)
  const rightPN = candidatePNOf(right)
  return leftPN !== '' && leftPN === rightPN
}

const sameScore = (left: unknown, right: unknown) => Math.abs(Number(left) - Number(right)) < 1e-9

// 一行候选里与首选同分的那一组（含首选），顺序照候选的原顺序；没有候选时为空
export const topScoreGroup = (candidates: ReadonlyArray<TieLike>): TieLike[] => {
  const [top, ...rest] = candidates
  if (!top) return []
  return [top, ...rest.filter((candidate) => sameScore(candidate.score, top.score))]
}

// 真值表指定的物料（期望物料）
export const isTruthExpected = (candidate: TieLike) => candidate.matchSource === 'truth' || asRecord(candidate.scoreBreakdown).truth !== undefined

// 候选是行上写的哪一只料号的满分命中：本体或别名的精确命中（matchedPN 是行上的那只料号），或者去掉写法差异后一模一样的
// 模糊命中（sourcePN 是行上的那只料号）。不是料号一路的满分命中时为空
const declaredPNOf = (candidate: TieLike): string => {
  const bd = asRecord(candidate.scoreBreakdown)
  if (bd.pn !== undefined || bd.pnAlias !== undefined) return pnKey(bd.matchedPN)
  if (bd.pnFuzzy !== undefined && Number(bd.pnFuzzy) >= 100) return pnKey(bd.sourcePN)
  return ''
}

// 这一只同分的候选要不要人来挑：规格与首选不同，并且不是「行上写的另一只料号的满分命中」
const needsChoice = (top: TieLike, candidate: TieLike): boolean => {
  if (sameSpec(top, candidate)) return false
  const topPN = declaredPNOf(top)
  const candidatePN = declaredPNOf(candidate)
  return !(topPN !== '' && candidatePN !== '' && candidatePN !== topPN)
}

// 这一组同分的候选算不算并列：不止一只，首选不是真值表指定的物料，并且组里有要人来挑的
export const isTiedGroup = (group: ReadonlyArray<TieLike>): boolean => group.length > 1 && !isTruthExpected(group[0] as TieLike) && group.slice(1).some((candidate) => needsChoice(group[0] as TieLike, candidate))

// 置信降一级：高 → 中，中 → 低，低还是低
export const downgradeConfidence = (level: ConfidenceLevel): ConfidenceLevel => (level === 'high' ? 'medium' : level === 'medium' ? 'low' : 'low')

// 与这一只候选同分的其它候选。rank 是它们在这一行全部候选里的名次（被候选数量上限截掉的名次可能比上限大）
export const tieMembersOf = (candidate: TieLike, group: ReadonlyArray<TieLike>): TieMember[] =>
  group
    .filter((member) => member.material !== candidate.material)
    .map((member) => {
      const bd = asRecord(member.scoreBreakdown)
      const candidatePN = text(bd.candidatePN)
      const code = codeOf(member)
      return {
        material: member.material,
        rank: member.rank,
        score: member.score,
        ...(code ? { code } : {}),
        ...(candidatePN ? { candidatePN } : {}),
        sameSpec: sameSpec(candidate, member),
      }
    })

// 并列的依据：写明是并列，补充信息里列出同分的候选里规格不同的那几只（物料编码，其次料号）。
// 规格相同的同分候选不是要人来挑的原因，不列。文字不带数量：界面按语言重拼依据时不用再分单复数
export const tiedEvidence = (members: ReadonlyArray<TieMember>): CandidateEvidence => {
  const codes = [...new Set(members.filter((member) => !member.sameSpec).map((member) => member.code).filter((code): code is string => Boolean(code)))]
  return { kind: 'tied', label: '并列', ...(codes.length > 0 ? { detail: codes.join(', ') } : {}) }
}

// 候选上记下的并列结果（匹配管线写进 scoreBreakdown.tiedWith）：有别的同分候选就是并列的候选。
// 集合里的候选文档、管线里的对象都能直接传进来
export const tiedWithOf = (candidate: { scoreBreakdown?: unknown }): TieMember[] => {
  const tiedWith = asRecord(candidate.scoreBreakdown).tiedWith
  return Array.isArray(tiedWith) ? (tiedWith as TieMember[]) : []
}

export const isTiedCandidate = (candidate: { scoreBreakdown?: unknown }): boolean => tiedWithOf(candidate).length > 0
