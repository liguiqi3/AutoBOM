import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// BOM 导出模板（v0.17.0，对接平台蓝图 N7-03「导出模板与交付包」）：按客户或全局定义多工作表、列映射、
// 字段回退、行过滤与文件名规则。可视化设计与实时预览在工作台 /export-templates，集合对 REST 与后台表单只读
// （写入只经 modules/bom/services/exportTemplates.ts，带 Zod 校验、同范围唯一默认与审计）。

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TYPE "enum_bom_export_templates_status" AS ENUM ('active', 'archived');

    CREATE TABLE "bom_export_templates" (
    	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    	"name" varchar NOT NULL,
    	"code" varchar,
    	"customer_id" uuid,
    	"description" varchar,
    	"is_default" boolean DEFAULT false,
    	"status" "enum_bom_export_templates_status" DEFAULT 'active' NOT NULL,
    	"file_name_pattern" varchar DEFAULT '{bomName}_{template}_{date}',
    	"include_legacy_sheet" boolean DEFAULT false,
    	"include_review_sheet" boolean DEFAULT true,
    	"sheets" jsonb DEFAULT '[]'::jsonb NOT NULL,
    	"created_by_id" uuid,
    	"updated_by_id" uuid,
    	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );

    ALTER TABLE "bom_export_templates" ADD CONSTRAINT "bom_export_templates_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "bom_export_templates" ADD CONSTRAINT "bom_export_templates_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "bom_export_templates" ADD CONSTRAINT "bom_export_templates_updated_by_id_users_id_fk" FOREIGN KEY ("updated_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;

    CREATE INDEX "bom_export_templates_name_idx" ON "bom_export_templates" USING btree ("name");
    CREATE UNIQUE INDEX "bom_export_templates_code_idx" ON "bom_export_templates" USING btree ("code");
    CREATE INDEX "bom_export_templates_customer_idx" ON "bom_export_templates" USING btree ("customer_id");
    CREATE INDEX "bom_export_templates_is_default_idx" ON "bom_export_templates" USING btree ("is_default");
    CREATE INDEX "bom_export_templates_status_idx" ON "bom_export_templates" USING btree ("status");
    CREATE INDEX "bom_export_templates_created_by_idx" ON "bom_export_templates" USING btree ("created_by_id");
    CREATE INDEX "bom_export_templates_updated_by_idx" ON "bom_export_templates" USING btree ("updated_by_id");
    CREATE INDEX "bom_export_templates_updated_at_idx" ON "bom_export_templates" USING btree ("updated_at");
    CREATE INDEX "bom_export_templates_created_at_idx" ON "bom_export_templates" USING btree ("created_at");

    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "bom_export_templates_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_bom_export_templates_fk" FOREIGN KEY ("bom_export_templates_id") REFERENCES "public"."bom_export_templates"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "payload_locked_documents_rels_bom_export_templates_id_idx" ON "payload_locked_documents_rels" USING btree ("bom_export_templates_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS "payload_locked_documents_rels_bom_export_templates_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_bom_export_templates_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "bom_export_templates_id";

    DROP TABLE IF EXISTS "bom_export_templates";
    DROP TYPE IF EXISTS "enum_bom_export_templates_status";
  `)
}
