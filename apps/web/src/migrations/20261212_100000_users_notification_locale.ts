import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 账号上的通知语言（清单第 159 节）：users 加一列 notification_locale。发给这个账号的通知邮件按它取词，留空按系统默认语言（中文）。
// 列名、类型照「按配置推送」生成出来的样子手写：select 字段是枚举类型 enum_users_notification_locale，可空、没有默认值
// （留空就是「跟随系统默认」）。没有存量数据要回填：已有的账号都按系统默认语言收邮件，与这一版之前相同

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TYPE "enum_users_notification_locale" AS ENUM ('zh', 'en', 'ja', 'fr', 'de', 'ko');
  `)
  await db.execute(sql`
    ALTER TABLE "users" ADD COLUMN "notification_locale" "enum_users_notification_locale";
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "users" DROP COLUMN IF EXISTS "notification_locale";
  `)
  await db.execute(sql`
    DROP TYPE IF EXISTS "enum_users_notification_locale";
  `)
}
