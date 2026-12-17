import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 审计快照脱敏（数据迁移）：历史钩子把完整文档写入 audit_logs.before_data / after_data，
// 其中用户文档带密码哈希、盐与会话/重置令牌，而审计日志对只读审计员开放。此处剔除存量秘密。
// 脱敏逻辑是 lib/audit/sanitize 的冻结副本：迁移一经发布不再随应用代码演进。
const alwaysRemoved = ['password', 'salt', 'sessions', '_verificationToken', 'resetPasswordToken', 'resetPasswordExpiration']
const authOnlyRemoved = ['hash', 'loginAttempts']

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const sanitize = (input: unknown, authDocument: boolean): unknown => {
  if (Array.isArray(input)) return input.map((item) => sanitize(item, authDocument))
  if (!isRecord(input)) return input
  const isAuth = authDocument || input.collection === 'users'
  const removed = new Set(isAuth ? [...alwaysRemoved, ...authOnlyRemoved] : alwaysRemoved)
  const output: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(input)) {
    if (removed.has(key)) continue
    output[key] = sanitize(item, isAuth)
  }
  return output
}

type AuditRow = { id: string; target_type: string; before_data: unknown; after_data: unknown }

export async function up({ db }: MigrateUpArgs): Promise<void> {
  const batchSize = 1000
  let lastId = '00000000-0000-0000-0000-000000000000'
  for (;;) {
    // 按 id 游标分批，避免一次性把全部审计记录读入内存
    const batch = (await db.execute(sql`
      select id, target_type, before_data, after_data from audit_logs
      where id > ${lastId}::uuid order by id limit ${batchSize}
    `)).rows as AuditRow[]
    if (batch.length === 0) return
    for (const row of batch) {
      const isAuth = row.target_type === 'users'
      const before = isRecord(row.before_data) || Array.isArray(row.before_data) ? sanitize(row.before_data, isAuth) : row.before_data
      const after = isRecord(row.after_data) || Array.isArray(row.after_data) ? sanitize(row.after_data, isAuth) : row.after_data
      if (JSON.stringify(before) === JSON.stringify(row.before_data) && JSON.stringify(after) === JSON.stringify(row.after_data)) continue
      await db.execute(sql`
        update audit_logs
        set before_data = ${JSON.stringify(before)}::jsonb, after_data = ${JSON.stringify(after)}::jsonb
        where id = ${row.id}::uuid
      `)
    }
    lastId = batch[batch.length - 1].id
  }
}

// 脱敏不可逆：回滚不恢复已剔除的认证秘密
export async function down(_args: MigrateDownArgs): Promise<void> {}
