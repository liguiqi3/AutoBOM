import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 平台系统设置全局表（平台蓝图 4.10 / N6-02）：system-settings Global，支持后台配置与变更审计。

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE "system_settings" (
    	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    	"site_name" varchar DEFAULT 'AutoBOM',
    	"default_review_sla_hours" numeric DEFAULT 0,
    	"notification_retention_days" numeric DEFAULT 90,
    	"enable_self_registration" boolean DEFAULT true,
    	"enable_auto_carry_over" boolean DEFAULT true,
    	"enable_im_notifications" boolean DEFAULT true,
    	"maintenance_notice" varchar,
    	"updated_at" timestamp(3) with time zone,
    	"created_at" timestamp(3) with time zone
    );
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP TABLE IF EXISTS "system_settings";
  `)
}
