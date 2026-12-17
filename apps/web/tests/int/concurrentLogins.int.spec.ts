// @vitest-environment node
import { getPayload, type Payload } from 'payload'
import IORedis from 'ioredis'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { POST as signInWithCodeRoute } from '@/app/api/auth/login-code/route'
import { POST as passwordLoginRoute } from '@/app/api/auth/login/route'
import { issueSmsVerificationCode } from '@/lib/auth/verificationCode'
import { DEMO_EMAIL_ENV, DEMO_PASSWORD_ENV, DEMO_PUBLIC_ENV } from '@/lib/demo/account'
import { getDbPool } from '@/lib/db/pool'

import config from '@/payload.config'
import { roleId } from '../helpers/roles'

// 同一个账号的几次登录同时到达时，每一次拿到的会话都要被认可。
//
// 复现办法：在另一个连接上锁住用户行。Payload 的登录先读用户、验完口令才写（写会话就是更新用户行），
// 所以不排队时几次登录全都读到旧数据、卡在写这一步；放开锁之后它们一个接一个地写，后写的用的是旧列表，
// 前面写进去的会话就被冲掉，那一台设备随即被判为未登录（2026-12-08 压测时：同一个账号错开 100 毫秒登录 20 次，丢了 3 个会话）。
// 修法在 modules/identity 的 loginTurn.ts：密码登录排在同一个账号的登录队里（withLoginTurn），后一个等前一个写完再读；
// 短信验证码与企业单点登录只插一行会话（issueSessionForUser），那一条插入也在这个队里——不排队的话，
// 密码登录把它读到的旧列表整份写回，会把刚插进去的那一行删掉
let payload: Payload
let userId = ''
const email = `turns-${Date.now()}@autobom.local`
const phone = `138${String(Date.now()).slice(-8)}`
const password = 'Turns@123456'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const passwordLogin = () =>
  passwordLoginRoute(
    new Request('http://localhost/api/auth/login', {
      body: JSON.stringify({ identifier: email, password }),
      headers: { 'content-type': 'application/json', origin: 'http://localhost' },
      method: 'POST',
    }),
  )

const smsLogin = async () => {
  const issued = await issueSmsVerificationCode(payload, { phone, purpose: 'login' })
  return signInWithCodeRoute(
    new Request('http://localhost/api/auth/login-code', {
      body: JSON.stringify({ phone, code: issued.devCode }),
      headers: { 'content-type': 'application/json', origin: 'http://localhost' },
      method: 'POST',
    }),
  )
}

const tokenOf = (response: Response) => {
  const cookie = response.headers.get('set-cookie') || ''
  return cookie.startsWith('payload-token=') ? cookie.slice('payload-token='.length).split(';')[0] : ''
}

const sessionUser = async (token: string) =>
  String((await payload.auth({ headers: new Headers({ cookie: `payload-token=${token}`, 'sec-fetch-site': 'same-origin' }) })).user?.id ?? '')

// 锁住用户行，执行给定的步骤，然后放开。waitLocked 等到有登录卡在这把锁上（最多 5 秒）。
// 监视查询走连接池里的另一条连接、不在持锁的事务里：一个事务里 pg_stat_activity 只读一次，之后读到的都是第一次那份快照
// （第一次查时登录还没卡上来，就永远看不到它——2026-12-08 写这条用例时踩到）
const withUserRowLocked = async (run: (commit: () => Promise<void>, waitLocked: () => Promise<void>) => Promise<void>) => {
  const pool = getDbPool()
  const lock = await pool.connect()
  const waitLocked = async () => {
    for (let index = 0; index < 100; index += 1) {
      const { rows } = await pool.query(
        "select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and pid <> pg_backend_pid()",
      )
      if (Number(rows[0].n) > 0) return
      await sleep(50)
    }
    throw new Error('5 秒内没有登录卡在用户行的锁上：复现条件没有成立')
  }
  try {
    await lock.query('BEGIN')
    await lock.query('SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE', [userId])
    await run(async () => {
      await lock.query('COMMIT')
    }, waitLocked)
  } finally {
    await lock.query('ROLLBACK').catch(() => undefined)
    lock.release()
  }
}

