import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 发布前仿真的留档与发布门槛（清单第 139 节）：
// - 新表 rule_simulations：每一次仿真一条（草稿、基线、样本、行数、匹配率的变化、门槛结论、发起人与起止时间）；
// - 新表 rule_simulation_rows：仿真里两个版本结果不一样的行，由 Worker 整批写入；
// - rule_versions 加三列：发布依据的仿真、是否越过了仿真门槛、越过的原因；
// - system_settings 加两列与一张关系表：仿真门槛开关、允许的匹配率下降、固定的仿真样本清单（指向 bom-files 的多数关系）。
// 索引名、外键名照「按配置推送」生成出来的样子手写；与配置是否一致用 push-vs-migrate.sh 逐项比对。
// 没有存量数据要回填：升级前发布的版本这三列留空，门槛默认关闭

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TYPE "public"."enum_rule_simulations_status" AS ENUM('queued', 'running', 'completed', 'failed');
    CREATE TYPE "public"."enum_rule_simulations_sample_source" AS ENUM('preset', 'latest', 'custom');
    CREATE TYPE "public"."enum_rule_simulations_failure_code" AS ENUM('draft_gone', 'samples_gone');
    CREATE TYPE "public"."enum_rule_simulation_rows_kind" AS ENUM('lost', 'changed', 'gained', 'score_changed');

    CREATE TABLE "rule_simulations" (
    	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    	"draft_version_id" uuid NOT NULL,
    	"baseline_version_id" uuid,
    	"status" "enum_rule_simulations_status" DEFAULT 'queued' NOT NULL,
    	"sample_source" "enum_rule_simulations_sample_source" NOT NULL,
    	"samples" jsonb,
    	"row_count" numeric,
    	"truncated" boolean DEFAULT false,
    	"rules_fingerprint" varchar,
    	"baseline_rate" numeric,
    	"candidate_rate" numeric,
    	"rate_delta" numeric,
    	"lost_count" numeric,
    	"changed_count" numeric,
    	"max_rate_drop" numeric,
    	"gate_passed" boolean DEFAULT false,
    	"summary" jsonb,
    	"requested_by_id" uuid,
    	"started_at" timestamp(3) with time zone,
    	"finished_at" timestamp(3) with time zone,
    	"duration_ms" numeric,
    	"failure_code" "enum_rule_simulations_failure_code",
    	"error_message" varchar,
    	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
    ALTER TABLE "rule_simulations" ADD CONSTRAINT "rule_simulations_draft_version_id_rule_versions_id_fk" FOREIGN KEY ("draft_version_id") REFERENCES "public"."rule_versions"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "rule_simulations" ADD CONSTRAINT "rule_simulations_baseline_version_id_rule_versions_id_fk" FOREIGN KEY ("baseline_version_id") REFERENCES "public"."rule_versions"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "rule_simulations" ADD CONSTRAINT "rule_simulations_requested_by_id_users_id_fk" FOREIGN KEY ("requested_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    CREATE INDEX "rule_simulations_draft_version_idx" ON "rule_simulations" USING btree ("draft_version_id");
    CREATE INDEX "rule_simulations_baseline_version_idx" ON "rule_simulations" USING btree ("baseline_version_id");
    CREATE INDEX "rule_simulations_status_idx" ON "rule_simulations" USING btree ("status");
    CREATE INDEX "rule_simulations_sample_source_idx" ON "rule_simulations" USING btree ("sample_source");
    CREATE INDEX "rule_simulations_rules_fingerprint_idx" ON "rule_simulations" USING btree ("rules_fingerprint");
    CREATE INDEX "rule_simulations_failure_code_idx" ON "rule_simulations" USING btree ("failure_code");
    CREATE INDEX "rule_simulations_requested_by_idx" ON "rule_simulations" USING btree ("requested_by_id");
    CREATE INDEX "rule_simulations_updated_at_idx" ON "rule_simulations" USING btree ("updated_at");
    CREATE INDEX "rule_simulations_created_at_idx" ON "rule_simulations" USING btree ("created_at");

    CREATE TABLE "rule_simulation_rows" (
    	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    	"simulation_id" uuid NOT NULL,
    	"bom_file_id" uuid,
    	"bom_row_id" varchar,
    	"row_no" numeric NOT NULL,
    	"refdes" varchar,
    	"description" varchar,
    	"kind" "enum_rule_simulation_rows_kind" NOT NULL,
    	"score_delta" numeric,
    	"baseline" jsonb,
    	"candidate" jsonb,
    	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
    ALTER TABLE "rule_simulation_rows" ADD CONSTRAINT "rule_simulation_rows_simulation_id_rule_simulations_id_fk" FOREIGN KEY ("simulation_id") REFERENCES "public"."rule_simulations"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "rule_simulation_rows" ADD CONSTRAINT "rule_simulation_rows_bom_file_id_bom_files_id_fk" FOREIGN KEY ("bom_file_id") REFERENCES "public"."bom_files"("id") ON DELETE set null ON UPDATE no action;
    CREATE INDEX "rule_simulation_rows_simulation_idx" ON "rule_simulation_rows" USING btree ("simulation_id");
    CREATE INDEX "rule_simulation_rows_bom_file_idx" ON "rule_simulation_rows" USING btree ("bom_file_id");
    CREATE INDEX "rule_simulation_rows_kind_idx" ON "rule_simulation_rows" USING btree ("kind");
    CREATE INDEX "rule_simulation_rows_updated_at_idx" ON "rule_simulation_rows" USING btree ("updated_at");
    CREATE INDEX "rule_simulation_rows_created_at_idx" ON "rule_simulation_rows" USING btree ("created_at");

    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "rule_simulations_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_rule_simulations_fk" FOREIGN KEY ("rule_simulations_id") REFERENCES "public"."rule_simulations"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "payload_locked_documents_rels_rule_simulations_id_idx" ON "payload_locked_documents_rels" USING btree ("rule_simulations_id");
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "rule_simulation_rows_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_rule_simulation_rows_fk" FOREIGN KEY ("rule_simulation_rows_id") REFERENCES "public"."rule_simulation_rows"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "payload_locked_documents_rels_rule_simulation_rows_id_idx" ON "payload_locked_documents_rels" USING btree ("rule_simulation_rows_id");

    ALTER TABLE "rule_versions" ADD COLUMN "publish_simulation_id" uuid;
    ALTER TABLE "rule_versions" ADD COLUMN "publish_gate_overridden" boolean DEFAULT false;
    ALTER TABLE "rule_versions" ADD COLUMN "publish_gate_reason" varchar;
    ALTER TABLE "rule_versions" ADD CONSTRAINT "rule_versions_publish_simulation_id_rule_simulations_id_fk" FOREIGN KEY ("publish_simulation_id") REFERENCES "public"."rule_simulations"("id") ON DELETE set null ON UPDATE no action;
    CREATE INDEX "rule_versions_publish_simulation_idx" ON "rule_versions" USING btree ("publish_simulation_id");

    ALTER TABLE "system_settings" ADD COLUMN "rule_simulation_gate_enabled" boolean DEFAULT false;
    ALTER TABLE "system_settings" ADD COLUMN "rule_simulation_max_rate_drop" numeric DEFAULT 0;

    CREATE TABLE "system_settings_rels" (
    	"id" serial PRIMARY KEY NOT NULL,
    	"order" integer,
    	"parent_id" uuid NOT NULL,
    	"path" varchar NOT NULL,
    	"bom_files_id" uuid
    );
    ALTER TABLE "system_settings_rels" ADD CONSTRAINT "system_settings_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."system_settings"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "system_settings_rels" ADD CONSTRAINT "system_settings_rels_bom_files_fk" FOREIGN KEY ("bom_files_id") REFERENCES "public"."bom_files"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "system_settings_rels_order_idx" ON "system_settings_rels" USING btree ("order");
    CREATE INDEX "system_settings_rels_parent_idx" ON "system_settings_rels" USING btree ("parent_id");
    CREATE INDEX "system_settings_rels_path_idx" ON "system_settings_rels" USING btree ("path");
    CREATE INDEX "system_settings_rels_bom_files_id_idx" ON "system_settings_rels" USING btree ("bom_files_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP TABLE IF EXISTS "system_settings_rels";
    ALTER TABLE "system_settings" DROP COLUMN IF EXISTS "rule_simulation_max_rate_drop";
    ALTER TABLE "system_settings" DROP COLUMN IF EXISTS "rule_simulation_gate_enabled";

    DROP INDEX IF EXISTS "rule_versions_publish_simulation_idx";
    ALTER TABLE "rule_versions" DROP CONSTRAINT IF EXISTS "rule_versions_publish_simulation_id_rule_simulations_id_fk";
    ALTER TABLE "rule_versions" DROP COLUMN IF EXISTS "publish_gate_reason";
    ALTER TABLE "rule_versions" DROP COLUMN IF EXISTS "publish_gate_overridden";
    ALTER TABLE "rule_versions" DROP COLUMN IF EXISTS "publish_simulation_id";

    DROP INDEX IF EXISTS "payload_locked_documents_rels_rule_simulation_rows_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_rule_simulation_rows_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "rule_simulation_rows_id";
    DROP INDEX IF EXISTS "payload_locked_documents_rels_rule_simulations_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_rule_simulations_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "rule_simulations_id";

    DROP TABLE IF EXISTS "rule_simulation_rows";
    DROP TYPE IF EXISTS "public"."enum_rule_simulation_rows_kind";

    DROP TABLE IF EXISTS "rule_simulations";
    DROP TYPE IF EXISTS "public"."enum_rule_simulations_failure_code";
    DROP TYPE IF EXISTS "public"."enum_rule_simulations_sample_source";
    DROP TYPE IF EXISTS "public"."enum_rule_simulations_status";
  `)
}
