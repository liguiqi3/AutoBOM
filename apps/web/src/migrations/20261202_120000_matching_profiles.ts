import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 匹配方案（v0.19.0，BOM 转化自定义第三段）：候选数量、分值与阈值、策略开关与顺序、物料过滤与优选制造商。
// 按客户或全局定义；可视化设计与试跑在工作台 /matching-profiles，集合对 REST 与后台表单只读。
// policy 是 JSON 列（MatchingPolicy），customer 可空（空 = 全局方案）

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TYPE "enum_matching_profiles_status" AS ENUM ('active', 'archived');

    CREATE TABLE "matching_profiles" (
    	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    	"name" varchar NOT NULL,
    	"code" varchar,
    	"customer_id" uuid,
    	"description" varchar,
    	"is_default" boolean DEFAULT false,
    	"status" "enum_matching_profiles_status" DEFAULT 'active' NOT NULL,
    	"policy" jsonb DEFAULT '{}'::jsonb NOT NULL,
    	"created_by_id" uuid,
    	"updated_by_id" uuid,
    	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );

    ALTER TABLE "matching_profiles" ADD CONSTRAINT "matching_profiles_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "matching_profiles" ADD CONSTRAINT "matching_profiles_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "matching_profiles" ADD CONSTRAINT "matching_profiles_updated_by_id_users_id_fk" FOREIGN KEY ("updated_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;

    CREATE INDEX "matching_profiles_name_idx" ON "matching_profiles" USING btree ("name");
    CREATE UNIQUE INDEX "matching_profiles_code_idx" ON "matching_profiles" USING btree ("code");
    CREATE INDEX "matching_profiles_customer_idx" ON "matching_profiles" USING btree ("customer_id");
    CREATE INDEX "matching_profiles_is_default_idx" ON "matching_profiles" USING btree ("is_default");
    CREATE INDEX "matching_profiles_status_idx" ON "matching_profiles" USING btree ("status");
    CREATE INDEX "matching_profiles_created_by_idx" ON "matching_profiles" USING btree ("created_by_id");
    CREATE INDEX "matching_profiles_updated_by_idx" ON "matching_profiles" USING btree ("updated_by_id");
    CREATE INDEX "matching_profiles_updated_at_idx" ON "matching_profiles" USING btree ("updated_at");
    CREATE INDEX "matching_profiles_created_at_idx" ON "matching_profiles" USING btree ("created_at");

    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "matching_profiles_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_matching_profiles_fk" FOREIGN KEY ("matching_profiles_id") REFERENCES "public"."matching_profiles"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "payload_locked_documents_rels_matching_profiles_id_idx" ON "payload_locked_documents_rels" USING btree ("matching_profiles_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS "payload_locked_documents_rels_matching_profiles_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_matching_profiles_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "matching_profiles_id";

    DROP TABLE IF EXISTS "matching_profiles";
    DROP TYPE IF EXISTS "enum_matching_profiles_status";
  `)
}
