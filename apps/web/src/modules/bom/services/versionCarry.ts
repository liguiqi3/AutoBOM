// 换版沿用带上子 BOM 的引用（清单第 192 节）：旧版的人工结论沿用到新版时，被沿用那一行在旧版上引用的子 BOM
// 一起带到新版的同一行，与重新解析带引用（清单第 170 节）同一个做法：带之前逐行重新核对（子 BOM 存在、同一个客户、
// 不成环、层数有上限、新版没有冻结 / 已交付 / 已归档），新版这一行上已经设了别的引用时不覆盖。
// 带不过去的那一行记下原因，不算沿用失败——结论已经沿用好了。
// 结论由复核模块的沿用服务写（review/services/carryOver.ts），它把「旧版的哪一行对应新版的哪一行」交出来；
// 复核模块不能反过来依赖 BOM 模块（BOM 模块已经依赖复核模块），所以把两步串起来的地方在这里
import type { Payload } from 'payload'

import { carryOverReviews, type CarryOverInput, type CarryOverResult } from '@/modules/review'

import { carryOverSubBomReferences, type SubBomCarriedRow, type SubBomNotCarriedRow } from './subBom'

// 引用带得怎么样：carried 是新版的行，notCarried 是旧版的行（哪一处引用没带过去，去旧版里找）；
// failed 是带引用的那一步出了意外（结论已经沿用好）：原因记在服务器日志里，引用要在新版上手工设置
export type VersionCarryReferences = { carried: SubBomCarriedRow[]; notCarried: SubBomNotCarriedRow[]; failed: boolean }

export type CarryOverWithReferencesResult = CarryOverResult & { subBomReferences: VersionCarryReferences }

const NONE: VersionCarryReferences = { carried: [], notCarried: [], failed: false }

// 带得值不值得提一句：真带了、有没带过去的、或出了意外。没什么可带的（旧版这些行都没有引用）不提
export const hasCarryReferences = (refs: VersionCarryReferences | null | undefined): boolean =>
  Boolean(refs && (refs.failed || refs.carried.length > 0 || refs.notCarried.length > 0))

const carryReferences = async (payload: Payload, result: CarryOverResult, actorId: string): Promise<VersionCarryReferences> => {
  // 没有沿用任何一行时不去查旧版的引用：没有对应关系，也就没有要带的
  if (result.carriedPairs.length === 0) return NONE
  try {
    const carried = await carryOverSubBomReferences(payload, {
      baseBomId: result.baseBomId,
      targetBomId: result.targetBomId,
      pairs: result.carriedPairs,
      actorId,
      source: 'compare',
    })
    return { ...carried, failed: false }
  } catch (error: unknown) {
    // 结论已经写好了：这里只记下来，不让调用方以为整次沿用都失败了
    payload.logger.error(
      `换版沿用之后带子 BOM 的引用时出了意外：${error instanceof Error ? error.message : String(error)}（旧版 ${result.baseBomId}，新版 ${result.targetBomId}）`,
    )
    return { carried: [], notCarried: [], failed: true }
  }
}

// 页面上的换版沿用（对比页的整批沿用与逐行的「保留原始」）：带完整的权限点与客户范围守卫（在复核模块的沿用服务里）
export const carryOverVersionReviews = async (payload: Payload, input: CarryOverInput): Promise<CarryOverWithReferencesResult> => {
  // 没登录、没有权限点的在复核模块的沿用服务里拦下（401 / 403）
  const actorId = String(input.user?.id ?? '')
  const result = await carryOverReviews(payload, input)
  return { ...result, subBomReferences: await carryReferences(payload, result, actorId) }
}
