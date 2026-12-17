import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 平台蓝图阶段 7 第二轮（收官，N7-03 + N7-04）：
// 新增交付台账（delivery_records）与定时报表配置（scheduled_reports）两张表
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TYPE "public"."enum_delivery_records_status" AS ENUM('generated', 'delivered', 'revoked');
    CREATE TYPE "public"."enum_scheduled_reports_report_type" AS ENUM('operations', 'quality', 'reviewers', 'comprehensive');

    CREATE TABLE "delivery_records" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "delivery_no" varchar NOT NULL,
      "bom_file_id" uuid NOT NULL,
      "customer_id" uuid NOT NULL,
      "project_id" uuid,
      "export_template_id" uuid,
      "package_file_id" uuid NOT NULL,
      "status" "enum_delivery_records_status" DEFAULT 'generated' NOT NULL,
      "summary" jsonb,
      "delivered_by_id" uuid NOT NULL,
      "recipient" varchar,
      "notes" varchar,
      "delivered_at" timestamp(3) with time zone NOT NULL,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );

    ALTER TABLE "delivery_records"
      ADD CONSTRAINT "delivery_records_bom_file_id_bom_files_id_fk"
      FOREIGN KEY ("bom_file_id") REFERENCES "public"."bom_files"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "delivery_records"
      ADD CONSTRAINT "delivery_records_customer_id_customers_id_fk"
      FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "delivery_records"
      ADD CONSTRAINT "delivery_records_project_id_projects_id_fk"
      FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "delivery_records"
      ADD CONSTRAINT "delivery_records_export_template_id_bom_export_templates_id_fk"
      FOREIGN KEY ("export_template_id") REFERENCES "public"."bom_export_templates"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "delivery_records"
      ADD CONSTRAINT "delivery_records_package_file_id_stored_files_id_fk"
      FOREIGN KEY ("package_file_id") REFERENCES "public"."stored_files"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "delivery_records"
      ADD CONSTRAINT "delivery_records_delivered_by_id_users_id_fk"
      FOREIGN KEY ("delivered_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;

    CREATE UNIQUE INDEX "delivery_records_delivery_no_idx" ON "delivery_records" USING btree ("delivery_no");
    CREATE INDEX "delivery_records_bom_file_idx" ON "delivery_records" USING btree ("bom_file_id");
    CREATE INDEX "delivery_records_customer_idx" ON "delivery_records" USING btree ("customer_id");
    CREATE INDEX "delivery_records_project_idx" ON "delivery_records" USING btree ("project_id");
    CREATE INDEX "delivery_records_export_template_idx" ON "delivery_records" USING btree ("export_template_id");
    CREATE INDEX "delivery_records_package_file_idx" ON "delivery_records" USING btree ("package_file_id");
    CREATE INDEX "delivery_records_status_idx" ON "delivery_records" USING btree ("status");
    CREATE INDEX "delivery_records_delivered_by_idx" ON "delivery_records" USING btree ("delivered_by_id");
    CREATE INDEX "delivery_records_delivered_at_idx" ON "delivery_records" USING btree ("delivered_at");
    CREATE INDEX "delivery_records_updated_at_idx" ON "delivery_records" USING btree ("updated_at");
    CREATE INDEX "delivery_records_created_at_idx" ON "delivery_records" USING btree ("created_at");

    CREATE TABLE "scheduled_reports" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "name" varchar NOT NULL,
      "report_type" "enum_scheduled_reports_report_type" DEFAULT 'comprehensive' NOT NULL,
      "cron_expression" varchar DEFAULT '0 9 * * 1' NOT NULL,
      "window_days" numeric DEFAULT 30 NOT NULL,
      "customer_id" uuid,
      "recipients" jsonb,
      "notify_im" boolean DEFAULT false,
      "is_active" boolean DEFAULT true,
      "last_run_at" timestamp(3) with time zone,
      "last_run_summary" jsonb,
      "created_by_id" uuid,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );

    ALTER TABLE "scheduled_reports"
      ADD CONSTRAINT "scheduled_reports_customer_id_customers_id_fk"
      FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "scheduled_reports"
      ADD CONSTRAINT "scheduled_reports_created_by_id_users_id_fk"
      FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;

    CREATE INDEX "scheduled_reports_name_idx" ON "scheduled_reports" USING btree ("name");
    CREATE INDEX "scheduled_reports_report_type_idx" ON "scheduled_reports" USING btree ("report_type");
    CREATE INDEX "scheduled_reports_customer_idx" ON "scheduled_reports" USING btree ("customer_id");
    CREATE INDEX "scheduled_reports_is_active_idx" ON "scheduled_reports" USING btree ("is_active");
    CREATE INDEX "scheduled_reports_created_by_idx" ON "scheduled_reports" USING btree ("created_by_id");
    CREATE INDEX "scheduled_reports_updated_at_idx" ON "scheduled_reports" USING btree ("updated_at");
    CREATE INDEX "scheduled_reports_created_at_idx" ON "scheduled_reports" USING btree ("created_at");

    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "delivery_records_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "scheduled_reports_id" uuid;
    ALTER TABLE "payload_locked_documents_rels"
      ADD CONSTRAINT "payload_locked_documents_rels_delivery_records_fk"
      FOREIGN KEY ("delivery_records_id") REFERENCES "public"."delivery_records"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "payload_locked_documents_rels"
      ADD CONSTRAINT "payload_locked_documents_rels_scheduled_reports_fk"
      FOREIGN KEY ("scheduled_reports_id") REFERENCES "public"."scheduled_reports"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "payload_locked_documents_rels_delivery_records_id_idx" ON "payload_locked_documents_rels" USING btree ("delivery_records_id");
    CREATE INDEX "payload_locked_documents_rels_scheduled_reports_id_idx" ON "payload_locked_documents_rels" USING btree ("scheduled_reports_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS "payload_locked_documents_rels_scheduled_reports_id_idx";
    DROP INDEX IF EXISTS "payload_locked_documents_rels_delivery_records_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_scheduled_reports_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_delivery_records_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "scheduled_reports_id";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "delivery_records_id";

    DROP TABLE IF EXISTS "scheduled_reports";
    DROP TABLE IF EXISTS "delivery_records";
    DROP TYPE IF EXISTS "public"."enum_scheduled_reports_report_type";
    DROP TYPE IF EXISTS "public"."enum_delivery_records_status";
  `)
}
