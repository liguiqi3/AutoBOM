import type { Where } from 'payload'
import { getPayload } from 'payload'
import config from '../../src/payload.config.js'
import { roleId } from './roles'

export const testUser = {
  email: 'dev@autobom.local',
  password: 'TestPassword123!',
}

/**
 * Seeds a test user for e2e admin tests.
 * 幂等 upsert：既有用户若已产生业务记录（人工确认/任务）则删除会被 beforeDelete 拒绝，
 * 此时改为原地重置凭据，保证种子始终可用。
 */
export async function seedTestUser(): Promise<void> {
  const payload = await getPayload({ config })
  const adminRoleId = await roleId(payload, 'admin')

  // 幂等：既有用户原地重置凭据（有业务记录的用户按产品语义不可删除）
  const existing = await payload.find({
    collection: 'users',
    where: { email: { equals: testUser.email } },
    limit: 1,
    overrideAccess: true,
  })
  if (existing.docs[0]) {
    await payload.update({
      collection: 'users',
      id: existing.docs[0].id,
      // 不重提 email：自引用会触发唯一性校验误判
      data: { password: testUser.password, role: adminRoleId, status: 'active', _verified: true } as any,
      overrideAccess: true,
    })
    return
  }

  // Create fresh test user
  await payload.create({
    collection: 'users',
    data: {
      ...testUser,
      role: adminRoleId,
      status: 'active',
      _verified: true,
    } as any,
    overrideAccess: true,
  })
}

/**
 * Cleans up test user after tests.
 * 必须显式 overrideAccess：不带时 Local API 的删除要过 users 的 delete 访问控制（仅管理员），而这里没有登录用户，
 * 结果是静默地一个都删不掉。
 * 还要看返回值：按条件删除时，单个账号被删除前守卫拦下不会抛错，错误收集在返回值的 errors 里——只看是否抛错，
 * 会以为已经删掉了。以上两点叠加，一个口令写在仓库里的管理员测试账号就一直留在了库里。
 * 账号跑过一轮用例后多半触发过导入任务，删除会被「保留历史归属」的守卫拦下。这时退一步把它停用：
 * 一轮跑完之后，不能有这样的账号还处于启用状态。下次运行由 seedTestUser 重新启用。
 * 两步都失败时只告警，不让收尾把整组用例判成失败
 */
export async function cleanupTestUser(): Promise<void> {
  const payload = await getPayload({ config })
  const where: Where = { email: { equals: testUser.email } }
  const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))

  try {
    // 先记下账号 ID：删除后把它的审计行（建号、登录、删除）一并清掉，不给库里留下目标已不存在的记录
    const existing = await payload.find({ collection: 'users', where, limit: 10, depth: 0, overrideAccess: true })
    const ids = existing.docs.map((doc) => String(doc.id))
    const deleted = await payload.delete({ collection: 'users', where, overrideAccess: true })
    if (deleted.errors.length > 0) throw new Error(deleted.errors.map((item) => item.message).join('；'))
    const audit = await payload.delete({
      collection: 'audit-logs',
      where: { targetId: { in: ids.length ? ids : ['00000000-0000-0000-0000-000000000000'] } },
      overrideAccess: true,
    })
    if (audit.errors.length > 0) throw new Error(audit.errors.map((item) => item.message).join('；'))
  } catch (error) {
    console.warn(`[e2e] 测试账号 ${testUser.email} 未能删除，改为停用：${reason(error)}`)
    try {
      await payload.update({ collection: 'users', where, data: { status: 'disabled' }, overrideAccess: true })
    } catch (disableError) {
      console.warn(`[e2e] 测试账号 ${testUser.email} 未能停用：${reason(disableError)}`)
    }
  }
}
