import { createHash } from 'crypto'

import type { Payload } from 'payload'

import type { ClassificationRule, PackageRule, RegexPattern } from '@/payload-types'
import type { LegacyPlanItem, LegacyResult } from './legacy'

const sourceIds = ['base-class', 'classification-keys', 'classification-names', 'gear-mapping', 'packages', 'regex-patterns']
type RuleCollection = 'classification-rules' | 'package-rules' | 'regex-patterns'

const relationId = (value: unknown) =>
  value && typeof value === 'object' && 'id' in value ? String(value.id) : String(value ?? '')

export const legacyRuleBundleIdentity = (plan: LegacyPlanItem[]) => {
  const rules = plan.filter((item) => item.category === 'rules')
  if (rules.length !== sourceIds.length || sourceIds.some((id) => !rules.some((item) => item.id === id))) return null
  const ordered = sourceIds.map((id) => rules.find((item) => item.id === id)!)
  const hash = createHash('sha256').update(ordered.map((item) => `${item.id}:${item.sha256}`).join('\n')).digest('hex')
  return { ordered, hash, versionCode: `legacy-bundle-${hash.slice(0, 12)}` }
}

const allVersionRows = async (payload: Payload, collection: RuleCollection, versionId: string) => {
  const rows: unknown[] = []
  let page = 1
  while (true) {
    const result = await payload.find({ collection, where: { ruleVersion: { equals: versionId } }, limit: 500, page, overrideAccess: true })
    rows.push(...result.docs)
    if (!result.hasNextPage) break
    page += 1
  }
  return rows
}

const sameRuleContents = <T>(source: T[], copied: T[], signature: (row: T) => string) => {
  const tally = new Map<string, number>()
  for (const row of source) {
    const key = signature(row)
    tally.set(key, (tally.get(key) || 0) + 1)
  }
  for (const row of copied) {
    const key = signature(row)
    const count = tally.get(key) || 0
    if (count === 0) return false
    tally.set(key, count - 1)
  }
  return [...tally.values()].every((count) => count === 0)
}

const classificationSignature = (rule: ClassificationRule) => JSON.stringify({
  name: rule.name, priority: rule.priority, conditions: rule.conditions, outputs: rule.outputs, enabled: rule.enabled,
})
const packageSignature = (rule: PackageRule) => JSON.stringify({
  normalizedPackage: rule.normalizedPackage, aliases: rule.aliases?.map((alias) => alias.value),
  dimensions: rule.dimensions, priority: rule.priority, enabled: rule.enabled,
})
const patternSignature = (rule: RegexPattern) => JSON.stringify({
  name: rule.name, pattern: rule.pattern, flags: rule.flags, targetField: rule.targetField,
  extractType: rule.extractType, priority: rule.priority, enabled: rule.enabled,
})

const sourceRows = async (payload: Payload, ordered: LegacyPlanItem[]) => {
  const classifications: ClassificationRule[] = []
  const packages: PackageRule[] = []
  const patterns: RegexPattern[] = []
  const sources: Array<{ id: string; hash: string; versionCode: string; importJobId: string }> = []

  for (const item of ordered) {
    const versionCode = `legacy-${item.file.split(/[\\/]/).pop()}-${item.sha256.slice(0, 8)}`
    const result = await payload.find({ collection: 'rule-versions', where: { versionCode: { equals: versionCode } }, limit: 1, overrideAccess: true })
    const version = result.docs[0]
    if (!version || version.hash !== item.sha256 || !version.sourceImportJob) throw new Error(`规则来源版本不可追溯：${item.id}`)
    const importJobId = relationId(version.sourceImportJob)
    const job = await payload.findByID({ collection: 'import-jobs', id: importJobId, overrideAccess: true })
    if (job.status !== 'completed' || job.sourceHash !== item.sha256) throw new Error(`规则来源任务未完成或 Hash 不符：${item.id}`)
    sources.push({ id: item.id, hash: item.sha256, versionCode, importJobId })

    if (item.id === 'packages') {
      packages.push(...await allVersionRows(payload, 'package-rules', version.id) as PackageRule[])
    } else if (item.id === 'regex-patterns') {
      patterns.push(...await allVersionRows(payload, 'regex-patterns', version.id) as RegexPattern[])
    } else {
      classifications.push(...await allVersionRows(payload, 'classification-rules', version.id) as ClassificationRule[])
    }
  }
  if (!classifications.length || !packages.length || !patterns.length) throw new Error('规则来源缺少分类、封装或参数算子，不能形成完整规则包。')
  return { classifications, packages, patterns, sources }
}

