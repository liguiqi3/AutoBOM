import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 客户列表导入（清单第 208 节）：
//   1. staging_customer_records：客户表导入的暂存行（原始数据、标准化数据、校验状态与错误），与其它暂存表同一套字段
//   2. import-jobs 的任务类型追加 customer_import；stored-files 的来源类型追加 customers
//   3. payload_locked_documents_rels 加一个关系列
//
// 回退：删暂存表与关系列；两个枚举取值删不掉（PostgreSQL 不支持删单个枚举取值），留在类型里
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TYPE "public"."enum_import_jobs_job_type" ADD VALUE IF NOT EXISTS 'customer_import';
    ALTER TYPE "public"."enum_stored_files_source_type" ADD VALUE IF NOT EXISTS 'customers';

    CREATE TYPE "public"."enum_staging_customer_records_validation_status" AS ENUM('pending', 'valid', 'invalid', 'committed', 'skipped');
    CREATE TABLE "staging_customer_records" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "import_job_id" uuid NOT NULL,
      "source_file_id" uuid,
      "row_no" numeric,
      "raw_payload" jsonb NOT NULL,
      "normalized_payload" jsonb,
      "validation_status" "public"."enum_staging_customer_records_validation_status" DEFAULT 'pending',
      "validation_errors" jsonb,
      "dedupe_key" varchar,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
    ALTER TABLE "staging_customer_records" ADD CONSTRAINT "staging_customer_records_import_job_id_import_jobs_id_fk" FOREIGN KEY ("import_job_id") REFERENCES "public"."import_jobs"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "staging_customer_records" ADD CONSTRAINT "staging_customer_records_source_file_id_stored_files_id_fk" FOREIGN KEY ("source_file_id") REFERENCES "public"."stored_files"("id") ON DELETE set null ON UPDATE no action;
    CREATE INDEX "staging_customer_records_created_at_idx" ON "staging_customer_records" USING btree ("created_at");
    CREATE INDEX "staging_customer_records_dedupe_key_idx" ON "staging_customer_records" USING btree ("dedupe_key");
    CREATE INDEX "staging_customer_records_import_job_idx" ON "staging_customer_records" USING btree ("import_job_id");
    CREATE INDEX "staging_customer_records_source_file_idx" ON "staging_customer_records" USING btree ("source_file_id");
    CREATE INDEX "staging_customer_records_updated_at_idx" ON "staging_customer_records" USING btree ("updated_at");
    CREATE INDEX "staging_customer_records_validation_status_idx" ON "staging_customer_records" USING btree ("validation_status");

    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "staging_customer_records_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_staging_customer_records_fk" FOREIGN KEY ("staging_customer_records_id") REFERENCES "public"."staging_customer_records"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "payload_locked_documents_rels_staging_customer_records_id_idx" ON "payload_locked_documents_rels" USING btree ("staging_customer_records_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS "payload_locked_documents_rels_staging_customer_records_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_staging_customer_records_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "staging_customer_records_id";
    DROP TABLE IF EXISTS "staging_customer_records";
    DROP TYPE IF EXISTS "public"."enum_staging_customer_records_validation_status";
  `)
}
