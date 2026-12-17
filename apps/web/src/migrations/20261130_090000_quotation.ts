import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 成本与报价（平台蓝图 4.11、阶段 9 第一轮）的结构：
//   price_lists            价格表（供应商价 / 客户价；一张表一种币种、一段生效期）
//   price_items            价格条目（阶梯价在 price_items_tiers）
//   exchange_rates         汇率（1 外币 = 多少人民币，按生效日期）
//   quotation_profiles     客户的商务条款（币种、加价率、税率、有效期、协议价格表）
//   quotations             报价单（明细是数组 quotations_items：算出来的结果，草稿可重新计价；历次导出是数组 quotations_export_history）
//   quotation_runs         批量报价任务（Worker 在 quotation-queue 上处理，进度写回这里）
// 另加五个权限点（prices.read / prices.manage / quotes.read / quotes.create / quotes.issue）的枚举值，以及报价单号用的序列。
// 权限补进内置角色是下一条迁移（枚举新值与数据修正拆两条）。照 Payload 按配置推送出来的结构手写
// （一次性的 ddl-dump.sh 导出），之后用 push-vs-migrate.sh 逐项比对过

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TYPE "enum_roles_permissions" ADD VALUE IF NOT EXISTS 'prices.read';
    ALTER TYPE "enum_roles_permissions" ADD VALUE IF NOT EXISTS 'prices.manage';
    ALTER TYPE "enum_roles_permissions" ADD VALUE IF NOT EXISTS 'quotes.read';
    ALTER TYPE "enum_roles_permissions" ADD VALUE IF NOT EXISTS 'quotes.create';
    ALTER TYPE "enum_roles_permissions" ADD VALUE IF NOT EXISTS 'quotes.issue';

    CREATE TYPE "enum_price_lists_kind" AS ENUM ('supplier', 'customer');
    CREATE TYPE "enum_price_lists_currency" AS ENUM ('CNY', 'USD', 'EUR', 'HKD', 'JPY', 'GBP');
    CREATE TYPE "enum_price_lists_status" AS ENUM ('draft', 'active', 'archived');
    CREATE TYPE "enum_price_lists_source" AS ENUM ('manual', 'import', 'mock');
    CREATE TYPE "enum_exchange_rates_currency" AS ENUM ('USD', 'EUR', 'HKD', 'JPY', 'GBP');
    CREATE TYPE "enum_exchange_rates_source" AS ENUM ('manual', 'import', 'mock');
    CREATE TYPE "enum_quotation_profiles_currency" AS ENUM ('CNY', 'USD', 'EUR', 'HKD', 'JPY', 'GBP');
    CREATE TYPE "enum_quotation_runs_status" AS ENUM ('queued', 'running', 'completed', 'failed');
    CREATE TYPE "enum_quotations_status" AS ENUM ('draft', 'issued', 'accepted', 'rejected', 'voided');
    CREATE TYPE "enum_quotations_currency" AS ENUM ('CNY', 'USD', 'EUR', 'HKD', 'JPY', 'GBP');
    CREATE TYPE "enum_quotations_items_pricing_status" AS ENUM ('priced', 'customer_priced', 'no_price', 'unmatched');
    CREATE TYPE "enum_quotations_export_history_audience" AS ENUM ('internal', 'customer');

    -- 报价单号：QT-<年份>-<五位序号>，序号取自这个全局序列，并发时不会重号
    CREATE SEQUENCE "quotation_number_seq" START 1;

    CREATE TABLE "price_lists" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "code" varchar NOT NULL,
      "name" varchar NOT NULL,
      "kind" enum_price_lists_kind DEFAULT 'supplier' NOT NULL,
      "supplier" varchar,
      "customer_id" uuid,
      "currency" enum_price_lists_currency DEFAULT 'CNY' NOT NULL,
      "effective_from" timestamp(3) with time zone,
      "effective_to" timestamp(3) with time zone,
      "status" enum_price_lists_status DEFAULT 'active' NOT NULL,
      "source" enum_price_lists_source DEFAULT 'manual',
      "notes" varchar,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
    CREATE TABLE "price_items" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "price_list_id" uuid NOT NULL,
      "material_id" uuid,
      "material_code" varchar,
      "manufacturer_p_n" varchar,
      "unit" varchar DEFAULT 'PCS',
      "moq" numeric,
      "lead_time_days" numeric,
      "effective_from" timestamp(3) with time zone,
      "effective_to" timestamp(3) with time zone,
      "notes" varchar,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
    CREATE TABLE "price_items_tiers" (
      "_order" integer NOT NULL,
      "_parent_id" uuid NOT NULL,
      "id" varchar PRIMARY KEY NOT NULL,
      "min_qty" numeric NOT NULL,
      "unit_price" numeric NOT NULL
    );
    CREATE TABLE "exchange_rates" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "currency" enum_exchange_rates_currency NOT NULL,
      "rate" numeric NOT NULL,
      "effective_on" timestamp(3) with time zone NOT NULL,
      "source" enum_exchange_rates_source DEFAULT 'manual',
      "notes" varchar,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
    CREATE TABLE "quotation_profiles" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "customer_id" uuid NOT NULL,
      "currency" enum_quotation_profiles_currency DEFAULT 'CNY' NOT NULL,
      "markup_pct" numeric DEFAULT 15 NOT NULL,
      "tax_rate_pct" numeric DEFAULT 13 NOT NULL,
      "validity_days" numeric DEFAULT 30 NOT NULL,
      "incoterm" varchar,
      "payment_terms" varchar,
      "price_list_id" uuid,
      "notes" varchar,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
    CREATE TABLE "quotations" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "quote_no" varchar NOT NULL,
      "customer_id" uuid NOT NULL,
      "bom_file_id" uuid NOT NULL,
      "project" varchar,
      "status" enum_quotations_status DEFAULT 'draft' NOT NULL,
      "currency" enum_quotations_currency DEFAULT 'CNY' NOT NULL,
      "markup_pct" numeric NOT NULL,
      "tax_rate_pct" numeric NOT NULL,
      "valid_until" timestamp(3) with time zone,
      "rate_date" timestamp(3) with time zone,
      "exchange_rates" jsonb,
      "incoterm" varchar,
      "payment_terms" varchar,
      "item_count" numeric DEFAULT 0,
      "open_rows" numeric DEFAULT 0,
      "no_price_count" numeric DEFAULT 0,
      "unmatched_count" numeric DEFAULT 0,
      "material_cost" numeric,
      "subtotal" numeric,
      "tax_amount" numeric,
      "total_amount" numeric,
      "margin_pct" numeric,
      "summary" jsonb,
      "priced_at" timestamp(3) with time zone,
      "issued_at" timestamp(3) with time zone,
      "decided_at" timestamp(3) with time zone,
      "created_by_id" uuid,
      "export_file_id" uuid,
      "exported_at" timestamp(3) with time zone,
      "notes" varchar,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
    CREATE TABLE "quotations_items" (
      "_order" integer NOT NULL,
      "_parent_id" uuid NOT NULL,
      "id" varchar PRIMARY KEY NOT NULL,
      "line_no" numeric NOT NULL,
      "bom_row_id" uuid,
      "refdes" varchar,
      "description" varchar,
      "customer_part_number" varchar,
      "material_id" uuid,
      "material_code" varchar,
      "manufacturer_p_n" varchar,
      "manufacturer" varchar,
      "category" varchar,
      "qty" numeric NOT NULL,
      "pricing_status" enum_quotations_items_pricing_status DEFAULT 'no_price' NOT NULL,
      "price_list_id" uuid,
      "price_item_id" uuid,
      "price_list_code" varchar,
      "price_list_name" varchar,
      "source_currency" varchar,
      "source_unit_price" numeric,
      "tier_qty" numeric,
      "unit_cost" numeric,
      "unit_price" numeric,
      "cost_extended" numeric,
      "extended_price" numeric,
      "flags" jsonb,
      "alternatives" jsonb,
      "substitutes" jsonb
    );
    CREATE TABLE "quotations_export_history" (
      "_order" integer NOT NULL,
      "_parent_id" uuid NOT NULL,
      "id" varchar PRIMARY KEY NOT NULL,
      "file_id" uuid NOT NULL,
      "audience" enum_quotations_export_history_audience NOT NULL,
      "exported_at" timestamp(3) with time zone NOT NULL,
      "exported_by_id" uuid
    );
    CREATE TABLE "quotation_runs" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "status" enum_quotation_runs_status DEFAULT 'queued' NOT NULL,
      "customer_id" uuid,
      "scope" jsonb,
      "total" numeric DEFAULT 0,
      "done" numeric DEFAULT 0,
      "failed" numeric DEFAULT 0,
      "results" jsonb,
      "error_message" varchar,
      "triggered_by_id" uuid,
      "started_at" timestamp(3) with time zone,
      "finished_at" timestamp(3) with time zone,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );

    ALTER TABLE "price_lists" ADD CONSTRAINT "price_lists_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "price_items" ADD CONSTRAINT "price_items_price_list_id_price_lists_id_fk" FOREIGN KEY ("price_list_id") REFERENCES "public"."price_lists"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "price_items" ADD CONSTRAINT "price_items_material_id_materials_id_fk" FOREIGN KEY ("material_id") REFERENCES "public"."materials"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "price_items_tiers" ADD CONSTRAINT "price_items_tiers_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."price_items"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "quotation_profiles" ADD CONSTRAINT "quotation_profiles_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "quotation_profiles" ADD CONSTRAINT "quotation_profiles_price_list_id_price_lists_id_fk" FOREIGN KEY ("price_list_id") REFERENCES "public"."price_lists"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "quotation_runs" ADD CONSTRAINT "quotation_runs_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "quotation_runs" ADD CONSTRAINT "quotation_runs_triggered_by_id_users_id_fk" FOREIGN KEY ("triggered_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "quotations" ADD CONSTRAINT "quotations_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "quotations" ADD CONSTRAINT "quotations_bom_file_id_bom_files_id_fk" FOREIGN KEY ("bom_file_id") REFERENCES "public"."bom_files"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "quotations" ADD CONSTRAINT "quotations_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "quotations" ADD CONSTRAINT "quotations_export_file_id_stored_files_id_fk" FOREIGN KEY ("export_file_id") REFERENCES "public"."stored_files"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "quotations_items" ADD CONSTRAINT "quotations_items_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."quotations"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "quotations_items" ADD CONSTRAINT "quotations_items_bom_row_id_bom_rows_id_fk" FOREIGN KEY ("bom_row_id") REFERENCES "public"."bom_rows"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "quotations_items" ADD CONSTRAINT "quotations_items_material_id_materials_id_fk" FOREIGN KEY ("material_id") REFERENCES "public"."materials"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "quotations_items" ADD CONSTRAINT "quotations_items_price_list_id_price_lists_id_fk" FOREIGN KEY ("price_list_id") REFERENCES "public"."price_lists"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "quotations_items" ADD CONSTRAINT "quotations_items_price_item_id_price_items_id_fk" FOREIGN KEY ("price_item_id") REFERENCES "public"."price_items"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "quotations_export_history" ADD CONSTRAINT "quotations_export_history_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."quotations"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "quotations_export_history" ADD CONSTRAINT "quotations_export_history_file_id_stored_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."stored_files"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "quotations_export_history" ADD CONSTRAINT "quotations_export_history_exported_by_id_users_id_fk" FOREIGN KEY ("exported_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;

    CREATE UNIQUE INDEX "price_lists_code_idx" ON "price_lists" USING btree ("code");
    CREATE INDEX "price_lists_name_idx" ON "price_lists" USING btree ("name");
    CREATE INDEX "price_lists_kind_idx" ON "price_lists" USING btree ("kind");
    CREATE INDEX "price_lists_supplier_idx" ON "price_lists" USING btree ("supplier");
    CREATE INDEX "price_lists_customer_idx" ON "price_lists" USING btree ("customer_id");
    CREATE INDEX "price_lists_currency_idx" ON "price_lists" USING btree ("currency");
    CREATE INDEX "price_lists_status_idx" ON "price_lists" USING btree ("status");
    CREATE INDEX "price_lists_source_idx" ON "price_lists" USING btree ("source");
    CREATE INDEX "price_lists_updated_at_idx" ON "price_lists" USING btree ("updated_at");
    CREATE INDEX "price_lists_created_at_idx" ON "price_lists" USING btree ("created_at");
    CREATE INDEX "price_items_price_list_idx" ON "price_items" USING btree ("price_list_id");
    CREATE INDEX "price_items_material_idx" ON "price_items" USING btree ("material_id");
    CREATE INDEX "price_items_material_code_idx" ON "price_items" USING btree ("material_code");
    CREATE INDEX "price_items_manufacturer_p_n_idx" ON "price_items" USING btree ("manufacturer_p_n");
    CREATE INDEX "price_items_updated_at_idx" ON "price_items" USING btree ("updated_at");
    CREATE INDEX "price_items_created_at_idx" ON "price_items" USING btree ("created_at");
    CREATE INDEX "price_items_tiers_order_idx" ON "price_items_tiers" USING btree ("_order");
    CREATE INDEX "price_items_tiers_parent_id_idx" ON "price_items_tiers" USING btree ("_parent_id");
    CREATE INDEX "exchange_rates_currency_idx" ON "exchange_rates" USING btree ("currency");
    CREATE INDEX "exchange_rates_effective_on_idx" ON "exchange_rates" USING btree ("effective_on");
    CREATE INDEX "exchange_rates_updated_at_idx" ON "exchange_rates" USING btree ("updated_at");
    CREATE INDEX "exchange_rates_created_at_idx" ON "exchange_rates" USING btree ("created_at");
    CREATE UNIQUE INDEX "quotation_profiles_customer_idx" ON "quotation_profiles" USING btree ("customer_id");
    CREATE INDEX "quotation_profiles_currency_idx" ON "quotation_profiles" USING btree ("currency");
    CREATE INDEX "quotation_profiles_price_list_idx" ON "quotation_profiles" USING btree ("price_list_id");
    CREATE INDEX "quotation_profiles_updated_at_idx" ON "quotation_profiles" USING btree ("updated_at");
    CREATE INDEX "quotation_profiles_created_at_idx" ON "quotation_profiles" USING btree ("created_at");
    CREATE UNIQUE INDEX "quotations_quote_no_idx" ON "quotations" USING btree ("quote_no");
    CREATE INDEX "quotations_customer_idx" ON "quotations" USING btree ("customer_id");
    CREATE INDEX "quotations_bom_file_idx" ON "quotations" USING btree ("bom_file_id");
    CREATE INDEX "quotations_project_idx" ON "quotations" USING btree ("project");
    CREATE INDEX "quotations_status_idx" ON "quotations" USING btree ("status");
    CREATE INDEX "quotations_valid_until_idx" ON "quotations" USING btree ("valid_until");
    CREATE INDEX "quotations_total_amount_idx" ON "quotations" USING btree ("total_amount");
    CREATE INDEX "quotations_created_by_idx" ON "quotations" USING btree ("created_by_id");
    CREATE INDEX "quotations_export_file_idx" ON "quotations" USING btree ("export_file_id");
    CREATE INDEX "quotations_updated_at_idx" ON "quotations" USING btree ("updated_at");
    CREATE INDEX "quotations_created_at_idx" ON "quotations" USING btree ("created_at");
    CREATE INDEX "quotations_items_order_idx" ON "quotations_items" USING btree ("_order");
    CREATE INDEX "quotations_items_parent_id_idx" ON "quotations_items" USING btree ("_parent_id");
    CREATE INDEX "quotations_items_bom_row_idx" ON "quotations_items" USING btree ("bom_row_id");
    CREATE INDEX "quotations_items_material_idx" ON "quotations_items" USING btree ("material_id");
    CREATE INDEX "quotations_items_price_list_idx" ON "quotations_items" USING btree ("price_list_id");
    CREATE INDEX "quotations_items_price_item_idx" ON "quotations_items" USING btree ("price_item_id");
    CREATE INDEX "quotations_export_history_order_idx" ON "quotations_export_history" USING btree ("_order");
    CREATE INDEX "quotations_export_history_parent_id_idx" ON "quotations_export_history" USING btree ("_parent_id");
    CREATE INDEX "quotations_export_history_file_idx" ON "quotations_export_history" USING btree ("file_id");
    CREATE INDEX "quotations_export_history_exported_by_idx" ON "quotations_export_history" USING btree ("exported_by_id");
    CREATE INDEX "quotation_runs_status_idx" ON "quotation_runs" USING btree ("status");
    CREATE INDEX "quotation_runs_customer_idx" ON "quotation_runs" USING btree ("customer_id");
    CREATE INDEX "quotation_runs_triggered_by_idx" ON "quotation_runs" USING btree ("triggered_by_id");
    CREATE INDEX "quotation_runs_updated_at_idx" ON "quotation_runs" USING btree ("updated_at");
    CREATE INDEX "quotation_runs_created_at_idx" ON "quotation_runs" USING btree ("created_at");

    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "price_lists_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "price_items_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "exchange_rates_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "quotation_profiles_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "quotations_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "quotation_runs_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_price_lists_fk" FOREIGN KEY ("price_lists_id") REFERENCES "public"."price_lists"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_price_items_fk" FOREIGN KEY ("price_items_id") REFERENCES "public"."price_items"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_exchange_rates_fk" FOREIGN KEY ("exchange_rates_id") REFERENCES "public"."exchange_rates"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_quotation_profiles_fk" FOREIGN KEY ("quotation_profiles_id") REFERENCES "public"."quotation_profiles"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_quotations_fk" FOREIGN KEY ("quotations_id") REFERENCES "public"."quotations"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_quotation_runs_fk" FOREIGN KEY ("quotation_runs_id") REFERENCES "public"."quotation_runs"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "payload_locked_documents_rels_price_lists_id_idx" ON "payload_locked_documents_rels" USING btree ("price_lists_id");
    CREATE INDEX "payload_locked_documents_rels_price_items_id_idx" ON "payload_locked_documents_rels" USING btree ("price_items_id");
    CREATE INDEX "payload_locked_documents_rels_exchange_rates_id_idx" ON "payload_locked_documents_rels" USING btree ("exchange_rates_id");
    CREATE INDEX "payload_locked_documents_rels_quotation_profiles_id_idx" ON "payload_locked_documents_rels" USING btree ("quotation_profiles_id");
    CREATE INDEX "payload_locked_documents_rels_quotations_id_idx" ON "payload_locked_documents_rels" USING btree ("quotations_id");
    CREATE INDEX "payload_locked_documents_rels_quotation_runs_id_idx" ON "payload_locked_documents_rels" USING btree ("quotation_runs_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS "payload_locked_documents_rels_quotation_runs_id_idx";
    DROP INDEX IF EXISTS "payload_locked_documents_rels_quotations_id_idx";
    DROP INDEX IF EXISTS "payload_locked_documents_rels_quotation_profiles_id_idx";
    DROP INDEX IF EXISTS "payload_locked_documents_rels_exchange_rates_id_idx";
    DROP INDEX IF EXISTS "payload_locked_documents_rels_price_items_id_idx";
    DROP INDEX IF EXISTS "payload_locked_documents_rels_price_lists_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_quotation_runs_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_quotations_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_quotation_profiles_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_exchange_rates_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_price_items_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_price_lists_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "quotation_runs_id";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "quotations_id";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "quotation_profiles_id";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "exchange_rates_id";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "price_items_id";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "price_lists_id";

    DROP TABLE IF EXISTS "quotation_runs";
    DROP TABLE IF EXISTS "quotations_export_history";
    DROP TABLE IF EXISTS "quotations_items";
    DROP TABLE IF EXISTS "quotations";
    DROP TABLE IF EXISTS "quotation_profiles";
    DROP TABLE IF EXISTS "exchange_rates";
    DROP TABLE IF EXISTS "price_items_tiers";
    DROP TABLE IF EXISTS "price_items";
    DROP TABLE IF EXISTS "price_lists";
    DROP SEQUENCE IF EXISTS "quotation_number_seq";
    DROP TYPE IF EXISTS "enum_quotations_export_history_audience";
    DROP TYPE IF EXISTS "enum_quotations_items_pricing_status";
    DROP TYPE IF EXISTS "enum_quotations_currency";
    DROP TYPE IF EXISTS "enum_quotations_status";
    DROP TYPE IF EXISTS "enum_quotation_runs_status";
    DROP TYPE IF EXISTS "enum_quotation_profiles_currency";
    DROP TYPE IF EXISTS "enum_exchange_rates_source";
    DROP TYPE IF EXISTS "enum_exchange_rates_currency";
    DROP TYPE IF EXISTS "enum_price_lists_source";
    DROP TYPE IF EXISTS "enum_price_lists_status";
    DROP TYPE IF EXISTS "enum_price_lists_currency";
    DROP TYPE IF EXISTS "enum_price_lists_kind";
    -- 权限枚举里新加的五个值留在枚举里：PostgreSQL 的枚举值加上了就删不掉（回退后再升级不会重复加）
  `)
}
