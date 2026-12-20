// 统一上调：在整份加工费规则上叠一个单件上调（「现有加工费统一上调 0.3 元」落在单件上，
// 维护人 2026-12-19 的读法）。不改入参：规则库按整份替换存储，原基线（不含上调）要留着核对总成本拆分。
import type { ProcessingFeeList, ProcessingFeeUplift } from './types'

// 上调之后的整份规则（新的对象；baseFees / dfmChecks / sources 逐条浅拷贝，不共享数组）。
// 原来就有上调的替换掉；note 里追加一句（重复上调时每次追加，历史留痕靠规则库的版本，note 只说明当前状态）。
export const applyUplift = (list: ProcessingFeeList, perPieceCNY: number, reason: string): ProcessingFeeList => {
  const uplift: ProcessingFeeUplift = { perPieceCNY, reason }
  return {
    ...list,
    sources: list.sources.map((ref) => ({ ...ref })),
    baseFees: list.baseFees.map((rule) => ({ ...rule })),
    dfmChecks: list.dfmChecks.map((check) => ({ ...check })),
    uplift,
    note: `${list.note}；单件加工费在基线之上统一上调 ${perPieceCNY} 元（${reason}）`,
  }
}
