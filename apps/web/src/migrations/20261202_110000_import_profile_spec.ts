import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 导入配置的结构化规格（v0.18.0，BOM 转化自定义第二段）：bom-import-profiles 新增两列——
// description（用途说明）与 spec（JSON：工作表选择、列映射与拼接回退、行过滤、推导字段）。
// 旧的五个 JSON 列保留不动，已有配置照常生效。没有数据修正，回退时直接删列

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "bom_import_profiles" ADD COLUMN "description" varchar;
    ALTER TABLE "bom_import_profiles" ADD COLUMN "spec" jsonb DEFAULT '{}'::jsonb;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "bom_import_profiles" DROP COLUMN IF EXISTS "spec";
    ALTER TABLE "bom_import_profiles" DROP COLUMN IF EXISTS "description";
  `)
}
