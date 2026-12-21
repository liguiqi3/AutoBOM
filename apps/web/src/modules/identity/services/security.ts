import { randomBytes, randomUUID } from 'node:crypto'
import { APIError, jwtSign, type Payload } from 'payload'

import { can, deniedMessage, type Actor } from '@/lib/access/policy'
import type { SecondFactorRejection } from '@/lib/auth/secondFactor'
import { getDbPool } from '@/lib/db/pool'
import { getOidcConfig, type OidcLoginIdentity } from '@/lib/security/oidc'
import { checkRateLimit } from '@/lib/security/rateLimit'
import {
  buildOtpAuthUri,
  consumeBackupCodeHash,
  decryptTotpSecret,
  encryptTotpSecret,
  generateBackupCodes,
  generateTotpSecret,
  verifyTotpCode,
} from '@/lib/security/totp'
import { recordAudit } from '@/modules/platform'

import { withLoginTurn } from './loginTurn'
import { roleIdByCode } from './roleResolution'

// 身份安全服务（平台蓝图 4.1 / N8-03）：
// 1. 双因素认证（TOTP 2FA）配置、启用、停用与登录二次核验（含一次性备用恢复码）
// 2. 在线会话管理（查看在线会话、撤回单条会话、管理员强制全端下线）
// 3. OIDC / SSO 原子会话签发与可选自动建号

const appEncryptionKey = (payload: Payload): string => payload.secret || process.env.PAYLOAD_SECRET || ''

export interface ActiveSessionInfo {
  id: string
  createdAt: string | null
  expiresAt: string
}

const assertCanManageTargetUser = (actor: Actor | null, targetUserId: string) => {
  if (!actor) throw new APIError('请先登录。', 401)
  if (String(actor.id) === String(targetUserId)) return
  if (!can(actor, 'users.manage')) throw new APIError(deniedMessage('users.manage'), 403)
}

export const setupTotpForUser = async (payload: Payload, actor: Actor | null) => {
  if (!actor || !actor.id) throw new APIError('请先登录后再配置双因素认证。', 401)
  const userId = String(actor.id)
  const user = await payload.findByID({ collection: 'users', id: userId, depth: 0, overrideAccess: true })
  const secret = generateTotpSecret()
  const encrypted = encryptTotpSecret(secret, appEncryptionKey(payload))
  const { plainCodes, hashes } = generateBackupCodes(8)

  // 直接更新指定列，不覆盖并发登录会话
  const pool = getDbPool()
  await pool.query(
    `UPDATE users
        SET totp_secret_encrypted = $2,
            totp_backup_codes = $3::jsonb,
            totp_enabled = false,
            updated_at = now()
      WHERE id = $1`,
    [userId, encrypted, JSON.stringify(hashes)],
  )

  return {
    secret,
    otpauthUri: buildOtpAuthUri({ issuer: 'AutoBOM', account: user.email || userId, secret }),
    backupCodes: plainCodes,
  }
}

export const enableTotpForUser = async (payload: Payload, input: { actor: Actor | null; code: string }) => {
  if (!input.actor || !input.actor.id) throw new APIError('请先登录。', 401)
  const userId = String(input.actor.id)
  const pool = getDbPool()
  const res = await pool.query<{ totp_secret_encrypted: string | null }>(
    'SELECT totp_secret_encrypted FROM users WHERE id = $1',
    [userId],
  )
  const encrypted = res.rows[0]?.totp_secret_encrypted
  if (!encrypted) throw new APIError('请先生成双因素认证密钥后再启用。', 400)

  const secret = decryptTotpSecret(encrypted, appEncryptionKey(payload))
  if (!verifyTotpCode(secret, input.code)) {
    throw new APIError('6 位动态验证码无效，请核对手机时钟后重试。', 400)
  }

  await pool.query(
    `UPDATE users SET totp_enabled = true, totp_verified_at = now(), updated_at = now() WHERE id = $1`,
    [userId],
  )

  await recordAudit(payload, {
    actor: userId,
    module: 'security',
    action: 'enable_2fa',
    targetType: 'users',
    targetId: userId,
    meta: { auth: true },
  })

  return { totpEnabled: true }
}

