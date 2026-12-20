import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 焊接板与焊接进度（清单第 194 节，BOM焊接）：两张新表 solder_boards、solder_progress。
// solder_boards：一份贴装坐标（可顶底各一份）加可选的 BOM 表与板框，或一个 ibom 导出网页拼出的焊接辅助视图；
// pcbdata 不进数据库行——原始文件与 pcbdata JSON 都在对象存储（stored-files 登记），记录里只留指针与统计。
// solder_progress：每个账号对每块板子的已焊位号（一行一个人一块板，done 是位号数组，整行更新）。
// 同时给权限枚举加两个值（solder.read / solder.upload，不复用 bom.*）：加枚举值与用到它的数据修正不能放在
// 同一个事务里，补进内置角色的是下一条迁移 20261222_010100_solder_roles_data。
// 索引名、外键名、枚举名照「按配置推送」生成出来的样子手写（比对 20261217_010000 的同款写法）。没有存量数据要回填

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TYPE "enum_solder_boards_source" AS ENUM ('pick-place+bom', 'pick-place', 'ibom');
    ALTER TYPE "enum_roles_permissions" ADD VALUE IF NOT EXISTS 'solder.read';
    ALTER TYPE "enum_roles_permissions" ADD VALUE IF NOT EXISTS 'solder.upload';

    CREATE TABLE "solder_boards" (
    	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    	"title" varchar NOT NULL,
    	"source" enum_solder_boards_source NOT NULL,
    	"customer_id" uuid,
    	"component_count" numeric DEFAULT 0,
    	"top_count" numeric DEFAULT 0,
    	"bottom_count" numeric DEFAULT 0,
    	"group_count" numeric DEFAULT 0,
    	"bbox_min_x" numeric NOT NULL,
    	"bbox_min_y" numeric NOT NULL,
    	"bbox_max_x" numeric NOT NULL,
    	"bbox_max_y" numeric NOT NULL,
    	"pcbdata_file_id" uuid,
    	"format_version" numeric DEFAULT 1,
    	"warnings" jsonb,
    	"created_by_id" uuid NOT NULL,
    	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
    CREATE TABLE "solder_progress" (
    	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    	"board_id" uuid NOT NULL,
    	"user_id" uuid NOT NULL,
    	"done" jsonb,
    	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );

    -- 原始上传文件（贴装坐标、BOM 表、板框、ibom 网页）的多选关系
    CREATE TABLE "solder_boards_rels" (
    	"id" serial PRIMARY KEY NOT NULL,
    	"order" integer,
    	"parent_id" uuid NOT NULL,
    	"path" varchar NOT NULL,
    	"stored_files_id" uuid
    );

    ALTER TABLE "solder_boards" ADD CONSTRAINT "solder_boards_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "solder_boards" ADD CONSTRAINT "solder_boards_pcbdata_file_id_stored_files_id_fk" FOREIGN KEY ("pcbdata_file_id") REFERENCES "public"."stored_files"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "solder_boards" ADD CONSTRAINT "solder_boards_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "solder_progress" ADD CONSTRAINT "solder_progress_board_id_solder_boards_id_fk" FOREIGN KEY ("board_id") REFERENCES "public"."solder_boards"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "solder_progress" ADD CONSTRAINT "solder_progress_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "solder_boards_rels" ADD CONSTRAINT "solder_boards_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."solder_boards"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "solder_boards_rels" ADD CONSTRAINT "solder_boards_rels_stored_files_fk" FOREIGN KEY ("stored_files_id") REFERENCES "public"."stored_files"("id") ON DELETE cascade ON UPDATE no action;

    CREATE INDEX "solder_boards_rels_order_idx" ON "solder_boards_rels" USING btree ("order");
    CREATE INDEX "solder_boards_rels_parent_idx" ON "solder_boards_rels" USING btree ("parent_id");
    CREATE INDEX "solder_boards_rels_path_idx" ON "solder_boards_rels" USING btree ("path");
    CREATE INDEX "solder_boards_rels_stored_files_id_idx" ON "solder_boards_rels" USING btree ("stored_files_id");

    CREATE INDEX "solder_boards_source_idx" ON "solder_boards" USING btree ("source");
    CREATE INDEX "solder_boards_customer_idx" ON "solder_boards" USING btree ("customer_id");
    CREATE INDEX "solder_boards_pcbdata_file_idx" ON "solder_boards" USING btree ("pcbdata_file_id");
    CREATE INDEX "solder_boards_created_by_idx" ON "solder_boards" USING btree ("created_by_id");
    CREATE INDEX "solder_boards_updated_at_idx" ON "solder_boards" USING btree ("updated_at");
    CREATE INDEX "solder_boards_created_at_idx" ON "solder_boards" USING btree ("created_at");
    CREATE INDEX "solder_progress_board_idx" ON "solder_progress" USING btree ("board_id");
    CREATE INDEX "solder_progress_user_idx" ON "solder_progress" USING btree ("user_id");
    CREATE INDEX "solder_progress_updated_at_idx" ON "solder_progress" USING btree ("updated_at");
    CREATE INDEX "solder_progress_created_at_idx" ON "solder_progress" USING btree ("created_at");

    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "solder_boards_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_solder_boards_fk" FOREIGN KEY ("solder_boards_id") REFERENCES "public"."solder_boards"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "payload_locked_documents_rels_solder_boards_id_idx" ON "payload_locked_documents_rels" USING btree ("solder_boards_id");
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "solder_progress_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_solder_progress_fk" FOREIGN KEY ("solder_progress_id") REFERENCES "public"."solder_progress"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "payload_locked_documents_rels_solder_progress_id_idx" ON "payload_locked_documents_rels" USING btree ("solder_progress_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS "payload_locked_documents_rels_solder_progress_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_solder_progress_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "solder_progress_id";
    DROP INDEX IF EXISTS "payload_locked_documents_rels_solder_boards_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_solder_boards_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "solder_boards_id";

    DROP TABLE IF EXISTS "solder_boards_rels";
    DROP TABLE IF EXISTS "solder_progress";
    DROP TABLE IF EXISTS "solder_boards";

    DROP TYPE IF EXISTS "enum_solder_boards_source";
    -- 枚举值 solder.read / solder.upload 在 PostgreSQL 里加上了就删不掉（要重建类型）：down 不处理它们，
    -- 旧版本的代码不认识这两个值，留着不影响任何判断（角色的权限清单里带上的值会被忽略）
  `)
}