describe('同一个账号的登录排成一队', () => {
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
    await payload.delete({ collection: 'users', id: userId, overrideAccess: true }).catch(() => undefined)
    await payload.delete({ collection: 'audit-logs', where: { targetId: { equals: userId } }, overrideAccess: true }).catch(() => undefined)
  })

  it('8 次密码登录同时到达：每一个拿到的会话都被认可', async () => {
    let tokens: string[] = []
    await withUserRowLocked(async (commit, waitLocked) => {
      const pending = Array.from({ length: 8 }, () => passwordLogin())
      await waitLocked()
      // 再等一会儿：不排队时 8 次全都读到了旧数据
      await sleep(1500)
      await commit()
      const responses = await Promise.all(pending)
      for (const [index, response] of responses.entries()) expect(response.status, `第 ${index + 1} 次登录`).toBe(200)
      tokens = responses.map(tokenOf)
    })
    expect(tokens.every(Boolean)).toBe(true)
    for (const [index, token] of tokens.entries()) expect(await sessionUser(token), `第 ${index + 1} 个会话`).toBe(userId)
  }, 30_000)

  it('密码登录与短信验证码登录同时到达：两个会话都被认可', async () => {
    let passwordToken = ''
    let smsToken = ''
    await withUserRowLocked(async (commit, waitLocked) => {
      const pendingPassword = passwordLogin()
      // 密码登录已经读完旧数据、卡在写这一步，另一台设备这时用验证码登进来
      await waitLocked()
      const pendingSms = smsLogin()
      await sleep(1500)
      await commit()
      const [passwordResponse, smsResponse] = await Promise.all([pendingPassword, pendingSms])
      expect(passwordResponse.status).toBe(200)
      expect(smsResponse.status).toBe(200)
      passwordToken = tokenOf(passwordResponse)
      smsToken = tokenOf(smsResponse)
    })
    expect(passwordToken && smsToken).toBeTruthy()
    expect(await sessionUser(passwordToken)).toBe(userId)
    expect(await sessionUser(smsToken)).toBe(userId)
  }, 30_000)

  // 部署了多个实例时靠 Redis 上那把带过期时间的锁排队。测试进程里默认不连 Redis，这一条把它打开，
  // 用另一条连接扮演「别的实例」：它正拿着这个账号的锁时，登录要等它放开
  it.skipIf(!process.env.REDIS_URL)('别的实例正拿着这个账号的锁：登录等它放开再继续，拿到的会话被认可', async () => {
    const redis = new IORedis(process.env.REDIS_URL as string, { maxRetriesPerRequest: 20 })
    const key = `autobom:login-turn:${userId}`
    try {
      expect(await redis.set(key, '另一个实例', 'PX', 60_000, 'NX')).toBe('OK')
      vi.stubEnv('VITEST', 'false')
      // 登录接口的返回放在对象里：在回调里给变量赋值，类型检查看不到，后面读它会被当成永远是 null
      const outcome: { response: Response | null } = { response: null }
      const pending = passwordLogin().then((result) => {
        outcome.response = result
        return result
      })
      await sleep(1500)
      const soFar = outcome.response
      expect(soFar, `登录没有等那把锁就返回了：${soFar?.status} ${soFar ? await soFar.clone().text() : ''}`).toBeNull()
      await redis.del(key)
      const settled = await pending
      expect(settled.status).toBe(200)
      expect(await sessionUser(tokenOf(settled))).toBe(userId)
    } finally {
      vi.unstubAllEnvs()
      await redis.del(key).catch(() => undefined)
      redis.disconnect()
    }
  }, 30_000)

  // 公开的试用账号锁着时，登录接口先替它清锁、再登录。清锁只改两列（loginEnumerationGuard.ts 的 clearLoginLock）：
  // 走 payload.update 的话写回的是清锁这一次读到的整份账号，连同旧的会话列表——会把这中间别的设备刚拿到的会话冲掉
  it('公开的试用账号锁着时：清锁的那一次写入不冲掉同时用验证码登进来的会话', async () => {
    vi.stubEnv(DEMO_PUBLIC_ENV, 'true')
    vi.stubEnv(DEMO_EMAIL_ENV, email)
    vi.stubEnv(DEMO_PASSWORD_ENV, password)
    // 账号锁着：Payload 连续输错之后记的就是这两列
    await getDbPool().query("UPDATE users SET login_attempts = 5, lock_until = now() + interval '10 minutes' WHERE id = $1", [userId])
    let passwordToken = ''
    let smsToken = ''
    try {
      await withUserRowLocked(async (commit, waitLocked) => {
        // 密码登录先替账号清锁：清锁的那一次写入卡在用户行的锁上
        const pendingPassword = passwordLogin()
        await waitLocked()
        // 这时另一台设备用验证码登进来：它只往会话表里插一行，不被用户行上的锁挡住
        const pendingSms = smsLogin()
        await sleep(1500)
        await commit()
        const [passwordResponse, smsResponse] = await Promise.all([pendingPassword, pendingSms])
        expect(passwordResponse.status).toBe(200)
        expect(smsResponse.status).toBe(200)
        passwordToken = tokenOf(passwordResponse)
        smsToken = tokenOf(smsResponse)
      })
      expect(await sessionUser(passwordToken), '密码登录的会话').toBe(userId)
      expect(await sessionUser(smsToken), '验证码登录的会话').toBe(userId)
      // 清锁照旧生效
      const state = await getDbPool().query<{ lock_until: Date | null }>('SELECT lock_until FROM users WHERE id = $1', [userId])
      expect(state.rows[0].lock_until).toBeNull()
    } finally {
      vi.unstubAllEnvs()
    }
  }, 30_000)
})
