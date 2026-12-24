import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 物料库的成员与修订历史（清单第 207 节）：
//   1. material_library_members：私有库按成员共享（viewer / importer / manager）；同一个人在一个库里只有一条。成员表与库、账号都级联删除
//   2. material_library_revisions：每成功导入一次、每回滚一次各记一条——修订号、来源文件与哈希、差异摘要与那一版的完整快照
//   3. API 密钥作用域加三个值：customers:write、projects:read、projects:write（枚举只能追加）
//   4. 已经存在的库各回填一条基线修订：修订号是库现在的修订号，快照是它此刻的物料、参数与别名
//      （升级之前导过的库没有历史快照，之后第一次导入或回滚以这条为上一版；新库在第一次导入时由导入任务记修订）
//
// 回退：drop 两张新表与新列；枚举取值删不掉（PostgreSQL 不支持删单个枚举取值），留在类型里
const SNAPSHOT_MATERIALS = `jsonb_build_object(
  'materialCode', m.material_code, 'legacyCode', m.legacy_code, 'normalizedName', m.normalized_name, 'category', m.category,
  'categoryNode', m.category_node_id, 'manufacturer', m.manufacturer, 'manufacturerRef', m.manufacturer_ref_id,
  'manufacturerPN', m.manufacturer_p_n, 'defaultPackage', m.default_package, 'lifecycleStatus', m.lifecycle_status,
  'isActive', m.is_active, 'processCategory', m.process_category, 'packageFamily', m.package_family,
  'processingFeeCodeRaw', m.processing_fee_code_raw, 'processingFeeCodeKey', m.processing_fee_code_key,
  'libraryTotalCost', m.library_total_cost, 'purchaseCost', m.purchase_cost, 'costBasis', m.cost_basis,
  'costRuleVersion', m.cost_rule_version, 'costSplitRuleId', m.cost_split_rule_id, 'costSplitFee', m.cost_split_fee,
  'libraryOrder', m.library_order, 'sourceImportJob', m.source_import_job_id)`

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TYPE "public"."enum_material_library_members_role" AS ENUM ('viewer', 'importer', 'manager');
    CREATE TABLE "material_library_members" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "library_id" uuid NOT NULL,
      "user_id" uuid NOT NULL,
      "role" "public"."enum_material_library_members_role" DEFAULT 'viewer' NOT NULL,
      "added_by_id" uuid,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
    ALTER TABLE "material_library_members" ADD CONSTRAINT "material_library_members_library_id_material_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."material_libraries"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "material_library_members" ADD CONSTRAINT "material_library_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "material_library_members" ADD CONSTRAINT "material_library_members_added_by_id_users_id_fk" FOREIGN KEY ("added_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    CREATE UNIQUE INDEX "library_user_idx" ON "material_library_members" USING btree ("library_id", "user_id");
    CREATE INDEX "material_library_members_library_idx" ON "material_library_members" USING btree ("library_id");
    CREATE INDEX "material_library_members_user_idx" ON "material_library_members" USING btree ("user_id");
    CREATE INDEX "material_library_members_role_idx" ON "material_library_members" USING btree ("role");
    CREATE INDEX "material_library_members_added_by_idx" ON "material_library_members" USING btree ("added_by_id");
    CREATE INDEX "material_library_members_updated_at_idx" ON "material_library_members" USING btree ("updated_at");
    CREATE INDEX "material_library_members_created_at_idx" ON "material_library_members" USING btree ("created_at");

    CREATE TYPE "public"."enum_material_library_revisions_kind" AS ENUM ('import', 'restore');
    CREATE TABLE "material_library_revisions" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "library_id" uuid NOT NULL,
      "revision" numeric NOT NULL,
      "kind" "public"."enum_material_library_revisions_kind" DEFAULT 'import' NOT NULL,
      "restored_from" numeric,
      "import_job_id" uuid,
      "source_hash" varchar,
      "source_filename" varchar,
      "summary" jsonb,
      "snapshot" jsonb,
      "created_by_id" uuid,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
    ALTER TABLE "material_library_revisions" ADD CONSTRAINT "material_library_revisions_library_id_material_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."material_libraries"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "material_library_revisions" ADD CONSTRAINT "material_library_revisions_import_job_id_import_jobs_id_fk" FOREIGN KEY ("import_job_id") REFERENCES "public"."import_jobs"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "material_library_revisions" ADD CONSTRAINT "material_library_revisions_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    CREATE UNIQUE INDEX "library_revision_idx" ON "material_library_revisions" USING btree ("library_id", "revision");
    CREATE INDEX "material_library_revisions_library_idx" ON "material_library_revisions" USING btree ("library_id");
    CREATE INDEX "material_library_revisions_revision_idx" ON "material_library_revisions" USING btree ("revision");
    CREATE INDEX "material_library_revisions_created_by_idx" ON "material_library_revisions" USING btree ("created_by_id");
    CREATE INDEX "material_library_revisions_updated_at_idx" ON "material_library_revisions" USING btree ("updated_at");
    CREATE INDEX "material_library_revisions_created_at_idx" ON "material_library_revisions" USING btree ("created_at");

    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "material_library_members_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_material_library_members_fk" FOREIGN KEY ("material_library_members_id") REFERENCES "public"."material_library_members"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "payload_locked_documents_rels_material_library_members_id_idx" ON "payload_locked_documents_rels" USING btree ("material_library_members_id");
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "material_library_revisions_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_material_library_revisions_fk" FOREIGN KEY ("material_library_revisions_id") REFERENCES "public"."material_library_revisions"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "payload_locked_documents_rels_material_library_revisions_id_idx" ON "payload_locked_documents_rels" USING btree ("material_library_revisions_id");

    ALTER TYPE "public"."enum_api_keys_scopes" ADD VALUE IF NOT EXISTS 'customers:write';
    ALTER TYPE "public"."enum_api_keys_scopes" ADD VALUE IF NOT EXISTS 'projects:read';
    ALTER TYPE "public"."enum_api_keys_scopes" ADD VALUE IF NOT EXISTS 'projects:write';
  `)

  // 已有物料库的基线修订（每个库一条：修订号取库当前的修订号）
  await db.execute(sql.raw(`
    INSERT INTO "material_library_revisions" ("id", "library_id", "revision", "kind", "summary", "snapshot", "created_at", "updated_at")
    SELECT gen_random_uuid(), l."id", COALESCE(l."revision", 1), 'import',
      jsonb_build_object(
        'baseline', true,
        'total', (SELECT count(*) FROM "materials" m WHERE m."library_id" = l."id"),
        'added', 0, 'changed', 0, 'removed', 0,
        'unchanged', (SELECT count(*) FROM "materials" m WHERE m."library_id" = l."id"),
        'changes', jsonb_build_object('added', '[]'::jsonb, 'changed', '[]'::jsonb, 'removed', '[]'::jsonb)
      ),
      jsonb_build_object(
        'materials', COALESCE((SELECT jsonb_agg(${SNAPSHOT_MATERIALS} ORDER BY m."material_code") FROM "materials" m WHERE m."library_id" = l."id"), '[]'::jsonb),
        'parameters', COALESCE((SELECT jsonb_agg(jsonb_build_object(
            'materialCode', m."material_code", 'category', p."category", 'package', p."package", 'packageKey', p."package_key",
            'capacitance', p."capacitance", 'resistance', p."resistance", 'tolerance', p."tolerance", 'voltage', p."voltage",
            'power', p."power", 'inductance', p."inductance", 'frequency', p."frequency", 'temperature', p."temperature",
            'extraParameters', p."extra_parameters") ORDER BY m."material_code")
          FROM "material_parameters" p JOIN "materials" m ON m."id" = p."material_id" WHERE p."library_id" = l."id"), '[]'::jsonb),
        'aliases', COALESCE((SELECT jsonb_agg(jsonb_build_object(
            'materialCode', m."material_code", 'aliasType', a."alias_type", 'aliasValue', a."alias_value",
            'vendorName', a."vendor_name", 'isPrimary', a."is_primary") ORDER BY m."material_code", a."alias_value")
          FROM "material_aliases" a JOIN "materials" m ON m."id" = a."material_id" WHERE a."library_id" = l."id"), '[]'::jsonb)
      ),
      now(), now()
    FROM "material_libraries" l
    WHERE NOT EXISTS (SELECT 1 FROM "material_library_revisions" r WHERE r."library_id" = l."id");
  `))
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS "payload_locked_documents_rels_material_library_revisions_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_material_library_revisions_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "material_library_revisions_id";
    DROP INDEX IF EXISTS "payload_locked_documents_rels_material_library_members_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_material_library_members_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "material_library_members_id";
    DROP TABLE IF EXISTS "material_library_revisions";
    DROP TYPE IF EXISTS "public"."enum_material_library_revisions_kind";
    DROP TABLE IF EXISTS "material_library_members";
    DROP TYPE IF EXISTS "public"."enum_material_library_members_role";
  `)
}
