import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 物料上的加工费与成本字段（第 197 节 A 路，PRD A.5 的 R2）：materials 加十列。
// 列名、类型照「按配置推送」生成出来的样子手写（与 users_notification_locale 迁移同一做法）：
//   - select 字段是枚举类型：process_category 的六个工序类别与认不出的 unknown（@autobom/core
//     normalizeProcessCategory 的取值），cost_basis 是总成本拆分的四种口径（核心包 splitTotalCost）；
//   - processingFeeCode 是 group 字段，两个子字段拍平成 processing_fee_code_raw / processing_fee_code_key；
//   - number 字段是 numeric；其余（cost_rule_version、cost_split_rule_id）是 varchar——拆分依据的留痕
//     （评审 P2-3）：用的是哪一版规则清单，拆分成功的行另记按哪条基线（规则 ID）与基线加工费（cost_split_fee）。
// 都可空、没有默认值、没有索引：这些列由物料导入与回填写入，查询不走它们。
// 回填不放在迁移里——回填要用 @autobom/core 的归一函数算每一行的值，迁移一经发布不再随应用代码演进；
// 存量物料由应用代码回填（backfillMaterialCosts：Worker 启动后一轮，或 pnpm materials:backfill-costs 手工补跑）。
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TYPE "enum_materials_process_category" AS ENUM ('smt', 'mi', 'ri', 'ai', 'rivet', 'other', 'unknown');
  `)
  await db.execute(sql`
    CREATE TYPE "enum_materials_cost_basis" AS ENUM ('split', 'no-rule', 'placeholder', 'none');
  `)
  await db.execute(sql`
    ALTER TABLE "materials"
      ADD COLUMN "process_category" "enum_materials_process_category",
      ADD COLUMN "package_family" varchar,
      ADD COLUMN "processing_fee_code_raw" varchar,
      ADD COLUMN "processing_fee_code_key" varchar,
      ADD COLUMN "library_total_cost" numeric,
      ADD COLUMN "purchase_cost" numeric,
      ADD COLUMN "cost_basis" "enum_materials_cost_basis",
      ADD COLUMN "cost_rule_version" varchar,
      ADD COLUMN "cost_split_rule_id" varchar,
      ADD COLUMN "cost_split_fee" numeric;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "materials"
      DROP COLUMN IF EXISTS "process_category",
      DROP COLUMN IF EXISTS "package_family",
      DROP COLUMN IF EXISTS "processing_fee_code_raw",
      DROP COLUMN IF EXISTS "processing_fee_code_key",
      DROP COLUMN IF EXISTS "library_total_cost",
      DROP COLUMN IF EXISTS "purchase_cost",
      DROP COLUMN IF EXISTS "cost_basis",
      DROP COLUMN IF EXISTS "cost_rule_version",
      DROP COLUMN IF EXISTS "cost_split_rule_id",
      DROP COLUMN IF EXISTS "cost_split_fee";
  `)
  await db.execute(sql`
    DROP TYPE IF EXISTS "enum_materials_process_category";
  `)
  await db.execute(sql`
    DROP TYPE IF EXISTS "enum_materials_cost_basis";
  `)
}
