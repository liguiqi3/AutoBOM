import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { APIError, type Payload } from 'payload'

import type { Permission } from '@/lib/access/permissions'
import { can, deniedMessage, seesEverything, type Actor } from '@/lib/access/policy'
import { getDbPool } from '@/lib/db/pool'
import { checkRateLimit, extractClientIp, type RateLimitResult } from '@/lib/security/rateLimit'

import type { ApiKeyScope } from '../collections/ApiKeys'
import {
  ApiRateLimitedError,
  DAILY_QUOTA_MAX,
  normalizeDailyQuota,
  recordApiRequest,
  recordApiRejection,
  type ApiUsageRejection,
  v1EndpointName,
} from './apiUsage'
import { recordAudit } from './audit/record'

// API Key 签发、吊销与公共 API v1 统一鉴权服务（平台蓝图 3.7 / N8-01）

export const SCOPE_TO_PERMISSION: Record<ApiKeyScope, Permission> = {
  'boms:read': 'bom.read',
  'boms:write': 'bom.import',
  // 换版对比的取舍、沿用结论与对比记录（清单第 192 节）：结论只经复核模块现有的入口写
  'reviews:write': 'bom.review',
  'materials:read': 'materials.read',
  'materials:write': 'materials.write',
  'deliveries:read': 'bom.read',
  'deliveries:write': 'bom.export',
  'reports:read': 'bom.read',
  'webhooks:manage': 'roles.manage',
  // 文件管理（清单第 194 节）：删除文件库里的记录，与应用里删除文件库的「数据：维护」权限点一致
  'files:write': 'data.maintain',
  // BOM焊接经开放接口开放（清单第 194 节）：读对应「BOM焊接：查看」（板子、视图数据、进度、嵌入令牌），
  // 写对应「BOM焊接：上传与删除」（建板、删板）
  'solder:read': 'solder.read',
  'solder:write': 'solder.upload',
  // 物料库与客户列表（清单第 206 节）：读物料库对应「物料：查看」，维护自己的物料库对应「物料库：自建维护」，
  // 看客户列表对应「客户：查看」
  'libraries:read': 'materials.read',
  'libraries:write': 'libraries.own',
  'customers:read': 'customers.read',
  'customers:write': 'customers.write',
  'projects:read': 'customers.read',
  'projects:write': 'customers.write',
}

export const hashApiKey = (rawKey: string): string => createHash('sha256').update(rawKey, 'utf8').digest('hex')

export const generateApiKeyToken = (): { token: string; keyPrefix: string; keyHash: string } => {
  const token = `abk_live_${randomBytes(24).toString('hex')}`
  return {
    token,
    keyPrefix: token.slice(0, 16),
    keyHash: hashApiKey(token),
  }
}

const safeHashEqual = (a: string, b: string): boolean => {
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) return false
  return timingSafeEqual(bufA, bufB)
}

const relationId = (val: unknown): string => {
  if (!val) return ''
  if (typeof val === 'string') return val
  if (typeof val === 'object' && 'id' in (val as object)) return String((val as { id: unknown }).id)
  return ''
}

export const extractApiKeyHeader = (request: Request): string | null => {
  const xKey = request.headers.get('x-api-key')?.trim()
  if (xKey) return xKey
  const auth = request.headers.get('authorization')?.trim()
  if (auth && /^Bearer\s+/i.test(auth)) {
    const token = auth.replace(/^Bearer\s+/i, '').trim()
    if (token.startsWith('abk_')) return token
  }
  return null
}

