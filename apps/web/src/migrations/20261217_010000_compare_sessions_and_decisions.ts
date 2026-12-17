import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 对比记录与逐行的取舍（清单第 191 节，蓝图阶段 10）：两张新表 compare_sessions、compare_decisions。
// 每次做过取舍的对比一条记录（换版对比、一份 BOM 的转换前后、两个上传的文件），取舍只追加不改写。
// 写入经 modules/bom/services/compareSessions.ts；读取经 bom 模块的两个集合（后台只读）。
// 索引名、外键名、枚举名照「按配置推送」生成出来的样子手写（一次性空库上导出，push-vs-migrate.sh 逐项比对）。没有存量数据要回填

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TYPE "enum_compare_sessions_kind" AS ENUM ('version', 'conversion', 'files');
    CREATE TYPE "enum_compare_sessions_status" AS ENUM ('open', 'finalized');
    CREATE TYPE "enum_compare_decisions_choice" AS ENUM ('keep', 'accept', 'revert');
    CREATE TYPE "enum_compare_decisions_origin" AS ENUM ('manual', 'carry', 'batch');

    CREATE TABLE "compare_sessions" (
    	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    	"title" varchar NOT NULL,
    	"kind" enum_compare_sessions_kind NOT NULL,
    	"status" enum_compare_sessions_status DEFAULT 'open' NOT NULL,
    	"customer_id" uuid,
    	"base_bom_id" uuid,
    	"target_bom_id" uuid,
    	"bom_file_id" uuid,
    	"left_file_id" uuid,
    	"right_file_id" uuid,
    	"snapshot" jsonb,
    	"to_decide" numeric DEFAULT 0,
    	"decided" numeric DEFAULT 0,
    	"created_by_id" uuid NOT NULL,
    	"finalized_by_id" uuid,
    	"finalized_at" timestamp(3) with time zone,
    	"note" varchar,
    	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
    CREATE TABLE "compare_decisions" (
    	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    	"session_id" uuid NOT NULL,
    	"row_key" varchar NOT NULL,
    	"row_kind" varchar,
    	"choice" enum_compare_decisions_choice NOT NULL,
    	"origin" enum_compare_decisions_origin DEFAULT 'manual',
    	"base_row_id" varchar,
    	"target_row_id" varchar,
    	"review_batch_id" varchar,
    	"review_action" varchar,
    	"reverts_id" uuid,
    	"comment" varchar,
    	"customer_id" uuid,
    	"created_by_id" uuid NOT NULL,
    	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );

    ALTER TABLE "compare_sessions" ADD CONSTRAINT "compare_sessions_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "compare_sessions" ADD CONSTRAINT "compare_sessions_base_bom_id_bom_files_id_fk" FOREIGN KEY ("base_bom_id") REFERENCES "public"."bom_files"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "compare_sessions" ADD CONSTRAINT "compare_sessions_target_bom_id_bom_files_id_fk" FOREIGN KEY ("target_bom_id") REFERENCES "public"."bom_files"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "compare_sessions" ADD CONSTRAINT "compare_sessions_bom_file_id_bom_files_id_fk" FOREIGN KEY ("bom_file_id") REFERENCES "public"."bom_files"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "compare_sessions" ADD CONSTRAINT "compare_sessions_left_file_id_stored_files_id_fk" FOREIGN KEY ("left_file_id") REFERENCES "public"."stored_files"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "compare_sessions" ADD CONSTRAINT "compare_sessions_right_file_id_stored_files_id_fk" FOREIGN KEY ("right_file_id") REFERENCES "public"."stored_files"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "compare_sessions" ADD CONSTRAINT "compare_sessions_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "compare_sessions" ADD CONSTRAINT "compare_sessions_finalized_by_id_users_id_fk" FOREIGN KEY ("finalized_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "compare_decisions" ADD CONSTRAINT "compare_decisions_session_id_compare_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."compare_sessions"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "compare_decisions" ADD CONSTRAINT "compare_decisions_reverts_id_compare_decisions_id_fk" FOREIGN KEY ("reverts_id") REFERENCES "public"."compare_decisions"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "compare_decisions" ADD CONSTRAINT "compare_decisions_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "compare_decisions" ADD CONSTRAINT "compare_decisions_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;

    CREATE INDEX "compare_sessions_kind_idx" ON "compare_sessions" USING btree ("kind");
    CREATE INDEX "compare_sessions_status_idx" ON "compare_sessions" USING btree ("status");
    CREATE INDEX "compare_sessions_customer_idx" ON "compare_sessions" USING btree ("customer_id");
    CREATE INDEX "compare_sessions_base_bom_idx" ON "compare_sessions" USING btree ("base_bom_id");
    CREATE INDEX "compare_sessions_target_bom_idx" ON "compare_sessions" USING btree ("target_bom_id");
    CREATE INDEX "compare_sessions_bom_file_idx" ON "compare_sessions" USING btree ("bom_file_id");
    CREATE INDEX "compare_sessions_left_file_idx" ON "compare_sessions" USING btree ("left_file_id");
    CREATE INDEX "compare_sessions_right_file_idx" ON "compare_sessions" USING btree ("right_file_id");
    CREATE INDEX "compare_sessions_created_by_idx" ON "compare_sessions" USING btree ("created_by_id");
    CREATE INDEX "compare_sessions_finalized_by_idx" ON "compare_sessions" USING btree ("finalized_by_id");
    CREATE INDEX "compare_sessions_finalized_at_idx" ON "compare_sessions" USING btree ("finalized_at");
    CREATE INDEX "compare_sessions_updated_at_idx" ON "compare_sessions" USING btree ("updated_at");
    CREATE INDEX "compare_sessions_created_at_idx" ON "compare_sessions" USING btree ("created_at");
    CREATE INDEX "compare_decisions_session_idx" ON "compare_decisions" USING btree ("session_id");
    CREATE INDEX "compare_decisions_choice_idx" ON "compare_decisions" USING btree ("choice");
    CREATE INDEX "compare_decisions_target_row_id_idx" ON "compare_decisions" USING btree ("target_row_id");
    CREATE INDEX "compare_decisions_review_batch_id_idx" ON "compare_decisions" USING btree ("review_batch_id");
    CREATE INDEX "compare_decisions_reverts_idx" ON "compare_decisions" USING btree ("reverts_id");
    CREATE INDEX "compare_decisions_customer_idx" ON "compare_decisions" USING btree ("customer_id");
    CREATE INDEX "compare_decisions_created_by_idx" ON "compare_decisions" USING btree ("created_by_id");
    CREATE INDEX "compare_decisions_updated_at_idx" ON "compare_decisions" USING btree ("updated_at");
    CREATE INDEX "compare_decisions_created_at_idx" ON "compare_decisions" USING btree ("created_at");

    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "compare_sessions_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_compare_sessions_fk" FOREIGN KEY ("compare_sessions_id") REFERENCES "public"."compare_sessions"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "payload_locked_documents_rels_compare_sessions_id_idx" ON "payload_locked_documents_rels" USING btree ("compare_sessions_id");
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "compare_decisions_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_compare_decisions_fk" FOREIGN KEY ("compare_decisions_id") REFERENCES "public"."compare_decisions"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "payload_locked_documents_rels_compare_decisions_id_idx" ON "payload_locked_documents_rels" USING btree ("compare_decisions_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS "payload_locked_documents_rels_compare_decisions_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_compare_decisions_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "compare_decisions_id";
    DROP INDEX IF EXISTS "payload_locked_documents_rels_compare_sessions_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_compare_sessions_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "compare_sessions_id";

    DROP TABLE IF EXISTS "compare_decisions";
    DROP TABLE IF EXISTS "compare_sessions";

    DROP TYPE IF EXISTS "enum_compare_decisions_origin";
    DROP TYPE IF EXISTS "enum_compare_decisions_choice";
    DROP TYPE IF EXISTS "enum_compare_sessions_status";
    DROP TYPE IF EXISTS "enum_compare_sessions_kind";
  `)
}
