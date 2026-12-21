import { APIError, type Payload } from 'payload'

import { deniedMessage, type Actor } from '@/lib/access/policy'
import { getDbPool } from '@/lib/db/pool'
import { decryptSecret } from '@/lib/security/secretBox'
import { recordAudit } from '@/modules/platform'

import { normalizeSsoProvider, type NormalizedSsoProvider } from './ssoProviderConfig'

// 可配置的企业登录提供方：后台清单、运行时解析（解密密钥）与账号关联页用的服务。
// 集合文档不直接出域：外面拿到的只有归一化后的配置（NormalizedSsoProvider）与公开的展示字段；
// 密文（clientSecretEncrypted / rsaPrivateKeyEncrypted）只在解密给协议层的这一刻离开库里。

const appEncryptionKey = (payload: Payload): string => payload.secret || process.env.PAYLOAD_SECRET || ''

// 给登录页的公开形状：只有 slug、两种语言的名称与类型——不给端点、密钥或任何配置
export interface PublicSsoProvider {
  slug: string
  name: string
  nameEn: string
  kind: 'oidc' | 'oauth2' | 'oauth1'
}

export interface SsoProviderRecord extends NormalizedSsoProvider {
  /** 后台展示的中英文名称（登录页与账号安全页用） */
  name: string
  nameEn: string
  enabled: boolean
  /** 自动建号赋予的角色 ID（关系字段的存值；留空回内置 user） */
  defaultRoleId?: string
  /** 解密后的客户端秘密（OAuth 1.0a 里是 Consumer Secret） */
  clientSecret?: string
  /** 解密后的 RSA 私钥（仅 RSA-SHA1 的 OAuth 1.0a） */
  rsaPrivateKeyPem?: string
}

const publicFieldsOf = (doc: Record<string, unknown>): PublicSsoProvider => ({
  slug: String(doc.slug ?? ''),
  name: String(doc.name ?? ''),
  nameEn: String(doc.nameEn ?? ''),
  kind: (doc.kind === 'oauth2' || doc.kind === 'oauth1' ? doc.kind : 'oidc') as PublicSsoProvider['kind'],
})

// 登录页与账号安全页的清单：启用的提供方按 loginOrder 排，只回公开字段。
// 内置的那一家（oidc）不在这张表里，由调用方按环境变量配置补进去
export const listPublicSsoProviders = async (payload: Payload): Promise<PublicSsoProvider[]> => {
  const found = await payload.find({
    collection: 'sso-providers',
    where: { enabled: { equals: true } },
    sort: 'loginOrder',
    limit: 100,
    depth: 0,
    overrideAccess: true,
  })
  return found.docs.map((doc) => publicFieldsOf(doc as unknown as Record<string, unknown>))
}

