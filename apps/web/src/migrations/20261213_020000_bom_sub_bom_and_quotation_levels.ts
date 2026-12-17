import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 多级 BOM（清单第 164 节）：
// - bom_rows 加 sub_bom_id：这一行引用的子 BOM（报价时按它的行把成本滚上来）；
// - quotations_items 加 level、parent_line、total_qty、sub_bom_id：明细的层级、父行的序号、每份顶层 BOM 的累计数量、这一行引用的子 BOM。
// 表名、列名、外键与索引名照「按配置推送」生成出来的样子手写；与配置是否一致用 push-vs-migrate.sh 逐项比对。
// 存量：加上这些列之前生成的报价单都是单层的——层级按 1、累计数量按自己的数量补上，父行与子 BOM 留空

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "bom_rows" ADD COLUMN "sub_bom_id" uuid;
    CREATE INDEX "bom_rows_sub_bom_idx" ON "bom_rows" USING btree ("sub_bom_id");
    ALTER TABLE "bom_rows" ADD CONSTRAINT "bom_rows_sub_bom_id_bom_files_id_fk" FOREIGN KEY ("sub_bom_id") REFERENCES "bom_files"("id") ON DELETE set null ON UPDATE no action;

    ALTER TABLE "quotations_items" ADD COLUMN "level" numeric DEFAULT 1;
    ALTER TABLE "quotations_items" ADD COLUMN "parent_line" numeric;
    ALTER TABLE "quotations_items" ADD COLUMN "total_qty" numeric;
    ALTER TABLE "quotations_items" ADD COLUMN "sub_bom_id" uuid;
    CREATE INDEX "quotations_items_sub_bom_idx" ON "quotations_items" USING btree ("sub_bom_id");
    ALTER TABLE "quotations_items" ADD CONSTRAINT "quotations_items_sub_bom_id_bom_files_id_fk" FOREIGN KEY ("sub_bom_id") REFERENCES "bom_files"("id") ON DELETE set null ON UPDATE no action;

    UPDATE "quotations_items" SET "total_qty" = "qty" WHERE "total_qty" IS NULL;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "quotations_items" DROP CONSTRAINT IF EXISTS "quotations_items_sub_bom_id_bom_files_id_fk";
    DROP INDEX IF EXISTS "quotations_items_sub_bom_idx";
    ALTER TABLE "quotations_items" DROP COLUMN IF EXISTS "sub_bom_id";
    ALTER TABLE "quotations_items" DROP COLUMN IF EXISTS "total_qty";
    ALTER TABLE "quotations_items" DROP COLUMN IF EXISTS "parent_line";
    ALTER TABLE "quotations_items" DROP COLUMN IF EXISTS "level";

    ALTER TABLE "bom_rows" DROP CONSTRAINT IF EXISTS "bom_rows_sub_bom_id_bom_files_id_fk";
    DROP INDEX IF EXISTS "bom_rows_sub_bom_idx";
    ALTER TABLE "bom_rows" DROP COLUMN IF EXISTS "sub_bom_id";
  `)
}
