import { APIError } from 'payload'

import type { Actor } from '@/lib/access/policy'
import { getDbPool } from '@/lib/db/pool'

// 账号的通知语言（清单第 159 节）：发给这个账号的通知邮件按它取词，留空按系统默认语言（中文）。
// 只能改自己的：别的账号的语言由有「管理用户」权限的人在后台改（那里经集合的钩子记审计）。
// 取值由接口层校验（六种语言之一，或空），这里只管写
export const setNotificationLocale = async (input: { actor: Actor | null; locale: string | null }) => {
  if (!input.actor || !input.actor.id) throw new APIError('请先登录。', 401)
  const userId = String(input.actor.id)
  // 空串与 null 都表示「跟随系统默认」
  const next = input.locale ? input.locale : null

  // 只改这一列，不走 payload.update：它会把这个账号在操作开始时读到的会话列表整表写回，
  // 另一台设备这时刚好登录，刚写进去的会话就被冲掉（见 services/security.ts 里同样的写法）
  await getDbPool().query('UPDATE users SET notification_locale = $2, updated_at = now() WHERE id = $1', [userId, next])

  return { notificationLocale: next }
}
