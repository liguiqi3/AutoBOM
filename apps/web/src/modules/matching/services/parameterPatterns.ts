import type { Payload } from 'payload'

import type { ParameterPattern } from '@autobom/importers'

// 参数提取与匹配运行读取同一个已发布规则版本；缺少算子时使用内置提取逻辑。
export const loadParameterPatterns = async (payload: Payload, ruleVersionId: string): Promise<ParameterPattern[]> => {
  const result = await payload.find({
    collection: 'regex-patterns',
    where: { and: [{ ruleVersion: { equals: ruleVersionId } }, { enabled: { equals: true } }] },
    sort: 'priority',
    limit: 500,
    overrideAccess: true,
  })

  return result.docs
    .map((doc) => ({ name: String(doc.name || ''), pattern: String(doc.pattern || ''), flags: String(doc.flags || 'i') }))
    .filter((item: ParameterPattern) => item.pattern.length > 0)
}

export type PersonalPattern = ParameterPattern & { id: string; customers: string[] }

// 上传人的个人规则：只取启用的，且「适用客户」包含本次 BOM 的客户、或未限定客户。
// 未限定客户的规则对该用户能上传的任何客户生效；能上传哪些客户由上传接口的权限校验把关
export const loadPersonalPatterns = async (payload: Payload, input: { ownerId: string; customerId: string }): Promise<PersonalPattern[]> => {
  const result = await payload.find({
    collection: 'user-regex-rules',
    where: {
      and: [
        { owner: { equals: input.ownerId } },
        { enabled: { equals: true } },
        { or: [{ applicableCustomers: { exists: false } }, { applicableCustomers: { contains: [input.customerId] } }] },
      ],
    },
    sort: 'priority',
    limit: 500,
    depth: 0,
    overrideAccess: true,
  })

  return result.docs
    .map((doc) => ({
      id: String(doc.id),
      name: String(doc.name || ''),
      pattern: String(doc.pattern || ''),
      flags: String(doc.flags || 'i'),
      customers: (doc.applicableCustomers || []).map((item) => String(item)),
    }))
    .filter((item) => item.pattern.length > 0)
}
