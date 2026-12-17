import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 数据维护（v0.43.0，平台蓝图 4.10）：
// - 新表 maintenance_runs：每一次存储对账、孤儿对象回收、保留期清理与每日维护追加一条（谁触发、结果、异常），
//   只由 modules/platform/services/maintenanceRuns.ts 用 SQL 写入；
// - system_settings 加四列：孤儿对象宽限天数、是否自动回收、已派发任务外箱与已送达投递日志的保留天数；
// - 任务外箱的队列枚举加一个值 maintenance-queue：每日维护与人工发起的维护都经外箱入队。
// 枚举值加了就删不掉（PostgreSQL 不支持删枚举值）：down 之后外箱里维护队列的记录与枚举值都留着，再 up 用 IF NOT EXISTS。
// 索引名照「按配置推送」生成出来的样子手写。

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TYPE "public"."enum_maintenance_runs_kind" AS ENUM('storage_scan', 'storage_sweep', 'retention', 'scheduled');
    CREATE TYPE "public"."enum_maintenance_runs_origin" AS ENUM('manual', 'scheduled');
    CREATE TYPE "public"."enum_maintenance_runs_status" AS ENUM('queued', 'running', 'completed', 'failed');

    CREATE TABLE "maintenance_runs" (
    	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    	"kind" "enum_maintenance_runs_kind" NOT NULL,
    	"origin" "enum_maintenance_runs_origin" DEFAULT 'manual' NOT NULL,
    	"status" "enum_maintenance_runs_status" DEFAULT 'queued' NOT NULL,
    	"requested_by_id" uuid,
    	"started_at" timestamp(3) with time zone,
    	"finished_at" timestamp(3) with time zone,
    	"summary" jsonb,
    	"samples" jsonb,
    	"error" varchar,
    	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
    ALTER TABLE "maintenance_runs" ADD CONSTRAINT "maintenance_runs_requested_by_id_users_id_fk" FOREIGN KEY ("requested_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    CREATE INDEX "maintenance_runs_kind_idx" ON "maintenance_runs" USING btree ("kind");
    CREATE INDEX "maintenance_runs_status_idx" ON "maintenance_runs" USING btree ("status");
    CREATE INDEX "maintenance_runs_requested_by_idx" ON "maintenance_runs" USING btree ("requested_by_id");
    CREATE INDEX "maintenance_runs_updated_at_idx" ON "maintenance_runs" USING btree ("updated_at");
    CREATE INDEX "maintenance_runs_created_at_idx" ON "maintenance_runs" USING btree ("created_at");

    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "maintenance_runs_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_maintenance_runs_fk" FOREIGN KEY ("maintenance_runs_id") REFERENCES "public"."maintenance_runs"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "payload_locked_documents_rels_maintenance_runs_id_idx" ON "payload_locked_documents_rels" USING btree ("maintenance_runs_id");

    ALTER TABLE "system_settings" ADD COLUMN "orphan_object_grace_days" numeric DEFAULT 7;
    ALTER TABLE "system_settings" ADD COLUMN "auto_reclaim_orphan_objects" boolean DEFAULT false;
    ALTER TABLE "system_settings" ADD COLUMN "job_outbox_retention_days" numeric DEFAULT 30;
    ALTER TABLE "system_settings" ADD COLUMN "webhook_delivery_retention_days" numeric DEFAULT 90;

    ALTER TYPE "public"."enum_job_outbox_queue_name" ADD VALUE IF NOT EXISTS 'maintenance-queue';
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS "payload_locked_documents_rels_maintenance_runs_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_maintenance_runs_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "maintenance_runs_id";

    DROP TABLE IF EXISTS "maintenance_runs";
    DROP TYPE IF EXISTS "public"."enum_maintenance_runs_status";
    DROP TYPE IF EXISTS "public"."enum_maintenance_runs_origin";
    DROP TYPE IF EXISTS "public"."enum_maintenance_runs_kind";

    ALTER TABLE "system_settings" DROP COLUMN IF EXISTS "webhook_delivery_retention_days";
    ALTER TABLE "system_settings" DROP COLUMN IF EXISTS "job_outbox_retention_days";
    ALTER TABLE "system_settings" DROP COLUMN IF EXISTS "auto_reclaim_orphan_objects";
    ALTER TABLE "system_settings" DROP COLUMN IF EXISTS "orphan_object_grace_days";
  `)
}