export const verifyUserSecondFactor = async (
  payload: Payload,
  userId: string,
  code: string,
): Promise<{ valid: boolean; method?: 'totp' | 'backup_code' }> => {
  const trimmed = String(code || '').trim()
  if (!trimmed) return { valid: false }
  const pool = getDbPool()
  const res = await pool.query<{
    totp_enabled: boolean
    totp_secret_encrypted: string | null
    totp_backup_codes: string[] | null
  }>('SELECT totp_enabled, totp_secret_encrypted, totp_backup_codes FROM users WHERE id = $1', [userId])

  const row = res.rows[0]
  if (!row || !row.totp_enabled || !row.totp_secret_encrypted) return { valid: true }

  const secret = decryptTotpSecret(row.totp_secret_encrypted, appEncryptionKey(payload))
  if (verifyTotpCode(secret, trimmed)) {
    return { valid: true, method: 'totp' }
  }

  const hashes = Array.isArray(row.totp_backup_codes) ? row.totp_backup_codes.map(String) : []
  const consumed = consumeBackupCodeHash(hashes, trimmed)
  if (consumed.matched) {
    await pool.query('UPDATE users SET totp_backup_codes = $2::jsonb, updated_at = now() WHERE id = $1', [
      userId,
      JSON.stringify(consumed.remaining),
    ])
    return { valid: true, method: 'backup_code' }
  }

  return { valid: false }
}

// 登录只认应用自己的登录接口（app/api/auth/login）：它调 payload.login 时带上这份标记，签发会话之后还要过两步验证。
// 用户集合的登录钩子看不到标记就拒绝，Payload 自带的 REST 登录入口（POST /api/users/login）因此不可用。
// 2026-12-06 生产模式实测：此前开了两步验证的账号只凭邮箱 + 密码调那个入口，就能拿到可用的令牌与 cookie，两步验证被整个绕过。
// secondFactorPending：账号开了两步验证时一并带上——密码验对还不算登录，登录审计与最近登录时间等接口过完动态码再记
export const LOGIN_ROUTE_CONTEXT = { viaAppLoginRoute: true } as const
export const loginRouteContext = (secondFactorPending: boolean) => ({ ...LOGIN_ROUTE_CONTEXT, secondFactorPending })

// 登录时的两步验证一步（2026-12-06 起）：密码登录与短信验证码登录共用。先数这个账号在这条路径上试了多少次，
// 再验动态码或备用恢复码，输错记审计；上限只在这里定义。
// 两条路径各记各的次数：密码那条被刷满时，拿着手机的本人还能走短信那条（短信的第二步要先拿到发到手机上的验证码才走得到）
export const SECOND_FACTOR_MAX_ATTEMPTS = 10
export const SECOND_FACTOR_WINDOW_SEC = 300
export type SecondFactorPath = 'password' | 'sms'
export type LoginSecondFactorOutcome = { ok: true; method?: 'totp' | 'backup_code' } | SecondFactorRejection

export const verifyLoginSecondFactor = async (
  payload: Payload,
  input: { userId: string; code: string; path: SecondFactorPath },
): Promise<LoginSecondFactorOutcome> => {
  const attempts = await checkRateLimit({
    key: `auth:2fa:${input.path}:${input.userId}`,
    limit: SECOND_FACTOR_MAX_ATTEMPTS,
    windowSec: SECOND_FACTOR_WINDOW_SEC,
  })
  if (!attempts.allowed) return { ok: false, status: 429, retryAfterSec: attempts.retryAfterSec }

  const result = await verifyUserSecondFactor(payload, input.userId, input.code)
  if (!result.valid) {
    await recordAudit(payload, {
      module: 'security',
      action: 'login_2fa_failed',
      targetType: 'users',
      targetId: input.userId,
      afterData: { path: input.path },
      meta: { auth: true },
    })
    return { ok: false, status: 401, retryAfterSec: 0 }
  }
  return { ok: true, method: result.method }
}

export const disableTotpForUser = async (
  payload: Payload,
  input: { targetUserId: string; actor: Actor | null; code?: string },
) => {
  assertCanManageTargetUser(input.actor, input.targetUserId)
  const isSelf = String(input.actor!.id) === String(input.targetUserId)

  if (isSelf) {
    const check = await verifyUserSecondFactor(payload, input.targetUserId, input.code || '')
    if (!check.valid) throw new APIError('停用双因素认证需要有效的动态码或备用恢复码。', 400)
  }

  const pool = getDbPool()
  await pool.query(
    `UPDATE users
        SET totp_enabled = false,
            totp_secret_encrypted = NULL,
            totp_backup_codes = NULL,
            totp_verified_at = NULL,
            updated_at = now()
      WHERE id = $1`,
    [input.targetUserId],
  )

  await recordAudit(payload, {
    actor: String(input.actor!.id),
    module: 'security',
    action: 'disable_2fa',
    targetType: 'users',
    targetId: input.targetUserId,
    afterData: { forcedByAdmin: !isSelf },
    meta: { auth: true },
  })

  return { totpEnabled: false }
}

