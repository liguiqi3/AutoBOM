import type { Payload } from 'payload'

import { ensureDefaultRuleVersion } from '../../src/modules/matching/services/simpleMatcher'

// 现造一个属于指定客户、已完成的 BOM（含原始文件记录、导入任务与匹配运行），用于验证「范围之外的数据凭 URL 也打不开」。
// 开发库里本来就有别的客户的 BOM，用不上；全新库（CI）里一个都没有，这条越权检查不能因为没数据就跳过。
// 版本标识以 e2e-bom- 开头：cleanupE2eArtifacts 按这个前缀识别夹具数据并在收尾时清掉
export const seedForeignBom = async (payload: Payload, customerName = 'Aurora') => {
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)
  const customer = await payload.find({ collection: 'customers', where: { name: { equals: customerName } }, limit: 1, depth: 0, overrideAccess: true })
  if (!customer.docs[0]) throw new Error(`库里没有客户「${customerName}」，无法准备范围之外的 BOM。先执行 pnpm seed:e2e。`)
  const customerId = customer.docs[0].id
  const label = `e2e-bom-foreign-${stamp}`

  const stored = await payload.create({
    collection: 'stored-files',
    data: { filename: `${label}.xlsx`, originalFilename: `${label}.xlsx`, size: 128, sha256: label, storageKey: `e2e/${label}.xlsx`, bucket: 'autobom', sourceType: 'bom' },
    overrideAccess: true,
  })
  const job = await payload.create({
    collection: 'import-jobs',
    data: { jobType: 'bom_import', status: 'completed', sourceHash: label },
    overrideAccess: true,
  })
  const bomFile = await payload.create({
    collection: 'bom-files',
    data: { file: stored.id, customer: customerId, importJob: job.id, versionLabel: label, hash: label, parseStatus: 'completed' },
    overrideAccess: true,
  })
  const ruleVersion = await ensureDefaultRuleVersion(payload)
  await payload.create({
    collection: 'matching-runs',
    data: { bomFile: bomFile.id, customer: customerId, ruleVersion: ruleVersion.id, status: 'completed' },
    overrideAccess: true,
  })
  return bomFile
}
