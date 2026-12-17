import { PATTERN_LIMITS } from './limits'
import { checkPatternPerformance } from './performance'
import { compilePattern } from './safety'

// 上限定义在 limits.ts（页面组件也要用，不能依赖本模块的服务端实现）
export { PATTERN_LIMITS } from './limits'

// 可用的 flags 与 JavaScript 正则一致
const FLAG_LETTERS = /^[dgimsuvy]*$/

const invalid = (message: string) => Object.assign(new Error(message), { status: 422 })

export type UsablePattern = { name: string; pattern: string; flags: string }

// 保存正则算子前的统一校验，共享算子库与个人规则共用。
// 抛出的错误带 status，接口层按 422 返回可读原因（文案在 i18n/apiMessages 里登记）
export const assertUsablePattern = async (input: { name?: unknown; pattern?: unknown; flags?: unknown }): Promise<UsablePattern> => {
  const name = String(input.name ?? '').trim()
  const pattern = String(input.pattern ?? '')
  const flags = String(input.flags ?? '').trim() || 'i'

  if (!name || name.length > PATTERN_LIMITS.name) throw invalid(`算子名称不能为空，且不超过 ${PATTERN_LIMITS.name} 个字符。`)
  if (!pattern || pattern.length > PATTERN_LIMITS.pattern) throw invalid(`正则表达式不能为空，且不超过 ${PATTERN_LIMITS.pattern} 个字符。`)
  if (flags.length > PATTERN_LIMITS.flags || !FLAG_LETTERS.test(flags)) throw invalid('正则 flags 只能包含 d g i m s u v y。')
  if (!compilePattern(pattern, flags).ok) throw invalid('正则表达式无法编译，请检查语法。')

  const performance = await checkPatternPerformance(pattern, flags)
  if (!performance.ok) throw invalid('正则执行过久，存在严重回溯，请简化表达式。')

  return { name, pattern, flags }
}
