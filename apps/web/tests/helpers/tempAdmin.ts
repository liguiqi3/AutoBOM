import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config.js'
import { roleId } from './roles'

/**
 * 建一个临时的系统管理员，供「改自己的账号」「审计写入加入事务」两条集成用例使用。
 * 返回清理函数：只按这个账号的 ID 清理（审计行按目标与操作人定位），不按邮箱或通配符批量删
 */
export async function setupTempAdmin(): Promise<{ payload: Payload; id: string; cleanup: () => Promise<void> }> {
  const payload = await getPayload({ config })
  const email = `tempadmin-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}@autobom.test`
  const admin = await payload.create({
    collection: 'users',
    data: { email, password: 'TestPassword123!', role: await roleId(payload, 'admin'), status: 'active', _verified: true },
    overrideAccess: true,
  })
  const id = String(admin.id)
  const cleanup = async () => {
    await payload.delete({ collection: 'audit-logs', where: { targetId: { equals: id } }, overrideAccess: true }).catch(() => undefined)
    await payload.delete({ collection: 'audit-logs', where: { actor: { equals: id } }, overrideAccess: true }).catch(() => undefined)
    await payload.delete({ collection: 'users', id, overrideAccess: true }).catch(() => undefined)
  }
  return { payload, id, cleanup }
}
