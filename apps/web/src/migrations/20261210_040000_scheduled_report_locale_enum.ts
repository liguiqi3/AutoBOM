import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 定时报表的语言列（scheduled_reports.locale）在第 42 条迁移里建成了 varchar，集合配置里它是六个语言码的
// 枚举（select，默认中文）。按配置推送出来的结构补齐：枚举类型、列的类型、默认值。
// 已经是枚举的库（按配置推送过结构的开发库）只补默认值；已经存下的值原样保留（空的仍是空，按中文发）

export async function up({ db }: MigrateUpArgs): Promise<void> {
  const types = (await db.execute(sql`select typname from pg_type where typname = 'enum_scheduled_reports_locale'`)).rows
  if (types.length === 0) {
    await db.execute(sql`CREATE TYPE "enum_scheduled_reports_locale" AS ENUM ('zh', 'en', 'ja', 'fr', 'de', 'ko')`)
  }
  const columns = (await db.execute(sql`
    select data_type from information_schema.columns where table_name = 'scheduled_reports' and column_name = 'locale'
  `)).rows as Array<{ data_type: string }>
  if (columns[0]?.data_type === 'character varying') {
    await db.execute(sql`
      ALTER TABLE "scheduled_reports" ALTER COLUMN "locale" TYPE "enum_scheduled_reports_locale"
        USING "locale"::"enum_scheduled_reports_locale"
    `)
  }
  await db.execute(sql`ALTER TABLE "scheduled_reports" ALTER COLUMN "locale" SET DEFAULT 'zh'`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  const columns = (await db.execute(sql`
    select data_type from information_schema.columns where table_name = 'scheduled_reports' and column_name = 'locale'
  `)).rows as Array<{ data_type: string }>
  if (columns[0]?.data_type === 'USER-DEFINED') {
    await db.execute(sql`ALTER TABLE "scheduled_reports" ALTER COLUMN "locale" TYPE varchar USING "locale"::varchar`)
  }
  await db.execute(sql`ALTER TABLE "scheduled_reports" ALTER COLUMN "locale" DROP DEFAULT`)
  await db.execute(sql`DROP TYPE IF EXISTS "enum_scheduled_reports_locale"`)
}
