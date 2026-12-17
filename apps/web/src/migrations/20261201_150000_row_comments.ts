import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 行级评论（平台蓝图 9.2、阶段 3-4）：复核时在某一行下留的话——内部备注或对客户的提问，只追加不改，提问可以标「已解决」。
// 评论挂在 BOM 行上，同时带上 BOM 与客户（按客户范围读、删 BOM 时的守卫都按它们查）；作者、回复的那一条、
// 被提及的人（多选关系表 bom_row_comments_rels）、标已解决的人与时间。
// 另外给权限枚举加一个值「复核：内部备注」（review.note）：加枚举值与用到它的数据修正不能放在同一个事务里，
// 补进内置角色的是下一条迁移 20261201_150100_row_comments_data

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TYPE "enum_bom_row_comments_kind" AS ENUM ('internal', 'question');
    ALTER TYPE "enum_roles_permissions" ADD VALUE IF NOT EXISTS 'review.note';

    CREATE TABLE "bom_row_comments" (
    	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    	"kind" "enum_bom_row_comments_kind" DEFAULT 'internal' NOT NULL,
    	"body" varchar NOT NULL,
    	"reply_to_id" uuid,
    	"resolved_at" timestamp(3) with time zone,
    	"bom_row_id" uuid NOT NULL,
    	"bom_file_id" uuid NOT NULL,
    	"customer_id" uuid NOT NULL,
    	"author_id" uuid NOT NULL,
    	"resolved_by_id" uuid,
    	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );

    -- 被提及的人（多选关系）。关系表的列按目标集合命名（users_id），不按字段名
    CREATE TABLE "bom_row_comments_rels" (
    	"id" serial PRIMARY KEY NOT NULL,
    	"order" integer,
    	"parent_id" uuid NOT NULL,
    	"path" varchar NOT NULL,
    	"users_id" uuid
    );

    ALTER TABLE "bom_row_comments" ADD CONSTRAINT "bom_row_comments_reply_to_id_bom_row_comments_id_fk" FOREIGN KEY ("reply_to_id") REFERENCES "public"."bom_row_comments"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "bom_row_comments" ADD CONSTRAINT "bom_row_comments_bom_row_id_bom_rows_id_fk" FOREIGN KEY ("bom_row_id") REFERENCES "public"."bom_rows"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "bom_row_comments" ADD CONSTRAINT "bom_row_comments_bom_file_id_bom_files_id_fk" FOREIGN KEY ("bom_file_id") REFERENCES "public"."bom_files"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "bom_row_comments" ADD CONSTRAINT "bom_row_comments_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "bom_row_comments" ADD CONSTRAINT "bom_row_comments_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "bom_row_comments" ADD CONSTRAINT "bom_row_comments_resolved_by_id_users_id_fk" FOREIGN KEY ("resolved_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "bom_row_comments_rels" ADD CONSTRAINT "bom_row_comments_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."bom_row_comments"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "bom_row_comments_rels" ADD CONSTRAINT "bom_row_comments_rels_users_fk" FOREIGN KEY ("users_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;

    CREATE INDEX "bom_row_comments_rels_order_idx" ON "bom_row_comments_rels" USING btree ("order");
    CREATE INDEX "bom_row_comments_rels_parent_idx" ON "bom_row_comments_rels" USING btree ("parent_id");
    CREATE INDEX "bom_row_comments_rels_path_idx" ON "bom_row_comments_rels" USING btree ("path");
    CREATE INDEX "bom_row_comments_rels_users_id_idx" ON "bom_row_comments_rels" USING btree ("users_id");

    CREATE INDEX "bom_row_comments_kind_idx" ON "bom_row_comments" USING btree ("kind");
    CREATE INDEX "bom_row_comments_reply_to_idx" ON "bom_row_comments" USING btree ("reply_to_id");
    CREATE INDEX "bom_row_comments_bom_row_idx" ON "bom_row_comments" USING btree ("bom_row_id");
    CREATE INDEX "bom_row_comments_bom_file_idx" ON "bom_row_comments" USING btree ("bom_file_id");
    CREATE INDEX "bom_row_comments_customer_idx" ON "bom_row_comments" USING btree ("customer_id");
    CREATE INDEX "bom_row_comments_author_idx" ON "bom_row_comments" USING btree ("author_id");
    CREATE INDEX "bom_row_comments_resolved_by_idx" ON "bom_row_comments" USING btree ("resolved_by_id");
    CREATE INDEX "bom_row_comments_updated_at_idx" ON "bom_row_comments" USING btree ("updated_at");
    CREATE INDEX "bom_row_comments_created_at_idx" ON "bom_row_comments" USING btree ("created_at");

    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "bom_row_comments_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_bom_row_comments_fk" FOREIGN KEY ("bom_row_comments_id") REFERENCES "public"."bom_row_comments"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "payload_locked_documents_rels_bom_row_comments_id_idx" ON "payload_locked_documents_rels" USING btree ("bom_row_comments_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS "payload_locked_documents_rels_bom_row_comments_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_bom_row_comments_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "bom_row_comments_id";

    DROP TABLE IF EXISTS "bom_row_comments_rels";
    DROP TABLE IF EXISTS "bom_row_comments";
    DROP TYPE IF EXISTS "enum_bom_row_comments_kind";
    -- 枚举值 review.note 在 PostgreSQL 里加上了就删不掉（要重建类型）：down 不处理它，
    -- 代码里不再引用它之后，留着这个值不影响任何判断
  `)
}
