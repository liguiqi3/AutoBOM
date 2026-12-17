import { APIError } from 'payload'
import type { Payload } from 'payload'

import { translatorOf } from '@/i18n/language'

export const RULE_COLLECTIONS = ['classification-rules', 'package-rules', 'regex-patterns'] as const
export type RuleCollection = (typeof RULE_COLLECTIONS)[number]

// 请求上下文只用来取后台界面的语言（拒绝原因按它取词）；不带请求的调用按默认语言
export const assertRuleVersionEditable = async (
  payload: Payload,
  value: unknown,
  req?: { i18n?: { language?: string } } | null,
) => {
  const id = value && typeof value === 'object' && 'id' in value ? String(value.id) : String(value ?? '')
  const t = translatorOf(req)
  if (!id) throw new APIError(t('adm.rules.reason.versionRequired'), 422)
  const version = await payload.findByID({ collection: 'rule-versions', id, overrideAccess: true })
  if (version.status !== 'draft') throw new APIError(t('adm.rules.reason.rulesLocked'), 422)
}

// 按版本聚合三类规则条数：发布门槛、规则版本页与草稿合并结果共用
export const countRulesByFamily = async (payload: Payload, versionId: string): Promise<Record<RuleCollection, number>> => {
  const results = await Promise.all(
    RULE_COLLECTIONS.map((collection) =>
      payload.find({ collection, where: { ruleVersion: { equals: versionId } }, limit: 0, overrideAccess: true }),
    ),
  )
  return {
    'classification-rules': results[0].totalDocs,
    'package-rules': results[1].totalDocs,
    'regex-patterns': results[2].totalDocs,
  }
}

// 发布阻断原因：结构化原因码。给操作人看的说明按请求语言从词典取词（ver.problem.*，见 rules 模块的 describeProblemFor）
export type PublicationProblem =
  | { code: 'legacy_single_file' }
  | { code: 'not_persisted' }
  | { code: 'missing_family'; collection: RuleCollection }

// 发布门槛（PRD §7.5-3 / §9.2）：匹配运行只读取同一版本的规则，不跨版本回退，
// 因此可发布版本必须自带完整的分类、封装与参数算子；旧文件单文件版本只承担来源追溯。
// 调用方手里已经有各规则族的条数时可以传入，省掉按版本再查三次
export const ruleVersionPublicationProblem = async (
  payload: Payload,
  version: { id?: string; versionCode: string },
  knownCounts?: Record<RuleCollection, number>,
): Promise<PublicationProblem | null> => {
  if (version.versionCode === 'legacy-bootstrap-v1') return null
  if (version.versionCode.startsWith('legacy-') && !version.versionCode.startsWith('legacy-bundle-')) {
    return { code: 'legacy_single_file' }
  }
  if (!version.id) return { code: 'not_persisted' }
  const counts = knownCounts ?? (await countRulesByFamily(payload, version.id))
  for (const collection of RULE_COLLECTIONS) {
    if (counts[collection] === 0) return { code: 'missing_family', collection }
  }
  return null
}
