// @vitest-environment node
import type { DataFromCollectionSlug, RequiredDataFromCollectionSlug } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { roleId } from '../helpers/roles'
import { setupTempAdmin } from '../helpers/tempAdmin'

type AccountStatus = NonNullable<DataFromCollectionSlug<'users'>['status']>

// 系统管理员不能把自己降级或停用：一旦保存成功，下一个请求就不是管理员了，没有人能再进后台改回来
describe('修改自己的账号', () => {
  let payload: Awaited<ReturnType<typeof setupTempAdmin>>['payload']
  let adminId: string
  let cleanup: () => Promise<void>

  beforeAll(async () => {
    ;({ payload, id: adminId, cleanup } = await setupTempAdmin())
  })
  afterAll(async () => {
    await cleanup()
  })

  it('不能把自己降级或停用，但可以改自己的资料', async () => {
    const actor = await payload.findByID({ collection: 'users', id: adminId, depth: 0, overrideAccess: true })
    await expect(payload.update({ collection: 'users', id: adminId, data: { role: await roleId(payload, 'user') }, user: actor, overrideAccess: false })).rejects.toThrow(/不能修改自己的角色/)
    await expect(
      payload.update({ collection: 'users', id: adminId, data: { status: 'disabled' }, user: actor, overrideAccess: false }),
    ).rejects.toThrow(/不能修改自己的角色/)

    const updated = await payload.update({
      collection: 'users',
      id: adminId,
      data: { username: `renamed-${Date.now().toString(36)}` },
      user: actor,
      overrideAccess: false,
    })
    expect(updated.username).toMatch(/^renamed-/)

    const after = await payload.findByID({ collection: 'users', id: adminId, depth: 0, overrideAccess: true })
    expect(after.roleCode).toBe('admin')
    expect(after.status).toBe('active')
  })

  it('管理员保存为启用的账号视为已验证，选了别的状态时保持原样', async () => {
    const admin = await payload.findByID({ collection: 'users', id: adminId, depth: 0, overrideAccess: true })
    const stamp = Date.now().toString(36)
    const created: string[] = []
    const create = async (status?: AccountStatus) => {
      // status 在类型上是必填，但运行时留空才会走默认值；这里断言类型绕过，验证的正是「没指定状态时」的行为
      const data = {
        email: `member-${stamp}-${created.length}@autobom.test`,
        password: 'TestPassword123!',
        role: await roleId(payload, 'user'),
      } as RequiredDataFromCollectionSlug<'users'>
      if (status) data.status = status
      const member = await payload.create({
        collection: 'users',
        data,
        user: admin,
        overrideAccess: false,
      })
      created.push(String(member.id))
      return member
    }
    const cleanupMember = async (id: string) => {
      await payload.delete({ collection: 'audit-logs', where: { targetId: { equals: id } }, overrideAccess: true }).catch(() => undefined)
      await payload.delete({ collection: 'users', id, overrideAccess: true }).catch(() => undefined)
    }

    try {
      // 没指定状态：默认启用，邮箱视为已验证
      const implicit = await create()
      expect(implicit.status).toBe('active')
      expect(implicit._verified).toBe(true)
      expect(implicit.emailVerifiedAt).toBeTruthy()
      // 明确选了启用：同样视为已验证
      const active = await create('active')
      expect(active.status).toBe('active')
      expect(active._verified).toBe(true)
      // 明确选了待验证：保持待验证，不替对方把邮箱标记成已验证
      const pending = await create('pending_verification')
      expect(pending.status).toBe('pending_verification')
      expect(pending._verified).not.toBe(true)
      // 之后管理员把待验证的账号改成启用：同样视为已验证，否则账号显示「启用」却登录不了
      const enabled = await payload.update({
        collection: 'users',
        id: pending.id,
        data: { status: 'active' },
        user: admin,
        overrideAccess: false,
      })
      expect(enabled._verified).toBe(true)
      expect(enabled.emailVerifiedAt).toBeTruthy()

      // 管理员创建、修改别人的账号在审计里是语义化的动作，带变更前后快照
      await payload.update({ collection: 'users', id: implicit.id, data: { status: 'disabled' }, user: admin, overrideAccess: false })
      const audits = await payload.find({
        collection: 'audit-logs',
        where: { targetId: { equals: String(implicit.id) }, module: { equals: 'users' } },
        sort: 'createdAt',
        overrideAccess: true,
      })
      const actions = audits.docs.map((log) => log.action)
      expect(actions).toContain('admin_create_user')
      expect(actions).toContain('admin_update_user')
      const update = audits.docs.find((log) => log.action === 'admin_update_user')
      expect((update?.beforeData as { status?: string } | null)?.status).toBe('active')
      expect((update?.afterData as { status?: string } | null)?.status).toBe('disabled')
    } finally {
      for (const id of created) await cleanupMember(id)
    }
  })
})
