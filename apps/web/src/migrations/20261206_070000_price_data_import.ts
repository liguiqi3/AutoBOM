import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 价格数据批量导入（v0.44.0，平台蓝图 4.11 第二轮）：
// - 新表 staging_price_records：导入的价格表、价格条目、汇率的每一行先落在这里，结构与另外四类导入暂存记录相同；
// - 导入任务的类型枚举加 price_import，文件库的来源类型枚举加 prices。
// 枚举值加了就删不掉（PostgreSQL 不支持删枚举值）：down 之后枚举值留着，再 up 用 IF NOT EXISTS；
// 加枚举值的语句放在最后——同一个事务里前面不能用到新值。
// 表、索引与外键的名字照「按配置推送」生成出来的样子手写（与 staging_truth_records 的一致：主键 + 6 个索引，
// 其中校验状态上的索引容易漏——字段配置里 validationStatus 是 index: true）。

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TYPE "public"."enum_staging_price_records_validation_status" AS ENUM('pending', 'valid', 'invalid', 'committed', 'skipped');

    CREATE TABLE "staging_price_records" (
    	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    	"import_job_id" uuid NOT NULL,
    	"source_file_id" uuid,
    	"row_no" numeric,
    	"raw_payload" jsonb NOT NULL,
    	"normalized_payload" jsonb,
    	"validation_status" "enum_staging_price_records_validation_status" DEFAULT 'pending',
    	"validation_errors" jsonb,
    	"dedupe_key" varchar,
    	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
    ALTER TABLE "staging_price_records" ADD CONSTRAINT "staging_price_records_import_job_id_import_jobs_id_fk" FOREIGN KEY ("import_job_id") REFERENCES "public"."import_jobs"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "staging_price_records" ADD CONSTRAINT "staging_price_records_source_file_id_stored_files_id_fk" FOREIGN KEY ("source_file_id") REFERENCES "public"."stored_files"("id") ON DELETE set null ON UPDATE no action;
    CREATE INDEX "staging_price_records_created_at_idx" ON "staging_price_records" USING btree ("created_at");
    CREATE INDEX "staging_price_records_dedupe_key_idx" ON "staging_price_records" USING btree ("dedupe_key");
    CREATE INDEX "staging_price_records_import_job_idx" ON "staging_price_records" USING btree ("import_job_id");
    CREATE INDEX "staging_price_records_source_file_idx" ON "staging_price_records" USING btree ("source_file_id");
    CREATE INDEX "staging_price_records_updated_at_idx" ON "staging_price_records" USING btree ("updated_at");
    CREATE INDEX "staging_price_records_validation_status_idx" ON "staging_price_records" USING btree ("validation_status");

    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "staging_price_records_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_staging_price_records_fk" FOREIGN KEY ("staging_price_records_id") REFERENCES "public"."staging_price_records"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "payload_locked_documents_rels_staging_price_records_id_idx" ON "payload_locked_documents_rels" USING btree ("staging_price_records_id");

    ALTER TYPE "public"."enum_import_jobs_job_type" ADD VALUE IF NOT EXISTS 'price_import';
    ALTER TYPE "public"."enum_stored_files_source_type" ADD VALUE IF NOT EXISTS 'prices';
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS "payload_locked_documents_rels_staging_price_records_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_staging_price_records_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "staging_price_records_id";

    DROP TABLE IF EXISTS "staging_price_records";
    DROP TYPE IF EXISTS "public"."enum_staging_price_records_validation_status";
  `)
}
