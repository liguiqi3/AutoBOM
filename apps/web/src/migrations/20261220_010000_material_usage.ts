import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 物料使用现状与只追加的使用日志（清单第 196 节，需求 R3：物料复用率）：两张新表 material_usages、material_usage_events。
// 现状 (物料, BOM 行) 唯一，由物料模块的同步服务按复核结论推导；日志记录每一次 add / remove，复用率的
// 「在这份 BOM 首次导入之前、别的项目已经用过」按它的历史判断。写入经服务，REST 与后台只读。
// 索引名、外键名、枚举名照「按配置推送」生成出来的样子手写（一次性 _push 库上导出逐项比对）。没有存量数据要回填。
//
// 物料的外键两样写法（清单第 196 节的口径：使用记录只追加，物料删了日志也留着；集合上的删除守卫只挡有现状的物料）：
//   material_usage_events.material_id 可空 + ON DELETE SET NULL——日志是历史，物料硬删后日志保留，material 置空；
//   material_usages.material_id 不可空 + ON DELETE RESTRICT——现状是推导出来的实时数据，删物料先过集合的
//   requireNoDependents 守卫（给出读得懂的拒绝），RESTRICT 只是数据库层面的最后一道。
// 这两条都不要照 Payload「按配置推送」的默认（NOT NULL + SET NULL 的组合永远执行不了，真删时会以数据库错误收场）。
//
// 现状指向 BOM 与 BOM 行的两条外键是 ON DELETE CASCADE：现状是推导出来的，行或文件没了它就该跟着没。
// 这两列不可空，照默认写成 SET NULL 的话，绕过钩子直接删行（测试的收尾、维护脚本按 SQL 清理）会以「非空约束」报错收场。
// 经集合删除时钩子先清现状并记一条 remove 日志（services/usage.ts 的 cleanupUsagesOfBomRow），级联只在绕过钩子时才会发生

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TYPE "public"."enum_material_usage_events_kind" AS ENUM('add', 'remove');
    CREATE TYPE "public"."enum_material_usage_events_source" AS ENUM('sync', 'backfill', 'mock');
    CREATE TYPE "public"."enum_material_usages_source" AS ENUM('sync', 'backfill', 'mock');

    CREATE TABLE "material_usage_events" (
    	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    	"material_id" uuid,
    	"bom_file_id" uuid,
    	"bom_row_id" uuid,
    	"customer_id" uuid,
    	"project_id" uuid,
    	"project_name" varchar,
    	"quantity" numeric,
    	"refdes_count" numeric,
    	"kind" "enum_material_usage_events_kind" NOT NULL,
    	"source" "enum_material_usage_events_source" DEFAULT 'sync' NOT NULL,
    	"occurred_at" timestamp(3) with time zone NOT NULL,
    	"sync_batch" varchar,
    	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
    CREATE TABLE "material_usages" (
    	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    	"material_id" uuid NOT NULL,
    	"bom_file_id" uuid NOT NULL,
    	"bom_row_id" uuid NOT NULL,
    	"customer_id" uuid,
    	"project_id" uuid,
    	"project_name" varchar,
    	"quantity" numeric,
    	"refdes_count" numeric,
    	"first_used_at" timestamp(3) with time zone,
    	"last_used_at" timestamp(3) with time zone,
    	"source" "enum_material_usages_source" DEFAULT 'sync' NOT NULL,
    	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );

    ALTER TABLE "material_usage_events" ADD CONSTRAINT "material_usage_events_bom_file_id_bom_files_id_fk" FOREIGN KEY ("bom_file_id") REFERENCES "public"."bom_files"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "material_usage_events" ADD CONSTRAINT "material_usage_events_bom_row_id_bom_rows_id_fk" FOREIGN KEY ("bom_row_id") REFERENCES "public"."bom_rows"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "material_usage_events" ADD CONSTRAINT "material_usage_events_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "material_usage_events" ADD CONSTRAINT "material_usage_events_material_id_materials_id_fk" FOREIGN KEY ("material_id") REFERENCES "public"."materials"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "material_usage_events" ADD CONSTRAINT "material_usage_events_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "material_usages" ADD CONSTRAINT "material_usages_bom_file_id_bom_files_id_fk" FOREIGN KEY ("bom_file_id") REFERENCES "public"."bom_files"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "material_usages" ADD CONSTRAINT "material_usages_bom_row_id_bom_rows_id_fk" FOREIGN KEY ("bom_row_id") REFERENCES "public"."bom_rows"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "material_usages" ADD CONSTRAINT "material_usages_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "material_usages" ADD CONSTRAINT "material_usages_material_id_materials_id_fk" FOREIGN KEY ("material_id") REFERENCES "public"."materials"("id") ON DELETE restrict ON UPDATE no action;
    ALTER TABLE "material_usages" ADD CONSTRAINT "material_usages_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;

    CREATE UNIQUE INDEX "material_bomRow_idx" ON "material_usages" USING btree ("material_id", "bom_row_id");
    CREATE INDEX "material_kind_occurredAt_idx" ON "material_usage_events" USING btree ("material_id", "kind", "occurred_at");
    CREATE INDEX "material_usage_events_bom_file_idx" ON "material_usage_events" USING btree ("bom_file_id");
    CREATE INDEX "material_usage_events_bom_row_idx" ON "material_usage_events" USING btree ("bom_row_id");
    CREATE INDEX "material_usage_events_created_at_idx" ON "material_usage_events" USING btree ("created_at");
    CREATE INDEX "material_usage_events_customer_idx" ON "material_usage_events" USING btree ("customer_id");
    CREATE INDEX "material_usage_events_kind_idx" ON "material_usage_events" USING btree ("kind");
    CREATE INDEX "material_usage_events_material_idx" ON "material_usage_events" USING btree ("material_id");
    CREATE INDEX "material_usage_events_occurred_at_idx" ON "material_usage_events" USING btree ("occurred_at");
    CREATE INDEX "material_usage_events_project_idx" ON "material_usage_events" USING btree ("project_id");
    CREATE INDEX "material_usage_events_project_name_idx" ON "material_usage_events" USING btree ("project_name");
    CREATE INDEX "material_usage_events_source_idx" ON "material_usage_events" USING btree ("source");
    CREATE INDEX "material_usage_events_sync_batch_idx" ON "material_usage_events" USING btree ("sync_batch");
    CREATE INDEX "material_usage_events_updated_at_idx" ON "material_usage_events" USING btree ("updated_at");
    CREATE INDEX "material_usages_bom_file_idx" ON "material_usages" USING btree ("bom_file_id");
    CREATE INDEX "material_usages_bom_row_idx" ON "material_usages" USING btree ("bom_row_id");
    CREATE INDEX "material_usages_created_at_idx" ON "material_usages" USING btree ("created_at");
    CREATE INDEX "material_usages_customer_idx" ON "material_usages" USING btree ("customer_id");
    CREATE INDEX "material_usages_first_used_at_idx" ON "material_usages" USING btree ("first_used_at");
    CREATE INDEX "material_usages_last_used_at_idx" ON "material_usages" USING btree ("last_used_at");
    CREATE INDEX "material_usages_material_idx" ON "material_usages" USING btree ("material_id");
    CREATE INDEX "material_usages_project_idx" ON "material_usages" USING btree ("project_id");
    CREATE INDEX "material_usages_project_name_idx" ON "material_usages" USING btree ("project_name");
    CREATE INDEX "material_usages_source_idx" ON "material_usages" USING btree ("source");
    CREATE INDEX "material_usages_updated_at_idx" ON "material_usages" USING btree ("updated_at");

    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "material_usage_events_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_material_usage_events_fk" FOREIGN KEY ("material_usage_events_id") REFERENCES "public"."material_usage_events"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "payload_locked_documents_rels_material_usage_events_id_idx" ON "payload_locked_documents_rels" USING btree ("material_usage_events_id");
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "material_usages_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_material_usages_fk" FOREIGN KEY ("material_usages_id") REFERENCES "public"."material_usages"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "payload_locked_documents_rels_material_usages_id_idx" ON "payload_locked_documents_rels" USING btree ("material_usages_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX "payload_locked_documents_rels_material_usages_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT "payload_locked_documents_rels_material_usages_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "material_usages_id";
    DROP INDEX "payload_locked_documents_rels_material_usage_events_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT "payload_locked_documents_rels_material_usage_events_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "material_usage_events_id";

    DROP INDEX "material_usages_updated_at_idx";
    DROP INDEX "material_usages_source_idx";
    DROP INDEX "material_usages_project_name_idx";
    DROP INDEX "material_usages_project_idx";
    DROP INDEX "material_usages_material_idx";
    DROP INDEX "material_usages_last_used_at_idx";
    DROP INDEX "material_usages_first_used_at_idx";
    DROP INDEX "material_usages_customer_idx";
    DROP INDEX "material_usages_created_at_idx";
    DROP INDEX "material_usages_bom_row_idx";
    DROP INDEX "material_usages_bom_file_idx";
    DROP INDEX "material_usage_events_updated_at_idx";
    DROP INDEX "material_usage_events_sync_batch_idx";
    DROP INDEX "material_usage_events_source_idx";
    DROP INDEX "material_usage_events_project_name_idx";
    DROP INDEX "material_usage_events_project_idx";
    DROP INDEX "material_usage_events_occurred_at_idx";
    DROP INDEX "material_usage_events_material_idx";
    DROP INDEX "material_usage_events_kind_idx";
    DROP INDEX "material_usage_events_customer_idx";
    DROP INDEX "material_usage_events_created_at_idx";
    DROP INDEX "material_usage_events_bom_row_idx";
    DROP INDEX "material_usage_events_bom_file_idx";
    DROP INDEX "material_kind_occurredAt_idx";
    DROP INDEX "material_bomRow_idx";

    ALTER TABLE "material_usages" DROP CONSTRAINT "material_usages_project_id_projects_id_fk";
    ALTER TABLE "material_usages" DROP CONSTRAINT "material_usages_material_id_materials_id_fk";
    ALTER TABLE "material_usages" DROP CONSTRAINT "material_usages_customer_id_customers_id_fk";
    ALTER TABLE "material_usages" DROP CONSTRAINT "material_usages_bom_row_id_bom_rows_id_fk";
    ALTER TABLE "material_usages" DROP CONSTRAINT "material_usages_bom_file_id_bom_files_id_fk";
    ALTER TABLE "material_usage_events" DROP CONSTRAINT "material_usage_events_project_id_projects_id_fk";
    ALTER TABLE "material_usage_events" DROP CONSTRAINT "material_usage_events_material_id_materials_id_fk";
    ALTER TABLE "material_usage_events" DROP CONSTRAINT "material_usage_events_customer_id_customers_id_fk";
    ALTER TABLE "material_usage_events" DROP CONSTRAINT "material_usage_events_bom_row_id_bom_rows_id_fk";
    ALTER TABLE "material_usage_events" DROP CONSTRAINT "material_usage_events_bom_file_id_bom_files_id_fk";

    DROP TABLE "material_usages";
    DROP TABLE "material_usage_events";
    DROP TYPE "public"."enum_material_usages_source";
    DROP TYPE "public"."enum_material_usage_events_source";
    DROP TYPE "public"."enum_material_usage_events_kind";
  `)
}
