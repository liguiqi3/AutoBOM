// @vitest-environment node
import crypto from 'node:crypto'
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { POST as postLogin } from '@/app/api/auth/login/route'
import { POST as postLoginCode } from '@/app/api/auth/login-code/route'
import { issueSmsVerificationCode } from '@/lib/auth/verificationCode'
import { getDbPool } from '@/lib/db/pool'
import { getPayloadClient } from '@/lib/payload'
import { resetMemoryRateLimits, resetMemoryTimedCounters } from '@/lib/security/rateLimit'
import { generateTotpCode } from '@/lib/security/totp'
import { enableTotpForUser, SECOND_FACTOR_MAX_ATTEMPTS, SECOND_FACTOR_WINDOW_SEC, setupTotpForUser } from '@/modules/identity'
import { appLogin } from '../helpers/appLogin'
import { waitForFreshRateLimitWindow } from '../helpers/rateLimitWindow'
import { roleId } from '../helpers/roles'

// 2026-12-06 登录加固第二轮：密码登录如实回 Payload 自带的登录锁定（连续输错 5 次、锁 10 分钟）；动态码按账号、按登录路径限次。
// 第三轮：登录不透露邮箱有没有注册——没注册的邮箱回得和注册了的账号一样（也锁定、也做口令哈希）。
// 锁定的状态在数据库里（users.lock_until），用例里直接把它清掉来模拟「锁过期」；动态码的计数在进程内，用清空计数来模拟窗口过去；
// 没注册的邮箱的锁定在进程内按到期时间算，用例里把时钟拨过去来模拟「锁过期」。
// 每条用例用自己的来源 IP（x-forwarded-for）与自己的账号，按来源 IP 的桶互不干扰。
describe('登录加固：密码登录的临时锁定与动态码限次', () => {
  const marker = `authpwd-${randomBytes(4).toString('hex')}`
  const password = 'TestPassword123!'
  const wrongPassword = 'NotThePassword#1'
  const createdUsers: string[] = []
  const phones: string[] = []
  // 不存在的邮箱（它们的审计以邮箱本身定位目标，收尾时按邮箱删）
  const ghostEmails: string[] = []
  let payload: Awaited<ReturnType<typeof getPayloadClient>>
  let userRoleId = ''
  let maxLoginAttempts = 0
  let lockMs = 0
  let seq = 0

  const nextIp = () => `198.51.100.${(seq += 1)}`
  const createUser = async (extra: { phone?: string } = {}) => {
    seq += 1
    const user = await payload.create({
      collection: 'users',
      data: {
        email: `${marker}-u${seq}@autobom.test`,
        username: `${marker}_u${seq}`,
        password,
        role: userRoleId,
        status: 'active',
        _verified: true,
        ...extra,
      },
      overrideAccess: true,
    })
    createdUsers.push(String(user.id))
    return user
  }
  type UserDoc = Awaited<ReturnType<typeof createUser>>
  const actorOf = async (user: UserDoc) =>
    (await payload.findByID({ collection: 'users', id: user.id, depth: 1, overrideAccess: true })) as never
  const enable2fa = async (user: UserDoc) => {
    const setup = await setupTotpForUser(payload, await actorOf(user))
    await enableTotpForUser(payload, { actor: await actorOf(user), code: generateTotpCode(setup.secret) })
    return setup.secret as string
  }
  const newPhone = () => {
    const phone = `1${3 + Math.floor(Math.random() * 7)}${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`
    phones.push(phone)
    return phone
  }

  const call = (handler: typeof postLogin, body: unknown, ip: string) =>
    handler(
      new Request('http://localhost/api/auth/x', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip },
        body: JSON.stringify(body),
      }),
    )
  type LoginBody = { success?: boolean; requires2FA?: boolean; pendingToken?: string; message?: string }
  const json = async (response: Response) => (await response.json()) as LoginBody
  const passwordLogin = (identifier: string, secret: string, ip: string, totpCode?: string) =>
    call(postLogin, { identifier, password: secret, ...(totpCode ? { totpCode } : {}) }, ip)

  // 目标上的审计，按动作分组：条数与每一条的变更后数据
  const auditRows = async (targetId: string) => {
    const { rows } = await getDbPool().query<{ action: string; after_data: Record<string, unknown> | null }>(
      'SELECT action, after_data FROM audit_logs WHERE target_id = $1',
      [targetId],
    )
    const grouped: Record<string, { n: number; afters: Array<Record<string, unknown> | null> }> = {}
    for (const row of rows) {
      const entry = (grouped[row.action] ??= { n: 0, afters: [] })
      entry.n += 1
      entry.afters.push(row.after_data)
    }
    return grouped
  }
  const lockState = async (userId: string) => {
    const { rows } = await getDbPool().query<{ login_attempts: number | null; lock_until: Date | null }>(
      'SELECT login_attempts, lock_until FROM users WHERE id = $1',
      [userId],
    )
    return { attempts: rows[0].login_attempts, lockUntil: rows[0].lock_until }
  }
  const unlock = async (userId: string) => {
    await getDbPool().query('UPDATE users SET lock_until = NULL, login_attempts = 0 WHERE id = $1', [userId])
  }
  const lastLoginAt = async (userId: string) => {
    const { rows } = await getDbPool().query<{ last_login_at: Date | null }>('SELECT last_login_at FROM users WHERE id = $1', [userId])
    return rows[0].last_login_at
  }
  const sessionCount = async (userId: string) => {
    const { rows } = await getDbPool().query<{ n: number }>('SELECT count(*)::int AS n FROM users_sessions WHERE _parent_id = $1', [userId])
    return Number(rows[0].n)
  }
  // 把这个账号锁上：连续输错到上限
  const lockByFailures = async (email: string, ip: string) => {
    for (let attempt = 0; attempt < maxLoginAttempts; attempt += 1) {
      const wrong = await passwordLogin(email, wrongPassword, ip)
      expect(wrong.status).toBe(401)
      expect((await json(wrong)).message).toBe('邮箱或密码不正确。')
    }
  }
  const lockedMessage = /^登录失败次数过多，账号已临时锁定，请在 \d+ 秒后重试。$/

  beforeAll(async () => {
    resetMemoryRateLimits()
    resetMemoryTimedCounters()
    payload = await getPayloadClient()
    userRoleId = await roleId(payload, 'user')
    // 集合没有改 Payload 的默认值；读出来的就是实际生效的数字（写进了对外文档：5 次、10 分钟）
    const auth = payload.collections.users.config.auth
    maxLoginAttempts = Number(auth.maxLoginAttempts)
    lockMs = Number(auth.lockTime)
    expect(maxLoginAttempts).toBe(5)
    expect(lockMs).toBe(600_000)
  }, 60_000)

  afterAll(async () => {
    // 清理只按本用例建出来的 ID：先查出验证码记录的 ID，再按 ID 删；登录留下的审计按操作人与目标两边删
    const pool = getDbPool()
    if (phones.length > 0) {
      const tokens = await pool.query<{ id: string }>('SELECT id FROM verification_tokens WHERE target = ANY($1::text[])', [phones])
      const tokenIds = tokens.rows.map((row) => row.id)
      if (tokenIds.length > 0) await pool.query('DELETE FROM verification_tokens WHERE id = ANY($1::uuid[])', [tokenIds])
    }
    if (createdUsers.length > 0) {
      await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [createdUsers, createdUsers])
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [createdUsers])
      // 不存在的邮箱留下的审计以邮箱本身定位目标
      await pool.query('DELETE FROM audit_logs WHERE target_id = ANY($1::text[])', [ghostEmails])
    }
  })

  it('连续输错 5 次之后账号被锁：密码对了也回 429 并说明临时锁定；锁解开之后同一个密码能登录', async () => {
    const ip = nextIp()
    const user = await createUser()
    const userId = String(user.id)
    const email = String(user.email)

    await lockByFailures(email, ip)
    expect((await lockState(userId)).lockUntil).not.toBeNull()
    expect((await auditRows(userId)).login_failed?.n).toBe(maxLoginAttempts)

    const limited = await passwordLogin(email, password, ip)
    expect(limited.status).toBe(429)
    const retryAfter = Number(limited.headers.get('retry-after'))
    expect(retryAfter).toBeGreaterThanOrEqual(1)
    expect(retryAfter).toBeLessThanOrEqual(lockMs / 1000)
    expect(limited.headers.get('set-cookie')).toBeNull()
    expect((await json(limited)).message).toMatch(lockedMessage)
    // 这一次记的是「登录被拦截」，带上「因为被锁」；不再记成密码错误
    const audits = await auditRows(userId)
    expect(audits.login_blocked?.n).toBe(1)
    expect(audits.login_blocked?.afters[0]).toMatchObject({ identifier: email, locked: true })
    expect(audits.login_failed?.n).toBe(maxLoginAttempts)

    // 锁过期（这里直接清掉锁定）：同一个密码照常登录，会话种下
    await unlock(userId)
    const ok = await passwordLogin(email, password, ip)
    expect(ok.status).toBe(200)
    expect(ok.headers.get('set-cookie')).toContain('payload-token=')
    // 没开两步验证的账号由登录钩子在登录之后异步补记「登录」，等它落下来
    await expect.poll(async () => (await auditRows(userId)).login?.n ?? 0, { timeout: 5000 }).toBe(1)
  })

  it('锁定期间再来几次也不会延长锁定：Retry-After 只会变小，每一次都记一条「登录被拦截」', async () => {
    const ip = nextIp()
    const user = await createUser()
    const userId = String(user.id)
    const email = String(user.email)

    await lockByFailures(email, ip)
    const stateWhenLocked = await lockState(userId)
    const first = await passwordLogin(email, password, ip)
    expect(first.status).toBe(429)
    const retryAfterFirst = Number(first.headers.get('retry-after'))

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const again = await passwordLogin(email, wrongPassword, ip)
      expect(again.status).toBe(429)
      expect(Number(again.headers.get('retry-after'))).toBeLessThanOrEqual(retryAfterFirst)
      expect((await json(again)).message).toMatch(lockedMessage)
    }
    // Payload 自己的计数与锁定截止时间都没动：这些请求没有走到它那里
    const stateAfter = await lockState(userId)
    expect(stateAfter.lockUntil?.getTime()).toBe(stateWhenLocked.lockUntil?.getTime())
    expect(stateAfter.attempts).toBe(stateWhenLocked.attempts)

    const audits = await auditRows(userId)
    expect(audits.login_failed?.n).toBe(maxLoginAttempts)
    expect(audits.login_blocked?.n).toBe(4)
    expect(audits.login_blocked?.afters).toEqual(Array.from({ length: 4 }, () => ({ identifier: email, locked: true })))
  })

  it('没注册的邮箱回得和注册了的账号一样：输错 5 次之后也回 429，文案与 Retry-After 相同；锁定期间不延长；锁过期之后计数重来', async () => {
    const ip = nextIp()
    const ghost = `${marker}-nobody@autobom.test`
    ghostEmails.push(ghost)
    const user = await createUser()
    const userId = String(user.id)
    const email = String(user.email)

    // 两边各输错到上限：达到上限的那一次照旧是密码错误的文案（Payload 对账号也是这样）
    for (let attempt = 1; attempt < maxLoginAttempts; attempt += 1) {
      expect((await passwordLogin(email, wrongPassword, ip)).status).toBe(401)
      expect((await passwordLogin(ghost, wrongPassword, ip)).status).toBe(401)
    }
    const lastKnown = await passwordLogin(email, wrongPassword, ip)
    const lastGhost = await passwordLogin(ghost, wrongPassword, ip)
    expect(lastKnown.status).toBe(401)
    expect(lastGhost.status).toBe(401)
    expect((await json(lastKnown)).message).toBe('邮箱或密码不正确。')
    expect((await json(lastGhost)).message).toBe('邮箱或密码不正确。')

    // 再来一次：两边是同一个状态码、同一句文案、同样的等待时间（两次请求之间隔了不到一秒，所以两个数相等）
    const limitedKnown = await passwordLogin(email, password, ip)
    const limitedGhost = await passwordLogin(ghost, password, ip)
    expect(limitedKnown.status).toBe(429)
    expect(limitedGhost.status).toBe(429)
    const knownMessage = (await json(limitedKnown)).message as string
    const ghostMessage = (await json(limitedGhost)).message as string
    expect(knownMessage).toMatch(lockedMessage)
    expect(ghostMessage).toMatch(lockedMessage)
    expect(ghostMessage.replace(/\d+/, 'N')).toBe(knownMessage.replace(/\d+/, 'N'))
    const retryAfterKnown = Number(limitedKnown.headers.get('retry-after'))
    const retryAfterGhost = Number(limitedGhost.headers.get('retry-after'))
    // 刚锁上：就是锁定时长（请求之间隔了不到一秒）
    expect(retryAfterKnown).toBeGreaterThanOrEqual(lockMs / 1000 - 1)
    expect(retryAfterKnown).toBeLessThanOrEqual(lockMs / 1000)
    expect(retryAfterGhost).toBeGreaterThanOrEqual(lockMs / 1000 - 1)
    expect(retryAfterGhost).toBeLessThanOrEqual(lockMs / 1000)
    expect(limitedGhost.headers.get('set-cookie')).toBeNull()

    // 锁定期间再来几次：Retry-After 只会变小；每一次记一条「登录被拦截」（以邮箱本身定位目标）
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const again = await passwordLogin(ghost, wrongPassword, ip)
      expect(again.status).toBe(429)
      expect(Number(again.headers.get('retry-after'))).toBeLessThanOrEqual(retryAfterGhost)
      expect((await json(again)).message).toMatch(lockedMessage)
    }
    const audits = await auditRows(ghost)
    expect(audits.login_failed?.n).toBe(maxLoginAttempts)
    expect(audits.login_blocked?.n).toBe(4)
    expect(audits.login_blocked?.afters).toEqual(Array.from({ length: 4 }, () => ({ identifier: ghost, locked: true })))

    // 锁过期（把时钟拨过锁定时长）：计数重来——先是密码错误，输错到上限之后才再锁
    const realNow = Date.now.bind(Date)
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + lockMs + 1000)
    try {
      for (let attempt = 1; attempt < maxLoginAttempts; attempt += 1) {
        const wrong = await passwordLogin(ghost, wrongPassword, ip)
        expect(wrong.status).toBe(401)
        expect((await json(wrong)).message).toBe('邮箱或密码不正确。')
      }
      expect((await passwordLogin(ghost, wrongPassword, ip)).status).toBe(401)
    } finally {
      clock.mockRestore()
    }
    const lockedAgain = await passwordLogin(ghost, password, ip)
    expect(lockedAgain.status).toBe(429)
    expect((await auditRows(ghost)).login_failed?.n).toBe(maxLoginAttempts * 2)
    // 账号那边的计数没被这件事碰到（驱动把这一列读成字符串）
    expect(Number((await lockState(userId)).attempts)).toBe(maxLoginAttempts)
  })

  it('没注册的邮箱也做一遍口令哈希：迭代数、密钥长度、摘要算法与账号那边相同', async () => {
    const ip = nextIp()
    const ghost = `${marker}-nobody-hash@autobom.test`
    ghostEmails.push(ghost)
    const user = await createUser()
    const email = String(user.email)
    const pbkdf2 = vi.spyOn(crypto, 'pbkdf2')

    try {
      expect((await passwordLogin(ghost, wrongPassword, ip)).status).toBe(401)
      expect((await passwordLogin(email, wrongPassword, ip)).status).toBe(401)
      // 各一次：没注册的那次是登录接口替 Payload 做的，注册了的那次是 Payload 自己做的
      const calls = pbkdf2.mock.calls.map(([, salt, iterations, keyLength, digest]) => ({ salt, iterations, keyLength, digest }))
      expect(calls).toHaveLength(2)
      expect(calls[0]?.iterations).toBe(Number(payload.config.auth.passwordHashIterations))
      expect(calls[1]?.iterations).toBe(calls[0]?.iterations)
      expect(calls[1]?.keyLength).toBe(calls[0]?.keyLength)
      expect(calls[1]?.digest).toBe(calls[0]?.digest)
    } finally {
      pbkdf2.mockRestore()
    }
  })

  it('邮箱的大小写与首尾空格不影响：换一种写法输错记在同一个账号上，锁上之后换一种写法也回 429', async () => {
    const ip = nextIp()
    const user = await createUser()
    const userId = String(user.id)
    const email = String(user.email)
    const variant = `  ${email.toUpperCase()} `

    // 用户集合按邮箱查询对大小写与首尾空格都敏感（实测：原样 1 条，大写、带空格 0 条）；
    // 接口不先转小写的话，这次查询找不到账号，会把它当成没注册的邮箱
    expect((await passwordLogin(variant, wrongPassword, ip)).status).toBe(401)
    expect(Number((await lockState(userId)).attempts)).toBe(1)
    for (let attempt = 1; attempt < maxLoginAttempts; attempt += 1) {
      expect((await passwordLogin(email, wrongPassword, ip)).status).toBe(401)
    }
    expect((await lockState(userId)).lockUntil).not.toBeNull()

    // 锁上之后换一种写法、密码输对：和原样写一样回 429，审计也都记在这个账号上（按规范化后的邮箱）
    const limitedExact = await passwordLogin(email, password, ip)
    const limitedVariant = await passwordLogin(variant, password, ip)
    expect(limitedExact.status).toBe(429)
    expect(limitedVariant.status).toBe(429)
    expect((await json(limitedVariant)).message).toMatch(lockedMessage)
    const blocked = (await auditRows(userId)).login_blocked
    expect(blocked?.n).toBe(2)
    expect(blocked?.afters).toEqual([
      { identifier: email, locked: true },
      { identifier: email, locked: true },
    ])

    await unlock(userId)
    const ok = await passwordLogin(email.toUpperCase(), password, ip)
    expect(ok.status).toBe(200)
    expect(ok.headers.get('set-cookie')).toContain('payload-token=')
  })

  it('用户集合只认带标记的登录调用：不带标记时密码对了也回 404，不建会话、不落登录审计', async () => {
    const user = await createUser()
    const userId = String(user.id)
    const email = String(user.email)
    const sessionsBefore = await sessionCount(userId)

    // Payload 自带的 REST 登录入口（POST /api/users/login）就是不带标记调进来的（界面层面见端到端 auth 用例）
    await expect(payload.login({ collection: 'users', data: { email, password } })).rejects.toMatchObject({ status: 404 })
    expect(await sessionCount(userId)).toBe(sessionsBefore)
    expect(Object.keys(await auditRows(userId)).filter((action) => action.startsWith('login'))).toEqual([])

    // 带标记（应用自己的登录接口就是这么调的）：照常登录
    const ok = await appLogin(payload, { email, password })
    expect(ok.token).toBeTruthy()
    expect(await sessionCount(userId)).toBe(sessionsBefore + 1)
  })

  it(`开了两步验证的账号：动态码输错 ${SECOND_FACTOR_MAX_ATTEMPTS} 次之后输对也回 429；没走通的那些次不留会话`, async () => {
    const ip = nextIp()
    const user = await createUser()
    const userId = String(user.id)
    const email = String(user.email)
    const secret = await enable2fa(user)
    const sessionsBefore = await sessionCount(userId)
    // 上限写进了对外文档：5 分钟 10 次
    expect(SECOND_FACTOR_WINDOW_SEC).toBe(300)
    // 计数的窗口按墙上时钟对齐：离整 5 分钟不到 10 秒时先等过去，刷满 10 次的路上不换窗口
    await waitForFreshRateLimitWindow(SECOND_FACTOR_WINDOW_SEC)

    const needsCode = await passwordLogin(email, password, ip)
    expect(needsCode.status).toBe(401)
    expect((await json(needsCode)).requires2FA).toBe(true)

    for (let attempt = 0; attempt < SECOND_FACTOR_MAX_ATTEMPTS; attempt += 1) {
      const wrong = await passwordLogin(email, password, ip, '000000')
      expect(wrong.status).toBe(401)
      expect((await json(wrong)).requires2FA).toBe(true)
      expect(wrong.headers.get('set-cookie')).toBeNull()
    }
    const limited = await passwordLogin(email, password, ip, generateTotpCode(secret))
    expect(limited.status).toBe(429)
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThanOrEqual(1)
    expect(limited.headers.get('set-cookie')).toBeNull()
    expect((await json(limited)).message).toMatch(/^动态码尝试次数过多，请在 \d+ 秒后重试。$/)

    // 密码每验一次 Payload 都会先签一个会话，没过动态码的要清掉：会话数与开跑之前相同
    expect(await sessionCount(userId)).toBe(sessionsBefore)
    // 密码一直是对的：不会把账号锁上
    expect((await lockState(userId)).lockUntil).toBeNull()
    const audits = await auditRows(userId)
    expect(audits.login_2fa_failed?.n).toBe(SECOND_FACTOR_MAX_ATTEMPTS)
    // 每一条都记着是哪条路径
    expect(audits.login_2fa_failed?.afters.every((after) => JSON.stringify(after) === JSON.stringify({ path: 'password' }))).toBe(true)
    // 密码对了、动态码没过，不算登录：没有「登录」审计，最近登录时间也没动
    expect(audits.login).toBeUndefined()
    expect(await lastLoginAt(userId)).toBeNull()

    resetMemoryRateLimits()
    const ok = await passwordLogin(email, password, ip, generateTotpCode(secret))
    expect(ok.status).toBe(200)
    expect(ok.headers.get('set-cookie')).toContain('payload-token=')
    // 过完两步验证才记一次登录
    expect((await auditRows(userId)).login?.n).toBe(1)
    expect(await lastLoginAt(userId)).not.toBeNull()
  })

  it('密码与短信两条路径的动态码计数各记各的：密码那条被刷满，短信的第二步照样能过', async () => {
    const ip = nextIp()
    const phone = newPhone()
    const user = await createUser({ phone })
    const userId = String(user.id)
    const email = String(user.email)
    const secret = await enable2fa(user)
    await waitForFreshRateLimitWindow(SECOND_FACTOR_WINDOW_SEC)

    for (let attempt = 0; attempt < SECOND_FACTOR_MAX_ATTEMPTS; attempt += 1) {
      expect((await passwordLogin(email, password, ip, '000000')).status).toBe(401)
    }
    expect((await passwordLogin(email, password, ip, generateTotpCode(secret))).status).toBe(429)

    // 短信登录的第二步拿的是发到手机上的验证码换来的凭据；它的次数另算
    const first = await json(await call(postLoginCode, { phone, code: (await issueSmsVerificationCode(payload, { phone, purpose: 'login' })).devCode }, ip))
    expect(first.requires2FA).toBe(true)
    const ok = await call(postLoginCode, { pendingToken: first.pendingToken, totpCode: generateTotpCode(secret) }, ip)
    expect(ok.status).toBe(200)
    expect(ok.headers.get('set-cookie')).toContain('payload-token=')
    // 审计里动态码输错全记在密码那条路径上，短信那条一次都没输错
    const failed = (await auditRows(userId)).login_2fa_failed
    expect(failed?.n).toBe(SECOND_FACTOR_MAX_ATTEMPTS)
    expect(failed?.afters).toContainEqual({ path: 'password' })
    expect(failed?.afters).not.toContainEqual({ path: 'sms' })
  })
})
