import type { Payload } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { recordAudit } from './record'

// 用户触发但不经过集合钩子的动作显式落审计：变更前 / 变更后两份快照的写法与失败时的口径。
// 这里用一个假的 payload，不连库；真实写入见物料变更申请的集成用例
const fakePayload = (fail?: Error) =>
  ({
    create: vi.fn(async () => {
      if (fail) throw fail
      return { id: 'audit-1' }
    }),
    logger: { warn: vi.fn() },
  }) as unknown as Payload

// 最近一次写进去的那一份
const writtenBy = (payload: Payload) => vi.mocked(payload.create).mock.calls.at(-1)?.[0]

describe('显式落审计（recordAudit）', () => {
  it('带了变更前就写进去，两份快照都脱敏，上下文带上来路', async () => {
    const payload = fakePayload()
    expect(
      await recordAudit(
        payload,
        {
          actor: 'u1',
          module: 'materials',
          action: 'approve_material_change_request',
          targetType: 'material-change-requests',
          targetId: 'r1',
          beforeData: { requestType: 'update', status: 'pending', changes: { defaultPackage: '0603', password: 'secret-before' } },
          afterData: { requestType: 'update', status: 'approved', changes: { defaultPackage: '0805', password: 'secret-after' } },
          meta: { sourceNote: 'x' },
        },
        { req: { transactionID: 't1' } as never },
      ),
      'RETURN',
    ).toBe(true)
    // 整份按原样比：多出一个键（没脱敏掉的口令）也算不对
    expect(writtenBy(payload), 'WRITTEN').toEqual({
      collection: 'audit-logs',
      overrideAccess: true,
      req: { transactionID: 't1' },
      data: {
        actor: 'u1',
        module: 'materials',
        action: 'approve_material_change_request',
        targetType: 'material-change-requests',
        targetId: 'r1',
        beforeData: { requestType: 'update', status: 'pending', changes: { defaultPackage: '0603' } },
        afterData: { requestType: 'update', status: 'approved', changes: { defaultPackage: '0805' } },
        meta: { source: 'api-route', sourceNote: 'x' },
      },
    })
  })

  it('没有变更前时这一项写空；空对象的变更前照写（它是「有这一份、只是没有字段」）', async () => {
    const payload = fakePayload()
    await recordAudit(payload, { module: 'materials', action: 'reject_material_change_request', targetType: 'material-change-requests', targetId: 'r2' })
    expect(writtenBy(payload)?.data, 'NO_BEFORE').toEqual({
      actor: null,
      module: 'materials',
      action: 'reject_material_change_request',
      targetType: 'material-change-requests',
      targetId: 'r2',
      beforeData: null,
      afterData: null,
      meta: { source: 'api-route' },
    })
    await recordAudit(payload, {
      module: 'materials',
      action: 'approve_material_change_request',
      targetType: 'material-change-requests',
      targetId: 'r3',
      beforeData: {},
      afterData: { status: 'approved' },
    })
    // 空对象就是空对象，不能当成「没有」写成 null
    expect(writtenBy(payload)?.data, 'EMPTY_BEFORE').toEqual({
      actor: null,
      module: 'materials',
      action: 'approve_material_change_request',
      targetType: 'material-change-requests',
      targetId: 'r3',
      beforeData: {},
      afterData: { status: 'approved' },
      meta: { source: 'api-route' },
    })
  })

  it('写不进去：不在事务里时只告警、回 false；在事务里时把错误抛出去（事务已经作废，让调用方一起回滚）', async () => {
    const failure = new Error('insert failed')
    const outside = fakePayload(failure)
    expect(await recordAudit(outside, { module: 'materials', action: 'a', targetType: 't', targetId: '1' }), 'OUTSIDE').toBe(false)
    expect(outside.logger?.warn, 'WARNED').toHaveBeenCalledTimes(1)

    const inside = fakePayload(failure)
    await expect(
      recordAudit(inside, { module: 'materials', action: 'a', targetType: 't', targetId: '1' }, { req: { transactionID: 't2' } as never }),
      'INSIDE',
    ).rejects.toBe(failure)
  })
})
