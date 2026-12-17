// @vitest-environment node
import { getPayload, type Payload, type PayloadRequest } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { roleId } from '../helpers/roles'
import { lockTeardown } from '../helpers/teardownLock'
import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { runInTransaction } from '@/lib/payload/transaction'
import { resolveRole } from '@/modules/identity'

// 读用户时解析角色（真实数据库）：角色查询与调用方共用事务、共用连接。
//   导入 / 修改等操作的事务里也会读用户（读回文档时展开关联的用户），那时外层正握着一个连接；
//   角色查询另开连接的话，并发一多连接池就满了——每个操作都握着一个连接等第二个，等到 5 秒超时
//   （批量导入的规模用例见 tests/int/importScale.int.spec.ts）。
//   所以事务里还没提交的角色，同一个事务里读账号就要能解析出来
// 引用不存在的角色：当作没有角色，读取照常成功，也不能把共用的事务回滚掉。用例自建的记录按 ID 清理

const PASSWORD = 'TestPassword123!'

describe('读用户时解析角色', () => {
  let payload: Payload
  const marker = `rr-${Date.now().toString(36)}`
  const track = { users: [] as string[], roles: [] as string[], customers: [] as string[] }

  beforeAll(async () => {
    payload = await getPayload({ config })
  })

  afterAll(async () => {
    // 只清理本用例创建的数据，按记下来的 ID 删
    const client = await getDbPool().connect()
    try {
      await client.query('BEGIN')
      // 与其它并行用例文件的收尾事务排队执行，不让两边互相等对方锁住的通知行（成因见 helpers/teardownLock.ts）
      await lockTeardown(client)
      await client.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [
        track.users,
        [...track.users, ...track.roles, ...track.customers],
      ])
      await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [track.users])
      await client.query('DELETE FROM roles_permissions WHERE parent_id = ANY($1::uuid[])', [track.roles])
      await client.query('DELETE FROM roles WHERE id = ANY($1::uuid[])', [track.roles])
      await client.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [track.customers])
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  })

  it('事务里新建的角色，同一个事务里读账号就能解析出权限', async () => {
    const code = `${marker}-tx`
    const seen = await runInTransaction(payload, async (req) => {
      const role = await payload.create({
        collection: 'roles',
        data: { name: '事务内角色', code, permissions: ['bom.read'], dataScope: 'all', status: 'active' },
        overrideAccess: true,
        req,
      })
      const user = await payload.create({
        collection: 'users',
        data: { email: `${code}@autobom.test`, password: PASSWORD, role: role.id, status: 'active', _verified: true },
        overrideAccess: true,
        req,
      })
      track.roles.push(String(role.id))
      track.users.push(String(user.id))
      const read = await payload.findByID({ collection: 'users', id: user.id, depth: 0, overrideAccess: true, req })
      return {
        // 新建时读回的文档
        created: { roleCode: user.roleCode, permissions: user.permissions, dataScope: user.dataScope },
        // 同一事务里再读一次
        reread: { roleCode: read.roleCode, permissions: read.permissions, dataScope: read.dataScope },
      }
    })
    const expected = { roleCode: code, permissions: ['bom.read'], dataScope: 'all' }
    expect(seen).toEqual({ created: expected, reread: expected })
    // 提交之后事务外也读得到
    const committed = await payload.findByID({ collection: 'users', id: track.users[0], depth: 0, overrideAccess: true })
    expect(committed).toMatchObject(expected)
  })

  it('引用的角色不存在：当作没有角色，读取照常成功，共用的事务也不受影响', async () => {
    const ghost = '00000000-0000-4000-8000-000000000000'
    const transactionID = await payload.db.beginTransaction()
    if (!transactionID) throw new Error('数据库适配器不支持事务')
    // 直接调用的请求对象要带上网关用得到的三样：事务标识、payload、请求上下文（角色缓存挂在上面）
    const req = { transactionID, payload, context: {} } as PayloadRequest
    try {
      expect(await resolveRole(req, ghost)).toBeNull()
      // 角色不存在之后，同一个事务里的写入要照常提交
      const customer = await payload.create({
        collection: 'customers',
        data: { name: `${marker}-ghost`, code: `${marker}-ghost`, status: 'active' },
        overrideAccess: true,
        req,
      })
      track.customers.push(String(customer.id))
      await payload.db.commitTransaction(transactionID)
      expect(await payload.findByID({ collection: 'customers', id: customer.id, depth: 0, overrideAccess: true })).toBeTruthy()
    } finally {
      await payload.db.rollbackTransaction(transactionID).catch(() => undefined)
    }
  })

  it('内置角色的账号读出来带着这个角色的权限点', async () => {
    const user = await payload.create({
      collection: 'users',
      data: { email: `${marker}-engineer@autobom.test`, password: PASSWORD, role: await roleId(payload, 'engineer'), status: 'active', _verified: true },
      overrideAccess: true,
    })
    track.users.push(String(user.id))
    const role = await payload.findByID({ collection: 'roles', id: await roleId(payload, 'engineer'), depth: 0, overrideAccess: true })
    expect(user).toMatchObject({ roleCode: 'engineer', permissions: role.permissions, dataScope: role.dataScope })
  })
})
