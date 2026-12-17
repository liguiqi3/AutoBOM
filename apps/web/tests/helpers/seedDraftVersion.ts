import { getPayload } from 'payload'
import config from '../../src/payload.config.js'

// 给后台规则版本页的用例用：一份最小草稿版本；complete 为真时三类规则各一条（「完整」才满足发布门槛）。
// 版本号带时间戳，重复运行不会撞车；清理只按创建时返回的 ID 删这一份
export async function seedDraft(options: { complete?: boolean } = {}): Promise<string> {
  const payload = await getPayload({ config })
  const versionCode = `e2e-lifecycle-${Date.now().toString(36)}`
  const version = await payload.create({
    collection: 'rule-versions',
    data: { versionCode, status: 'draft', hash: versionCode },
    overrideAccess: true,
  })
  if (!options.complete) return version.id

  const rules = [
    {
      collection: 'classification-rules',
      data: { ruleVersion: version.id, name: 'e2e 分类', priority: 100, conditions: { keyword: 'e2e' }, outputs: { category: 'e2e' }, enabled: true },
    },
    { collection: 'package-rules', data: { ruleVersion: version.id, normalizedPackage: 'e2e-pkg', priority: 100, enabled: true } },
    {
      collection: 'regex-patterns',
      data: { ruleVersion: version.id, name: 'e2e 算子', pattern: 'E2E\\d+', flags: 'i', targetField: 'e2e 算子', extractType: 'regex', priority: 100, enabled: true },
    },
  ]
  for (const rule of rules) {
    await payload.create({ ...rule, overrideAccess: true } as never)
  }
  return version.id
}

export async function cleanupDraft(id: string): Promise<void> {
  const payload = await getPayload({ config })
  // 草稿版本可以删：集合的删除钩子会先删掉版本里的规则。按 ID 删，只删这份用例自己建的草稿
  await payload.delete({ collection: 'rule-versions', id, overrideAccess: true })
}
