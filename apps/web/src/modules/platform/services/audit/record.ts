import type { Payload, PayloadRequest } from 'payload'

import { sanitizeAuditSnapshot } from './sanitize'

export type AuditInput = {
  actor?: string | null
  module: string
  action: string
  targetType: string
  targetId: string
  // 变更之前的值：动作本身改了某条记录的几个字段时，与 afterData 成对记下（例如审批通过一条变更申请时物料各字段改之前的值）；
  // 不经集合钩子的动作多数没有「之前」可记，这一项留空
  beforeData?: Record<string, unknown> | null
  afterData?: Record<string, unknown> | null
  meta?: Record<string, unknown>
}

// 用户触发但不经过集合钩子的动作（重试/重解析/重跑/合并草稿）显式落审计（PRD §9.4）
// 审计写入失败只告警、不阻断业务动作，与集合钩子的容错口径一致。
// 传 req 时这条审计写进调用方的事务：任务状态与审计要一起成功或一起失败（导入回滚的完成审计）。
// 在事务里写入失败时不吞掉错误——事务已经作废，让调用方的提交失败、整体回滚
export const recordAudit = async (payload: Payload, input: AuditInput, options: { req?: PayloadRequest } = {}) => {
  try {
    await payload.create({
      collection: 'audit-logs',
      data: {
        actor: input.actor || null,
        module: input.module,
        action: input.action,
        targetType: input.targetType,
        targetId: input.targetId,
        beforeData: input.beforeData ? sanitizeAuditSnapshot(input.beforeData, input.targetType) : null,
        afterData: input.afterData ? sanitizeAuditSnapshot(input.afterData, input.targetType) : null,
        meta: { source: 'api-route', ...(input.meta || {}) },
      },
      overrideAccess: true,
      req: options.req,
    })
    return true
  } catch (error) {
    payload.logger?.warn({ err: error }, `写入 ${input.targetType} 审计日志失败`)
    if (options.req) throw error
    return false
  }
}
