import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 转化方案（v0.20.0，BOM 转化自定义第四段）：把导入配置、匹配方案、导出模板组合成一套命名方案，上传转化时一键套用。
// 三个关联都可空；customer 必填（转化方案总是针对某个客户）。没有数据修正，回退时直接删表

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE "conversion_profiles" (
    	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    	"name" varchar NOT NULL,
    	"customer_id" uuid NOT NULL,
    	"description" varchar,
    	"is_default" boolean DEFAULT false,
    	"import_profile_id" uuid,
    	"matching_profile_id" uuid,
    	"export_template_id" uuid,
    	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );

    -- 外键照 Payload 生成的样子：关系字段一律 ON DELETE SET NULL；约束名超过 63 字符时 Payload 用截断名 + 哈希后缀
    ALTER TABLE "conversion_profiles" ADD CONSTRAINT "conversion_profiles_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "conversion_profiles" ADD CONSTRAINT "conversion_profiles_import_profile_id_bom_import_profiles_id_fk" FOREIGN KEY ("import_profile_id") REFERENCES "public"."bom_import_profiles"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "conversion_profiles" ADD CONSTRAINT "conversion_profiles_matching_profile_id_matching_profiles_id_fk" FOREIGN KEY ("matching_profile_id") REFERENCES "public"."matching_profiles"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "conversion_profiles" ADD CONSTRAINT "conversion_profiles_export_template_id_bom_export_t_45e55f60_fk" FOREIGN KEY ("export_template_id") REFERENCES "public"."bom_export_templates"("id") ON DELETE set null ON UPDATE no action;

    CREATE INDEX "conversion_profiles_name_idx" ON "conversion_profiles" USING btree ("name");
    CREATE INDEX "conversion_profiles_customer_idx" ON "conversion_profiles" USING btree ("customer_id");
    CREATE INDEX "conversion_profiles_is_default_idx" ON "conversion_profiles" USING btree ("is_default");
    CREATE INDEX "conversion_profiles_import_profile_idx" ON "conversion_profiles" USING btree ("import_profile_id");
    CREATE INDEX "conversion_profiles_matching_profile_idx" ON "conversion_profiles" USING btree ("matching_profile_id");
    CREATE INDEX "conversion_profiles_export_template_idx" ON "conversion_profiles" USING btree ("export_template_id");
    CREATE INDEX "conversion_profiles_updated_at_idx" ON "conversion_profiles" USING btree ("updated_at");
    CREATE INDEX "conversion_profiles_created_at_idx" ON "conversion_profiles" USING btree ("created_at");

    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "conversion_profiles_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_conversion_profiles_fk" FOREIGN KEY ("conversion_profiles_id") REFERENCES "public"."conversion_profiles"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "payload_locked_documents_rels_conversion_profiles_id_idx" ON "payload_locked_documents_rels" USING btree ("conversion_profiles_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS "payload_locked_documents_rels_conversion_profiles_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_conversion_profiles_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "conversion_profiles_id";

    DROP TABLE IF EXISTS "conversion_profiles";
  `)
}
