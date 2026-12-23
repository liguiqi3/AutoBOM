import { describe, expect, it } from 'vitest'

import { PERMISSIONS, type Permission } from '@/lib/access/permissions'

import { BUILT_IN_ROLES } from './builtInRoles'

const roleWith = (code: string) => {
  const role = BUILT_IN_ROLES.find((item) => item.code === code)
  if (!role) throw new Error(`missing built-in role ${code}`)
  return role
}

// 内置角色的权限集就是权限矩阵的初始版本：评审这份用例等于评审矩阵
describe('内置角色', () => {
  it('四个内置角色的编码固定、互不重复', () => {
    expect(BUILT_IN_ROLES.map((role) => role.code)).toEqual(['admin', 'engineer', 'auditor', 'user'])
  })

  it('系统管理员拥有全部权限并看全部数据', () => {
    expect([...roleWith('admin').permissions].sort()).toEqual([...PERMISSIONS].sort())
    expect(roleWith('admin').dataScope).toBe('all')
  })

  it('物料工程师不碰账号、角色、规则版本流转与企业登录配置，其余都有，看全部数据', () => {
    const engineer = roleWith('engineer')
    // 企业登录：管理（2026-12-19）是部署级的管理动作，只给系统管理员
    const withheld: Permission[] = ['users.read', 'users.manage', 'roles.manage', 'rules.publish', 'sso.manage']
    expect(engineer.permissions.filter((permission) => withheld.includes(permission))).toEqual([])
    expect(PERMISSIONS.filter((permission) => !engineer.permissions.includes(permission)).sort()).toEqual([...withheld].sort())
    expect(engineer.dataScope).toBe('all')
  })

  it('只读审计员只有查看类权限', () => {
    const auditor = roleWith('auditor')
    // 成本与报价（阶段 9）：审计员能看价格与报价单（含成本与毛利），不能改
    expect(auditor.permissions).toEqual([
      'admin.access',
      'roles.read',
      'rules.read',
      'jobs.read',
      'files.read',
      'audit.read',
      'bom.read',
      'solder.read',
      'customers.read',
      'materials.read',
      'prices.read',
      'quotes.read',
      // 加工费规则库（清单第 197 节）：审计员只读
      'fees.read',
    ])
    expect(auditor.dataScope).toBe('all')
  })

  it('成本与报价的权限默认不给普通用户：成本与毛利是敏感数据', () => {
    const quotationPoints: Permission[] = ['prices.read', 'prices.manage', 'quotes.read', 'quotes.create', 'quotes.issue', 'fees.read', 'fees.manage']
    expect(roleWith('user').permissions.filter((permission) => quotationPoints.includes(permission))).toEqual([])
    expect(roleWith('auditor').permissions).toEqual(expect.arrayContaining(['prices.read', 'quotes.read']))
    expect(roleWith('auditor').permissions).not.toContain('quotes.create')
    expect(roleWith('engineer').permissions).toEqual(expect.arrayContaining(quotationPoints))
  })

  it('普通用户只在自己的客户范围内转化与查看，不进后台', () => {
    const user = roleWith('user')
    expect(user.permissions).toEqual([
      'rules.personal',
      'jobs.read',
      'bom.import',
      'bom.read',
      'solder.read',
      'solder.upload',
      'bom.review',
      'bom.reparse',
      'bom.export',
      'runs.rerun',
      // 复核队列（平台蓝图 9.3）：普通用户可以领取自己客户范围内的 BOM、也可以释放自己领取的；分派与分诊留给物料工程师
      'review.claim',
      'customers.read',
      'materials.read',
      // 物料库（清单第 205 节）：建自己的物料库、导入自己的物料数据；系统库只读
      'libraries.own',
    ])
    expect(user.dataScope).toBe('customers')
    expect(user.permissions).not.toContain('admin.access')
  })

  it('复核队列的三个权限点：分派与分诊只有物料工程师，领取物料工程师与普通用户都有，只读审计员都没有', () => {
    const queuePoints: Permission[] = ['review.claim', 'review.assign', 'review.triage']
    for (const permission of queuePoints) {
      expect(roleWith('engineer').permissions).toContain(permission)
      expect(roleWith('auditor').permissions).not.toContain(permission)
    }
    expect(roleWith('user').permissions).toContain('review.claim')
    expect(roleWith('user').permissions).not.toContain('review.assign')
    expect(roleWith('user').permissions).not.toContain('review.triage')
  })

  it('内置角色的名称与说明中英文齐全', () => {
    for (const role of BUILT_IN_ROLES) {
      expect(role.name).not.toBe('')
      expect(role.nameEn).toMatch(/[A-Za-z]/)
      expect(role.description).not.toBe('')
      expect(role.descriptionEn).toMatch(/[A-Za-z]/)
    }
  })
})
