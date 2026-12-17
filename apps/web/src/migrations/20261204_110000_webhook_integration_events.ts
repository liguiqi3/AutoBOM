import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// v0.31.0：出站 Webhook 新增「外部系统同步完成 / 失败」两个订阅事件（Odoo / Jira / Confluence 连接器同步结束后触发）。
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TYPE "enum_webhooks_events" ADD VALUE IF NOT EXISTS 'integration.sync.completed';
    ALTER TYPE "enum_webhooks_events" ADD VALUE IF NOT EXISTS 'integration.sync.failed';
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  // 枚举值留在 enum_webhooks_events 里：PostgreSQL 不能从枚举类型里删掉单个值（只能重建类型），
  // 而回滚到上一版之后没有任何代码会读它，留着无害。订阅了这两个事件的 webhooks_events 行随下一版 down 一并清理
  await db.execute(sql`
    DELETE FROM "webhooks_events" WHERE "value"::text IN ('integration.sync.completed', 'integration.sync.failed');
  `)
}
