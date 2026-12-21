import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 物料收藏（资料这一轮）：一张新表 material_favorites。一个人对一个物料至多一条——
// 组合唯一索引 user_material_idx（索引名照「按配置推送」生成的样子：字段路径连起来 + _idx，
// 列是两个关系列 user_id / material_id，与 api-usage-daily 的 key_day_idx 同一写法）。
// 外键照推送生成的行为（ON DELETE set null）；真正的连带删除在集合钩子里做（删账号清 user 的收藏、删物料清 material 的收藏），
// 行删除之前就清掉了，外键不会真的触发。没有存量数据要回填
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE "material_favorites" (
    	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    	"user_id" uuid NOT NULL,
    	"material_id" uuid NOT NULL,
    	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
    ALTER TABLE "material_favorites" ADD CONSTRAINT "material_favorites_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "material_favorites" ADD CONSTRAINT "material_favorites_material_id_materials_id_fk" FOREIGN KEY ("material_id") REFERENCES "public"."materials"("id") ON DELETE set null ON UPDATE no action;
    CREATE UNIQUE INDEX "user_material_idx" ON "material_favorites" USING btree ("user_id", "material_id");
    CREATE INDEX "material_favorites_user_idx" ON "material_favorites" USING btree ("user_id");
    CREATE INDEX "material_favorites_material_idx" ON "material_favorites" USING btree ("material_id");
    CREATE INDEX "material_favorites_updated_at_idx" ON "material_favorites" USING btree ("updated_at");
    CREATE INDEX "material_favorites_created_at_idx" ON "material_favorites" USING btree ("created_at");
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "material_favorites_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_material_favorites_fk" FOREIGN KEY ("material_favorites_id") REFERENCES "public"."material_favorites"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "payload_locked_documents_rels_material_favorites_id_idx" ON "payload_locked_documents_rels" USING btree ("material_favorites_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS "payload_locked_documents_rels_material_favorites_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_material_favorites_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "material_favorites_id";

    DROP INDEX IF EXISTS "user_material_idx";
    DROP INDEX IF EXISTS "material_favorites_user_idx";
    DROP INDEX IF EXISTS "material_favorites_material_idx";
    DROP INDEX IF EXISTS "material_favorites_updated_at_idx";
    DROP INDEX IF EXISTS "material_favorites_created_at_idx";
    DROP TABLE IF EXISTS "material_favorites";
  `)
}
