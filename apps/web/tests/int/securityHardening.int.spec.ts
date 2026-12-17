// @vitest-environment node
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { POST as postLogin } from '@/app/api/auth/login/route'
import { getDbPool } from '@/lib/db/pool'
import { getPayloadClient } from '@/lib/payload'
import { resetMemoryRateLimits } from '@/lib/security/rateLimit'
import { generateTotpCode } from '@/lib/security/totp'
import {
  completeOidcLogin,
  disableTotpForUser,
  enableTotpForUser,
  forceLogoutAllSessions,
  issueSessionForUser,
  listActiveSessions,
  revokeSingleSession,
  setupTotpForUser,
} from '@/modules/identity'
import { roleId } from '../helpers/roles'

// 阶段 8 收官（N8-03）：TOTP 2FA 登录门禁、在线会话管理与强退、OIDC 单点登录集成测试
describe('N8-03：TOTP 双因素认证、会话管理与强退、OIDC 单点登录', () => {
  const marker = `sec8-${randomBytes(4).toString('hex')}`
  const createdUsers: string[] = []
  let payload: Awaited<ReturnType<typeof getPayloadClient>>
  let adminActor: Record<string, unknown>
  let regularActor: Record<string, unknown>
  let regularEmail = ''
  const password = 'TestPassword123!'

  const loadActor = async (id: string) =>
    (await payload.findByID({ collection: 'users', id, depth: 1, overrideAccess: true })) as unknown as Record<string, unknown>

  beforeAll(async () => {
    resetMemoryRateLimits()
    payload = await getPayloadClient()

    const admin = await payload.create({
      collection: 'users',
      data: {
        email: `${marker}-admin@autobom.test`,
        username: `${marker}_admin`,
        password,
        role: await roleId(payload, 'admin'),
        status: 'active',
        _verified: true,
      },
      overrideAccess: true,
    })
    regularEmail = `${marker}-user@autobom.test`
    const user = await payload.create({
      collection: 'users',
      data: {
        email: regularEmail,
        username: `${marker}_user`,
        password,
        role: await roleId(payload, 'user'),
        status: 'active',
        _verified: true,
      },
      overrideAccess: true,
    })
    createdUsers.push(String(admin.id), String(user.id))
    adminActor = await loadActor(String(admin.id))
    regularActor = await loadActor(String(user.id))
  }, 60_000)

  afterAll(async () => {
    const pool = getDbPool()
    if (createdUsers.length > 0) {
      await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [
        createdUsers,
        createdUsers,
      ])
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [createdUsers])
    }
  })

  it('TOTP 2FA：配置 → 启用 → 无动态码登录被拒且不留幽灵会话 → 动态码与一次性备用码登录通过 → 停用', async () => {
    const setup = await setupTotpForUser(payload, regularActor as never)
    expect(setup.backupCodes).toHaveLength(8)

    // 错误动态码不能启用
    await expect(enableTotpForUser(payload, { actor: regularActor as never, code: '000000' })).rejects.toMatchObject({ status: 400 })

    // 正确动态码启用 2FA
    const validCode = generateTotpCode(setup.secret)
    const enabled = await enableTotpForUser(payload, { actor: regularActor as never, code: validCode })
    expect(enabled.totpEnabled).toBe(true)

    // 不带 totpCode 登录必须返回 401 requires2FA 且不残留活跃会话
    const resNo2fa = await postLogin(
      new Request('http://localhost/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '198.51.100.10' },
        body: JSON.stringify({ identifier: regularEmail, password }),
      }),
    )
    expect(resNo2fa.status).toBe(401)
    const no2faBody = (await resNo2fa.json()) as { requires2FA?: boolean }
    expect(no2faBody.requires2FA).toBe(true)
    const sessionsAfterReject = await listActiveSessions(payload, {
      targetUserId: String(regularActor.id),
      actor: regularActor as never,
    })
    expect(sessionsAfterReject).toHaveLength(0)

    // 带正确动态码登录成功并种下 Cookie
    const resWithTotp = await postLogin(
      new Request('http://localhost/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '198.51.100.11' },
        body: JSON.stringify({ identifier: regularEmail, password, totpCode: generateTotpCode(setup.secret) }),
      }),
    )
    expect(resWithTotp.status).toBe(200)
    expect(resWithTotp.headers.get('set-cookie')).toContain('payload-token=')

    // 使用一次性备用恢复码登录成功，第二次复用同一备用码被拒
    const backup = setup.backupCodes[0]!
    const resBackup1 = await postLogin(
      new Request('http://localhost/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '198.51.100.12' },
        body: JSON.stringify({ identifier: regularEmail, password, totpCode: backup }),
      }),
    )
    expect(resBackup1.status).toBe(200)

    const resBackup2 = await postLogin(
      new Request('http://localhost/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '198.51.100.13' },
        body: JSON.stringify({ identifier: regularEmail, password, totpCode: backup }),
      }),
    )
    expect(resBackup2.status).toBe(401)

    // 停用 2FA
    await disableTotpForUser(payload, {
      targetUserId: String(regularActor.id),
      actor: regularActor as never,
      code: generateTotpCode(setup.secret),
    })
  })

  it('活跃会话管理与管理员强退：并发会话互不覆盖、单条撤回、越权 403 与全端强制下线', async () => {
    const uid = String(regularActor.id)
    const s1 = await issueSessionForUser(payload, { id: uid, email: regularEmail }, { source: 'password' })
    const s2 = await issueSessionForUser(payload, { id: uid, email: regularEmail }, { source: 'password' })

    const active = await listActiveSessions(payload, { targetUserId: uid, actor: regularActor as never })
    expect(active.map((s) => s.id)).toEqual(expect.arrayContaining([s1.sid, s2.sid]))

    // 撤回单条会话 s1，s2 仍有效
    await revokeSingleSession(payload, { targetUserId: uid, sessionId: s1.sid, actor: regularActor as never })
    const afterOne = await listActiveSessions(payload, { targetUserId: uid, actor: regularActor as never })
    expect(afterOne.map((s) => s.id)).not.toContain(s1.sid)
    expect(afterOne.map((s) => s.id)).toContain(s2.sid)

    // 普通用户不能强退管理员会话（403）
    await expect(
      forceLogoutAllSessions(payload, { targetUserId: String(adminActor.id), actor: regularActor as never }),
    ).rejects.toMatchObject({ status: 403 })

    // 强退前 s2 令牌带同源头可通过 Payload 鉴权；管理员强制全端下线后立即失效
    const authBeforeForce = await payload.auth({
      headers: new Headers({ cookie: `payload-token=${s2.token}`, 'sec-fetch-site': 'same-origin' }),
    })
    expect(String(authBeforeForce.user?.id)).toBe(uid)

    const forced = await forceLogoutAllSessions(payload, { targetUserId: uid, actor: adminActor as never })
    expect(forced.revokedCount).toBeGreaterThanOrEqual(1)

    const authAfterForce = await payload.auth({
      headers: new Headers({ cookie: `payload-token=${s2.token}`, 'sec-fetch-site': 'same-origin' }),
    })
    expect(authAfterForce.user).toBeNull()
  })

  it('OIDC 单点登录：按邮箱绑定已有账号并签发可被 Payload 鉴权识别的真实会话令牌', async () => {
    const oidcRes = await completeOidcLogin(payload, {
      iss: 'https://sso.example.com',
      sub: `sub-${marker}`,
      email: regularEmail,
      subjectKey: `https://sso.example.com|sub-${marker}`,
    })
    expect(oidcRes.user.id).toBe(String(regularActor.id))
    expect(oidcRes.token).toBeTruthy()

    // 签发的令牌带同源头可直接通过 payload.auth() 鉴权（兼容配置 PAYLOAD_SERVER_URL 的生产/CI 环境）
    const authRes = await payload.auth({
      headers: new Headers({ cookie: `payload-token=${oidcRes.token}`, 'sec-fetch-site': 'same-origin' }),
    })
    expect(String(authRes.user?.id)).toBe(String(regularActor.id))
  })
})
