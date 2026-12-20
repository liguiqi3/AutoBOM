import type { ProcessingFeeList } from '@autobom/core'
import type { Client } from 'pg'

import { loadPublishedProcessingFeeList, registerFeeCodes } from '@/modules/processingFee'

// 物料导入与成本回填要用加工费规则库的两样东西——「现行发布的规则清单」与「登记导入时见过的加工费代码」。
// 底层实现是加工费模块只有一个数据库连接（pg 的 query 形状：Client / Pool 都行）时用的两个入口：
// modules/processingFee/services/sqlClient.ts 的 loadPublishedProcessingFeeList(client) 与
// registerFeeCodes(client, keys)，经 @/modules/processingFee 的入口导出。
// 「不抛错」由本文件的对外入口自己兜：函数体整体包在 try / catch 里，底下的实现无论怎么抛——规则库表
// 还没建、连接不可用——调用方拿到的都是 null / 静默返回，只在接缝里记一条日志。
// 所以导入的 CLI 与 Worker、成本回填三处调用都不需要各自的 .catch。
// 取不到现行清单时（还没有发布过、或查询失败）导入与回填按「还没有规则库」的口径拆：
// cost_basis = 'no-rule'，采购成本先按总成本记（见 splitMaterialCosts 的注释）；登记是幂等的，失败不影响导入。

const warnFeeSeam = (message: string, error: unknown) => {
  console.warn(
    JSON.stringify({
      level: 'warning',
      message,
      error: error instanceof Error ? error.message : String(error),
    }),
  )
}

// 取现行发布的加工费规则清单；还没有发布过或查询失败时回 null（导入与回填按 no-rule 拆）。不抛错
// 底层实现允许抛错；单测经对外入口的第二个参数注入替身，真正走到兜底分支
export const loadProcessingFeeListForImport = async (
  client: Pick<Client, 'query'>,
  load: (client: Pick<Client, 'query'>) => Promise<ProcessingFeeList | null> = loadPublishedProcessingFeeList,
): Promise<ProcessingFeeList | null> => {
  try {
    return await load(client)
  } catch (error) {
    warnFeeSeam('loading the published processing fee list failed; the import falls back to no-rule', error)
    return null
  }
}

// 登记这次导入见过的加工费用代码归一键（去重、去空由调用方做），幂等；失败只记日志、不影响导入。不抛错
export const registerSeenFeeCodes = async (
  client: Pick<Client, 'query'>,
  keys: string[],
  register: (client: Pick<Client, 'query'>, keys: string[]) => Promise<void> = registerFeeCodes,
): Promise<void> => {
  try {
    await register(client, keys)
  } catch (error) {
    warnFeeSeam('registering the seen processing fee codes failed', error)
  }
}
