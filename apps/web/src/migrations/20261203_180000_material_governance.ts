import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 平台蓝图阶段 7 第一轮（N7-01 / N7-02）：
// 新增物料类目树（material_categories）、制造商主数据（manufacturers）、物料变更申请（material_change_requests），
// 并在 materials 上新增可选关联列 category_node_id / manufacturer_ref_id（向下兼容存量 7.3 万条物料）
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TYPE "public"."enum_manufacturers_tier" AS ENUM('preferred', 'standard', 'restricted');
    CREATE TYPE "public"."enum_material_change_requests_request_type" AS ENUM('create', 'update', 'deprecate', 'merge');
    CREATE TYPE "public"."enum_material_change_requests_status" AS ENUM('pending', 'approved', 'rejected');

    CREATE TABLE "material_categories" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "code" varchar NOT NULL,
      "name" varchar NOT NULL,
      "parent_id" uuid,
      "description" varchar,
      "parameter_template" jsonb,
      "sort_order" numeric DEFAULT 0,
      "is_active" boolean DEFAULT true,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );

    ALTER TABLE "material_categories"
      ADD CONSTRAINT "material_categories_parent_id_material_categories_id_fk"
      FOREIGN KEY ("parent_id") REFERENCES "public"."material_categories"("id") ON DELETE set null ON UPDATE no action;
    CREATE UNIQUE INDEX "material_categories_code_idx" ON "material_categories" USING btree ("code");
    CREATE INDEX "material_categories_name_idx" ON "material_categories" USING btree ("name");
    CREATE INDEX "material_categories_parent_idx" ON "material_categories" USING btree ("parent_id");
    CREATE INDEX "material_categories_sort_order_idx" ON "material_categories" USING btree ("sort_order");
    CREATE INDEX "material_categories_is_active_idx" ON "material_categories" USING btree ("is_active");
    CREATE INDEX "material_categories_updated_at_idx" ON "material_categories" USING btree ("updated_at");
    CREATE INDEX "material_categories_created_at_idx" ON "material_categories" USING btree ("created_at");

    CREATE TABLE "manufacturers" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "code" varchar NOT NULL,
      "name" varchar NOT NULL,
      "aliases" jsonb,
      "country" varchar,
      "website" varchar,
      "tier" "enum_manufacturers_tier" DEFAULT 'standard' NOT NULL,
      "is_active" boolean DEFAULT true,
      "notes" varchar,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );

    CREATE UNIQUE INDEX "manufacturers_code_idx" ON "manufacturers" USING btree ("code");
    CREATE INDEX "manufacturers_name_idx" ON "manufacturers" USING btree ("name");
    CREATE INDEX "manufacturers_tier_idx" ON "manufacturers" USING btree ("tier");
    CREATE INDEX "manufacturers_is_active_idx" ON "manufacturers" USING btree ("is_active");
    CREATE INDEX "manufacturers_updated_at_idx" ON "manufacturers" USING btree ("updated_at");
    CREATE INDEX "manufacturers_created_at_idx" ON "manufacturers" USING btree ("created_at");

    CREATE TABLE "material_change_requests" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "request_type" "enum_material_change_requests_request_type" NOT NULL,
      "target_material_id" uuid,
      "duplicate_material_id" uuid,
      "proposed_changes" jsonb NOT NULL,
      "reason" varchar NOT NULL,
      "status" "enum_material_change_requests_status" DEFAULT 'pending' NOT NULL,
      "requested_by_id" uuid NOT NULL,
      "decided_by_id" uuid,
      "decided_at" timestamp(3) with time zone,
      "decision_note" varchar,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );

    ALTER TABLE "material_change_requests"
      ADD CONSTRAINT "material_change_requests_target_material_id_materials_id_fk"
      FOREIGN KEY ("target_material_id") REFERENCES "public"."materials"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "material_change_requests"
      ADD CONSTRAINT "material_change_requests_duplicate_material_id_materials_id_fk"
      FOREIGN KEY ("duplicate_material_id") REFERENCES "public"."materials"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "material_change_requests"
      ADD CONSTRAINT "material_change_requests_requested_by_id_users_id_fk"
      FOREIGN KEY ("requested_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "material_change_requests"
      ADD CONSTRAINT "material_change_requests_decided_by_id_users_id_fk"
      FOREIGN KEY ("decided_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    CREATE INDEX "material_change_requests_request_type_idx" ON "material_change_requests" USING btree ("request_type");
    CREATE INDEX "material_change_requests_target_material_idx" ON "material_change_requests" USING btree ("target_material_id");
    CREATE INDEX "material_change_requests_duplicate_material_idx" ON "material_change_requests" USING btree ("duplicate_material_id");
    CREATE INDEX "material_change_requests_status_idx" ON "material_change_requests" USING btree ("status");
    CREATE INDEX "material_change_requests_requested_by_idx" ON "material_change_requests" USING btree ("requested_by_id");
    CREATE INDEX "material_change_requests_decided_by_idx" ON "material_change_requests" USING btree ("decided_by_id");
    CREATE INDEX "material_change_requests_updated_at_idx" ON "material_change_requests" USING btree ("updated_at");
    CREATE INDEX "material_change_requests_created_at_idx" ON "material_change_requests" USING btree ("created_at");

    ALTER TABLE "materials" ADD COLUMN "category_node_id" uuid;
    ALTER TABLE "materials" ADD COLUMN "manufacturer_ref_id" uuid;
    ALTER TABLE "materials"
      ADD CONSTRAINT "materials_category_node_id_material_categories_id_fk"
      FOREIGN KEY ("category_node_id") REFERENCES "public"."material_categories"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "materials"
      ADD CONSTRAINT "materials_manufacturer_ref_id_manufacturers_id_fk"
      FOREIGN KEY ("manufacturer_ref_id") REFERENCES "public"."manufacturers"("id") ON DELETE set null ON UPDATE no action;
    CREATE INDEX "materials_category_node_idx" ON "materials" USING btree ("category_node_id");
    CREATE INDEX "materials_manufacturer_ref_idx" ON "materials" USING btree ("manufacturer_ref_id");

    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "material_categories_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "manufacturers_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "material_change_requests_id" uuid;
    ALTER TABLE "payload_locked_documents_rels"
      ADD CONSTRAINT "payload_locked_documents_rels_material_categories_fk"
      FOREIGN KEY ("material_categories_id") REFERENCES "public"."material_categories"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "payload_locked_documents_rels"
      ADD CONSTRAINT "payload_locked_documents_rels_manufacturers_fk"
      FOREIGN KEY ("manufacturers_id") REFERENCES "public"."manufacturers"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "payload_locked_documents_rels"
      ADD CONSTRAINT "payload_locked_documents_rels_material_change_requests_fk"
      FOREIGN KEY ("material_change_requests_id") REFERENCES "public"."material_change_requests"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "payload_locked_documents_rels_material_categories_id_idx" ON "payload_locked_documents_rels" USING btree ("material_categories_id");
    CREATE INDEX "payload_locked_documents_rels_manufacturers_id_idx" ON "payload_locked_documents_rels" USING btree ("manufacturers_id");
    CREATE INDEX "payload_locked_documents_rels_material_change_requests_i_idx" ON "payload_locked_documents_rels" USING btree ("material_change_requests_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS "payload_locked_documents_rels_material_change_requests_i_idx";
    DROP INDEX IF EXISTS "payload_locked_documents_rels_manufacturers_id_idx";
    DROP INDEX IF EXISTS "payload_locked_documents_rels_material_categories_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_material_change_requests_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_manufacturers_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_material_categories_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "material_change_requests_id";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "manufacturers_id";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "material_categories_id";

    DROP INDEX IF EXISTS "materials_manufacturer_ref_idx";
    DROP INDEX IF EXISTS "materials_category_node_idx";
    ALTER TABLE "materials" DROP CONSTRAINT IF EXISTS "materials_manufacturer_ref_id_manufacturers_id_fk";
    ALTER TABLE "materials" DROP CONSTRAINT IF EXISTS "materials_category_node_id_material_categories_id_fk";
    ALTER TABLE "materials" DROP COLUMN IF EXISTS "manufacturer_ref_id";
    ALTER TABLE "materials" DROP COLUMN IF EXISTS "category_node_id";

    DROP TABLE IF EXISTS "material_change_requests";
    DROP TABLE IF EXISTS "manufacturers";
    DROP TABLE IF EXISTS "material_categories";
    DROP TYPE IF EXISTS "public"."enum_material_change_requests_status";
    DROP TYPE IF EXISTS "public"."enum_material_change_requests_request_type";
    DROP TYPE IF EXISTS "public"."enum_manufacturers_tier";
  `)
}