export const verifyLegacyRuleBundle = async (payload: Payload, plan: LegacyPlanItem[]) => {
  const identity = legacyRuleBundleIdentity(plan)
  if (!identity) return { ok: true, problems: [] as string[], versionCode: null }
  const problems: string[] = []
  const result = await payload.find({ collection: 'rule-versions', where: { versionCode: { equals: identity.versionCode } }, limit: 1, overrideAccess: true })
  const version = result.docs[0]
  if (!version || version.hash !== identity.hash) return { ok: false, problems: [`完整规则包缺失或 Hash 不符：${identity.versionCode}`], versionCode: identity.versionCode }
  const source = await sourceRows(payload, identity.ordered)
  const expected = [source.classifications.length, source.packages.length, source.patterns.length]
  const collections: RuleCollection[] = ['classification-rules', 'package-rules', 'regex-patterns']
  for (let index = 0; index < collections.length; index += 1) {
    const rows = await payload.find({ collection: collections[index], where: { ruleVersion: { equals: version.id } }, limit: 0, overrideAccess: true })
    if (rows.totalDocs !== expected[index]) problems.push(`${collections[index]} 数量不符：预期 ${expected[index]}，实际 ${rows.totalDocs}`)
  }
  const copiedClassifications = await allVersionRows(payload, 'classification-rules', version.id) as ClassificationRule[]
  const copiedPackages = await allVersionRows(payload, 'package-rules', version.id) as PackageRule[]
  const copiedPatterns = await allVersionRows(payload, 'regex-patterns', version.id) as RegexPattern[]
  if (!sameRuleContents(source.classifications, copiedClassifications, classificationSignature)) problems.push('分类规则内容与来源不一致')
  if (!sameRuleContents(source.packages, copiedPackages, packageSignature)) problems.push('封装规则内容与来源不一致')
  if (!sameRuleContents(source.patterns, copiedPatterns, patternSignature)) problems.push('参数算子内容与来源不一致')
  return { ok: problems.length === 0, problems, versionCode: identity.versionCode }
}

export const assembleLegacyRuleBundle = async (payload: Payload, plan: LegacyPlanItem[]): Promise<LegacyResult | null> => {
  const identity = legacyRuleBundleIdentity(plan)
  if (!identity) return null
  const source = await sourceRows(payload, identity.ordered)
  const existing = await payload.find({ collection: 'rule-versions', where: { versionCode: { equals: identity.versionCode } }, limit: 1, overrideAccess: true })
  if (existing.docs[0]) {
    const verification = await verifyLegacyRuleBundle(payload, plan)
    if (!verification.ok) throw new Error(`现有完整规则包不完整，需人工核对：${verification.problems.join('；')}`)
    return { id: 'rule-bundle', outcome: 'skipped', detail: `${identity.versionCode} 已存在且规则数量通过核验` }
  }

  const version = await payload.create({
    collection: 'rule-versions',
    data: {
      versionCode: identity.versionCode,
      status: 'draft',
      hash: identity.hash,
      description: JSON.stringify({ type: 'legacy-rule-bundle', sources: source.sources }),
    },
    overrideAccess: true,
  })
  try {
    for (const rule of source.classifications) {
      await payload.create({ collection: 'classification-rules', data: {
        ruleVersion: version.id, name: rule.name, priority: rule.priority, conditions: rule.conditions,
        outputs: rule.outputs, enabled: rule.enabled,
      }, overrideAccess: true })
    }
    for (const rule of source.packages) {
      await payload.create({ collection: 'package-rules', data: {
        ruleVersion: version.id, normalizedPackage: rule.normalizedPackage,
        aliases: rule.aliases?.map((alias) => ({ value: alias.value })),
        dimensions: rule.dimensions, priority: rule.priority, enabled: rule.enabled,
      }, overrideAccess: true })
    }
    for (const rule of source.patterns) {
      await payload.create({ collection: 'regex-patterns', data: {
        ruleVersion: version.id, name: rule.name, pattern: rule.pattern, flags: rule.flags,
        targetField: rule.targetField, extractType: rule.extractType, priority: rule.priority, enabled: rule.enabled,
      }, overrideAccess: true })
    }
    const verification = await verifyLegacyRuleBundle(payload, plan)
    if (!verification.ok) throw new Error(verification.problems.join('；'))
  } catch (error) {
    // 仅清理由本次调用创建的草稿；不会接触既存或已发布版本。
    for (const collection of ['classification-rules', 'package-rules', 'regex-patterns'] as const) {
      await payload.delete({ collection, where: { ruleVersion: { equals: version.id } }, overrideAccess: true }).catch(() => undefined)
    }
    await payload.delete({ collection: 'rule-versions', id: version.id, overrideAccess: true }).catch(() => undefined)
    throw error
  }
  return { id: 'rule-bundle', outcome: 'created', detail: `${identity.versionCode} 草稿已汇集六份来源规则，待审核发布` }
}