export const createApiKey = async (
  payload: Payload,
  input: {
    name: string
    scopes: ApiKeyScope[]
    ownerId?: string
    allowedCustomers?: string[]
    rateLimitPerMinute?: number
    dailyConversionQuota?: number | null
    expiresAt?: string | null
    actor: Actor | null
  },
) => {
  if (!input.actor) throw new APIError('请先登录后再创建 API 密钥。', 401)
  if (!can(input.actor, 'roles.manage')) throw new APIError(deniedMessage('roles.manage'), 403)

  const name = String(input.name || '').trim()
  if (!name) throw new APIError('API 密钥名称不能为空。', 400)
  const scopes = Array.isArray(input.scopes) ? [...new Set(input.scopes)] : []
  if (scopes.length === 0) throw new APIError('请至少选择一个 API 密钥作用域。', 400)

  const ownerId = String(input.ownerId || input.actor.id || '').trim()
  const owner = await payload
    .findByID({ collection: 'users', id: ownerId, depth: 0, overrideAccess: true })
    .catch(() => null)
  if (!owner) throw new APIError('指定的绑定账号不存在。', 404)

  const { token, keyPrefix, keyHash } = generateApiKeyToken()
  const rateLimitPerMinute = Math.max(10, Math.min(10000, Number(input.rateLimitPerMinute || 120)))
  // 每日转化额度：留空表示不限
  const dailyConversionQuota = normalizeDailyQuota(input.dailyConversionQuota)

  const doc = await payload.create({
    collection: 'api-keys',
    data: {
      name,
      keyPrefix,
      keyHash,
      scopes,
      owner: ownerId,
      ...(Array.isArray(input.allowedCustomers) && input.allowedCustomers.length > 0
        ? { allowedCustomers: input.allowedCustomers }
        : {}),
      rateLimitPerMinute,
      ...(dailyConversionQuota !== null ? { dailyConversionQuota } : {}),
      isActive: true,
      ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
    },
    overrideAccess: true,
    context: { skipAudit: true },
  })

  await recordAudit(payload, {
    actor: String(input.actor.id),
    module: 'system',
    action: 'create_api_key',
    targetType: 'api-keys',
    targetId: String(doc.id),
    afterData: { name, keyPrefix, scopes, ownerId, rateLimitPerMinute, dailyConversionQuota, expiresAt: input.expiresAt || null },
  })

  return {
    id: String(doc.id),
    name: doc.name,
    keyPrefix,
    scopes,
    ownerId,
    rateLimitPerMinute,
    dailyConversionQuota,
    expiresAt: doc.expiresAt || null,
    plainTextKey: token,
  }
}

export const revokeApiKey = async (
  payload: Payload,
  input: { id: string; actor: Actor | null },
) => {
  if (!input.actor) throw new APIError('请先登录后再吊销 API 密钥。', 401)
  if (!can(input.actor, 'roles.manage')) throw new APIError(deniedMessage('roles.manage'), 403)

  const existing = await payload
    .findByID({ collection: 'api-keys', id: input.id, depth: 0, overrideAccess: true })
    .catch(() => null)
  if (!existing) throw new APIError('API 密钥不存在。', 404)

  const updated = await payload.update({
    collection: 'api-keys',
    id: existing.id,
    data: { isActive: false },
    overrideAccess: true,
    context: { skipAudit: true },
  })

  await recordAudit(payload, {
    actor: String(input.actor.id),
    module: 'system',
    action: 'revoke_api_key',
    targetType: 'api-keys',
    targetId: String(existing.id),
    afterData: { name: existing.name, keyPrefix: existing.keyPrefix, isActive: false },
  })

  return updated
}

// 调整一把密钥的每日转化额度（空表示不限）：签发之后要放宽或收紧额度走这里，谁改的、从多少改到多少留审计
export const setApiKeyDailyQuota = async (
  payload: Payload,
  input: { id: string; dailyConversionQuota: number | null; actor: Actor | null },
) => {
  if (!input.actor) throw new APIError('请先登录后再调整 API 密钥额度。', 401)
  if (!can(input.actor, 'roles.manage')) throw new APIError(deniedMessage('roles.manage'), 403)

  const existing = await payload
    .findByID({ collection: 'api-keys', id: input.id, depth: 0, overrideAccess: true })
    .catch(() => null)
  if (!existing) throw new APIError('API 密钥不存在。', 404)

  const quota = input.dailyConversionQuota
  if (quota !== null && (!Number.isInteger(quota) || quota < 1 || quota > DAILY_QUOTA_MAX)) {
    throw new APIError(`每日转化额度必须是 1 到 ${DAILY_QUOTA_MAX} 之间的整数，留空表示不限制。`, 400)
  }
  const previousDailyConversionQuota = normalizeDailyQuota(existing.dailyConversionQuota)

  const updated = await payload.update({
    collection: 'api-keys',
    id: existing.id,
    data: { dailyConversionQuota: quota },
    overrideAccess: true,
    context: { skipAudit: true },
  })

  await recordAudit(payload, {
    actor: String(input.actor.id),
    module: 'system',
    action: 'update_api_key_quota',
    targetType: 'api-keys',
    targetId: String(existing.id),
    afterData: { name: existing.name, keyPrefix: existing.keyPrefix, dailyConversionQuota: quota, previousDailyConversionQuota },
  })

  return updated
}

