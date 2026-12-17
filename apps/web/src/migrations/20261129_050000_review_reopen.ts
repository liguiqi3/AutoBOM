import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 重新打开与批量操作的批次号（平台蓝图 9.4、阶段 3-3）：人工确认记录的 action 加第六种结论 reopen，
// 并加一列 batch_id——同一次批量操作写出的几条记录共用一个批次号，撤销这一批时按它找出行。
// 枚举值在 PostgreSQL 里加上了就删不掉（要重建类型），down 只退 batch_id 那一列。
//
// 顺带补一个 3-1 漏掉的索引：Payload 默认给关系字段建索引，bom-files 的分派人（review_assigned_by_id）在配置里
// 没有关掉索引，复核队列那次的迁移却没建。用「推送表结构」建出来的库有它、只用迁移建出来的库没有——
// 2026-11-29 把两种方式建出来的结构逐项比对时发现（.local-infra/audit/push-vs-migrate.sh）

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TYPE "public"."enum_bom_row_reviews_action" ADD VALUE IF NOT EXISTS 'reopen';

    ALTER TABLE "bom_row_reviews" ADD COLUMN "batch_id" varchar;
    CREATE INDEX "bom_row_reviews_batch_id_idx" ON "bom_row_reviews" USING btree ("batch_id");

    CREATE INDEX "bom_files_review_assigned_by_idx" ON "bom_files" USING btree ("review_assigned_by_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS "bom_files_review_assigned_by_idx";

    DROP INDEX IF EXISTS "bom_row_reviews_batch_id_idx";
    ALTER TABLE "bom_row_reviews" DROP COLUMN IF EXISTS "batch_id";
  `)
}
