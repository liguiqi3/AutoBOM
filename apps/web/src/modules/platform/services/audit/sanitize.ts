// 审计快照脱敏：审计日志对只读审计员开放，任何情况下都不能留存认证秘密
const alwaysRemoved = ['password', 'salt', 'sessions', '_verificationToken', 'resetPasswordToken', 'resetPasswordExpiration']
// 用户文档的 hash 是密码哈希；其它集合的 hash（规则文件 SHA-256 等）不敏感，需保留用于追溯
const authOnlyRemoved = ['hash', 'loginAttempts']
// 账号文档上按角色补出来的字段（不落库，见 identity 模块的 roleResolution）：不进快照，快照里只留一个看得懂的角色编码
const resolvedRoleRemoved = ['permissions', 'dataScope', 'roleName', 'roleNameEn', 'roleCode']

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

// 账号的角色记成编码（admin / engineer / 自定义角色的编码），不记角色记录的 ID：
// 审计员看变更对比时要能直接看懂「从普通用户改成了物料工程师」
const roleCodeOf = (input: Record<string, unknown>): string => {
  if (typeof input.roleCode === 'string' && input.roleCode) return input.roleCode
  const role = input.role
  if (isRecord(role) && typeof role.code === 'string') return role.code
  return ''
}

// 返回剔除敏感字段后的深拷贝；原文档对象不被修改。
// 除目标本身是用户文档外，其它集合快照中被展开的用户关系（带 collection: 'users'）同样按用户文档处理。
export const sanitizeAuditSnapshot = <T>(value: T, targetType: string): T => {
  const walk = (input: unknown, authDocument: boolean): unknown => {
    if (Array.isArray(input)) return input.map((item) => walk(item, authDocument))
    if (!isRecord(input)) return input
    const isAuth = authDocument || input.collection === 'users'
    const removed = new Set(isAuth ? [...alwaysRemoved, ...authOnlyRemoved, ...resolvedRoleRemoved] : alwaysRemoved)
    const output: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(input)) {
      if (removed.has(key)) continue
      output[key] = walk(item, isAuth)
    }
    if (isAuth && 'role' in output) {
      const code = roleCodeOf(input)
      if (code) output.role = code
    }
    return output
  }
  return walk(value, targetType === 'users') as T
}
