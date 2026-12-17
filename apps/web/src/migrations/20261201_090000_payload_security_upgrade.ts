import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// Payload 3.90 起用户（认证集合）多一列 reset_password_requested_at：找回密码的请求在这里记时间，3.90 起用它给
// 连续的请求限流，重置密码成功后同时清掉登录锁定（3.90 那一批安全修复之一）。
// 升级到 Payload 3.94.2 时，把「按集合配置推送出来的空库」与「只用迁移建出来的空库」逐项比对，新版比迁移多出来的
// 只有这一列（.local-infra/audit/push-vs-migrate-now.sh）。可空、没有默认值，存量用户不受影响。
// down 只删这一列：它只是限流的记账，没有别的表引用它

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "users" ADD COLUMN "reset_password_requested_at" timestamptz;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "users" DROP COLUMN IF EXISTS "reset_password_requested_at";
  `)
}