export const listActiveSessions = async (
  _payload: Payload,
  input: { targetUserId: string; actor: Actor | null },
): Promise<ActiveSessionInfo[]> => {
  assertCanManageTargetUser(input.actor, input.targetUserId)
  const pool = getDbPool()
  const res = await pool.query<{ id: string; created_at: Date | null; expires_at: Date }>(
    `SELECT id, created_at, expires_at
       FROM users_sessions
      WHERE _parent_id = $1 AND expires_at > now()
      ORDER BY created_at DESC NULLS LAST`,
    [input.targetUserId],
  )
  return res.rows.map((r) => ({
    id: r.id,
    createdAt: r.created_at ? r.created_at.toISOString() : null,
    expiresAt: r.expires_at.toISOString(),
  }))
}

export const revokeSingleSession = async (
  payload: Payload,
  input: { targetUserId: string; sessionId: string; actor: Actor | null },
) => {
  assertCanManageTargetUser(input.actor, input.targetUserId)
  const pool = getDbPool()
  const res = await pool.query('DELETE FROM users_sessions WHERE _parent_id = $1 AND id = $2 RETURNING id', [
    input.targetUserId,
    input.sessionId,
  ])
  if (res.rowCount === 0) throw new APIError('指定会话不存在或已失效。', 404)

  await recordAudit(payload, {
    actor: String(input.actor!.id),
    module: 'security',
    action: 'revoke_session',
    targetType: 'users',
    targetId: input.targetUserId,
    afterData: { sessionId: input.sessionId },
    meta: { auth: true },
  })
  return { revokedSessionId: input.sessionId }
}

export const forceLogoutAllSessions = async (
  payload: Payload,
  input: { targetUserId: string; actor: Actor | null },
) => {
  assertCanManageTargetUser(input.actor, input.targetUserId)
  const pool = getDbPool()
  const res = await pool.query('DELETE FROM users_sessions WHERE _parent_id = $1', [input.targetUserId])
  const revokedCount = Number(res.rowCount || 0)

  await recordAudit(payload, {
    actor: String(input.actor!.id),
    module: 'security',
    action: 'force_logout_user',
    targetType: 'users',
    targetId: input.targetUserId,
    afterData: { revokedCount },
    meta: { auth: true },
  })
  return { targetUserId: input.targetUserId, revokedCount }
}

export const issueSessionForUser = async (
  payload: Payload,
  user: { id: string; email: string },
  options: { rememberMe?: boolean; source: 'oidc' | 'password' | 'sms'; ssoProvider?: string },
) => {
  const tokenExpiration = options.rememberMe ? 60 * 60 * 24 * 30 : 60 * 60 * 8
  const now = new Date()
  const expiresAt = new Date(now.getTime() + tokenExpiration * 1000)
  const sid = randomUUID()
  const pool = getDbPool()

  // 这一条插入与「最近登录时间」排在同一个账号的登录队里（见 loginTurn.ts）：
  // 不排队的话，同时在进行的密码登录把它读到的旧会话列表整份写回时，会把这里刚插进去的那一行删掉
  await withLoginTurn(user.id, async () => {
    await pool.query(
      `INSERT INTO users_sessions (_order, _parent_id, id, created_at, expires_at)
       VALUES (
         COALESCE((SELECT max(_order) + 1 FROM users_sessions WHERE _parent_id = $1), 1),
         $1, $2, $3, $4
       )`,
      [user.id, sid, now.toISOString(), expiresAt.toISOString()],
    )
    await pool.query('UPDATE users SET last_login_at = $2 WHERE id = $1', [user.id, now.toISOString()])
  })

  const { token } = await jwtSign({
    fieldsToSign: { collection: 'users', email: user.email, id: user.id, sid },
    secret: payload.secret,
    tokenExpiration,
  })

  // 「登录」审计与企业单点登录同一个出口。来源照旧：单点登录记 oidc，其余不另记（recordAudit 补成「接口」）——
  // 短信验证码登录此前是在接口里登记的，换到这里之后审计记录的形状不变。
  // 可配置的那几家提供方在 meta.ssoProvider 里带上 slug（内置的那一家不带，与既有审计形状一致）
  await recordAudit(payload, {
    actor: user.id,
    module: 'security',
    action: options.source === 'oidc' ? 'login_oidc' : 'login',
    targetType: 'users',
    targetId: user.id,
    meta: {
      auth: true,
      ...(options.source === 'oidc' ? { source: 'oidc', ...(options.ssoProvider ? { ssoProvider: options.ssoProvider } : {}) } : {}),
    },
  })

  return { token, sid, expiresAt: expiresAt.toISOString(), maxAge: tokenExpiration }
}

