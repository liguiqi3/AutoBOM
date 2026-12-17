import { describe, expect, it } from 'vitest'

import { sanitizeAuditSnapshot } from './sanitize'

describe('审计快照脱敏', () => {
  const user = {
    id: 'u1',
    email: 'a@b.local',
    hash: 'secret-hash',
    salt: 'secret-salt',
    password: 'plain',
    sessions: [{ id: 's1' }],
    resetPasswordToken: 'token',
    loginAttempts: { count: 2 },
    role: 'admin',
  }

  it('用户文档剔除密码哈希、盐、会话与令牌，保留业务字段且不改动原文档', () => {
    const snapshot = { beforeData: user }
    const cleaned = sanitizeAuditSnapshot(user, 'users')
    expect(cleaned).toEqual({ id: 'u1', email: 'a@b.local', role: 'admin' })
    expect(snapshot.beforeData).toBe(user)
    expect(user.hash).toBe('secret-hash')
  })

  it('其它集合保留规则 Hash，但剔除令牌类字段与嵌套的用户文档秘密', () => {
    const review = {
      id: 'r1',
      reviewedBy: { ...user, collection: 'users' },
      sourceHash: 'abc',
      resetPasswordToken: 'leak',
    }
    expect(sanitizeAuditSnapshot(review, 'bom-row-reviews')).toEqual({
      id: 'r1',
      reviewedBy: { id: 'u1', email: 'a@b.local', role: 'admin', collection: 'users' },
      sourceHash: 'abc',
    })
    const version = { id: 'v1', hash: 'rule-file-sha', status: 'draft' }
    expect(sanitizeAuditSnapshot(version, 'rule-versions')).toEqual(version)
  })

  it('账号快照里的角色记编码：角色记录的 ID 换成编码，按角色补出来的字段不进快照', () => {
    const account = {
      id: 'u2',
      email: 'b@b.local',
      role: '3231e594-c70c-45ce-bfbf-3fb26540118e',
      roleCode: 'engineer',
      permissions: ['rules.read'],
      dataScope: 'all',
      roleName: '物料工程师',
      roleNameEn: 'Material Engineer',
      status: 'active',
    }
    expect(sanitizeAuditSnapshot(account, 'users')).toEqual({ id: 'u2', email: 'b@b.local', role: 'engineer', status: 'active' })
    // 角色展开成对象时（关系字段被带出来）取它的编码
    const expanded = { ...account, roleCode: undefined, role: { id: 'r1', code: 'auditor', name: '只读审计员' } }
    expect(sanitizeAuditSnapshot(expanded, 'users').role).toBe('auditor')
    // 认不出编码时保持原值，不凭空编一个
    expect(sanitizeAuditSnapshot({ id: 'u3', role: 'unknown-id' }, 'users').role).toBe('unknown-id')
    // 其它集合里恰好也叫 role 的字段不是账号的角色，原样保留
    const roleDocument = { id: 'x', role: 'system', collection: 'roles' }
    expect(sanitizeAuditSnapshot(roleDocument, 'roles')).toEqual(roleDocument)
  })

  it('非对象值原样返回', () => {
    expect(sanitizeAuditSnapshot(null, 'users')).toBeNull()
    expect(sanitizeAuditSnapshot('text', 'users')).toBe('text')
  })
})
