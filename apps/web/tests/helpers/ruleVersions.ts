import type { Payload } from 'payload'

import { ensureDefaultRuleVersion } from '@/modules/matching'

// 极早的发布时间：默认解析取「已发布版本里 publishedAt 最新的一个」（见 ensureDefaultRuleVersion），永远先选别的已发布版本
const OLD_PUBLISHED_AT = '2000-01-01T00:00:00.000Z'

// 发布用例自建的规则版本，但不让它成为「运行采用的版本」。
// 直接发布的话它就成了最新的已发布版本：并行跑的别的用例文件里，没指定版本的匹配（导入 Worker、Headless 落库转化）
// 采样的正是这一份，匹配运行随之挂到它上面；本用例收尾按 ID 删版本时被外键挡住
// （matching_runs.rule_version_id 非空；2026-12-04 本地整轮验证时 bomVersionDiff 就这样失败过一次，
// 当时并行的是一条 520 行的异步转化用例）。
// 分两步：先确保库里有系统初始版本（否则本用例这一份是唯一的已发布版本，照样被采样），再把发布时间置为极早。
// 用了它的用例自己的匹配要显式传 ruleVersionId，不要依赖默认解析。
export const publishRuleVersionQuietly = async (payload: Payload, id: string) => {
  await ensureDefaultRuleVersion(payload)
  return payload.update({
    collection: 'rule-versions',
    id,
    data: { status: 'published', publishedAt: OLD_PUBLISHED_AT },
    overrideAccess: true,
  })
}
