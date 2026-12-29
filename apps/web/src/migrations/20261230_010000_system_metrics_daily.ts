import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 容量与会话趋势（v2.39.0）：
//   1. 新表 system_metrics_daily：每天一行容量快照（JSONB，数字字段照 lib/capacityTrend.ts 的 CapacitySnapshot），
//      由 Worker 的定时轮采集（lib/capacityTrendStore.ts），运维台与 GET /api/admin/diagnostics 读最近 N 天
//   2. system_settings 全局表加两列告警阈值（连接占用 % 的警告 / 严重分级），后台「系统设置」里改
// 索引名、外键名照「按配置推送」生成出来的样子手写；没有存量数据要回填，阈值留空按默认 80 / 95 处理
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE "system_metrics_daily" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "day" varchar NOT NULL,
      "snapshot" jsonb NOT NULL,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
    CREATE UNIQUE INDEX "system_metrics_daily_day_idx" ON "system_metrics_daily" USING btree ("day");
    CREATE INDEX "system_metrics_daily_created_at_idx" ON "system_metrics_daily" USING btree ("created_at");
    CREATE INDEX "system_metrics_daily_updated_at_idx" ON "system_metrics_daily" USING btree ("updated_at");

    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "system_metrics_daily_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_system_metrics_daily_fk" FOREIGN KEY ("system_metrics_daily_id") REFERENCES "public"."system_metrics_daily"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "payload_locked_documents_rels_system_metrics_daily_id_idx" ON "payload_locked_documents_rels" USING btree ("system_metrics_daily_id");

    ALTER TABLE "system_settings" ADD COLUMN "capacity_alert_warn_pct" numeric DEFAULT 80;
    ALTER TABLE "system_settings" ADD COLUMN "capacity_alert_critical_pct" numeric DEFAULT 95;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "system_settings" DROP COLUMN IF EXISTS "capacity_alert_critical_pct";
    ALTER TABLE "system_settings" DROP COLUMN IF EXISTS "capacity_alert_warn_pct";
    DROP INDEX IF EXISTS "payload_locked_documents_rels_system_metrics_daily_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_system_metrics_daily_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "system_metrics_daily_id";
    DROP TABLE IF EXISTS "system_metrics_daily";
  `)
}
