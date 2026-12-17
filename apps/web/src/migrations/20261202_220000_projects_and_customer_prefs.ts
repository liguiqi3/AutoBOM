import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 蓝图阶段 5（N5-01 项目与客户偏好）：
// 1. 新建 projects 集合表与 enum_projects_status，把同一客户同一机型下的 BOM 串成主线；
// 2. customers 新增客户偏好字段（首选导出模板、首选匹配方案、替代料策略、优选品牌数组表）；
// 3. bom_files 新增 project_id 外键（保留 project_name 兼容冗余）。
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TYPE "public"."enum_projects_status" AS ENUM('active', 'on_hold', 'archived');
    CREATE TYPE "public"."enum_customers_substitute_policy" AS ENUM('allow', 'require_approval', 'strict_pn');

    CREATE TABLE "projects" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "name" varchar NOT NULL,
      "code" varchar NOT NULL,
      "customer_id" uuid NOT NULL,
      "status" "enum_projects_status" DEFAULT 'active' NOT NULL,
      "notes" varchar,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );

    CREATE TABLE "customers_preferred_manufacturers" (
      "_order" integer NOT NULL,
      "_parent_id" uuid NOT NULL,
      "id" varchar PRIMARY KEY NOT NULL,
      "value" varchar NOT NULL
    );

    ALTER TABLE "customers" ADD COLUMN "preferred_export_template_id" uuid;
    ALTER TABLE "customers" ADD COLUMN "preferred_matching_profile_id" uuid;
    ALTER TABLE "customers" ADD COLUMN "substitute_policy" "enum_customers_substitute_policy" DEFAULT 'allow';

    ALTER TABLE "bom_files" ADD COLUMN "project_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "projects_id" uuid;

    ALTER TABLE "projects"
      ADD CONSTRAINT "projects_customer_id_customers_id_fk"
      FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;

    ALTER TABLE "customers_preferred_manufacturers"
      ADD CONSTRAINT "customers_preferred_manufacturers_parent_id_fk"
      FOREIGN KEY ("_parent_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;

    ALTER TABLE "customers"
      ADD CONSTRAINT "customers_preferred_export_template_id_bom_export_t_f1767398_fk"
      FOREIGN KEY ("preferred_export_template_id") REFERENCES "public"."bom_export_templates"("id") ON DELETE set null ON UPDATE no action;

    ALTER TABLE "customers"
      ADD CONSTRAINT "customers_preferred_matching_profile_id_matching_profiles_id_fk"
      FOREIGN KEY ("preferred_matching_profile_id") REFERENCES "public"."matching_profiles"("id") ON DELETE set null ON UPDATE no action;

    ALTER TABLE "bom_files"
      ADD CONSTRAINT "bom_files_project_id_projects_id_fk"
      FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;

    ALTER TABLE "payload_locked_documents_rels"
      ADD CONSTRAINT "payload_locked_documents_rels_projects_fk"
      FOREIGN KEY ("projects_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;

    CREATE INDEX "projects_name_idx" ON "projects" USING btree ("name");
    CREATE INDEX "projects_code_idx" ON "projects" USING btree ("code");
    CREATE INDEX "projects_customer_idx" ON "projects" USING btree ("customer_id");
    CREATE INDEX "projects_status_idx" ON "projects" USING btree ("status");
    CREATE INDEX "projects_updated_at_idx" ON "projects" USING btree ("updated_at");
    CREATE INDEX "projects_created_at_idx" ON "projects" USING btree ("created_at");

    CREATE INDEX "customers_preferred_manufacturers_order_idx" ON "customers_preferred_manufacturers" USING btree ("_order");
    CREATE INDEX "customers_preferred_manufacturers_parent_id_idx" ON "customers_preferred_manufacturers" USING btree ("_parent_id");

    CREATE INDEX "customers_preferred_export_template_idx" ON "customers" USING btree ("preferred_export_template_id");
    CREATE INDEX "customers_preferred_matching_profile_idx" ON "customers" USING btree ("preferred_matching_profile_id");

    CREATE INDEX "bom_files_project_idx" ON "bom_files" USING btree ("project_id");
    CREATE INDEX "payload_locked_documents_rels_projects_id_idx" ON "payload_locked_documents_rels" USING btree ("projects_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS "payload_locked_documents_rels_projects_id_idx";
    DROP INDEX IF EXISTS "bom_files_project_idx";
    DROP INDEX IF EXISTS "customers_preferred_matching_profile_idx";
    DROP INDEX IF EXISTS "customers_preferred_export_template_idx";
    DROP INDEX IF EXISTS "customers_preferred_manufacturers_parent_id_idx";
    DROP INDEX IF EXISTS "customers_preferred_manufacturers_order_idx";
    DROP INDEX IF EXISTS "projects_created_at_idx";
    DROP INDEX IF EXISTS "projects_updated_at_idx";
    DROP INDEX IF EXISTS "projects_status_idx";
    DROP INDEX IF EXISTS "projects_customer_idx";
    DROP INDEX IF EXISTS "projects_code_idx";
    DROP INDEX IF EXISTS "projects_name_idx";

    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_projects_fk";
    ALTER TABLE "bom_files" DROP CONSTRAINT IF EXISTS "bom_files_project_id_projects_id_fk";
    ALTER TABLE "customers" DROP CONSTRAINT IF EXISTS "customers_preferred_matching_profile_id_matching_profiles_id_fk";
    ALTER TABLE "customers" DROP CONSTRAINT IF EXISTS "customers_preferred_export_template_id_bom_export_t_f1767398_fk";
    ALTER TABLE "customers_preferred_manufacturers" DROP CONSTRAINT IF EXISTS "customers_preferred_manufacturers_parent_id_fk";
    ALTER TABLE "projects" DROP CONSTRAINT IF EXISTS "projects_customer_id_customers_id_fk";

    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "projects_id";
    ALTER TABLE "bom_files" DROP COLUMN IF EXISTS "project_id";
    ALTER TABLE "customers" DROP COLUMN IF EXISTS "substitute_policy";
    ALTER TABLE "customers" DROP COLUMN IF EXISTS "preferred_matching_profile_id";
    ALTER TABLE "customers" DROP COLUMN IF EXISTS "preferred_export_template_id";

    DROP TABLE IF EXISTS "customers_preferred_manufacturers" CASCADE;
    DROP TABLE IF EXISTS "projects" CASCADE;

    DROP TYPE IF EXISTS "public"."enum_customers_substitute_policy";
    DROP TYPE IF EXISTS "public"."enum_projects_status";
  `)
}
