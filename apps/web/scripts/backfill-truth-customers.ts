import 'dotenv/config'

import { getPayloadClient } from '../src/lib/payload'
import { parseTruthSignature } from '../src/modules/rules'

// 存量真值记录回填结构化客户维度（v0.5.2）：
// 签名前缀是客户名，按 customers.name 精确匹配；已带 customer 的条目跳过。
// 幂等：可重复执行；未匹配到客户的条目保持为空并打印清单。
const payload = await getPayloadClient()

const customers = await payload.find({ collection: 'customers', limit: 500, overrideAccess: true })
const byName = new Map(customers.docs.map((c) => [c.name.trim(), c.id]))
console.log(`客户主数据 ${customers.docs.length} 个：${[...byName.keys()].slice(0, 8).join(' / ')}${customers.docs.length > 8 ? ' …' : ''}`)

let updated = 0
const unmatched: string[] = []

// 每轮固定取"仍未回填"的首批（不递增 page：pagination:false 时 page 偏移会随结果集收缩而跳批）
// 连续两轮零进展即终止，避免末尾少量无法匹配的条目造成死循环
for (let round = 0; round < 20; round += 1) {
  const batch = await payload.find({
    collection: 'truth-records',
    where: { customer: { exists: false } },
    limit: 200,
    overrideAccess: true,
  })
  if (batch.docs.length === 0) break

  let roundUpdated = 0
  for (const doc of batch.docs) {
    const { customerName } = parseTruthSignature(doc.inputSignature)
    const customerId = customerName ? byName.get(customerName.trim()) : undefined
    if (!customerId) {
      unmatched.push(doc.inputSignature)
      continue
    }
    await payload.update({
      collection: 'truth-records',
      id: doc.id,
      data: { customer: customerId },
      overrideAccess: true,
    })
    updated += 1
    roundUpdated += 1
  }

  if (roundUpdated === 0) break
  if (batch.docs.length < 200) break
}

const remaining = await payload.count({ collection: 'truth-records', where: { customer: { exists: false } }, overrideAccess: true })
console.log(`回填完成：新增 customer 关联 ${updated} 条；未匹配 ${unmatched.length} 条（剩余无客户 ${remaining.totalDocs} 条）`)
if (unmatched.length > 0) {
  console.log('未匹配签名前缀示例：')
  for (const item of unmatched.slice(0, 10)) console.log(`  - ${item}`)
}
process.exit(0)
