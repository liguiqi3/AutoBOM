import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 自助注册（资料这一轮）：users 加两列记注册时勾选条款的时间与版本（勾选动作只在自助注册里发生，
// 存量账号与后台建号不回填），system-settings 全局表加一列注册邀请码（留空不需要）。
// 列名照「按配置推送」生成出来的样子手写；没有存量数据要回填
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "users" ADD COLUMN "terms_accepted_at" timestamp(3) with time zone;
    ALTER TABLE "users" ADD COLUMN "terms_version" varchar;
    ALTER TABLE "system_settings" ADD COLUMN "registration_invite_code" varchar;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "users" DROP COLUMN IF EXISTS "terms_version";
    ALTER TABLE "users" DROP COLUMN IF EXISTS "terms_accepted_at";
    ALTER TABLE "system_settings" DROP COLUMN IF EXISTS "registration_invite_code";
  `)
}
