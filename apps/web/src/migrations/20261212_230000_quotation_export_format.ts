import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 报价单的历次导出记下每一份的文件格式（清单第 162 节）：quotations_export_history 加一列 format，xlsx 或 pdf
// （客户版另有一种 PDF）。列名、类型照「按配置推送」生成出来的样子手写：select 字段是枚举类型
// enum_quotations_export_history_format，不许为空、默认 xlsx。这一列加上之前导出的都是 Excel：带着默认值加列，
// 已有的记录随之补上 xlsx
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TYPE "enum_quotations_export_history_format" AS ENUM ('xlsx', 'pdf');
  `)
  await db.execute(sql`
    ALTER TABLE "quotations_export_history" ADD COLUMN "format" "enum_quotations_export_history_format" DEFAULT 'xlsx' NOT NULL;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "quotations_export_history" DROP COLUMN IF EXISTS "format";
  `)
  await db.execute(sql`
    DROP TYPE IF EXISTS "enum_quotations_export_history_format";
  `)
}
