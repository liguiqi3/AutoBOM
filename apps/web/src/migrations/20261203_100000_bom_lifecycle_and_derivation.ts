import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// BOM 状态机与冻结、多文件合并与拆分（平台蓝图 4.4 / N5-03）：
//   bom_files.lifecycle_status / frozen / frozen_at / frozen_by_id / delivered_* / archived_*
//   bom_files.derivation_kind（upload | merge | split）与 bom_files_rels（多选来源 BOM：sourceBoms）
//   bom_status_transitions（只追加的状态流转与冻结记录）
//   enum_roles_permissions 新增 'bom.lifecycle'（补进内置角色的是下一条迁移 20261203_100100_bom_lifecycle_data）

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TYPE "enum_roles_permissions" ADD VALUE IF NOT EXISTS 'bom.lifecycle';

    CREATE TYPE "enum_bom_files_lifecycle_status" AS ENUM ('active', 'delivered', 'archived');
    CREATE TYPE "enum_bom_files_derivation_kind" AS ENUM ('upload', 'merge', 'split');
    CREATE TYPE "enum_bom_status_transitions_action" AS ENUM ('deliver', 'reopen_delivery', 'archive', 'unarchive', 'freeze', 'unfreeze');
    CREATE TYPE "enum_bom_status_transitions_from_lifecycle" AS ENUM ('active', 'delivered', 'archived');
    CREATE TYPE "enum_bom_status_transitions_to_lifecycle" AS ENUM ('active', 'delivered', 'archived');

    ALTER TABLE "bom_files" ADD COLUMN "lifecycle_status" "enum_bom_files_lifecycle_status" DEFAULT 'active';
    ALTER TABLE "bom_files" ADD COLUMN "frozen" boolean DEFAULT false;
    ALTER TABLE "bom_files" ADD COLUMN "frozen_at" timestamp(3) with time zone;
    ALTER TABLE "bom_files" ADD COLUMN "frozen_by_id" uuid;
    ALTER TABLE "bom_files" ADD COLUMN "delivered_at" timestamp(3) with time zone;
    ALTER TABLE "bom_files" ADD COLUMN "delivered_by_id" uuid;
    ALTER TABLE "bom_files" ADD COLUMN "archived_at" timestamp(3) with time zone;
    ALTER TABLE "bom_files" ADD COLUMN "archived_by_id" uuid;
    ALTER TABLE "bom_files" ADD COLUMN "derivation_kind" "enum_bom_files_derivation_kind" DEFAULT 'upload';

    ALTER TABLE "bom_files" ADD CONSTRAINT "bom_files_frozen_by_id_users_id_fk" FOREIGN KEY ("frozen_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "bom_files" ADD CONSTRAINT "bom_files_delivered_by_id_users_id_fk" FOREIGN KEY ("delivered_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "bom_files" ADD CONSTRAINT "bom_files_archived_by_id_users_id_fk" FOREIGN KEY ("archived_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;

    CREATE INDEX "bom_files_lifecycle_status_idx" ON "bom_files" USING btree ("lifecycle_status");
    CREATE INDEX "bom_files_frozen_idx" ON "bom_files" USING btree ("frozen");
    CREATE INDEX "bom_files_frozen_by_idx" ON "bom_files" USING btree ("frozen_by_id");
    CREATE INDEX "bom_files_delivered_by_idx" ON "bom_files" USING btree ("delivered_by_id");
    CREATE INDEX "bom_files_archived_by_idx" ON "bom_files" USING btree ("archived_by_id");
    CREATE INDEX "bom_files_derivation_kind_idx" ON "bom_files" USING btree ("derivation_kind");

    CREATE TABLE "bom_files_rels" (
    	"id" serial PRIMARY KEY NOT NULL,
    	"order" integer,
    	"parent_id" uuid NOT NULL,
    	"path" varchar NOT NULL,
    	"bom_files_id" uuid
    );
    ALTER TABLE "bom_files_rels" ADD CONSTRAINT "bom_files_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."bom_files"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "bom_files_rels" ADD CONSTRAINT "bom_files_rels_bom_files_fk" FOREIGN KEY ("bom_files_id") REFERENCES "public"."bom_files"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "bom_files_rels_order_idx" ON "bom_files_rels" USING btree ("order");
    CREATE INDEX "bom_files_rels_parent_idx" ON "bom_files_rels" USING btree ("parent_id");
    CREATE INDEX "bom_files_rels_path_idx" ON "bom_files_rels" USING btree ("path");
    CREATE INDEX "bom_files_rels_bom_files_id_idx" ON "bom_files_rels" USING btree ("bom_files_id");

    CREATE TABLE "bom_status_transitions" (
    	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    	"bom_file_id" uuid NOT NULL,
    	"customer_id" uuid NOT NULL,
    	"action" "enum_bom_status_transitions_action" NOT NULL,
    	"from_stage" varchar NOT NULL,
    	"to_stage" varchar NOT NULL,
    	"from_lifecycle" "enum_bom_status_transitions_from_lifecycle" NOT NULL,
    	"to_lifecycle" "enum_bom_status_transitions_to_lifecycle" NOT NULL,
    	"from_frozen" boolean DEFAULT false,
    	"to_frozen" boolean DEFAULT false,
    	"actor_id" uuid NOT NULL,
    	"note" varchar,
    	"transitioned_at" timestamp(3) with time zone NOT NULL,
    	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );

    ALTER TABLE "bom_status_transitions" ADD CONSTRAINT "bom_status_transitions_bom_file_id_bom_files_id_fk" FOREIGN KEY ("bom_file_id") REFERENCES "public"."bom_files"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "bom_status_transitions" ADD CONSTRAINT "bom_status_transitions_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "bom_status_transitions" ADD CONSTRAINT "bom_status_transitions_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;

    CREATE INDEX "bom_status_transitions_bom_file_idx" ON "bom_status_transitions" USING btree ("bom_file_id");
    CREATE INDEX "bom_status_transitions_customer_idx" ON "bom_status_transitions" USING btree ("customer_id");
    CREATE INDEX "bom_status_transitions_action_idx" ON "bom_status_transitions" USING btree ("action");
    CREATE INDEX "bom_status_transitions_actor_idx" ON "bom_status_transitions" USING btree ("actor_id");
    CREATE INDEX "bom_status_transitions_transitioned_at_idx" ON "bom_status_transitions" USING btree ("transitioned_at");
    CREATE INDEX "bom_status_transitions_updated_at_idx" ON "bom_status_transitions" USING btree ("updated_at");
    CREATE INDEX "bom_status_transitions_created_at_idx" ON "bom_status_transitions" USING btree ("created_at");

    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "bom_status_transitions_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_bom_status_transitions_fk" FOREIGN KEY ("bom_status_transitions_id") REFERENCES "public"."bom_status_transitions"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "payload_locked_documents_rels_bom_status_transitions_id_idx" ON "payload_locked_documents_rels" USING btree ("bom_status_transitions_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS "payload_locked_documents_rels_bom_status_transitions_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_bom_status_transitions_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "bom_status_transitions_id";

    DROP TABLE IF EXISTS "bom_status_transitions";
    DROP TABLE IF EXISTS "bom_files_rels";

    DROP INDEX IF EXISTS "bom_files_derivation_kind_idx";
    DROP INDEX IF EXISTS "bom_files_archived_by_idx";
    DROP INDEX IF EXISTS "bom_files_delivered_by_idx";
    DROP INDEX IF EXISTS "bom_files_frozen_by_idx";
    DROP INDEX IF EXISTS "bom_files_frozen_idx";
    DROP INDEX IF EXISTS "bom_files_lifecycle_status_idx";

    ALTER TABLE "bom_files" DROP CONSTRAINT IF EXISTS "bom_files_archived_by_id_users_id_fk";
    ALTER TABLE "bom_files" DROP CONSTRAINT IF EXISTS "bom_files_delivered_by_id_users_id_fk";
    ALTER TABLE "bom_files" DROP CONSTRAINT IF EXISTS "bom_files_frozen_by_id_users_id_fk";

    ALTER TABLE "bom_files" DROP COLUMN IF EXISTS "derivation_kind";
    ALTER TABLE "bom_files" DROP COLUMN IF EXISTS "archived_by_id";
    ALTER TABLE "bom_files" DROP COLUMN IF EXISTS "archived_at";
    ALTER TABLE "bom_files" DROP COLUMN IF EXISTS "delivered_by_id";
    ALTER TABLE "bom_files" DROP COLUMN IF EXISTS "delivered_at";
    ALTER TABLE "bom_files" DROP COLUMN IF EXISTS "frozen_by_id";
    ALTER TABLE "bom_files" DROP COLUMN IF EXISTS "frozen_at";
    ALTER TABLE "bom_files" DROP COLUMN IF EXISTS "frozen";
    ALTER TABLE "bom_files" DROP COLUMN IF EXISTS "lifecycle_status";

    DROP TYPE IF EXISTS "enum_bom_status_transitions_to_lifecycle";
    DROP TYPE IF EXISTS "enum_bom_status_transitions_from_lifecycle";
    DROP TYPE IF EXISTS "enum_bom_status_transitions_action";
    DROP TYPE IF EXISTS "enum_bom_files_derivation_kind";
    DROP TYPE IF EXISTS "enum_bom_files_lifecycle_status";
    -- 枚举值 bom.lifecycle 在 PostgreSQL 里加上了就删不掉：down 不处理它
  `)
}
