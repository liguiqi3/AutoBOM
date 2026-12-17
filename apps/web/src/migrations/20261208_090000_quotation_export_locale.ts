import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 报价单的历次导出记下每一份的语言（quotations_export_history 加一列 export_locale，varchar，可空）。
// 报价单的 Excel 按导出语言生成（表名、表头与叫法）：没有值的记录是中文——这一列加上之前导出的都是中文

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "quotations_export_history" ADD COLUMN "export_locale" varchar;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "quotations_export_history" DROP COLUMN IF EXISTS "export_locale";
  `)
}
