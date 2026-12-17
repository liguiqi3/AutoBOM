// @vitest-environment node
import crypto from 'node:crypto'
import { randomBytes } from 'node:crypto'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { POST as postForgotPassword } from '@/app/api/auth/forgot-password/route'
import { POST as postLogin } from '@/app/api/auth/login/route'
import { POST as postLoginCode } from '@/app/api/auth/login-code/route'
import { POST as postRegister } from '@/app/api/auth/register/route'
import { POST as postResetPassword } from '@/app/api/auth/reset-password/route'
import { POST as postSendCode } from '@/app/api/auth/send-code/route'
import {
  ALLOW_DEFAULT_PASSWORD_ENV,
  ADMIN_EMAIL_ENV,
  ADMIN_PASSWORD_ENV,
  DEFAULT_ADMIN_PASSWORD,
} from '@/lib/auth/defaultAdmin'
import {
  EMAIL_UNAVAILABLE_MESSAGE,
  REGISTER_EMAIL_UNAVAILABLE_MESSAGE,
  SMS_UNAVAILABLE_MESSAGE,
  issueSmsVerificationCode,
} from '@/lib/auth/verificationCode'
import { DEMO_EMAIL_ENV, DEMO_PASSWORD_ENV, DEMO_PUBLIC_ENV } from '@/lib/demo/account'
import { getDbPool } from '@/lib/db/pool'
import { codeChannelUsable, resetMessagingConfig } from '@/lib/messaging'
import { getPayloadClient } from '@/lib/payload'
import { resetMemoryRateLimits, resetMemoryTimedCounters } from '@/lib/security/rateLimit'
import { selfRegistrationOpen } from '@/lib/settings'
import { clearLoginLock } from '@/modules/identity'
import { appLogin } from '../helpers/appLogin'
import { roleId } from '../helpers/roles'
import { ensureInitialAdmin } from '../../scripts/lib/adminSeed'

