import { SECOND_FACTOR_MESSAGES, secondFactorRejection } from '@/lib/auth/secondFactor'
import { loginSchema, isEmailIdentifier } from '@/lib/auth/schemas'
import { publishedDefaultPasswordRefused } from '@/lib/auth/defaultAdmin'
import { isPublicDemoAccount } from '@/lib/demo/account'
import { getDbPool } from '@/lib/db/pool'
import { getPayloadClient } from '@/lib/payload'
import { checkRateLimit, extractClientIp, rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'
import {
  burnPasswordHashWork,
  clearLoginLock,
  loginRouteContext,
  noteUnknownIdentifierFailure,
  stampLogin,
  unknownIdentifierLock,
  verifyLoginSecondFactor,
  withLoginTurn,
} from '@/modules/identity'
import { recordAudit } from '@/modules/platform'
import type { User } from '@/payload-types'

// 账号因连续输错被锁时的文案（{sec} 换成还要等多少秒）。注册了的账号与没有注册的邮箱回的是同一句
const LOGIN_LOCKED_MESSAGE = '登录失败次数过多，账号已临时锁定，请在 {sec} 秒后重试。'

// 对外的部署拒绝文档里公开的默认口令时的文案（这句在 i18n/apiMessages.ts 里有英文，改动时两处一起改）
const DEFAULT_PASSWORD_MESSAGE =
  '这个口令是文档里公开的默认口令，对外的部署不允许用它登录。管理员请用环境变量 AUTOBOM_ADMIN_PASSWORD 设置新的口令，再执行一次 pnpm seed:dev；其它账号请换一个口令。'

// 账号的锁定截止时间（Payload 记在 users.lock_until）换算成还要等多少秒；没锁或已过期返回 null
const lockUntilState = (lockUntil: string | null | undefined): { retryAfterSec: number } | null => {
  const lockedUntil = new Date(lockUntil ?? 0).getTime()
  if (!(lockedUntil > Date.now())) return null
  return { retryAfterSec: Math.max(1, Math.ceil((lockedUntil - Date.now()) / 1000)) }
}

// 登录被 Payload 拒绝的原因。不能用 instanceof：Turbopack 产物里 payload 的代码在不同入口各有一份副本
// （.next/server/chunks 中同一个错误类出现在十余个文件里），跨副本的 instanceof 不成立——
// v0.10.0 曾因此出现「登录失败提示与审计是否生效，取决于服务器启动后先被哪种请求预热」的问题。
// 这里按错误名与状态码判断，不依赖类引用
const deniedReason = (error: unknown): 'unverified' | 'auth' | null => {
  if (typeof error !== 'object' || error === null) return null
  const { name, status } = error as { name?: unknown; status?: unknown }
  if (name === 'UnverifiedEmail') return 'unverified'
  // 口令错误与登录次数锁定（AuthenticationError / LockedAuth）均为 401
  return status === 401 ? 'auth' : null
}

const buildAuthCookie = (token: string, rememberMe?: boolean) => {
  const maxAge = rememberMe ? 60 * 60 * 24 * 30 : 60 * 60 * 8
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : ''
  return `payload-token=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`
}

export const POST = async (request: Request) => {
  try {
    const clientIp = extractClientIp(request)
    const rl = await checkRateLimit({ key: `auth:login:${clientIp}`, limit: 60, windowSec: 60 })
    if (!rl.allowed) {
      return jsonError(`登录尝试过于频繁，请在 ${rl.retryAfterSec} 秒后重试。`, 429, undefined, undefined, { headers: rateLimitHeaders(rl) })
    }

    const data = loginSchema.parse(await parseRequestJSON(request))
    const payload = await getPayloadClient()

    // 邮箱先转成小写再去查：Payload 存的是小写后的邮箱，它自己的登录也先转小写；这里不转的话，同一个账号会按两种写法各查各的
    let email = isEmailIdentifier(data.identifier) ? data.identifier.trim().toLowerCase() : data.identifier
    if (!isEmailIdentifier(data.identifier)) {
      const found = await payload.find({
        collection: 'users',
        where: { phone: { equals: data.identifier } },
        limit: 1,
        overrideAccess: true,
      })
      const user = found.docs[0]
      if (!user?.email) return jsonError('手机号密码登录已预留，请先绑定邮箱。', 422)
      email = user.email
    }

    // 文档里公开的默认口令只能用在本地：对外的部署（NODE_ENV=production）没有显式放行时，谁拿它登录都拒绝——
    // 部署的人忘了换口令，管理员也不至于不设防。不查账号、不看邮箱存不存在：不管哪个账号都是这一句。只记被尝试的账号，不记口令
    if (publishedDefaultPasswordRefused(data.password)) {
      await recordAudit(payload, {
        module: 'security',
        action: 'login_blocked',
        targetType: 'users',
        targetId: email,
        afterData: { identifier: email, reason: 'default_password' },
        meta: { auth: true },
      })
      return jsonError(DEFAULT_PASSWORD_MESSAGE, 403, undefined, undefined, { headers: rateLimitHeaders(rl) })
    }

    // 账号是否存在只用于三件事：给失败审计定位目标、看它是不是还锁着、看它有没有开两步验证。
    // 待验证/禁用/账号状态为「锁定」的拦截与「最近登录时间」在用户集合的登录钩子里统一处理。
    // lockUntil 是 Payload 的隐藏字段，要显式要求才带得出来
    const target = await payload.find({
      collection: 'users',
      where: { email: { equals: email } },
      limit: 1,
      select: { lockUntil: true, status: true, totpEnabled: true },
      showHiddenFields: true,
      overrideAccess: true,
    })

    const account = target.docs[0]

    // 登录被拒的各类原因在这里转成可读文案并落审计：只记被尝试的账号，不记口令
    // （账号不存在时以邮箱本身定位目标）
    const deny = async (action: 'login_failed' | 'login_blocked', message: string, status: number, detail: Record<string, unknown>): Promise<never> => {
      await recordAudit(payload, {
        module: 'security',
        action,
        targetType: 'users',
        targetId: account ? String(account.id) : email,
        afterData: { identifier: email, ...detail },
        meta: { auth: true },
      })
      throw Object.assign(new Error(message), { status })
    }

    // Payload 自带的登录锁定一直在生效（集合没有改它的默认值：连续输错 5 次、锁 10 分钟，状态在 users.lock_until，
    // 与 Payload 自己的登录入口共用）。此前它被包在 401 里：锁定期间哪怕密码对了，回的也是「邮箱或密码不正确」，
    // 输错的人不知道自己在等什么（2026-12-06 起改成如实回）。这里先看锁定状态：还锁着就不去验密码，直接回 429；
    // 锁定期间再来多少次都不会延长锁定（不经过 Payload 的登录，计数不涨），所以 Retry-After 只会变小。
    // 没有注册的邮箱也要回得和注册了的账号一样，否则从状态码上就看得出邮箱有没有注册：它的锁定状态记在限流存储里，
    // 从达到上限的那一次失败起锁同样的时长、锁定期间不延长、过期之后计数重来（见 loginEnumerationGuard.ts）
    // 公开的试用账号不因输错而被锁（见 lib/demo/account.ts 的 isPublicDemoAccount）：锁着的时候在这里清掉，
    // 下面 Payload 自己的登录才不会被挡；没锁着就不多写一次。按来源地址的限流照旧（上面那一道）
    const accountLock = account ? lockUntilState(account.lockUntil) : null
    const lockExempt = account ? isPublicDemoAccount(email) : false
    const lock = account ? (lockExempt ? null : accountLock) : await unknownIdentifierLock(payload, email)
    if (account && lockExempt && accountLock) await clearLoginLock(String(account.id))
    if (lock) {
      await recordAudit(payload, {
        module: 'security',
        action: 'login_blocked',
        targetType: 'users',
        targetId: account ? String(account.id) : email,
        afterData: { identifier: email, locked: true },
        meta: { auth: true },
      })
      return jsonError(LOGIN_LOCKED_MESSAGE.replace('{sec}', String(lock.retryAfterSec)), 429, undefined, undefined, {
        headers: { ...rateLimitHeaders(rl), 'Retry-After': String(lock.retryAfterSec) },
      })
    }

    // Payload 找不到账号时直接拒绝、不做口令哈希，回得快得多（实测约 6 毫秒对 104 毫秒）：替它做一遍同样的工作
    if (!account) await burnPasswordHashWork(payload, data.password)

    let result: Awaited<ReturnType<typeof payload.login>>
    // Payload 的登录会把会话列表整份写回：同一个账号的几次登录同时到达时，后写的会把先写的会话冲掉。
    // 所以排在同一个账号的登录队里（见 modules/identity 的 withLoginTurn）。账号不存在时不用排
    const signIn = () =>
      payload.login({
        collection: 'users',
        data: {
          email,
          password: data.password,
        },
        context: loginRouteContext(account?.totpEnabled === true),
      })
    try {
      // 带上登录接口的标记（用户集合只认它，见 LOGIN_ROUTE_CONTEXT）。账号开了两步验证时另告诉登录钩子
      // 「密码验对还不算登录」：登录审计与最近登录时间等下面过完动态码再记
      result = account ? await withLoginTurn(String(account.id), signIn) : await signIn()
    } catch (error) {
      const reason = deniedReason(error)
      // Payload 对未验证邮箱的拦截发生在集合登录钩子之前，这里补回可读文案与审计
      if (reason === 'unverified') {
        await deny('login_blocked', '邮箱尚未验证：请查收注册验证邮件完成验证后再登录。', 403, { status: account?.status ?? 'pending_verification' })
      }
      if (reason === 'auth') {
        // 没有注册的邮箱：这一次失败替 Payload 记下来（达到上限就上锁）。这一次照旧回密码错误，与账号那边达到上限的那一次相同
        if (!account) await noteUnknownIdentifierFailure(payload, email)
        await deny('login_failed', '邮箱或密码不正确。', 401, {})
      }
      throw error
    }

    if (!result.token || !result.user) return jsonError('登录失败：未生成会话令牌', 401)

    // 若账号已启用双因素认证（TOTP 2FA），校验 6 位动态码或备用恢复码；未通过则清理刚刚签发的未验证会话
    const loggedInUser = result.user as unknown as { id: string; totpEnabled?: boolean | null }
    if (loggedInUser.totpEnabled) {
      const cleanupPendingSession = async () => {
        try {
          const payloadPart = result.token!.split('.')[1]
          if (!payloadPart) return
          const decoded = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8')) as { sid?: string }
          if (decoded.sid) {
            await getDbPool().query('DELETE FROM users_sessions WHERE _parent_id = $1 AND id = $2', [
              String(loggedInUser.id),
              decoded.sid,
            ])
          }
        } catch {
          // 忽略解析异常
        }
      }

      if (!data.totpCode) {
        await cleanupPendingSession()
        return jsonError(SECOND_FACTOR_MESSAGES.required, 401, undefined, undefined, { headers: rateLimitHeaders(rl), extra: { requires2FA: true } })
      }

      // 次数上限与审计在 verifyLoginSecondFactor 里：与短信登录的第二步共用一处定义，两条路径各记各的次数
      const secondFactor = await verifyLoginSecondFactor(payload, { userId: String(loggedInUser.id), code: data.totpCode, path: 'password' })
      if (!secondFactor.ok) {
        await cleanupPendingSession()
        return jsonError(secondFactorRejection(secondFactor, rateLimitHeaders(rl)))
      }
      // 过完两步验证才算登录：登录审计与最近登录时间在这里补上（登录钩子按 secondFactorPending 跳过了这一次）
      await stampLogin(payload, loggedInUser as unknown as User)
    }

    return jsonOk(
      {
        user: result.user,
        redirectTo: '/dashboard',
      },
      {
        headers: {
          ...rateLimitHeaders(rl),
          'Set-Cookie': buildAuthCookie(result.token, data.rememberMe),
        },
      },
    )
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
