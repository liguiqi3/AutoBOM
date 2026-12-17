import type { Access, PayloadRequest } from 'payload'

import { can } from '@/lib/access/policy'

// 规则（分类、封装、算子）只在所属版本是草稿时可改可删：已发布/已归档的版本锁定为只读，
// 调整规则一律从「复制为新草稿」开始。集合钩子里有同样的拦截；这里再拦一次是为了让后台把这类规则
// 直接渲染成只读——不出现保存与删除按钮，而不是等人点了才报错
export const ruleInDraftVersion = (slug: 'regex-patterns' | 'classification-rules' | 'package-rules') => {
  const access: Access = async ({ req, id }: { req: PayloadRequest; id?: number | string }) => {
    if (!can(req.user, 'rules.write')) return false
    // 按条件批量更新时拿不到单条 ID：放行到钩子，由钩子逐条判断
    if (id === undefined || id === null) return true
    const doc = await req.payload.findByID({ collection: slug, id, depth: 1, overrideAccess: true }).catch(() => null)
    const version = doc?.ruleVersion as { id?: string; status?: string } | string | null | undefined
    if (!version) return false
    const status =
      typeof version === 'object'
        ? version.status
        : (await req.payload.findByID({ collection: 'rule-versions', id: version, depth: 0, overrideAccess: true }).catch(() => null))?.status
    return status === 'draft'
  }
  return access
}
