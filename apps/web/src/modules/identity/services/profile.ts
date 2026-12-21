import type { Payload } from 'payload'

import { getDbPool } from '@/lib/db/pool'
import { recordAudit } from '@/modules/platform'
import type { User } from '@/payload-types'

// 个人资料（资料这一轮）：本人改自己的显示名、职位与单位。
// 白名单在这里收口：角色、状态、客户范围、邮箱、手机号都不在这个接口上改，账号安全页管的另有接口。
// 写库只改这三列、不走 payload.update：users 是 auth 集合，payload.update 会把操作开始读到的整行（含会话列表）写回，
// 另一台设备在这段窗口里登录，刚写进去的会话就被旧快照冲掉（见 notificationLocale.ts 与 services/security.ts 的同款写法）；
// 审计由这里补一条（集合钩子的审计是挂在 payload.update 上的，直写 SQL 后要自己记）
export const PROFILE_FIELDS = ['displayName', 'jobTitle', 'organization'] as const
export type ProfileField = (typeof PROFILE_FIELDS)[number]
export type ProfileInput = Partial<Record<ProfileField, string>>

// 上限与集合配置里的 maxLength 一致（显示名 40、职位 80、单位 120）
export const PROFILE_LIMITS: Record<ProfileField, number> = { displayName: 40, jobTitle: 80, organization: 120 }

// 整理入参：字符串裁掉首尾空白；空串表示清掉该项；超长的直接拒（路由层把原因回给调用方）
export const normalizeProfileInput = (input: Record<string, unknown>): { values: ProfileInput; errors: Array<{ field: ProfileField; reason: 'tooLong' }> } => {
  const values: ProfileInput = {}
  const errors: Array<{ field: ProfileField; reason: 'tooLong' }> = []
  for (const field of PROFILE_FIELDS) {
    const raw = input[field]
    if (raw === undefined) continue
    const text = String(raw ?? '').trim().slice(0, PROFILE_LIMITS[field] * 4)
    if ([...text].length > PROFILE_LIMITS[field]) {
      errors.push({ field, reason: 'tooLong' })
      continue
    }
    values[field] = text
  }
  return { values, errors }
}

// 保存：只写白名单里的三列。改了什么返回什么（返回值是读到的行并上这次写进去的值，路由回给调用方）
export const updateOwnProfile = async (payload: Payload, input: { userId: string; values: ProfileInput }): Promise<User> => {
  const user = await payload.findByID({ collection: 'users', id: input.userId, depth: 0, overrideAccess: true })
  if (!user) throw new Error(`用户不存在：${input.userId}`)
  // 没有要改的就别写库：表单打开就保存时避免一次无意义的 UPDATE
  const current = user as unknown as Record<string, unknown>
  const changed = Object.entries(input.values).some(([field, value]) => current[field] !== value)
  if (!changed) return user
  // 没给的列保持原值（写在同一条 UPDATE 里，值取自刚读到的行）；空串照写（「清掉这一项」的口径与集合上一致）
  const next = {
    displayName: input.values.displayName ?? user.displayName ?? null,
    jobTitle: input.values.jobTitle ?? user.jobTitle ?? null,
    organization: input.values.organization ?? user.organization ?? null,
  }
  await getDbPool().query(
    'UPDATE users SET display_name = $2, job_title = $3, organization = $4, updated_at = now() WHERE id = $1',
    [input.userId, next.displayName, next.jobTitle, next.organization],
  )
  await recordAudit(payload, {
    actor: input.userId,
    module: 'security',
    action: 'update_profile',
    targetType: 'users',
    targetId: input.userId,
    afterData: next,
    meta: { auth: true },
  })
  return { ...user, ...next } as unknown as User
}