// 企业单点登录的账号关联与建号——内置的那一家（slug oidc）与后台配置的那几家共用这一条路（2026-12-19 泛化）。
// 入参 identity 来自回调路由（验签通过之后）：
//   providerSlug === 'oidc'：subject 是 users.oidc_subject 的存值（${iss}|${sub}），绑定记在用户行上（存量不动）；
//   其余提供方：subject 是用户信息里映射出的唯一标识，绑定记在 sso-identities 表（(providerSlug, subject) 唯一）。
// emailVerified 只有在提供方确认邮箱已验证（或运维以 trustEmail 显式确认）时才为 true。
// 邮箱归属的规矩（2026-12-19 起，两条路同一个口径）：只有确认已验证的邮箱才能用来关联已有账号——
// 有的企业身份提供方允许用户自己填没验证过的邮箱，不看这个标记就能用别人的邮箱登进别人的账号。
// 按邮箱关联还要这家提供方开了 linkByEmail（内置的那一家视为永远开；通用的 OAuth 2 / OAuth 1.0a 默认关）。
// 内置的那一家保留既有的两个开关：autoProvision（OIDC_AUTO_PROVISION）与未验证邮箱建号
// （OIDC_ALLOW_UNVERIFIED_EMAIL_PROVISION）；其余提供方 autoProvision 一个开关就是显式选择，
// 未验证邮箱建出来的账号不标「邮箱已验证」（不能用「找回密码」把口令改到别人手里，这条路只走企业登录）。
// 拒绝时的措辞不透露这个邮箱在系统里有没有账号：相关几句对「有账号但没关联」与「没有账号」一致。
// 审计：登录在 issueSessionForUser 里记 login_oidc；补绑在这里记一条 update；建号由用户集合的
// auditAfterChange 钩子记一条 create（本服务不再重复记）
export interface SsoLoginIdentity {
  providerSlug: string
  subject: string
  email: string | null
  emailVerified: boolean
  name?: string
}

export interface SsoLoginProviderOptions {
  /** 这家提供方允不允许按邮箱关联已有账号（内置 oidc 恒为 true；其余看 linkByEmail 配置） */
  linkByEmail: boolean
  /** 对不上任何账号时自动建号 */
  autoProvision: boolean
  /** 自动建号的默认角色：内置 oidc 按 OIDC_DEFAULT_ROLE 解析出的角色 ID；其余按提供方的 defaultRole 关系，缺省内置 user */
  defaultRoleId?: string
  /** 只有内置的那一家有这个环境变量开关；其余提供方不传（false） */
  allowUnverifiedEmailProvision?: boolean
}