export interface V1AuthContext {
  authType: 'api_key' | 'session'
  actor: NonNullable<Actor>
  apiKeyId?: string
  keyPrefix?: string
  rateLimit: RateLimitResult
  // 每日转化额度，空表示不限（只有密钥鉴权才有；转化接口经 withConversionQuota 用它）
  dailyConversionQuota: number | null
}

// requiredScope 传数组表示每个作用域都要具备（例如回写 Odoo 的转化既要落库又要出站）
export const authenticateV1Request = async (
  payload: Payload,
  request: Request,
  requiredScope: ApiKeyScope | ApiKeyScope[],
): Promise<V1AuthContext> => {
  const requiredScopes: ApiKeyScope[] = Array.isArray(requiredScope) ? requiredScope : [requiredScope]
  const clientIp = extractClientIp(request)
  const rawKey = extractApiKeyHeader(request)

  if (rawKey) {
    const keyPrefix = rawKey.slice(0, 16)
    const computedHash = hashApiKey(rawKey)
    const pool = getDbPool()
    const keyRowRes = await pool.query<{
      id: string
      key_hash: string
      owner_id: string
      is_active: boolean
      expires_at: Date | null
      rate_limit_per_minute: number
      daily_conversion_quota: number | string | null
    }>(
      `SELECT id, key_hash, owner_id, is_active, expires_at, rate_limit_per_minute, daily_conversion_quota
         FROM api_keys
        WHERE key_prefix = $1
        LIMIT 10`,
      [keyPrefix],
    )

    const matched = keyRowRes.rows.find((row) => safeHashEqual(row.key_hash, computedHash))
    if (!matched) throw new APIError('API 密钥无效。', 401)
    // 用量按密钥记（modules/platform/services/apiUsage.ts）：认出是哪把密钥之后，每个出口各记各的——
    // 被吊销 / 过期、缺作用域、权限不够记「被拒绝」，限流记「被限流」，通过记一次请求。记不上不影响请求本身
    const usage = { apiKeyId: String(matched.id), keyPrefix }
    // 记不上不影响请求本身，但要留一行日志：计数对不上时才查得到原因
    const warnUsageWrite = (what: string) => (error: unknown) => {
      payload.logger.warn({ err: error }, `[api-usage] ${what}失败（不影响请求本身）`)
    }
    const countRejection = (kind: ApiUsageRejection): Promise<void> =>
      recordApiRejection(usage, kind).then(
        () => undefined,
        warnUsageWrite(kind === 'rateLimited' ? '记一次被限流' : '记一次被拒绝'),
      )
    if (!matched.is_active) {
      await countRejection('denied')
      throw new APIError('API 密钥已吊销。', 401)
    }
    if (matched.expires_at && matched.expires_at.getTime() <= Date.now()) {
      await countRejection('denied')
      throw new APIError('API 密钥已过期。', 401)
    }

    const rateLimit = await checkRateLimit({
      key: `apikey:${matched.id}`,
      limit: Number(matched.rate_limit_per_minute || 120),
      windowSec: 60,
    })
    if (!rateLimit.allowed) {
      await countRejection('rateLimited')
      throw new ApiRateLimitedError(`请求过于频繁，请在 ${rateLimit.retryAfterSec} 秒后重试。`, rateLimit.limit, rateLimit.retryAfterSec)
    }

    const keyDoc = await payload.findByID({
      collection: 'api-keys',
      id: matched.id,
      depth: 0,
      overrideAccess: true,
    })
    const scopes = Array.isArray(keyDoc.scopes) ? (keyDoc.scopes as string[]) : []
    const missingScope = requiredScopes.find((scope) => !scopes.includes(scope))
    if (missingScope) {
      await countRejection('denied')
      throw new APIError(`该 API 密钥缺少「${missingScope}」作用域。`, 403)
    }

    const owner = (await payload
      .findByID({ collection: 'users', id: matched.owner_id, depth: 1, overrideAccess: true })
      .catch(() => null)) as (Record<string, unknown> & NonNullable<Actor>) | null
    if (!owner || owner.status !== 'active') {
      await countRejection('denied')
      throw new APIError('API 密钥绑定的账号不可用或已停用。', 401)
    }

    const missingPerm = [...new Set(requiredScopes.map((scope) => SCOPE_TO_PERMISSION[scope]))].find(
      (perm) => !can(owner, perm),
    )
    if (missingPerm) {
      await countRejection('denied')
      throw new APIError(deniedMessage(missingPerm), 403)
    }

    // 若 API Key 指定了额外客户范围，与绑定账号范围取交集（严格收窄，绝不放大）
    const keyCustomers = Array.isArray(keyDoc.allowedCustomers)
      ? keyDoc.allowedCustomers.map((c) => relationId(c)).filter(Boolean)
      : []

    let effectiveActor: NonNullable<Actor> = owner
    if (keyCustomers.length > 0) {
      if (seesEverything(owner)) {
        effectiveActor = { ...owner, dataScope: 'customers', accessibleCustomers: keyCustomers }
      } else if (owner.dataScope === 'customers') {
        const ownerCustomers = Array.isArray(owner.accessibleCustomers)
          ? owner.accessibleCustomers.map((c) => relationId(c)).filter(Boolean)
          : []
        const intersected = ownerCustomers.filter((id) => keyCustomers.includes(id))
        effectiveActor = { ...owner, dataScope: 'customers', accessibleCustomers: intersected }
      }
    }

    // 异步补记最近使用时间与来源 IP（单列 SQL，不触发完整文档覆盖）
    void pool
      .query('UPDATE api_keys SET last_used_at = now(), last_used_ip = $2 WHERE id = $1', [matched.id, clientIp])
      .catch(() => undefined)
    // 记一次请求与它的接口名；先记完再放行，调用方紧接着查用量时这次请求已经在里面
    await recordApiRequest(usage, v1EndpointName(request.method, request.url)).then(
      () => undefined,
      warnUsageWrite('记一次请求'),
    )

    return {
      authType: 'api_key',
      actor: effectiveActor,
      apiKeyId: String(matched.id),
      keyPrefix,
      rateLimit,
      dailyConversionQuota: normalizeDailyQuota(matched.daily_conversion_quota),
    }
  }

  // 回退至会话鉴权（与工作台共享同一套认证态与权限点）
  const authResult = await payload.auth({ headers: request.headers })
  const user = (authResult.user as unknown as Actor) || null
  if (!user) throw new APIError('请提供有效的 API 密钥或先登录。', 401)

  const rateLimit = await checkRateLimit({
    key: `v1user:${String(user.id || clientIp)}`,
    limit: 240,
    windowSec: 60,
  })
  if (!rateLimit.allowed) {
    throw new ApiRateLimitedError(`请求过于频繁，请在 ${rateLimit.retryAfterSec} 秒后重试。`, rateLimit.limit, rateLimit.retryAfterSec)
  }

  const missingPerm = [...new Set(requiredScopes.map((scope) => SCOPE_TO_PERMISSION[scope]))].find(
    (perm) => !can(user, perm),
  )
  if (missingPerm) {
    throw new APIError(deniedMessage(missingPerm), 403)
  }

  return {
    authType: 'session',
    actor: user,
    rateLimit,
    dailyConversionQuota: null,
  }
}
