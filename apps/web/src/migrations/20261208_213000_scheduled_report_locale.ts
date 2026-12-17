import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 定时报表记下自己的语言（scheduled_reports 加一列 locale，varchar，可空）：邮件与即时通讯摘要用它写。
// 没有值的记录是中文——这一列加上之前建的报表都按中文发

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "scheduled_reports" ADD COLUMN "locale" varchar;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "scheduled_reports" DROP COLUMN IF EXISTS "locale";
  `)
}
