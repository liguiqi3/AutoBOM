// @vitest-environment node
import type { PayloadRequest } from 'payload'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { setupTempAdmin } from '../helpers/tempAdmin'

// 审计记录要引用操作人——也就是正在被修改的这一行。审计写入如果不在更新事务里，而是在另一个连接上写，
// 外键校验会等更新事务放锁，更新事务又在等钩子返回，请求永远不返回（2026-11-26 管理员在后台改自己的资料时实测挂死）。
// 这里在显式事务里改自己的资料，用超时把「挂住」变成失败
describe('审计写入加入当前事务', () => {
  let payload: Awaited<ReturnType<typeof setupTempAdmin>>['payload']
  let adminId: string
  let cleanup: () => Promise<void>

  beforeAll(async () => {
    ;({ payload, id: adminId, cleanup } = await setupTempAdmin())
  })
  afterAll(async () => {
    await cleanup()
  })

  it('在事务里改自己的资料不会和审计写入互相等待', async () => {
    const actor = await payload.findByID({ collection: 'users', id: adminId, depth: 0, overrideAccess: true })
    const transactionID = await payload.db.beginTransaction()
    if (transactionID === null) throw new Error('数据库适配器没有开出事务，这条用例无从验证')
    try {
      const updated = await Promise.race([
        payload.update({
          collection: 'users',
          id: adminId,
          data: { username: `renamed-${Date.now().toString(36)}` },
          // 带上当前用户并关掉 overrideAccess：与后台表单保存的路径一致（先按访问控制锁行，再更新）
          overrideAccess: false,
          req: { transactionID, user: actor } as PayloadRequest,
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('改自己的资料在事务里挂住了：审计写入与更新事务互相等待')), 8000),
        ),
      ])
      await payload.db.commitTransaction(transactionID)
      expect(updated.username).toMatch(/^renamed-/)

      // 审计记录与业务写入在同一事务里，提交后立即可见
      const audits = await payload.find({ collection: 'audit-logs', where: { targetId: { equals: adminId }, action: { equals: 'update' } }, overrideAccess: true })
      expect(audits.totalDocs).toBeGreaterThan(0)
    } finally {
      await payload.db.rollbackTransaction(transactionID).catch(() => undefined)
    }
  })
})
