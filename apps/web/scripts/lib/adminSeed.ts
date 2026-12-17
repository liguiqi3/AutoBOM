import type { Payload } from 'payload'

import {
  ADMIN_EMAIL_ENV,
  ADMIN_PASSWORD_ENV,
  DEFAULT_ADMIN_EMAIL,
  DEFAULT_ADMIN_PASSWORD,
  defaultAdminPasswordAllowed,
} from '../../src/lib/auth/defaultAdmin'
import { roleIdByCode } from '../../src/modules/identity'

// 初始管理员（pnpm seed:dev 的第一段）。核心逻辑放在这里是为了能被测试直接调用。
//   没有账号就建一个；已有的账号保持口令不变，除非部署方在环境变量里给了新的口令（那才是「我要换成这个」的意思）。
//   此前每次执行都会把已有管理员的口令重置回默认值：在自己的电脑上无所谓，在已经部署的环境里再跑一次
//   （比如补角色、补客户），管理员口令就回到了文档里写着的那一个。
//   已有的账号里，被人停用或锁定的也保持原样，不会被这一次执行重新启用。
// 对外的部署（NODE_ENV=production）不肯用文档里公开的默认口令建账号，要先用 AUTOBOM_ADMIN_PASSWORD 设一个。
// 返回里不带口令：脚本的结果会进终端与流水线的日志。
export type AdminSeedInput = { env?: Record<string, string | undefined>; email?: string }
export type AdminSeedResult = { email: string; created: boolean; passwordSource: 'env' | 'default'; passwordReset: boolean }

export const ensureInitialAdmin = async (payload: Payload, input: AdminSeedInput = {}): Promise<AdminSeedResult> => {
  const env = input.env ?? process.env
  const email = input.email || env[ADMIN_EMAIL_ENV] || DEFAULT_ADMIN_EMAIL
  const passwordFromEnv = env[ADMIN_PASSWORD_ENV] || ''
  const adminRoleId = await roleIdByCode(payload, 'admin')
  const existing = await payload.find({
    collection: 'users',
    where: { email: { equals: email } },
    limit: 1,
    overrideAccess: true,
  })
  const found = existing.docs[0]
  if (!found && !passwordFromEnv && !defaultAdminPasswordAllowed(env)) {
    throw new Error(
      '生产环境不能用文档里公开的默认口令建管理员：请先在环境变量或 .env.production 里设置 AUTOBOM_ADMIN_PASSWORD，再执行 pnpm seed:dev。',
    )
  }
  const password = passwordFromEnv || DEFAULT_ADMIN_PASSWORD
  // 内置的四个角色是预置数据：全新数据库由迁移写入
  const authMethods: Array<'email_password'> = ['email_password']
  const verified = { _verified: true, emailVerifiedAt: new Date().toISOString(), authMethods }
  const passwordSource = passwordFromEnv ? 'env' : 'default'

  if (found) {
    // 已有的账号只把它修到能用：角色对齐成系统管理员、邮箱标记成已验证；从没启用过的（待验证）改成启用。
    // 被人停用或锁定的账号保持原样——补角色、补客户的那一次执行不该把停用的账号重新放出来。口令同理
    await payload.update({
      collection: 'users',
      id: found.id,
      data: {
        ...verified,
        role: adminRoleId,
        ...(found.status === 'pending_verification' ? { status: 'active' as const } : {}),
        ...(passwordFromEnv ? { password } : {}),
      },
      overrideAccess: true,
    })
    return { email, created: false, passwordSource, passwordReset: Boolean(passwordFromEnv) }
  }
  // 用户名在集合上是唯一的：默认叫 admin；这个名字已经被别的账号占了（比如换过管理员的邮箱之后又建了一个），
  // 就用邮箱 @ 前面的那一段，不让补角色、补客户的那一次执行因为撞名失败
  const adminNameTaken = await payload.find({ collection: 'users', where: { username: { equals: 'admin' } }, limit: 1, overrideAccess: true })
  await payload.create({
    collection: 'users',
    data: { email, password, username: adminNameTaken.totalDocs === 0 ? 'admin' : email.split('@')[0], role: adminRoleId, status: 'active', ...verified },
    overrideAccess: true,
  })
  return { email, created: true, passwordSource, passwordReset: false }
}
