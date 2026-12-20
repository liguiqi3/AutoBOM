import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 加工费规则库（清单第 197 节，版本 v2.26.0 主体）的结构：
//   processing_fee_lists        加工费规则库的版本（draft / active / archived；同一时间只有一个 active 的部分唯一索引在下面）
//   processing_fee_code_maps    工作簿「加工费用代码」的人工映射（fee_code_key 唯一）
// 另加两个权限点的枚举值（fees.read / fees.manage；权限补进内置角色是下一条迁移，枚举新值与数据修正拆两条），
// 以及报价单带上加工费与新计价差异的几列（明细上加工费与可制造性调整的单价与行金额、行上的解析结果、汇总里的两个合计与评审结果）。
// 计价记录（quotation_revisions）的合计与明细都在 jsonb 里，不用改表。
// 照 Payload 按配置推送出来的样子手写（参照 20261130_090000_quotation 的写法；按名字序排在物料成本字段的 20261221_010000_material_cost_fields 之后——两条迁移互不依赖）；没有存量数据要回填——
// 报价单上新的几列可空，旧的报价单读出来就是「没有加工费」（汇总里是 0）。

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TYPE "enum_roles_permissions" ADD VALUE IF NOT EXISTS 'fees.read';
    ALTER TYPE "enum_roles_permissions" ADD VALUE IF NOT EXISTS 'fees.manage';

    CREATE TYPE "enum_processing_fee_lists_status" AS ENUM ('draft', 'active', 'archived');
    CREATE TYPE "enum_processing_fee_lists_source" AS ENUM ('generated', 'referenced', 'manual', 'import');

    CREATE TABLE "processing_fee_lists" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "version" varchar NOT NULL,
      "status" enum_processing_fee_lists_status DEFAULT 'draft' NOT NULL,
      "note" varchar,
      "source" enum_processing_fee_lists_source DEFAULT 'manual' NOT NULL,
      "sources" jsonb,
      "base_fees" jsonb,
      "dfm_checks" jsonb,
      "uplift" jsonb,
      "published_at" timestamp(3) with time zone,
      "published_by_id" uuid,
      "created_from_id" uuid,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
    CREATE TABLE "processing_fee_code_maps" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "fee_code_key" varchar NOT NULL,
      "rule_id" varchar DEFAULT '',
      "note" varchar,
      "mapped_by_id" uuid,
      "mapped_at" timestamp(3) with time zone,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );

    ALTER TABLE "processing_fee_lists" ADD CONSTRAINT "processing_fee_lists_published_by_id_users_id_fk" FOREIGN KEY ("published_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "processing_fee_lists" ADD CONSTRAINT "processing_fee_lists_created_from_id_processing_fee_lists_id_fk" FOREIGN KEY ("created_from_id") REFERENCES "public"."processing_fee_lists"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "processing_fee_code_maps" ADD CONSTRAINT "processing_fee_code_maps_mapped_by_id_users_id_fk" FOREIGN KEY ("mapped_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;

    CREATE UNIQUE INDEX "processing_fee_lists_version_idx" ON "processing_fee_lists" USING btree ("version");
    CREATE INDEX "processing_fee_lists_status_idx" ON "processing_fee_lists" USING btree ("status");
    CREATE INDEX "processing_fee_lists_source_idx" ON "processing_fee_lists" USING btree ("source");
    CREATE INDEX "processing_fee_lists_published_by_idx" ON "processing_fee_lists" USING btree ("published_by_id");
    CREATE INDEX "processing_fee_lists_created_from_idx" ON "processing_fee_lists" USING btree ("created_from_id");
    CREATE INDEX "processing_fee_lists_updated_at_idx" ON "processing_fee_lists" USING btree ("updated_at");
    CREATE INDEX "processing_fee_lists_created_at_idx" ON "processing_fee_lists" USING btree ("created_at");
    CREATE UNIQUE INDEX "processing_fee_code_maps_fee_code_key_idx" ON "processing_fee_code_maps" USING btree ("fee_code_key");
    CREATE INDEX "processing_fee_code_maps_rule_id_idx" ON "processing_fee_code_maps" USING btree ("rule_id");
    CREATE INDEX "processing_fee_code_maps_mapped_by_idx" ON "processing_fee_code_maps" USING btree ("mapped_by_id");
    CREATE INDEX "processing_fee_code_maps_updated_at_idx" ON "processing_fee_code_maps" USING btree ("updated_at");
    CREATE INDEX "processing_fee_code_maps_created_at_idx" ON "processing_fee_code_maps" USING btree ("created_at");
    -- 同一时间只有一个现行版本（服务在发布时切换，这里是兜底）：partial unique index
    CREATE UNIQUE INDEX "processing_fee_lists_active_idx" ON "processing_fee_lists" USING btree ((true)) WHERE "status" = 'active';

    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "processing_fee_lists_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "processing_fee_code_maps_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_processing_fee_lists_fk" FOREIGN KEY ("processing_fee_lists_id") REFERENCES "public"."processing_fee_lists"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_processing_fee_code_maps_fk" FOREIGN KEY ("processing_fee_code_maps_id") REFERENCES "public"."processing_fee_code_maps"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "payload_locked_documents_rels_processing_fee_lists_id_idx" ON "payload_locked_documents_rels" USING btree ("processing_fee_lists_id");
    CREATE INDEX "payload_locked_documents_rels_processing_fee_code_maps_i_idx" ON "payload_locked_documents_rels" USING btree ("processing_fee_code_maps_id");

    -- 报价单带上加工费与可制造性评审（明细行上的单价与行金额、解析结果；汇总里的两个合计与评审结果）
    ALTER TABLE "quotations" ADD COLUMN "processing_fee_total" numeric;
    ALTER TABLE "quotations" ADD COLUMN "dfm_adjustment_total" numeric;
    ALTER TABLE "quotations" ADD COLUMN "dfm_review" jsonb;
    ALTER TABLE "quotations_items" ADD COLUMN "processing_fee_per_piece" numeric;
    ALTER TABLE "quotations_items" ADD COLUMN "dfm_adjustment_per_piece" numeric;
    ALTER TABLE "quotations_items" ADD COLUMN "processing_fee_extended" numeric;
    ALTER TABLE "quotations_items" ADD COLUMN "dfm_extended" numeric;
    ALTER TABLE "quotations_items" ADD COLUMN "fee_status" varchar;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "quotations_items" DROP COLUMN IF EXISTS "fee_status";
    ALTER TABLE "quotations_items" DROP COLUMN IF EXISTS "dfm_extended";
    ALTER TABLE "quotations_items" DROP COLUMN IF EXISTS "processing_fee_extended";
    ALTER TABLE "quotations_items" DROP COLUMN IF EXISTS "dfm_adjustment_per_piece";
    ALTER TABLE "quotations_items" DROP COLUMN IF EXISTS "processing_fee_per_piece";
    ALTER TABLE "quotations" DROP COLUMN IF EXISTS "dfm_review";
    ALTER TABLE "quotations" DROP COLUMN IF EXISTS "dfm_adjustment_total";
    ALTER TABLE "quotations" DROP COLUMN IF EXISTS "processing_fee_total";

    DROP INDEX IF EXISTS "payload_locked_documents_rels_processing_fee_code_maps_i_idx";
    DROP INDEX IF EXISTS "payload_locked_documents_rels_processing_fee_lists_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_processing_fee_code_maps_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_processing_fee_lists_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "processing_fee_code_maps_id";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "processing_fee_lists_id";

    DROP INDEX IF EXISTS "processing_fee_lists_active_idx";
    DROP TABLE IF EXISTS "processing_fee_code_maps";
    DROP TABLE IF EXISTS "processing_fee_lists";
    DROP TYPE IF EXISTS "enum_processing_fee_lists_source";
    DROP TYPE IF EXISTS "enum_processing_fee_lists_status";
    -- 权限枚举的值不在这里删（PostgreSQL 的 ALTER TYPE 没有 DROP VALUE；down 只删数据，见下一条迁移的 down）
  `)
}
