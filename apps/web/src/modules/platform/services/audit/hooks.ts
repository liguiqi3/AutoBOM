import type { CollectionAfterChangeHook, CollectionAfterDeleteHook, DataFromCollectionSlug, PayloadRequest } from 'payload'

import { can, type Actor } from '@/lib/access/policy'

import { sanitizeAuditSnapshot } from './sanitize'

const getActorId = (req: any) => {
  const user = req?.user
  if (!user) return undefined
  return typeof user === 'object' ? user.id : user
}

// 规则版本的状态流转、BOM 行的人工确认、管理员维护账号记成语义化动作（PRD §9.4「规则发布」「人工确认」必须可检索），
// 其余集合沿用操作名
const describeAction = (targetType: string, operation: string, doc: any, previousDoc: any, managedByAdmin: boolean) => {
  if (targetType === 'rule-versions' && operation === 'update' && doc?.status !== previousDoc?.status) {
    if (doc?.status === 'published') return 'publish'
    if (doc?.status === 'archived') return 'archive'
  }
  // 人工确认有确认候选、手工绑定、驳回等好几种，一律记成「创建」的话审计员没法按动作筛选
  if (targetType === 'bom-row-reviews' && operation === 'create' && typeof doc?.action === 'string') return `review_${doc.action}`
  // 行评论（阶段 3-4）：添加记 review_comment（内部备注与提问用文档里的 kind 区分），标已解决是唯一允许的修改，记 review_resolve_comment
  if (targetType === 'bom-row-comments' && operation === 'create') return 'review_comment'
  if (targetType === 'bom-row-comments' && operation === 'update' && doc?.resolvedAt && !previousDoc?.resolvedAt) return 'review_resolve_comment'
  // 有「管理用户」权限的人在后台或经管理接口创建、修改、删除别人的账号：记成语义化动作，归「用户」模块，审计员按这三个动作筛选即可。
  // 本人改自己的资料（密码、手机号）不算账号管理，仍记普通的 update
  if (targetType === 'users' && managedByAdmin) {
    if (operation === 'create') return 'admin_create_user'
    if (operation === 'delete') return 'admin_delete_user'
    return 'admin_update_user'
  }
  return operation
}

// 是否在管理别人的账号：目标是用户集合，操作人有「管理用户」权限，且是新建或动的是别人的账号
const isAccountManagement = (targetType: string, operation: string, doc: { id?: unknown }, req: { user?: Actor | null }) =>
  targetType === 'users' && can(req?.user, 'users.manage') && (operation === 'create' || String(req?.user?.id) !== String(doc?.id))

// 写审计记录。关键点：带上 req，让审计写入加入当前请求的事务。
// 不带 req 时审计在另一个连接上写入，而审计行的「操作人」外键要校验用户行——如果本次改的正是操作人自己的账号，
// 更新事务还锁着那一行，两个连接互相等待，请求永远不返回（2026-11-26 管理员改自己的资料时实测挂死）。
// 审计写失败时的处理分两种：没有事务时审计只是一条独立的语句，失败只告警、不影响已完成的业务写入；
// 有事务时这条失败的语句已经让事务无法提交，继续走下去只会得到一个更难懂的提交错误——把真实原因抛出去，整次写入随之中止
const writeAudit = async (req: PayloadRequest, data: Partial<Omit<DataFromCollectionSlug<'audit-logs'>, 'meta'>>) => {
  try {
    await req.payload.create({
      collection: 'audit-logs',
      data: { ...data, meta: { source: 'payload-hook' } } as DataFromCollectionSlug<'audit-logs'>,
      overrideAccess: true,
      req,
    })
  } catch (error) {
    req.payload.logger?.warn({ err: error }, `写入 ${data.targetType} 审计日志失败`)
    if (req.transactionID) throw error
  }
}

// 快照整理：文档进审计快照之前由所属业务域做一次换算（例如账号的角色记录 ID 换成角色编码）。
// 审计钩子所在的平台层不认识业务域，所以由集合配置把自己的整理函数传进来
export type SnapshotResolver = (doc: Record<string, unknown>, req: PayloadRequest) => Promise<Record<string, unknown>>

export const auditAfterChange =
  (module: string, targetType: string, resolveSnapshot?: SnapshotResolver): CollectionAfterChangeHook =>
  async ({ doc, previousDoc, operation, req, context }) => {
    if (!req?.payload || targetType === 'audit-logs') return doc
    // 调用方声明本次变更不入审计：登录时间戳已由登录钩子单独记成「登录」，避免同一次登录留下两条记录
    if ((context as { skipAudit?: unknown } | undefined)?.skipAudit === true) return doc
    const managedByAdmin = isAccountManagement(targetType, operation, doc, req)

    // 变更前的文档没有经过读取钩子（不会带上按角色补出来的字段），所以变更前后都要过一遍整理
    const before = previousDoc ? ((await resolveSnapshot?.(previousDoc as Record<string, unknown>, req)) ?? previousDoc) : null
    const after = (await resolveSnapshot?.(doc as Record<string, unknown>, req)) ?? doc

    await writeAudit(req, {
      actor: getActorId(req),
      // 账号管理归到「用户」模块（与原先管理接口的记录一致），其余用户集合的变更归「安全与权限」
      module: managedByAdmin ? 'users' : module,
      action: describeAction(targetType, operation, doc, previousDoc, managedByAdmin),
      targetType,
      targetId: String(doc.id),
      // 快照脱敏后再落库：审计日志对审计员开放，不得留存认证秘密
      beforeData: before ? sanitizeAuditSnapshot(before, targetType) : null,
      afterData: sanitizeAuditSnapshot(after, targetType),
    })

    return doc
  }

export const auditAfterDelete =
  (module: string, targetType: string, resolveSnapshot?: SnapshotResolver): CollectionAfterDeleteHook =>
  async ({ doc, req }) => {
    if (!req?.payload || targetType === 'audit-logs') return doc

    const managedByAdmin = isAccountManagement(targetType, 'delete', doc, req)
    const before = (await resolveSnapshot?.(doc as Record<string, unknown>, req)) ?? doc
    await writeAudit(req, {
      actor: getActorId(req),
      module: managedByAdmin ? 'users' : module,
      action: describeAction(targetType, 'delete', doc, undefined, managedByAdmin),
      targetType,
      targetId: String(doc.id),
      beforeData: sanitizeAuditSnapshot(before, targetType),
      afterData: null,
    })

    return doc
  }
