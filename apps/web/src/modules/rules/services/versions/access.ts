import { APIError } from 'payload'
import type { Access, Payload, PayloadRequest } from 'payload'

import { can } from '@/lib/access/policy'
import { translatorOf } from '@/i18n/language'
import type { User } from '@/payload-types'

// 规则版本的「是不是草稿」要查库才知道。同一个请求里多个文档的访问判断共用这一份结果（挂在请求上下文里）
const statusOf = async (req: PayloadRequest, id: number | string): Promise<string | null> => {
  const context = req.context as { ruleVersionStatus?: Map<string, Promise<string | null>> }
  const cache = (context.ruleVersionStatus ??= new Map())
  const key = String(id)
  let pending = cache.get(key)
  if (!pending) {
    pending = req.payload
      .findByID({ collection: 'rule-versions', id, depth: 0, overrideAccess: true })
      .then((doc) => doc?.status ?? null)
      .catch(() => null)
    cache.set(key, pending)
  }
  return pending
}

// 规则版本的更新权限：有「维护规则」权限的可改草稿版本；已发布、已归档的版本只读——后台据此把整份表单渲染成只读、
// 不出现保存按钮，经 REST 的普通更新也会被拒。发布、归档这两步流转不走普通更新，走专门的
// transitionRuleVersion（在那里以系统身份写入，规则由集合钩子把关）
export const updateDraftOnly: Access = async ({ req, id }) => {
  const request = req as PayloadRequest
  if (!can(request.user, 'rules.write')) return false
  // 按条件批量更新时拿不到单条 ID：放行到钩子，由钩子逐条判断
  if (id === undefined || id === null) return true
  return (await statusOf(request, id)) === 'draft'
}

// 规则版本的流转（草稿 → 发布、草稿或已发布 → 归档）：要有「规则版本：复制合并、发布、归档」权限点（内置角色里只有系统管理员有）。
// 以系统身份写入（绕过「非草稿不可更新」的访问控制），所以必须在这里自己核对操作人；
// 单向流转、发布门槛、仿真门槛、publishedAt 仍由集合钩子把关。后台的生命周期条与原管理接口都走这里。
// 这里没有请求语言，拒绝原因按默认语言取词，接口层再按请求语言查表（i18n/apiMessages）
// overrideReason：仿真门槛没过、确有把握要越过时写的原因。经请求上下文带给集合钩子（REST 的调用方设不了这个上下文）；
// 门槛没有拦的时候它不起作用，不写审计、不留原因。
// req：调用方已经在数据库事务里时带上，发布与它写下的审计落在同一个事务里
export const transitionRuleVersion = async (
  payload: Payload,
  input: { id: string; status: 'published' | 'archived'; user: User | null | undefined; overrideReason?: string | null; req?: PayloadRequest },
) => {
  if (!can(input.user, 'rules.publish')) {
    throw new APIError(translatorOf()('adm.ver.reason.publishPermission'), 403)
  }
  const reason = typeof input.overrideReason === 'string' ? input.overrideReason.trim() : ''
  return payload.update({
    collection: 'rule-versions',
    id: input.id,
    data: { status: input.status },
    user: input.user,
    overrideAccess: true,
    ...(input.req ? { req: input.req } : {}),
    ...(reason && input.status === 'published' ? { context: { rulePublishGateOverride: { reason } } } : {}),
  })
}
