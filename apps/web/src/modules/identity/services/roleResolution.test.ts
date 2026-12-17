import type { Payload, PayloadRequest } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { resolveRole, withRolePermissions } from './roleResolution'

const roleId = '11111111-1111-4111-8111-111111111111'
type Lookup = Parameters<Payload['findByID']>[0]
const role = { id: roleId, code: 'engineer', status: 'active', name: '物料工程师', nameEn: 'Engineer', permissions: ['bom.read', 'jobs.import'], dataScope: 'all' }
const lookup = (result: unknown = role) => vi.fn(async (_options: Lookup) => result)

const request = (overrides: Record<string, unknown> = {}) =>
  ({
    payload: { findByID: lookup() },
    context: {},
    ...overrides,
  }) as unknown as PayloadRequest

describe('解析账号的角色', () => {
  it('已经展开的角色对象直接用，不再查', async () => {
    const req = request()
    expect(await resolveRole(req, role)).toMatchObject({ code: 'engineer', permissions: ['bom.read', 'jobs.import'] })
    expect((req.payload.findByID as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled()
    // 没有角色引用就是没有角色
    expect(await resolveRole(req, null)).toBeNull()
    expect(await resolveRole(req, '')).toBeNull()
  })

  it('查角色时带上调用方的事务；不把调用方的请求对象交出去，请求上下文仍然共用；同一个角色在一个请求里只查一次', async () => {
    const findByID = lookup()
    const req = request({
      payload: { findByID },
      transactionID: 'tx-1',
      query: { depth: 2 },
      context: { trace: 'x' },
    }) as unknown as {
      payload: { findByID: typeof findByID }
      query: { depth: number }
      context: { trace: string }
    }
    const source = req as unknown as PayloadRequest
    const first = await resolveRole(source, roleId)
    const second = await resolveRole(source, roleId)

    expect(first).toMatchObject({ code: 'engineer', permissions: ['bom.read', 'jobs.import'] })
    expect(second).toBe(first)
    expect(findByID).toHaveBeenCalledTimes(1)
    const options = findByID.mock.calls[0][0]
    expect(options).toMatchObject({ collection: 'roles', id: roleId, depth: 0, overrideAccess: true, disableErrors: true })

    // 本地调用会在传入的请求上改写 depth：只能改在拷贝上，外层那次读取不受影响
    const passed = options.req as PayloadRequest
    expect(passed.transactionID).toBe('tx-1')
    expect(passed).not.toBe(req)
    expect(passed.query).not.toBe(req.query)
    expect(passed.context).toBe(req.context)
    passed.query.depth = 0
    expect(req.query).toEqual({ depth: 2 })
  })

  it('角色不存在返回 null；查角色出故障时照常抛出，不当成没有角色', async () => {
    // Payload 在 disableErrors 下查不到时返回 null，而不是抛「找不到」把共用的事务回滚掉
    expect(await resolveRole(request({ payload: { findByID: vi.fn(async () => null) } }), roleId)).toBeNull()
    const failing = request({ payload: { findByID: vi.fn(async () => { throw new Error('取连接超时') }) } })
    await expect(resolveRole(failing, roleId)).rejects.toThrow('取连接超时')
  })

  it('读用户时补出权限字段：角色停用了就当作没有任何权限', async () => {
    const active = await withRolePermissions({ doc: { role: roleId }, req: request() } as never)
    expect(active).toMatchObject({ roleCode: 'engineer', permissions: ['bom.read', 'jobs.import'], dataScope: 'all', roleName: '物料工程师' })

    const inactive = await withRolePermissions({ doc: { role: roleId }, req: request({ payload: { findByID: vi.fn(async () => ({ ...role, status: 'inactive' })) } }) } as never)
    expect(inactive).toMatchObject({ roleCode: '', permissions: [], dataScope: 'own' })

    const missing = await withRolePermissions({ doc: { role: roleId }, req: request({ payload: { findByID: vi.fn(async () => null) } }) } as never)
    expect(missing).toMatchObject({ roleCode: '', permissions: [], dataScope: 'own', roleName: '' })
  })
})