export const completeSsoLogin = async (
  payload: Payload,
  identity: SsoLoginIdentity,
  options: { provider: SsoLoginProviderOptions },
) => {
  const provider = options.provider
  const pool = getDbPool()
  const isBuiltInOidc = identity.providerSlug === 'oidc'
  const subjectKey = identity.subject

  // 1. 优先按外部身份精确命中：内置的按 oidc_subject，其余按 sso-identities 的 (providerSlug, subject) 唯一索引
  let matchedId: string | null = null
  if (isBuiltInOidc) {
    const bySub = await pool.query<{ id: string }>('SELECT id FROM users WHERE oidc_subject = $1 LIMIT 1', [subjectKey])
    if (bySub.rows[0]) matchedId = bySub.rows[0].id
  } else {
    const byIdentity = await pool.query<{ user_id: string }>(
      'SELECT user_id FROM sso_identities WHERE provider_slug = $1 AND subject = $2 LIMIT 1',
      [identity.providerSlug, subjectKey],
    )
    if (byIdentity.rows[0]) matchedId = byIdentity.rows[0].user_id
  }

  // 其次只有「这家提供方允许按邮箱关联」且邮箱确认已验证时，才按邮箱匹配已有账号并补绑
  if (!matchedId && identity.email && identity.emailVerified && provider.linkByEmail) {
    const byEmail = await pool.query<{ id: string }>('SELECT id FROM users WHERE lower(email) = lower($1) LIMIT 1', [
      identity.email,
    ])
    if (byEmail.rows[0]) matchedId = byEmail.rows[0].id
  }

  let userDoc: { id: string; email: string; status: string } | null = null
  if (matchedId) {
    const found = await payload.findByID({ collection: 'users', id: matchedId, depth: 0, overrideAccess: true })
    if (found.status !== 'active') {
      await recordAudit(payload, {
        module: 'security',
        action: 'login_blocked',
        targetType: 'users',
        targetId: String(found.id),
        afterData: { source: 'oidc', status: found.status, provider: identity.providerSlug },
        meta: { auth: true },
      })
      throw new APIError(
        isBuiltInOidc
          ? '账号处于禁用、锁定或未激活状态，无法通过 OIDC 登录。'
          : '账号处于禁用、锁定或未激活状态，无法通过企业登录进入。',
        403,
      )
    }
    if (isBuiltInOidc) {
      // 补绑 oidc_subject（直接更新指定列，不冲掉会话）
      await pool.query('UPDATE users SET oidc_subject = COALESCE(oidc_subject, $2) WHERE id = $1', [
        String(found.id),
        subjectKey,
      ])
      // 关联记一条审计（动作沿用「更新」：词典里已有叫法；来源与含义写在 afterData / meta 里）
      await recordAudit(payload, {
        module: 'security',
        action: 'update',
        targetType: 'users',
        targetId: String(found.id),
        afterData: { source: 'oidc', oidcLinked: true },
        meta: { auth: true, source: 'oidc' },
      })
    } else {
      // 补绑 sso-identities：唯一索引兜底，并发登录补绑同一对时后到的那条不动
      const linked = await pool.query<{ id: string }>(
        `INSERT INTO sso_identities (id, user_id, provider_slug, subject, linked_at, linked_by)
         VALUES (gen_random_uuid(), $1, $2, $3, now(), 'self_login')
         ON CONFLICT DO NOTHING
         RETURNING id`,
        [String(found.id), identity.providerSlug, subjectKey],
      )
      if (linked.rows[0]) {
        await recordAudit(payload, {
          module: 'security',
          action: 'update',
          targetType: 'users',
          targetId: String(found.id),
          afterData: { source: 'oidc', ssoIdentityLinked: true, provider: identity.providerSlug },
          meta: { auth: true, source: 'oidc' },
        })
      }
      // 最近一次经这个外部身份登录的时间；顺带把提供方行的 lastLoginAt 也刷新（后台列表里看得到）
      await pool.query('UPDATE sso_identities SET last_login_at = now() WHERE provider_slug = $1 AND subject = $2', [
        identity.providerSlug,
        subjectKey,
      ])
      await pool.query('UPDATE sso_providers SET last_login_at = now() WHERE slug = $1', [identity.providerSlug])
    }
    userDoc = { id: String(found.id), email: found.email, status: found.status }
  } else if (identity.email && provider.autoProvision && (identity.emailVerified || provider.allowUnverifiedEmailProvision === true)) {
    // 建号：内置的那一家默认只允许用已验证的邮箱（未验证的要显式打开环境变量开关）；
    // 其余提供方的 autoProvision 本身就是显式选择，未验证的邮箱也可以建——建出来的账号不标「邮箱已验证」。
    // 建号前先按邮箱预查一遍：同邮箱已有账号的不建、不绑（直接建会撞 users.email 的唯一约束，
    // 调用方拿到的是 Payload 的 400 校验文案，读不出原因）。两类提供方都查：
    //   内置那一家未验证的邮箱回「邮箱没有通过验证」——不把没验证的邮箱绑到别人的账号上，也不透露有没有账号；
    //   其余（未验证的邮箱，或 linkByEmail 关着的通用提供方）一律回「尚未注册」那句——linkByEmail 关着时
    //   能不能按邮箱关联是配置决定的，不是这个人该看出来的。
    //   linkByEmail 开着且邮箱已验证的用不着查：上面第二步已经按邮箱关联过，走到这里说明没有同邮箱的账号
    if (!identity.emailVerified && isBuiltInOidc) {
      const existing = await pool.query<{ id: string }>('SELECT id FROM users WHERE lower(email) = lower($1) LIMIT 1', [identity.email])
      if (existing.rows[0]) throw new APIError('企业账号的邮箱没有通过验证，暂时不能登录，请联系管理员。', 403)
    }
    if (!isBuiltInOidc && (!identity.emailVerified || !provider.linkByEmail)) {
      const existing = await pool.query<{ id: string }>('SELECT id FROM users WHERE lower(email) = lower($1) LIMIT 1', [identity.email])
      if (existing.rows[0]) throw new APIError('该企业单点登录账号尚未在 AutoBOM 注册，请联系管理员开通。', 403)
    }
    const defaultRoleId = provider.defaultRoleId ?? (await roleIdByCode(payload, 'user'))
    if (!defaultRoleId) throw new APIError(`企业登录的默认角色不存在。`, 500)
    const created = await payload.create({
      collection: 'users',
      data: {
        email: identity.email,
        username: `${identity.email.split('@')[0] || 'sso'}_${randomBytes(3).toString('hex')}`,
        password: randomBytes(24).toString('hex'),
        role: defaultRoleId,
        status: 'active',
        // 邮箱只有提供方确认过才算已验证：没验证的账号不能用「找回密码」把口令改到别人手里（这条路只走企业登录）
        _verified: identity.emailVerified,
        authMethods: ['oidc'],
        ...(isBuiltInOidc ? { oidcSubject: subjectKey } : {}),
      },
      overrideAccess: true,
    })
    if (!isBuiltInOidc) {
      // 新账号的第一条外部身份关联
      await pool.query(
        `INSERT INTO sso_identities (id, user_id, provider_slug, subject, linked_at, linked_by)
         VALUES (gen_random_uuid(), $1, $2, $3, now(), 'self_login')
         ON CONFLICT DO NOTHING`,
        [String(created.id), identity.providerSlug, subjectKey],
      )
      await pool.query('UPDATE sso_providers SET last_login_at = now() WHERE slug = $1', [identity.providerSlug])
    }
    userDoc = { id: String(created.id), email: created.email, status: created.status }
  } else if (identity.email && !identity.emailVerified) {
    // 邮箱没验证又关联不上、也不许建号：对「有账号但没关联」与「没有账号」回同一句，不透露邮箱有没有注册过
    throw new APIError('企业账号的邮箱没有通过验证，暂时不能登录，请联系管理员。', 403)
  } else if (!identity.email) {
    // 提供方没给邮箱：既关联不了也建不了号
    throw new APIError('企业登录没有返回可用的邮箱地址，暂时不能登录，请联系管理员。', 403)
  } else {
    throw new APIError('该企业单点登录账号尚未在 AutoBOM 注册，请联系管理员开通。', 403)
  }

  const session = await issueSessionForUser(payload, { id: userDoc.id, email: userDoc.email }, {
    source: 'oidc',
    ssoProvider: isBuiltInOidc ? undefined : identity.providerSlug,
  })
  return { user: userDoc, ...session }
}

// 内置的那一家（环境变量配置）：把既有入参整理成泛化形状，行为与 2026-12-19 之前一致。
// 默认角色在包装层解析（OIDC_DEFAULT_ROLE，缺了回那句带角色编码的错），泛化函数不再回退查 user 角色
export const completeOidcLogin = async (payload: Payload, identity: OidcLoginIdentity) => {
  const config = getOidcConfig()
  const defaultRoleId = await roleIdByCode(payload, config.defaultRoleCode)
  if (!defaultRoleId) throw new APIError(`OIDC 默认角色「${config.defaultRoleCode}」不存在。`, 500)
  return completeSsoLogin(
    payload,
    { providerSlug: 'oidc', subject: identity.subject, email: identity.email, emailVerified: identity.emailVerified, name: identity.name },
    {
      provider: {
        linkByEmail: true,
        autoProvision: config.autoProvision,
        allowUnverifiedEmailProvision: config.allowUnverifiedEmailProvision,
        defaultRoleId,
      },
    },
  )
}
