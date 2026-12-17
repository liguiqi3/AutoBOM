import { APIError } from 'payload'
import type { CollectionBeforeValidateHook } from 'payload'

import { translatorOf } from '@/i18n/language'
import type { RegexPattern } from '@/payload-types'

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
// 关系字段可能是 ID，也可能是展开后的对象
const idOf = (value: unknown): string => {
  if (value && typeof value === 'object' && 'id' in value) return String(value.id)
  return typeof value === 'string' ? value : ''
}

// 算子的录入规则，后台表单、行内编辑与原管理接口共用（原先散落在接口里，后台表单走不到）：
// 1. 规则版本创建后不可改——换版本 = 在目标版本的草稿里新建；
// 2. 目标字段跟随算子名称——它决定导入时提取值写到哪一类参数下，沿用名称即可；
// 3. 同版本内同算子同表达式只留一条。
// 放在 beforeValidate：目标字段是必填项，要在字段校验之前补上。
// 注意：新建时 Payload 传给钩子的 originalDoc 是空对象，判断「是不是更新」只能看 operation
export const applyOperatorRules: CollectionBeforeValidateHook<RegexPattern> = async ({ data, originalDoc, operation, req, context }) => {
  const next = data as Record<string, unknown>
  const previous = operation === 'update' ? originalDoc : undefined
  // 拒绝原因按后台界面的语言取词
  const t = translatorOf(req)

  if (previous && next.ruleVersion !== undefined && idOf(next.ruleVersion) !== idOf(previous.ruleVersion)) {
    throw new APIError(t('adm.regex.reason.versionLocked'), 422)
  }

  if (next.name !== undefined || !previous?.targetField) {
    next.targetField = text(next.name ?? previous?.name)
  }

  // 合并/复制草稿是在复制库里已有的算子，来源之间可能本来就有同名同表达式的，调用方声明跳过查重
  if ((context as { skipDuplicateCheck?: unknown } | undefined)?.skipDuplicateCheck === true) return data

  const ruleVersionId = idOf(next.ruleVersion ?? previous?.ruleVersion)
  const name = text(next.name ?? previous?.name)
  const pattern = typeof next.pattern === 'string' ? next.pattern : text(previous?.pattern)
  if (!ruleVersionId || !name || !pattern) return data

  const existing = await req.payload.find({
    collection: 'regex-patterns',
    where: {
      and: [
        { ruleVersion: { equals: ruleVersionId } },
        { name: { equals: name } },
        { pattern: { equals: pattern } },
        ...(previous?.id ? [{ id: { not_equals: previous.id } }] : []),
      ],
    },
    limit: 1,
    depth: 0,
    overrideAccess: true,
    req,
  })
  if (existing.docs[0]) {
    throw new APIError(t('adm.regex.reason.duplicate'), 422)
  }

  return data
}
