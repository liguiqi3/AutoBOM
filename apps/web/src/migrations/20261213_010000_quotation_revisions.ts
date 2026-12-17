import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 报价单重新计价之后的逐行对比（清单第 163 节）：
// - 新表 quotation_revisions：报价单每算一次（生成、重新计价）留一份明细与合计的快照，只追加；
// - quotations_export_history 加两列 compare_from、compare_to：导出的是「第几次到第几次计价之间的差异」，没有值的是整份报价单。
// 表名、列名、枚举、外键与索引名照「按配置推送」生成出来的样子手写；与配置是否一致用 push-vs-migrate.sh 逐项比对。
// 没有存量数据要回填：加上这张表之前生成的报价单没有计价记录，它们第一次重新计价时由服务把计价之前的那一份补记下来

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TYPE "public"."enum_quotation_revisions_origin" AS ENUM('create', 'reprice', 'baseline');
    CREATE TYPE "public"."enum_quotation_revisions_currency" AS ENUM('CNY', 'USD', 'EUR', 'HKD', 'JPY', 'GBP');

    CREATE TABLE "quotation_revisions" (
    	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    	"quotation_id" uuid NOT NULL,
    	"customer_id" uuid NOT NULL,
    	"revision_no" numeric NOT NULL,
    	"origin" "enum_quotation_revisions_origin" DEFAULT 'reprice' NOT NULL,
    	"priced_at" timestamp(3) with time zone NOT NULL,
    	"priced_by_id" uuid,
    	"rate_date" timestamp(3) with time zone,
    	"currency" "enum_quotation_revisions_currency" DEFAULT 'CNY' NOT NULL,
    	"markup_pct" numeric NOT NULL,
    	"tax_rate_pct" numeric NOT NULL,
    	"exchange_rates" jsonb,
    	"total_amount" numeric,
    	"totals" jsonb,
    	"items" jsonb,
    	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
    ALTER TABLE "quotation_revisions" ADD CONSTRAINT "quotation_revisions_quotation_id_quotations_id_fk" FOREIGN KEY ("quotation_id") REFERENCES "public"."quotations"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "quotation_revisions" ADD CONSTRAINT "quotation_revisions_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "quotation_revisions" ADD CONSTRAINT "quotation_revisions_priced_by_id_users_id_fk" FOREIGN KEY ("priced_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    CREATE INDEX "quotation_revisions_quotation_idx" ON "quotation_revisions" USING btree ("quotation_id");
    CREATE INDEX "quotation_revisions_customer_idx" ON "quotation_revisions" USING btree ("customer_id");
    CREATE INDEX "quotation_revisions_priced_by_idx" ON "quotation_revisions" USING btree ("priced_by_id");
    CREATE INDEX "quotation_revisions_updated_at_idx" ON "quotation_revisions" USING btree ("updated_at");
    CREATE INDEX "quotation_revisions_created_at_idx" ON "quotation_revisions" USING btree ("created_at");

    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "quotation_revisions_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_quotation_revisions_fk" FOREIGN KEY ("quotation_revisions_id") REFERENCES "public"."quotation_revisions"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "payload_locked_documents_rels_quotation_revisions_id_idx" ON "payload_locked_documents_rels" USING btree ("quotation_revisions_id");

    ALTER TABLE "quotations_export_history" ADD COLUMN "compare_from" numeric;
    ALTER TABLE "quotations_export_history" ADD COLUMN "compare_to" numeric;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "quotations_export_history" DROP COLUMN IF EXISTS "compare_to";
    ALTER TABLE "quotations_export_history" DROP COLUMN IF EXISTS "compare_from";

    DROP INDEX IF EXISTS "payload_locked_documents_rels_quotation_revisions_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_quotation_revisions_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "quotation_revisions_id";

    DROP TABLE IF EXISTS "quotation_revisions";
    DROP TYPE IF EXISTS "public"."enum_quotation_revisions_currency";
    DROP TYPE IF EXISTS "public"."enum_quotation_revisions_origin";
  `)
}
