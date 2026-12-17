// 现成可对比的版本对（清单第 190 节）：同一个项目下按导入时间排好的相邻两份（基准在前、目标在后），只算解析完成的。
// 总览的「BOM 对比」面板与对比页的起始面板拿它画「点一下就并排看」的入口；新导入的那一对排在前面。
// 只认项目下的版本：没有归项目的 BOM 可能是同一客户的几块不同的板子，不能当成彼此的版本（那两个下拉照样可以选）
// 纯函数，不依赖 Node、数据库与 Payload：浏览器端的组件也从 client.ts 取它
import type { ComparableBomOption } from './versionDiff'

export type VersionPair = { key: string; base: ComparableBomOption; target: ComparableBomOption }

export const listVersionPairs = (boms: readonly ComparableBomOption[]): VersionPair[] => {
  const groups = new Map<string, ComparableBomOption[]>()
  for (const bom of boms) {
    if (bom.parseStatus !== 'completed' || !bom.projectId) continue
    const key = `${bom.customerId}|${bom.projectId}`
    const group = groups.get(key)
    if (group) group.push(bom)
    else groups.set(key, [bom])
  }
  const pairs: VersionPair[] = []
  for (const group of groups.values()) {
    const ordered = [...group].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.versionLabel.localeCompare(b.versionLabel))
    for (let index = 0; index + 1 < ordered.length; index += 1) {
      const base = ordered[index]
      const target = ordered[index + 1]
      if (base && target) pairs.push({ key: `${base.id}>${target.id}`, base, target })
    }
  }
  return pairs.sort((a, b) => b.target.createdAt.localeCompare(a.target.createdAt))
}
