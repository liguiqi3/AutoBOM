// @vitest-environment node
import { getPayload, type Payload } from 'payload'

import { POST as signInRoute } from '@/app/api/auth/login/route'
import { POST as signInWithCodeRoute } from '@/app/api/auth/login-code/route'
import { appLogin } from '../helpers/appLogin'
import { roleId } from '../helpers/roles'
import config from '@/payload.config'
import { issueSmsVerificationCode } from '@/lib/auth/verificationCode'
import { getDbPool } from '@/lib/db/pool'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const PASSWORD = 'TestPassword123!'

// 登录审计、账号状态拦截与两种登录方式（真实数据库 + 集合钩子，PRD §7.2 / §9.4）：
// 登录成功记「登录」且操作人是本人；口令错误记「登录失败」且不含口令；禁用账号在登录钩子处被拦截并留痕；
// 验证码登录签发的令牌必须被鉴权接受，且不影响该账号在其它设备上的会话。
// 必须用 node 环境：jsdom 下 jose 校验 Uint8Array 跨 realm 失败，payload.login 无法签发令牌
describe('登录审计与账号状态拦截', () => {
  let payload: Payload
  const marker = `int-login-${Date.now().toString(36)}`
  const emails = {
    active: `${marker}-active@autobom.test`,
    disabled: `${marker}-disabled@autobom.test`,
    unknown: `${marker}-nobody@autobom.test`,
  }
  const phoneSuffix = String(Date.now()).slice(-8)
  const phones = { active: `138${phoneSuffix}`, disabled: `137${phoneSuffix}` }
  const userIds: string[] = []
  let activeId = ''
  let disabledId = ''

  const signIn = async (identifier: string, password: string) => {
    const response = await signInRoute(
      new Request('http://localhost/api/auth/login', {
        body: JSON.stringify({ identifier, password }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      }),
    )
    return { body: (await response.json()) as { success?: boolean; message?: string }, status: response.status }
  }

  const signInWithCode = async (phone: string, code: string) => {
    const response = await signInWithCodeRoute(
      new Request('http://localhost/api/auth/login-code', {
        body: JSON.stringify({ phone, code }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      }),
    )
    const cookie = response.headers.get('set-cookie') || ''
    const token = cookie.startsWith('payload-token=') ? cookie.slice('payload-token='.length).split(';')[0] : ''
    return { body: (await response.json()) as { success?: boolean; message?: string }, status: response.status, token }
  }

  // 用令牌直接过一遍 Payload 的鉴权：验证「登录后的下一个请求会被接受」，而不只是看接口返回成功。
  // 带上浏览器对同源请求一定会发的 Sec-Fetch-Site：配置了对外地址（PAYLOAD_SERVER_URL）之后，
  // Payload 不认没有可信来源的 cookie 请求（跨站请求防护），不带的话在生产的配置下这里会被误判为未登录
  const authWith = async (token: string) =>
    payload.auth({ headers: new Headers({ cookie: `payload-token=${token}`, 'sec-fetch-site': 'same-origin' }) })

  const auditsFor = async (targetId: string) =>
    (
      await payload.find({
        collection: 'audit-logs',
        depth: 0,
        limit: 100,
        overrideAccess: true,
        where: { and: [{ targetType: { equals: 'users' } }, { targetId: { equals: targetId } }] },
      })
    ).docs

  // 「登录」审计与「最近登录时间」在登录事务提交后异步补记，这里轮询等待
  const waitFor = async <T,>(probe: () => Promise<T | null | undefined>) => {
    for (let attempt = 0; attempt < 25; attempt += 1) {
      const value = await probe()
      if (value) return value
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    return probe()
  }

  beforeAll(async () => {
    payload = await getPayload({ config })
    for (const [key, status] of [
      ['active', 'active'],
      ['disabled', 'disabled'],
    ] as const) {
      const user = await payload.create({
        collection: 'users',
        data: { email: emails[key], password: PASSWORD, phone: phones[key], role: await roleId(payload, 'user'), status, _verified: true } as never,
        overrideAccess: true,
      })
      userIds.push(user.id)
      if (key === 'active') activeId = user.id
      else disabledId = user.id
    }
  })

  afterAll(async () => {
    // 只清理本用例创建的账号、验证码令牌及其审计记录：先删审计（操作人外键指向账号），再删账号（会话级联删除）
    const pool = getDbPool()
    await pool.query('DELETE FROM audit_logs WHERE target_id = ANY($1::text[])', [[...userIds, emails.unknown]])
    await pool.query('DELETE FROM verification_tokens WHERE target = ANY($1::text[])', [Object.values(phones)])
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
  })

  it('密码登录成功：落「登录」审计且操作人是本人，不再产生匿名的「更新用户」', async () => {
    const result = await signIn(emails.active, PASSWORD)
    expect(result.status, JSON.stringify(result.body)).toBe(200)
    expect(result.body.success).toBe(true)

    // 「登录」审计与「最近登录时间」在登录事务提交后异步补记，这里轮询等待
    const stamped = await waitFor(async () => {
      const rows = await auditsFor(activeId)
      const user = await payload.findByID({ collection: 'users', id: activeId, overrideAccess: true })
      return rows.some((row) => row.action === 'login') && user.lastLoginAt ? { lastLoginAt: user.lastLoginAt, rows } : null
    })

    const login = stamped?.rows.filter((row) => row.action === 'login') ?? []
    expect(login.length).toBeGreaterThan(0)
    expect(String(login[0].actor)).toBe(activeId)
    expect(stamped?.rows.filter((row) => row.action === 'update')).toHaveLength(0)
    expect(stamped?.lastLoginAt).toBeTruthy()
  })

  it('口令错误：返回可读提示并落「登录失败」，快照不含口令', async () => {
    const result = await signIn(emails.active, 'wrong-password-on-purpose')
    expect(result.status).toBe(401)
    expect(result.body.message).toBe('邮箱或密码不正确。')

    const failed = (await auditsFor(activeId)).filter((row) => row.action === 'login_failed')
    expect(failed.length).toBe(1)
    expect(failed[0].actor).toBeFalsy()
    expect((failed[0].meta as { auth?: boolean }).auth).toBe(true)
    const snapshot = JSON.stringify(failed[0].afterData)
    expect(snapshot).toContain(emails.active)
    expect(snapshot).not.toContain('wrong-password-on-purpose')
  })

  it('账号不存在：同样返回 401，审计以被尝试的邮箱定位', async () => {
    const result = await signIn(emails.unknown, PASSWORD)
    expect(result.status).toBe(401)
    expect(result.body.message).toBe('邮箱或密码不正确。')

    const failed = (await auditsFor(emails.unknown)).filter((row) => row.action === 'login_failed')
    expect(failed.length).toBe(1)
    expect(failed[0].actor).toBeFalsy()
  })

  it('禁用账号：登录被拦截（不签发令牌）并落「登录被拦截」', async () => {
    const result = await signIn(emails.disabled, PASSWORD)
    expect(result.status).toBe(403)
    expect(result.body.message).toBe('账号已被禁用或锁定，请联系管理员。')

    const blocked = (await auditsFor(disabledId)).filter((row) => row.action === 'login_blocked')
    expect(blocked.length).toBe(1)
    expect((blocked[0].afterData as { status?: string }).status).toBe('disabled')
    // 口令正确也没走到登记「最近登录时间」这一步
    const user = await payload.findByID({ collection: 'users', id: disabledId, overrideAccess: true })
    expect(user.lastLoginAt).toBeFalsy()
  })

  it('Payload 原生登录入口同样被拦截：/admin 登录不绕过账号状态', async () => {
    await expect(appLogin(payload, { email: emails.disabled, password: PASSWORD })).rejects.toThrow(
      '账号已被禁用或锁定，请联系管理员。',
    )
  })

  it('验证码登录：签发的令牌被鉴权接受，其它设备上的会话保留，并落「登录」审计', async () => {
    // 另一台设备已用密码登录；本机未接短信服务时验证码走 devCode 降级
    const otherDevice = await appLogin(payload, { email: emails.active, password: PASSWORD })
    const issued = await issueSmsVerificationCode(payload, { phone: phones.active, purpose: 'login' })
    expect(issued.devCode).toBeTruthy()

    const result = await signInWithCode(phones.active, issued.devCode || '')
    expect(result.status, JSON.stringify(result.body)).toBe(200)
    expect(result.token).not.toBe('')

    // 关键断言：v0.10.0 及之前签发的令牌不带会话标识，下一个请求即被判未登录
    expect(String((await authWith(result.token)).user?.id)).toBe(activeId)
    expect(String((await authWith(otherDevice.token || '')).user?.id)).toBe(activeId)

    const rows = (await auditsFor(activeId)).filter(
      (row) => row.action === 'login' && (row.meta as { source?: string }).source === 'api-route',
    )
    expect(rows.length).toBe(1)
    expect(String(rows[0].actor)).toBe(activeId)
  })

  it('验证码错误：返回原提示并落「登录失败」', async () => {
    const result = await signInWithCode(phones.active, '000000')
    expect(result.status).toBe(422)
    expect(result.token).toBe('')

    const failed = (await auditsFor(activeId)).filter(
      (row) => row.action === 'login_failed' && (row.afterData as { channel?: string }).channel === 'sms',
    )
    expect(failed.length).toBe(1)
    expect(failed[0].actor).toBeFalsy()
  })

  it('禁用账号的验证码登录被拦截并落「登录被拦截」', async () => {
    const result = await signInWithCode(phones.disabled, '000000')
    expect(result.status).toBe(403)
    expect(result.body.message).toBe('账号已被禁用或锁定，请联系管理员。')

    const blocked = (await auditsFor(disabledId)).filter(
      (row) => row.action === 'login_blocked' && (row.afterData as { channel?: string }).channel === 'sms',
    )
    expect(blocked.length).toBe(1)
    expect((blocked[0].afterData as { status?: string }).status).toBe('disabled')
  })
})