// 运行时解析：按 slug 取启用中的提供方，归一化并解密密钥。
// 三种「不可用」（没有这一行、没启用、密文解不开）都回 null——调用方按「未启用这家提供方」回 404，
// 不区分「不存在」与「被停用」，免得后台外的调用方探测出配置了哪些提供方
export const resolveEnabledSsoProvider = async (payload: Payload, slug: string): Promise<SsoProviderRecord | null> => {
  if (slug === '' || /[^a-z0-9-]/.test(slug)) return null
  const found = await payload.find({
    collection: 'sso-providers',
    where: { and: [{ slug: { equals: slug } }, { enabled: { equals: true } }] },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  const doc = found.docs[0] as unknown as Record<string, unknown> | undefined
  if (!doc) return null
  const normalized = normalizeSsoProvider(doc)
  const record: SsoProviderRecord = {
    ...normalized,
    name: String(doc.name ?? ''),
    nameEn: String(doc.nameEn ?? ''),
    enabled: true,
    // 关系字段 depth 0 时是 ID（展开的对象不认，只收字符串形状的 ID）
    ...(typeof doc.defaultRole === 'string' && doc.defaultRole !== '' ? { defaultRoleId: doc.defaultRole } : {}),
  }
  const encryptedSecret = typeof doc.clientSecretEncrypted === 'string' ? doc.clientSecretEncrypted : ''
  if (encryptedSecret !== '') {
    try {
      record.clientSecret = decryptSecret(encryptedSecret, appEncryptionKey(payload), 'sso-client-v1')
    } catch {
      // 密文解不开（换过 PAYLOAD_SECRET 之类）：按不可用处理，不让半可用的配置放行登录
      return null
    }
  }
  const encryptedRsaKey = typeof doc.rsaPrivateKeyEncrypted === 'string' ? doc.rsaPrivateKeyEncrypted : ''
  if (encryptedRsaKey !== '') {
    try {
      record.rsaPrivateKeyPem = decryptSecret(encryptedRsaKey, appEncryptionKey(payload), 'sso-rsa-v1')
    } catch {
      return null
    }
  }
  return record
}

// 账号安全页：本人的外部身份关联清单（提供方名按记录存的 slug 查现配置，查不到就用 slug 本身——
// 提供方可能已被停用或删除，这一条关联还在）
export interface SsoIdentityInfo {
  id: string
  providerSlug: string
  providerName: string
  subject: string
  linkedAt: string | null
  lastLoginAt: string | null
}

const isoOrNull = (value: unknown): string | null => (value instanceof Date ? value.toISOString() : typeof value === 'string' && value !== '' ? value : null)

export const listSsoIdentitiesForUser = async (payload: Payload, userId: string): Promise<SsoIdentityInfo[]> => {
  const pool = getDbPool()
  const rows = await pool.query<{ id: string; provider_slug: string; subject: string; linked_at: Date | null; last_login_at: Date | null }>(
    'SELECT id, provider_slug, subject, linked_at, last_login_at FROM sso_identities WHERE user_id = $1 ORDER BY linked_at DESC',
    [userId],
  )
  if (rows.rows.length === 0) return []
  const providers = await payload.find({ collection: 'sso-providers', limit: 200, depth: 0, overrideAccess: true })
  const nameBySlug = new Map<string, { name: string; nameEn: string }>()
  for (const doc of providers.docs) {
    const record = doc as unknown as Record<string, unknown>
    nameBySlug.set(String(record.slug ?? ''), { name: String(record.name ?? ''), nameEn: String(record.nameEn ?? '') })
  }
  return rows.rows.map((row) => ({
    id: row.id,
    providerSlug: row.provider_slug,
    providerName: nameBySlug.get(row.provider_slug)?.name || row.provider_slug,
    subject: row.subject,
    linkedAt: isoOrNull(row.linked_at),
    lastLoginAt: isoOrNull(row.last_login_at),
  }))
}

// 解除关联前数一数：这个账号还剩几种登录办法。
// 只认账号上「使用者显式登记过」的方式（authMethods 的取值）：邮箱/手机密码、验证码登录，
// 加上内置的企业登录（oidcSubject）与其余的外部身份关联；只剩要解绑的这一个外部身份时拒。
// 口令的 hash 列不算数：企业登录自动建号时给的是随机口令（hash 非空，但使用者并不知道它）——
// 尤其未验证邮箱的账号走不了「找回密码」，把它算成「另一种登录办法」会在解除关联后把人锁在门外；
// 自己设过口令的账号 authMethods 里带 email_password / phone_password（自助注册与后台建号的默认值就是它）
export const hasOtherSignInMethods = async (payload: Payload, userId: string, exceptIdentityId?: string): Promise<boolean> => {
  const pool = getDbPool()
  const user = await pool.query<{ oidc_subject: string | null }>('SELECT oidc_subject FROM users WHERE id = $1', [userId])
  const row = user.rows[0]
  if (!row) return false
  if (row.oidc_subject !== null && row.oidc_subject !== '') return true
  // authMethods 是关系表 users_auth_methods（每行一个取值）；密码类与验证码类的取值都算「别的登录办法」
  const methods = await pool.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM users_auth_methods m
      WHERE m.parent_id = $1
        AND m.value IN ('email_password', 'phone_password', 'sms_code', 'email_code')`,
    [userId],
  )
  if (Number(methods.rows[0]?.count ?? '0') > 0) return true
  const remaining = await pool.query<{ count: string }>(
    'SELECT count(*)::text AS count FROM sso_identities WHERE user_id = $1 AND id <> $2',
    [userId, exceptIdentityId ?? '00000000-0000-4000-8000-000000000000'],
  )
  return Number(remaining.rows[0]?.count ?? '0') > 0
}

// 解除关联：本人解自己的（账号安全页）。别人的关联只能由有「查看用户」的人经后台看、不能在这里解——
// 管理员要断开某个账号的企业登录时，先停用提供方或走账号管理（宁可少做，不在这条路上开管理口子）
export const unlinkSsoIdentity = async (
  payload: Payload,
  input: { actor: Actor; identityId: string },
): Promise<{ unlinkedId: string }> => {
  if (!input.actor?.id) throw new APIError('请先登录。', 401)
  const pool = getDbPool()
  // id 形状先过一遍：不是 UUID 的值直接按「不存在」回 404，不让它进 SQL（uuid 列吃到别的东西会报 500）
  const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  const found = UUID_PATTERN.test(input.identityId)
    ? await pool.query<{ id: string; user_id: string; provider_slug: string; subject: string }>(
        'SELECT id, user_id, provider_slug, subject FROM sso_identities WHERE id = $1',
        [input.identityId],
      )
    : { rows: [] as Array<{ id: string; user_id: string; provider_slug: string; subject: string }> }
  const row = found.rows[0]
  // 别人的关联、不存在的关联与形状不对的 ID 回同一句：不给探测「某个 ID 存不存在」的机会
  if (!row || String(row.user_id) !== String(input.actor.id)) throw new APIError('外部身份关联不存在。', 404)

  const others = await hasOtherSignInMethods(payload, String(row.user_id), row.id)
  if (!others) {
    throw new APIError('这个账号只剩这一种登录方式，解除关联前请先设置密码或其他登录方式。', 400)
  }
  await pool.query('DELETE FROM sso_identities WHERE id = $1', [row.id])
  await recordAudit(payload, {
    actor: String(input.actor.id),
    module: 'security',
    action: 'delete',
    targetType: 'sso-identities',
    targetId: row.id,
    beforeData: { provider: row.provider_slug, subject: row.subject, source: 'sso-unlink' },
    meta: { auth: true, source: 'sso' },
  })
  return { unlinkedId: row.id }
}

// 回调里的「关联到当前账号」：把外部身份绑到发起关联的那个账号上。
// 规矩与登录的补绑一致：这对 (providerSlug, subject) 已经绑在别人账号上 → 拒（不透露绑在谁的名下）；
// 绑定成功记一条 create 审计（targetType sso-identities）
export const linkSsoIdentityToUser = async (
  payload: Payload,
  input: { userId: string; actorId: string; providerSlug: string; subject: string },
): Promise<{ linked: boolean }> => {
  const pool = getDbPool()
  // 发起关联的人必须还是当前登录的这个人（回调时核对；会话过期或不一致一律拒，不往下走）
  if (input.userId !== input.actorId) throw new APIError('企业登录回调与发起时的会话对不上，请重新发起关联。', 401)
  const user = await payload.findByID({ collection: 'users', id: input.userId, depth: 0, overrideAccess: true })
  if (user.status !== 'active') throw new APIError('账号处于禁用、锁定或未激活状态，无法通过企业登录进入。', 403)
  const taken = await pool.query<{ user_id: string }>(
    'SELECT user_id FROM sso_identities WHERE provider_slug = $1 AND subject = $2 LIMIT 1',
    [input.providerSlug, input.subject],
  )
  if (taken.rows[0]) {
    if (String(taken.rows[0].user_id) === input.userId) return { linked: true }
    // 这对身份绑在别的账号上：回同一句「已被关联」，不说绑给谁
    throw new APIError('这个企业账号已经关联到别的账号，不能重复关联。', 409)
  }
  const inserted = await pool.query<{ id: string }>(
    `INSERT INTO sso_identities (id, user_id, provider_slug, subject, linked_at, linked_by)
     VALUES (gen_random_uuid(), $1, $2, $3, now(), 'self_link')
     ON CONFLICT DO NOTHING
     RETURNING id`,
    [input.userId, input.providerSlug, input.subject],
  )
  if (!inserted.rows[0]) {
    // 先查后插的窗口里被并发的那一次抢先把这对绑走了（唯一索引兜底）：没绑上的不能报「关联成功」。
    // 赢家是本人（并发的重复关联）按幂等回成功；绑在别人名下的回「已被关联」——与上面查到时的同一句
    const winner = await pool.query<{ user_id: string }>(
      'SELECT user_id FROM sso_identities WHERE provider_slug = $1 AND subject = $2 LIMIT 1',
      [input.providerSlug, input.subject],
    )
    if (!winner.rows[0] || String(winner.rows[0].user_id) !== input.userId) {
      throw new APIError('这个企业账号已经关联到别的账号，不能重复关联。', 409)
    }
    return { linked: true }
  }
  await pool.query('UPDATE sso_providers SET last_login_at = now() WHERE slug = $1', [input.providerSlug])
  await recordAudit(payload, {
    actor: input.actorId,
    module: 'security',
    action: 'create',
    targetType: 'sso-identities',
    targetId: inserted.rows[0].id,
    afterData: { provider: input.providerSlug, subject: input.subject, source: 'sso-link' },
    meta: { auth: true, source: 'sso' },
  })
  return { linked: true }
}

// 审计里写「没有 sso.manage 权限」这类拒绝时用的说明（路由层直接 jsonError(deniedMessage(...))）
export const ssoManageDeniedMessage = () => deniedMessage('sso.manage')

// 服务层的本地写入要在 req.context 里带的标记（密文已经在数据里，集合钩子见到它才放行密文字段）。
// 从集合配置导出的常量原样再导出，路由与服务用同一个名字
export { SSO_INTERNAL_SECRET_WRITE as SSO_INTERNAL_WRITE_FLAG } from '../collections/SsoProviders'
