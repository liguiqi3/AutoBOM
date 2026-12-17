// @vitest-environment node
import { randomUUID } from 'node:crypto'

import { getPayload, jwtSign, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '@/payload.config'

import { appLogin } from '../helpers/appLogin'
import { roleId } from '../helpers/roles'
import { issueSmsVerificationCode } from '@/lib/auth/verificationCode'
import { POST as signInWithCodeRoute } from '@/app/api/auth/login-code/route'
import { getDbPool } from '@/lib/db/pool'
import { stampLogin } from '@/modules/identity/collections/Users'

// 登录成功后的补记（审计与最近登录时间）是异步的。最近登录时间只改那一列：不能把这个账号在操作开始时读到的
// 会话列表整表写回，否则紧接着登进来的另一台设备（比如验证码登录）的会话会被旧快照冲掉、下一个请求即被判未登录。
// 2026-11-30 集成用例并行执行时暴露（loginAudit 那条时过时不过），探针确认是补记的那次更新冲掉了新会话。
// 这种交错靠时序撞不出来稳定的用例，所以第一条用数据库行锁把它摆出来；第二条按真实入口走一遍
let payload: Payload
let userId = ''
const email = `sessions-${Date.now()}@autobom.local`
const phone = `137${String(Date.now()).slice(-8)}`
const password = 'Sessions@123456'
const tokenExpiration = 60 * 60 * 8

const authWith = (token: string) =>
  payload.auth({ headers: new Headers({ cookie: `payload-token=${token}`, 'sec-fetch-site': 'same-origin' }) })

const lastLoginAt = async () => {
  const user = await payload.findByID({ collection: 'users', id: userId, overrideAccess: true })
  return String(user.lastLoginAt ?? '')
}

// 等异步补记落定：它的最后一步是写最近登录时间
const waitForStamp = async (before: string) => {
  for (let index = 0; index < 60; index++) {
    const current = await lastLoginAt()
    if (current && current !== before) return current
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return lastLoginAt()
}

// 直接往会话表里加一条（与验证码登录接口写入的结果相同）。外键检查只拿 KEY SHARE 锁，不会被下面那把行锁挡住
const insertSession = async (sid: string) => {
  await getDbPool().query('INSERT INTO users_sessions (_order, _parent_id, id, created_at, expires_at) VALUES (99, $1, $2, now(), now() + interval \'8 hours\')', [
    userId,
    sid,
  ])
  const { token } = await jwtSign({ fieldsToSign: { collection: 'users', email, id: userId, sid }, secret: payload.secret, tokenExpiration })
  return token
}

describe('登录后的补记不冲掉别的设备的会话', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    const user = await payload.create({
      collection: 'users',
      data: { email, phone, password, role: await roleId(payload, 'user'), status: 'active', _verified: true } as never,
      overrideAccess: true,
    })
    userId = String(user.id)
  })

  afterAll(async () => {
    // 只删这条用例自己建的记录
    await payload.delete({ collection: 'users', id: userId, overrideAccess: true }).catch(() => undefined)
    await payload.delete({ collection: 'audit-logs', where: { targetId: { equals: userId } }, overrideAccess: true }).catch(() => undefined)
  })

  it('补记的写入卡在会话写入之间：新会话在补记落定之后仍然有效', async () => {
    const pool = getDbPool()
    const lock = await pool.connect()
    try {
      // 先锁住这个账号的行：补记的写入会读到最后登录时间的旧值之后卡在这里
      await lock.query('BEGIN')
      await lock.query('SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE', [userId])
      const before = await lastLoginAt()
      const stale = await payload.findByID({ collection: 'users', id: userId, overrideAccess: true })

      // 补记开始（不等它）：审计照常写入，更新最近登录时间时被行锁挡住
      const stamping = stampLogin(payload, stale)
      let waiting = false
      for (let index = 0; index < 100 && !waiting; index++) {
        const { rows } = await pool.query("select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and pid <> pg_backend_pid()")
        waiting = Number(rows[0].n) > 0
        if (!waiting) await new Promise((resolve) => setTimeout(resolve, 50))
      }
      expect(waiting, '补记的写入应当在等行锁').toBe(true)

      // 另一台设备这时登进来
      const token = await insertSession(randomUUID())

      // 放行：补记拿着它开始时读到的旧数据写下去
      await lock.query('COMMIT')
      await stamping

      expect(await lastLoginAt()).not.toBe(before)
      expect(String((await authWith(token)).user?.id), '卡在会话写入之间的补记').toBe(userId)
    } finally {
      await lock.query('ROLLBACK').catch(() => undefined)
      lock.release()
    }
  })

  it('密码登录之后紧接着验证码登录：后登进来的会话在补记落定之后仍然有效', async () => {
    // 补记是异步的，哪一轮会撞上取决于时序，所以多试几轮
    for (let round = 0; round < 4; round++) {
      const before = await lastLoginAt()
      await appLogin(payload, { email, password })

      // 与登录页上的操作一致：拿到验证码后立刻用验证码登录（提供方是 mock，验证码直接带回）
      const issued = await issueSmsVerificationCode(payload, { phone, purpose: 'login' })
      const response = await signInWithCodeRoute(
        new Request('http://localhost/api/auth/login-code', {
          body: JSON.stringify({ phone, code: issued.devCode }),
          headers: { 'content-type': 'application/json' },
          method: 'POST',
        }),
      )
      expect(response.status, `第 ${round + 1} 轮：验证码登录`).toBe(200)
      const cookie = response.headers.get('set-cookie') || ''
      const token = cookie.startsWith('payload-token=') ? cookie.slice('payload-token='.length).split(';')[0] : ''

      await waitForStamp(before)
      expect(String((await authWith(token)).user?.id), `第 ${round + 1} 轮：补记落定之后`).toBe(userId)
    }
  })
})
