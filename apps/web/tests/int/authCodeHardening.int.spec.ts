// @vitest-environment node
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { POST as postLoginCode } from '@/app/api/auth/login-code/route'
import { POST as postSendCode, SEND_CODE_TARGET_WINDOW_SEC } from '@/app/api/auth/send-code/route'
import { CODE_FAILURE_WINDOW_SEC, CODE_MAX_FAILURES, issueSmsVerificationCode } from '@/lib/auth/verificationCode'
import { getDbPool } from '@/lib/db/pool'
import { getPayloadClient } from '@/lib/payload'
import { resetMemoryRateLimits } from '@/lib/security/rateLimit'
import { generateTotpCode } from '@/lib/security/totp'
import {
  enableTotpForUser,
  SECOND_FACTOR_MAX_ATTEMPTS,
  SECOND_FACTOR_WINDOW_SEC,
  setupTotpForUser,
} from '@/modules/identity'
import { waitForFreshRateLimitWindow } from '../helpers/rateLimitWindow'
import { roleId } from '../helpers/roles'

// 2026-12-06 登录加固第一轮：短信验证码登录要过两步验证；验证码输错锁定；发验证码与验证码登录按来源 IP、按目标限流。
// 每条用例用自己的来源 IP（x-forwarded-for）与自己的手机号，限流的桶互不干扰。
describe('登录加固：短信登录的两步验证、验证码输错锁定与限流', () => {
  const marker = `authcode-${randomBytes(4).toString('hex')}`
  const password = 'TestPassword123!'
  const createdUsers: string[] = []
  const phones: string[] = []
  let payload: Awaited<ReturnType<typeof getPayloadClient>>
  let userRoleId = ''
  let seq = 0

  const newPhone = () => {
    // 1 + 第二位 3 到 9 + 9 位随机数字：满足手机号格式，随机的部分保证不撞号
    const phone = `1${3 + Math.floor(Math.random() * 7)}${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`
    phones.push(phone)
    return phone
  }
  const nextIp = () => `198.51.100.${(seq += 1)}`
  const createUser = async (phone: string) => {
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
        phone,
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
  const smsCode = async (phone: string) => (await issueSmsVerificationCode(payload, { phone, purpose: 'login' })).devCode as string

  const post = (handler: typeof postLoginCode, body: unknown, ip: string) =>
    handler(
      new Request('http://localhost/api/auth/x', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip },
        body: JSON.stringify(body),
      }),
    )
  type LoginBody = { success?: boolean; requires2FA?: boolean; pendingToken?: string; message?: string; devCode?: string }
  const json = async (response: Response) => (await response.json()) as LoginBody
  const auditCounts = async (userId: string) => {
    const pool = getDbPool()
    const { rows } = await pool.query<{ action: string; n: number }>(
      'SELECT action, count(*)::int AS n FROM audit_logs WHERE target_id = $1 GROUP BY action',
      [userId],
    )
    return Object.fromEntries(rows.map((row) => [row.action, Number(row.n)])) as Record<string, number>
  }

  beforeAll(async () => {
    resetMemoryRateLimits()
    payload = await getPayloadClient()
    userRoleId = await roleId(payload, 'user')
  }, 60_000)

  afterAll(async () => {
    // 清理只按本用例建出来的 ID：先查出验证码记录的 ID，再按 ID 删
    const pool = getDbPool()
    if (phones.length > 0) {
      const tokens = await pool.query<{ id: string }>('SELECT id FROM verification_tokens WHERE target = ANY($1::text[])', [phones])
      const tokenIds = tokens.rows.map((row) => row.id)
      if (tokenIds.length > 0) await pool.query('DELETE FROM verification_tokens WHERE id = ANY($1::uuid[])', [tokenIds])
    }
    if (createdUsers.length > 0) {
      await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [createdUsers, createdUsers])
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [createdUsers])
    }
  })

  it('开了两步验证的账号：短信验证码验对之后还要过动态码；凭据只能用一次；登录与动态码输错都记审计', async () => {
    const ip = nextIp()
    const phone = newPhone()
    const user = await createUser(phone)
    const userId = String(user.id)
    const secret = await enable2fa(user)

    const step1 = await post(postLoginCode, { phone, code: await smsCode(phone) }, ip)
    expect(step1.status).toBe(401)
    expect(step1.headers.get('set-cookie')).toBeNull()
    const first = await json(step1)
    expect(first.success).toBe(false)
    expect(first.requires2FA).toBe(true)
    expect(first.pendingToken).toMatch(/^[\w-]+\.[\w-]+$/)

    // 动态码输错：仍是 401，不种 cookie，凭据继续有效
    const wrong = await post(postLoginCode, { pendingToken: first.pendingToken, totpCode: '000000' }, ip)
    expect(wrong.status).toBe(401)
    expect(wrong.headers.get('set-cookie')).toBeNull()
    expect((await json(wrong)).requires2FA).toBe(true)

    const ok = await post(postLoginCode, { pendingToken: first.pendingToken, totpCode: generateTotpCode(secret) }, ip)
    expect(ok.status).toBe(200)
    expect(ok.headers.get('set-cookie')).toContain('payload-token=')

    // 同一张凭据第二次走通动态码：被拒
    const replay = await post(postLoginCode, { pendingToken: first.pendingToken, totpCode: generateTotpCode(secret) }, ip)
    expect(replay.status).toBe(401)
    expect(replay.headers.get('set-cookie')).toBeNull()

    const counts = await auditCounts(userId)
    expect(counts.login).toBe(1)
    expect(counts.login_2fa_failed).toBe(1)
  })

  it('第一步直接带上正确的动态码：一次请求登录成功', async () => {
    const ip = nextIp()
    const phone = newPhone()
    const secret = await enable2fa(await createUser(phone))
    const response = await post(postLoginCode, { phone, code: await smsCode(phone), totpCode: generateTotpCode(secret) }, ip)
    expect(response.status).toBe(200)
    expect(response.headers.get('set-cookie')).toContain('payload-token=')
  })

  it('凭据被改过或对不上密钥：401，提示重新获取验证码', async () => {
    const ip = nextIp()
    const phone = newPhone()
    await enable2fa(await createUser(phone))
    const first = await json(await post(postLoginCode, { phone, code: await smsCode(phone) }, ip))
    const [body, signature] = first.pendingToken!.split('.') as [string, string]
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as { uid: string; jti: string; exp: number }
    const forged = `${Buffer.from(JSON.stringify({ ...claims, uid: '00000000-0000-0000-0000-000000000000' })).toString('base64url')}.${signature}`
    for (const token of [forged, 'not-a-token', `${body}.${signature.slice(0, -2)}AA`]) {
      const response = await post(postLoginCode, { pendingToken: token, totpCode: '123456' }, ip)
      expect(response.status).toBe(401)
      expect(response.headers.get('set-cookie')).toBeNull()
    }
  })

  it('动态码 5 分钟内最多试 10 次：之后即使输对也回 429', async () => {
    await waitForFreshRateLimitWindow(SECOND_FACTOR_WINDOW_SEC)
    const ip = nextIp()
    const phone = newPhone()
    const secret = await enable2fa(await createUser(phone))
    const first = await json(await post(postLoginCode, { phone, code: await smsCode(phone) }, ip))
    for (let attempt = 0; attempt < SECOND_FACTOR_MAX_ATTEMPTS; attempt += 1) {
      expect((await post(postLoginCode, { pendingToken: first.pendingToken, totpCode: '000000' }, ip)).status).toBe(401)
    }
    const limited = await post(postLoginCode, { pendingToken: first.pendingToken, totpCode: generateTotpCode(secret) }, ip)
    expect(limited.status).toBe(429)
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThanOrEqual(1)
    expect(limited.headers.get('set-cookie')).toBeNull()
  })

  it('没开两步验证的账号：验证码验对直接登录（行为不变）', async () => {
    const ip = nextIp()
    const phone = newPhone()
    await createUser(phone)
    const response = await post(postLoginCode, { phone, code: await smsCode(phone) }, ip)
    expect(response.status).toBe(200)
    expect(response.headers.get('set-cookie')).toContain('payload-token=')
  })

  it(`同一个手机号的登录验证码输错 ${CODE_MAX_FAILURES} 次之后：验证码对了也回 429，不再去验`, async () => {
    await waitForFreshRateLimitWindow(CODE_FAILURE_WINDOW_SEC)
    const ip = nextIp()
    const phone = newPhone()
    await createUser(phone)
    const code = await smsCode(phone)
    const wrongCode = code === '999999' ? '888888' : '999999'
    for (let attempt = 0; attempt < CODE_MAX_FAILURES; attempt += 1) {
      const wrong = await post(postLoginCode, { phone, code: wrongCode }, ip)
      expect(wrong.status).toBe(422)
    }
    const limited = await post(postLoginCode, { phone, code }, ip)
    expect(limited.status).toBe(429)
    expect((await json(limited)).message).toContain('次数过多')
    expect(limited.headers.get('set-cookie')).toBeNull()
    // 验证码没有被输错的尝试消费掉：窗口的计数清掉之后它仍然有效
    resetMemoryRateLimits()
    const ok = await post(postLoginCode, { phone, code }, ip)
    expect(ok.status).toBe(200)
  })

  it('发验证码：目标格式不对 422；同一个手机号 10 分钟内第 6 次起 429，找回密码的短信分支共用这份额度', async () => {
    await waitForFreshRateLimitWindow(SEND_CODE_TARGET_WINDOW_SEC)
    const ip = nextIp()
    expect((await post(postSendCode, { channel: 'sms', target: '12345', purpose: 'login' }, ip)).status).toBe(422)
    expect((await post(postSendCode, { channel: 'email', target: 'not-an-email', purpose: 'register' }, ip)).status).toBe(422)

    const phone = newPhone()
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await post(postSendCode, { channel: 'sms', target: phone, purpose: 'login' }, ip)
      expect(response.status).toBe(200)
      expect((await json(response)).devCode).toMatch(/^\d{6}$/)
    }
    const sixth = await post(postSendCode, { channel: 'sms', target: phone, purpose: 'login' }, ip)
    expect(sixth.status).toBe(429)
    expect(Number(sixth.headers.get('retry-after'))).toBeGreaterThanOrEqual(1)
    // 换一个来源 IP 也一样：这是按目标计的额度
    expect((await post(postSendCode, { channel: 'sms', target: phone, purpose: 'login' }, nextIp())).status).toBe(429)
    // 别的用途另有额度
    expect((await post(postSendCode, { channel: 'sms', target: phone, purpose: 'reset-password' }, ip)).status).toBe(200)
  })

  it('验证码登录按来源 IP 每分钟 60 次：第 61 次起 429', async () => {
    await waitForFreshRateLimitWindow(60)
    const ip = nextIp()
    const phone = newPhone()
    for (let attempt = 0; attempt < 60; attempt += 1) {
      expect((await post(postLoginCode, { phone, code: '000000' }, ip)).status).toBe(404)
    }
    const limited = await post(postLoginCode, { phone, code: '000000' }, ip)
    expect(limited.status).toBe(429)
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThanOrEqual(1)
    expect((await json(limited)).message).toContain('过于频繁')
  })
})
