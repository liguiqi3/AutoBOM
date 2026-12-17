import { describe, expect, it } from 'vitest'

import type { Actor } from './policy'
import { accessibleCustomerIds, allow, can, canAccessCustomer, isSuperAdmin, scopeConstraint, scoped } from './policy'
import { PERMISSIONS, permissionCatalog } from './permissions'

const actor = (overrides: Partial<NonNullable<Actor>> = {}): NonNullable<Actor> => ({
  id: 'u1',
  roleCode: 'custom',
  permissions: [],
  dataScope: 'customers',
  accessibleCustomers: ['c1', { id: 'c2' }],
  ...overrides,
})

describe('权限点全集', () => {
  it('权限点的名字是「域.动作」，彼此不重复', () => {
    expect(new Set(PERMISSIONS).size).toBe(PERMISSIONS.length)
    for (const permission of PERMISSIONS) expect(permission).toMatch(/^[a-z]+\.[a-z]+$/)
  })

  it('每个权限点都有中英文的名称与说明', () => {
    for (const permission of PERMISSIONS) {
      const entry = permissionCatalog[permission]
      expect(entry.label.zh, permission).not.toBe('')
      expect(entry.label.en, permission).toMatch(/[A-Za-z]/)
      expect(entry.description.zh, permission).not.toBe('')
      expect(entry.description.en, permission).toMatch(/[A-Za-z]/)
    }
  })
})

describe('访问策略', () => {
  it('有这个权限点才允许；系统管理员始终允许', () => {
    expect(can(actor({ permissions: ['rules.read'] }), 'rules.read')).toBe(true)
    expect(can(actor({ permissions: ['rules.read'] }), 'rules.write')).toBe(false)
    // 传多个权限点：有其中任何一个即可
    expect(can(actor({ permissions: ['rules.read'] }), 'rules.write', 'rules.read')).toBe(true)
    expect(can(actor({ roleCode: 'admin', permissions: [] }), 'users.manage')).toBe(true)
    expect(isSuperAdmin(actor({ roleCode: 'admin' }))).toBe(true)
  })

  it('没有用户、角色缺失或已停用（没有权限）时一律拒绝', () => {
    expect(can(null, 'rules.read')).toBe(false)
    expect(can(undefined, 'rules.read')).toBe(false)
    expect(can({}, 'rules.read')).toBe(false)
    expect(can(actor({ permissions: null }), 'rules.read')).toBe(false)
    expect(can(actor({ permissions: [] }), 'rules.read')).toBe(false)
  })

  it('集合访问控制：allow 整份允许或拒绝，scoped 先判权限点再按数据范围收窄', () => {
    expect(allow('rules.write')({ req: { user: actor({ permissions: ['rules.write'] }) } })).toBe(true)
    expect(allow('rules.write')({ req: { user: actor({ permissions: ['rules.read'] }) } })).toBe(false)
    expect(allow('rules.write')({ req: { user: undefined } })).toBe(false)

    const withinCustomer = scoped('bom.read', { customer: 'customer' })
    expect(withinCustomer({ req: { user: actor({ permissions: ['bom.read'] }) } })).toEqual({ customer: { in: ['c1', 'c2'] } })
    expect(withinCustomer({ req: { user: actor({ permissions: ['rules.read'] }) } })).toBe(false)
    expect(withinCustomer({ req: { user: undefined } })).toBe(false)
  })

  it('数据范围「全部」：不约束', () => {
    expect(scopeConstraint(actor({ dataScope: 'all' }), { customer: 'customer' })).toBe(true)
    expect(scopeConstraint(actor({ dataScope: 'all' }))).toBe(true)
  })

  it('数据范围「客户」：按客户字段收窄；没有客户字段的集合只看自己的；没有授权客户时拒绝', () => {
    const user = actor({ dataScope: 'customers' })
    expect(scopeConstraint(user, { customer: 'customer', owner: 'owner' })).toEqual({ customer: { in: ['c1', 'c2'] } })
    expect(scopeConstraint(user, { owner: 'triggeredBy' })).toEqual({ triggeredBy: { equals: 'u1' } })
    expect(scopeConstraint(user)).toBe(false)
    expect(scopeConstraint(actor({ dataScope: 'customers', accessibleCustomers: [] }), { customer: 'customer' })).toBe(false)
  })

  it('数据范围「本人」：按归属人收窄；没有归属字段的集合不给看', () => {
    const user = actor({ dataScope: 'own' })
    expect(scopeConstraint(user, { customer: 'customer', owner: 'owner' })).toEqual({ owner: { equals: 'u1' } })
    expect(scopeConstraint(user, { customer: 'customer' })).toBe(false)
  })

  it('范围缺失或不认识时拒绝；没有登录用户时拒绝', () => {
    expect(scopeConstraint(actor({ dataScope: null }), { customer: 'customer' })).toBe(false)
    expect(scopeConstraint(actor({ dataScope: 'everything' as 'all' }), { customer: 'customer' })).toBe(false)
    expect(scopeConstraint(null)).toBe(false)
  })

  it('按客户逐条判断：全部范围都行，客户范围只限授权客户', () => {
    expect(canAccessCustomer(actor({ dataScope: 'all' }), 'c9')).toBe(true)
    expect(canAccessCustomer(actor(), 'c1')).toBe(true)
    // 关系字段可能是展开后的对象
    expect(canAccessCustomer(actor(), { id: 'c2' })).toBe(true)
    expect(canAccessCustomer(actor(), 'c3')).toBe(false)
    expect(canAccessCustomer(actor(), undefined)).toBe(false)
    expect(canAccessCustomer(null, 'c1')).toBe(false)
    expect(accessibleCustomerIds(actor())).toEqual(['c1', 'c2'])
    expect(accessibleCustomerIds({ accessibleCustomers: 'not-a-list' })).toEqual([])
  })
})