// 上线前的账号防护（第 127 节）：
//   文档里公开的默认口令在对外的部署里不能登录；pnpm seed:dev 不再把已有管理员的口令重置回默认值；
//   公开的试用账号不因输错而被锁；没配邮件 / 短信服务时验证码入口的接口明说不能用；对外的部署也拒绝把口令设成默认口令。
// 「对外的部署」在代码里就是 NODE_ENV=production：用例里把环境变量换掉来模拟，用完还原（afterEach）。
// 每条用例用自己的来源 IP（x-forwarded-for）与自己的账号，按来源 IP 的桶互不干扰。
describe('上线前的账号防护', () => {
  const marker = `launch-${randomBytes(4).toString('hex')}`
  const password = 'TestPassword123!'
  const wrongPassword = 'NotThePassword#1'
  const createdUsers: string[] = []
  const phones: string[] = []
  // 以邮箱本身定位目标的审计（没注册的邮箱、拿默认口令来登录的尝试），收尾时按邮箱删
  const emailTargets: string[] = []
  let payload: Awaited<ReturnType<typeof getPayloadClient>>
  let userRoleId = ''
  let maxLoginAttempts = 0
  let seq = 0

  const nextIp = () => `203.0.113.${(seq += 1)}`
  const createUser = async (extra: { password?: string; phone?: string } = {}) => {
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

  type Handler = (request: Request) => Promise<Response>
  const call = (handler: Handler, body: unknown, ip: string) =>
    handler(
      new Request('http://localhost/api/auth/x', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip },
        body: JSON.stringify(body),
      }),
    )
  const json = async (response: Response) => (await response.json()) as { success?: boolean; message?: string; code?: string; devCode?: string }
  const passwordLogin = (identifier: string, secret: string, ip: string) => call(postLogin, { identifier, password: secret }, ip)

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
  const auditCount = async (targetId: string) => {
    const { rows } = await getDbPool().query<{ n: number }>('SELECT count(*)::int AS n FROM audit_logs WHERE target_id = $1', [targetId])
    return Number(rows[0].n)
  }
  const lockState = async (userId: string) => {
    const { rows } = await getDbPool().query<{ login_attempts: number | null; lock_until: Date | null }>(
      'SELECT login_attempts, lock_until FROM users WHERE id = $1',
      [userId],
    )
    return { attempts: Number(rows[0].login_attempts), lockUntil: rows[0].lock_until }
  }
  // 把这个账号锁上：连续输错到上限
  const lockByFailures = async (email: string, ip: string) => {
    for (let attempt = 0; attempt < maxLoginAttempts; attempt += 1) {
      expect((await passwordLogin(email, wrongPassword, ip)).status).toBe(401)
    }
    expect((await lockState(await userIdOf(email))).lockUntil).not.toBeNull()
  }
  const userIdOf = async (email: string) => {
    const found = await payload.find({ collection: 'users', where: { email: { equals: email } }, limit: 1, overrideAccess: true })
    return String(found.docs[0].id)
  }
  const userWithEmail = async (email: string) =>
    (await payload.find({ collection: 'users', where: { email: { equals: email } }, limit: 1, overrideAccess: true })).totalDocs
  const newPhone = () => {
    const phone = `1${3 + Math.floor(Math.random() * 7)}${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`
    phones.push(phone)
    return phone
  }

  beforeAll(async () => {
    resetMemoryRateLimits()
    resetMemoryTimedCounters()
    payload = await getPayloadClient()
    userRoleId = await roleId(payload, 'user')
    // 集合没有改 Payload 的默认值：读出来的就是实际生效的数字（连续输错 5 次）
    maxLoginAttempts = Number(payload.collections.users.config.auth.maxLoginAttempts)
    expect(maxLoginAttempts).toBe(5)
  }, 60_000)

  afterEach(() => {
    vi.unstubAllEnvs()
    resetMessagingConfig()
    resetMemoryRateLimits()
    resetMemoryTimedCounters()
  })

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
    }
    if (emailTargets.length > 0) await pool.query('DELETE FROM audit_logs WHERE target_id = ANY($1::text[])', [emailTargets])
  })

  it('对外的部署拒绝文档里公开的默认口令：不验口令、不查账号，记一条「登录被拦截」；本地与显式放行的部署照旧', async () => {
    const ip = nextIp()
    const user = await createUser({ password: DEFAULT_ADMIN_PASSWORD })
    const userId = String(user.id)
    const email = String(user.email)

    // 本地：默认口令就是一个普通口令，输对了照常登录
    const local = await passwordLogin(email, DEFAULT_ADMIN_PASSWORD, ip)
    expect(local.status).toBe(200)
    expect(local.headers.get('set-cookie')).toContain('payload-token=')

    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv(ALLOW_DEFAULT_PASSWORD_ENV, '')
    const pbkdf2 = vi.spyOn(crypto, 'pbkdf2')
    let blockedMessage = ''
    try {
      const blocked = await passwordLogin(email, DEFAULT_ADMIN_PASSWORD, ip)
      expect(blocked.status).toBe(403)
      expect(blocked.headers.get('set-cookie')).toBeNull()
      blockedMessage = (await json(blocked)).message ?? ''
      expect(blockedMessage).toBe(
        '这个口令是文档里公开的默认口令，对外的部署不允许用它登录。管理员请用环境变量 AUTOBOM_ADMIN_PASSWORD 设置新的口令，再执行一次 pnpm seed:dev；其它账号请换一个口令。',
      )
      // 拒绝发生在验口令之前：没有做口令哈希，失败计数也没涨
      expect(pbkdf2).not.toHaveBeenCalled()
      expect((await lockState(userId)).attempts).toBe(0)
    } finally {
      pbkdf2.mockRestore()
    }
    // 审计记下被尝试的账号与原因，不记口令。拦截发生在查账号之前，所以以邮箱本身定位目标
    emailTargets.push(email)
    const audits = await auditRows(email)
    expect(audits.login_blocked?.afters).toContainEqual({ identifier: email, reason: 'default_password' })
    expect(JSON.stringify(audits)).not.toContain(DEFAULT_ADMIN_PASSWORD)

    // 没注册的邮箱拿默认口令来，回的是同一个状态码、同一句话：从这里看不出邮箱有没有注册
    const ghost = `${marker}-ghost@autobom.test`
    emailTargets.push(ghost)
    const blockedGhost = await passwordLogin(ghost, DEFAULT_ADMIN_PASSWORD, ip)
    expect(blockedGhost.status).toBe(403)
    expect((await json(blockedGhost)).message).toBe(blockedMessage)
    expect((await auditRows(ghost)).login_blocked?.afters).toContainEqual({ identifier: ghost, reason: 'default_password' })

    // 显式放行（只适合内部网络里试用的部署）：回到正常的口令校验
    vi.stubEnv(ALLOW_DEFAULT_PASSWORD_ENV, 'true')
    const allowed = await passwordLogin(email, DEFAULT_ADMIN_PASSWORD, ip)
    expect(allowed.status).toBe(200)
    const wrong = await passwordLogin(email, wrongPassword, ip)
    expect(wrong.status).toBe(401)
  })

  it('pnpm seed:dev 的管理员：已有的账号不因再跑一次而换口令，环境变量给了新口令才换；对外的部署不肯用默认口令建新账号', async () => {
    const email = `${marker}-admin@autobom.test`
    const adminNameTakenBefore = (await payload.find({ collection: 'users', where: { username: { equals: 'admin' } }, limit: 1, overrideAccess: true })).totalDocs > 0
    const trackAdmin = async (adminEmail: string) => {
      const found = await payload.find({ collection: 'users', where: { email: { equals: adminEmail } }, limit: 1, overrideAccess: true })
      if (found.docs[0]) createdUsers.push(String(found.docs[0].id))
      return found.docs[0]
    }

    // 第一次：建出来，口令取自环境变量；结果里不带口令（脚本的结果会进终端与流水线日志）
    const first = await ensureInitialAdmin(payload, { email, env: { [ADMIN_PASSWORD_ENV]: 'SeedPassword#1' } })
    expect(first).toEqual({ email, created: true, passwordSource: 'env', passwordReset: false })
    const firstDoc = await trackAdmin(email)
    expect(firstDoc?.role).toBeTruthy()
    // 用户名默认叫 admin；这个名字已经被别的账号占了就用邮箱 @ 前面的那一段
    expect(firstDoc?.username).toBe(adminNameTakenBefore ? email.split('@')[0] : 'admin')
    await expect(appLogin(payload, { email, password: 'SeedPassword#1' })).resolves.toMatchObject({ token: expect.any(String) })

    // 没给口令时再跑一次（比如补角色、补客户）：口令不变，不会被重置回文档里公开的默认值
    const again = await ensureInitialAdmin(payload, { email, env: {} })
    expect(again).toEqual({ email, created: false, passwordSource: 'default', passwordReset: false })
    await appLogin(payload, { email, password: 'SeedPassword#1' })
    await expect(appLogin(payload, { email, password: DEFAULT_ADMIN_PASSWORD })).rejects.toMatchObject({ status: 401 })

    // 环境变量给了新的口令：换过去，结果里如实说换了
    const rotated = await ensureInitialAdmin(payload, { email, env: { [ADMIN_PASSWORD_ENV]: 'SeedPassword#2' } })
    expect(rotated).toEqual({ email, created: false, passwordSource: 'env', passwordReset: true })
    await appLogin(payload, { email, password: 'SeedPassword#2' })
    await expect(appLogin(payload, { email, password: 'SeedPassword#1' })).rejects.toMatchObject({ status: 401 })

    // 对外的部署：没设 AUTOBOM_ADMIN_PASSWORD 时，已有的账号照旧只对齐状态与角色，不碰口令
    const kept = await ensureInitialAdmin(payload, { email, env: { NODE_ENV: 'production' } })
    expect(kept).toEqual({ email, created: false, passwordSource: 'default', passwordReset: false })
    await appLogin(payload, { email, password: 'SeedPassword#2' })

    // 对外的部署建不出用默认口令的新账号：报错里写明怎么办，也不留下半个账号
    const freshEmail = `${marker}-fresh@autobom.test`
    await expect(ensureInitialAdmin(payload, { email: freshEmail, env: { NODE_ENV: 'production' } })).rejects.toThrow(/AUTOBOM_ADMIN_PASSWORD/)
    expect(await userWithEmail(freshEmail)).toBe(0)

    // 邮箱取自环境变量 AUTOBOM_ADMIN_EMAIL；此时库里已经有叫 admin 的账号，新账号改用邮箱 @ 前面的那一段
    const secondEmail = `${marker}-second@autobom.test`
    const second = await ensureInitialAdmin(payload, { env: { [ADMIN_EMAIL_ENV]: secondEmail, [ADMIN_PASSWORD_ENV]: 'SeedPassword#3' } })
    expect(second).toEqual({ email: secondEmail, created: true, passwordSource: 'env', passwordReset: false })
    const secondDoc = await trackAdmin(secondEmail)
    expect(secondDoc?.username).toBe(secondEmail.split('@')[0])
    await appLogin(payload, { email: secondEmail, password: 'SeedPassword#3' })

    // 已有的账号：角色对齐成系统管理员、从没启用过的（待验证）改成启用；被人停用的保持停用
    const thirdEmail = `${marker}-third@autobom.test`
    await ensureInitialAdmin(payload, { email: thirdEmail, env: { [ADMIN_PASSWORD_ENV]: 'SeedPassword#4' } })
    const thirdId = String((await trackAdmin(thirdEmail))?.id)
    const thirdState = async () => {
      const doc = await payload.findByID({ collection: 'users', id: thirdId, depth: 0, overrideAccess: true })
      return { status: doc.status as string, role: String(doc.role) }
    }
    const adminRoleId = await roleId(payload, 'admin')
    await payload.update({ collection: 'users', id: thirdId, data: { status: 'disabled', role: userRoleId }, overrideAccess: true })
    await ensureInitialAdmin(payload, { email: thirdEmail, env: {} })
    expect(await thirdState()).toEqual({ status: 'disabled', role: adminRoleId })

    await payload.update({ collection: 'users', id: thirdId, data: { status: 'pending_verification' }, overrideAccess: true })
    await ensureInitialAdmin(payload, { email: thirdEmail, env: {} })
    expect(await thirdState()).toEqual({ status: 'active', role: adminRoleId })
  })

  it('公开的试用账号不因输错被锁：没公开时照旧被锁；公开之后输错多少次都还能用正确的口令登录；别的账号照旧被锁', async () => {
    const ip = nextIp()
    const demo = await createUser()
    const demoId = String(demo.id)
    const demoEmail = String(demo.email)
    const other = await createUser()
    const otherId = String(other.id)
    const otherEmail = String(other.email)

    // 没公开时它就是一个普通账号：输错到上限之后，密码对了也回 429
    await lockByFailures(demoEmail, ip)
    const limited = await passwordLogin(demoEmail, password, ip)
    expect(limited.status).toBe(429)
    expect(limited.headers.get('set-cookie')).toBeNull()

    // 公开了（演示部署的 AUTOBOM_DEMO_PUBLIC=true）：锁着的账号拿正确的口令就能进，锁定与计数被清掉
    vi.stubEnv(DEMO_PUBLIC_ENV, 'true')
    vi.stubEnv(DEMO_EMAIL_ENV, demoEmail)
    vi.stubEnv(DEMO_PASSWORD_ENV, password)
    const ok = await passwordLogin(demoEmail, password, ip)
    expect(ok.status).toBe(200)
    expect(ok.headers.get('set-cookie')).toContain('payload-token=')
    expect(await lockState(demoId)).toMatchObject({ attempts: 0, lockUntil: null })
    // 输错的那些次照旧记着：清锁不是把失败记录抹掉
    expect((await auditRows(demoId)).login_failed?.n).toBe(maxLoginAttempts)

    // 公开之后连续输错 10 次（上线验收清单里写的就是这个数）也不会被锁：每达到一次上限，锁在登录之前就被清掉，回的仍是密码错误
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const wrong = await passwordLogin(demoEmail, wrongPassword, ip)
      expect(wrong.status).toBe(401)
    }
    const stillIn = await passwordLogin(demoEmail, password, ip)
    expect(stillIn.status).toBe(200)
    expect(await lockState(demoId)).toMatchObject({ attempts: 0, lockUntil: null })

    // 同一个部署里别的账号照旧：输错到上限之后被锁
    await lockByFailures(otherEmail, ip)
    expect((await passwordLogin(otherEmail, password, ip)).status).toBe(429)

    // 清锁这个动作单独看：只清锁定与计数，不落审计，清完就能登录
    const auditsBefore = await auditCount(otherId)
    await clearLoginLock(otherId)
    expect(await lockState(otherId)).toMatchObject({ attempts: 0, lockUntil: null })
    expect(await auditCount(otherId)).toBe(auditsBefore)
    expect((await passwordLogin(otherEmail, password, ip)).status).toBe(200)
  })

  it('没配邮件 / 短信服务的对外部署：验证码入口的接口明说不能用（503），注册不留下账号、不发验证码；本地照常', async () => {
    const ip = nextIp()
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('MESSAGING_EXPOSE_MOCK_CODE', '')
    vi.stubEnv('MESSAGING_EMAIL_PROVIDER', '')
    vi.stubEnv('MESSAGING_SMS_PROVIDER', '')
    resetMessagingConfig()
    expect(codeChannelUsable('email')).toBe(false)
    expect(codeChannelUsable('sms')).toBe(false)
    // 页面上的注册入口看的就是它
    expect(await selfRegistrationOpen()).toBe(false)

    const registerEmail = `${marker}-new@autobom.test`
    const registered = await call(postRegister, { email: registerEmail, password, confirmPassword: password, agreeTerms: true }, ip)
    expect(registered.status).toBe(503)
    expect(await json(registered)).toMatchObject({ success: false, message: REGISTER_EMAIL_UNAVAILABLE_MESSAGE, code: 'email_unavailable' })
    expect(await userWithEmail(registerEmail)).toBe(0)

    const phone = newPhone()
    const sms = await call(postSendCode, { channel: 'sms', target: phone, purpose: 'login' }, ip)
    expect(sms.status).toBe(503)
    expect(await json(sms)).toMatchObject({ message: SMS_UNAVAILABLE_MESSAGE, code: 'sms_unavailable' })
    const mail = await call(postSendCode, { channel: 'email', target: `${marker}-code@autobom.test`, purpose: 'login' }, ip)
    expect(mail.status).toBe(503)
    expect(await json(mail)).toMatchObject({ message: EMAIL_UNAVAILABLE_MESSAGE, code: 'email_unavailable' })
    // 没有发出验证码，也就没有留下记录
    const tokens = await getDbPool().query<{ n: number }>('SELECT count(*)::int AS n FROM verification_tokens WHERE target = ANY($1::text[])', [
      [phone, `${marker}-code@autobom.test`],
    ])
    expect(Number(tokens.rows[0].n)).toBe(0)

    const loginCode = await call(postLoginCode, { phone, code: '123456' }, ip)
    expect(loginCode.status).toBe(503)
    expect(await json(loginCode)).toMatchObject({ message: SMS_UNAVAILABLE_MESSAGE, code: 'sms_unavailable' })
    expect(loginCode.headers.get('set-cookie')).toBeNull()

    const forgotMail = await call(postForgotPassword, { identifier: `${marker}-forgot@autobom.test` }, ip)
    expect(forgotMail.status).toBe(503)
    expect(await json(forgotMail)).toMatchObject({ message: EMAIL_UNAVAILABLE_MESSAGE, code: 'email_unavailable' })
    const forgotSms = await call(postForgotPassword, { identifier: phone }, ip)
    expect(forgotSms.status).toBe(503)
    expect(await json(forgotSms)).toMatchObject({ message: SMS_UNAVAILABLE_MESSAGE, code: 'sms_unavailable' })

    // 本地（验证码带得回来）：两条通道照常，注册入口也开着
    vi.stubEnv('NODE_ENV', 'test')
    expect(codeChannelUsable('email')).toBe(true)
    expect(codeChannelUsable('sms')).toBe(true)
    expect(await selfRegistrationOpen()).toBe(true)
    const sent = await call(postSendCode, { channel: 'sms', target: newPhone(), purpose: 'login' }, ip)
    expect(sent.status).toBe(200)
    expect((await json(sent)).devCode).toMatch(/^\d{6}$/)
  })

  it('对外的部署也拒绝把口令设成默认口令：新建、改口令与找回密码接口都拦下并说明原因；显式放行后照常', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv(ALLOW_DEFAULT_PASSWORD_ENV, '')
    const refused = '不能使用文档里公开的默认口令：对外的部署不允许用它登录，请换一个口令。'

    // 新建账号（集合的操作钩子：后台建号、REST、本地调用都经过它）。不留下半个账号
    const freshEmail = `${marker}-dp@autobom.test`
    await expect(
      payload.create({
        collection: 'users',
        data: { email: freshEmail, password: DEFAULT_ADMIN_PASSWORD, role: userRoleId, status: 'active' },
        overrideAccess: true,
      }),
    ).rejects.toMatchObject({ status: 422, message: refused })
    expect(await userWithEmail(freshEmail)).toBe(0)

    // 已有账号改口令：被拒绝之后原来的口令照常能登录
    const user = await createUser()
    const userId = String(user.id)
    const email = String(user.email)
    await expect(payload.update({ collection: 'users', id: user.id, data: { password: DEFAULT_ADMIN_PASSWORD }, overrideAccess: true })).rejects.toMatchObject({
      status: 422,
    })
    await appLogin(payload, { email, password })

    // 找回密码（手机号 + 验证码）：要短信通道能用才走得到重置这一步
    vi.stubEnv('MESSAGING_EXPOSE_MOCK_CODE', 'true')
    const phone = newPhone()
    await getDbPool().query('UPDATE users SET phone = $1 WHERE id = $2', [phone, userId])
    const code = (await issueSmsVerificationCode(payload, { phone, purpose: 'reset-password' })).devCode
    expect(code).toMatch(/^\d{6}$/)
    const refusedReset = await call(postResetPassword, { phone, code, password: DEFAULT_ADMIN_PASSWORD }, nextIp())
    expect(refusedReset.status).toBe(422)
    expect((await json(refusedReset)).message).toBe(refused)
    // 被拒绝的那一次没有核销验证码：同一个验证码接着设一个自己的口令，成功
    const reset = await call(postResetPassword, { phone, code, password: 'OwnPassword#1' }, nextIp())
    expect(reset.status).toBe(200)
    await appLogin(payload, { email, password: 'OwnPassword#1' })

    // 显式放行的部署：照常可以设
    vi.stubEnv(ALLOW_DEFAULT_PASSWORD_ENV, 'true')
    await payload.update({ collection: 'users', id: user.id, data: { password: DEFAULT_ADMIN_PASSWORD }, overrideAccess: true })
    await appLogin(payload, { email, password: DEFAULT_ADMIN_PASSWORD })
  })
})
