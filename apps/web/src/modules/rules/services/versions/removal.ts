import type { Payload, PayloadRequest } from 'payload'

// 删除一个草稿规则版本，连同版本里的全部规则。集合的删除前钩子把关：只有草稿可删（已发布、已归档的承载匹配追溯），
// 被匹配运行引用的不可删，删除前先删版本内的规则。回滚规则导入时在同一个事务里调用（req 带着事务）
export const deleteDraftVersion = (payload: Payload, { id, req }: { id: string; req?: PayloadRequest }): Promise<unknown> =>
  payload.delete({ collection: 'rule-versions', id, overrideAccess: true, overrideLock: true, req })
