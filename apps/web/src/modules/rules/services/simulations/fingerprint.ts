import { createHash } from 'node:crypto'
import type { Payload, PayloadRequest } from 'payload'

import { RULE_COLLECTIONS } from '@/modules/matching'

// 一个规则版本里规则内容的指纹：发布前仿真用它判断「仿真之后规则有没有改过」。
// 仿真记录里存着仿真那一刻的指纹；发布时草稿的指纹与它不一样，这份仿真就不算数，要重新仿真。
//
// 版本自己的 hash 字段只记「由哪些来源版本复制而来」，草稿里的规则增删改之后不会变，不能拿它当这个用。
// 指纹由三类规则各自的「条数 + 最近一次改动的时间」算出：增删任何一条，条数会变；改任何一条，它的改动时间就成了最新的一个。
// 只认这三类，是因为匹配时规则版本只提供分类规则与封装别名（真值记录按客户读，不属于版本）。
// 调用方在数据库事务里时带上 req：规则从事务里读
export const ruleSetFingerprint = async (payload: Payload, versionId: string, req?: PayloadRequest): Promise<string> => {
  const parts: string[] = []
  for (const collection of RULE_COLLECTIONS) {
    const result = await payload.find({
      collection,
      where: { ruleVersion: { equals: versionId } },
      sort: '-updatedAt',
      limit: 1,
      depth: 0,
      overrideAccess: true,
      req,
    })
    const newest = result.docs[0] as { updatedAt?: string; createdAt?: string } | undefined
    parts.push(`${collection}:${result.totalDocs}:${newest?.updatedAt ?? ''}`)
  }
  return createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 32)
}
