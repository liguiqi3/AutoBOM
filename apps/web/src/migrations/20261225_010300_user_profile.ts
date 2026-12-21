import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 用户资料与头像（资料这一轮）：users 加六列——显示名、用户 ID（唯一）、职位、单位、头像指针、头像更新时间；
// stored-files 的来源类型枚举加一个取值 avatar。列名、类型、索引名、外键名照「按配置推送」生成出来的样子手写
// （一次性空库上导出，push-vs-migrate.sh 逐项比对）。存量账号的用户 ID 在 20261225_010400_user_profile_public_id_backfill 里回填

export async function up({ db }: MigrateUpArgs): Promise<void> {
  // 枚举只加取值（删不掉，PostgreSQL 不支持删单个取值）。新取值不在本迁移里使用：同事务里可以先加后用之外的任意组合
  await db.execute(sql`
    ALTER TYPE "public"."enum_stored_files_source_type" ADD VALUE IF NOT EXISTS 'avatar';
  `)
  await db.execute(sql`
    ALTER TABLE "users" ADD COLUMN "display_name" varchar;
    ALTER TABLE "users" ADD COLUMN "public_id" varchar;
    ALTER TABLE "users" ADD COLUMN "job_title" varchar;
    ALTER TABLE "users" ADD COLUMN "organization" varchar;
    ALTER TABLE "users" ADD COLUMN "avatar_stored_file_id" uuid;
    ALTER TABLE "users" ADD COLUMN "avatar_updated_at" timestamp(3) with time zone;
  `)
  await db.execute(sql`
    CREATE UNIQUE INDEX "users_public_id_idx" ON "users" USING btree ("public_id");
    ALTER TABLE "users" ADD CONSTRAINT "users_avatar_stored_file_id_stored_files_id_fk" FOREIGN KEY ("avatar_stored_file_id") REFERENCES "public"."stored_files"("id") ON DELETE set null ON UPDATE no action;
    CREATE INDEX "users_avatar_stored_file_idx" ON "users" USING btree ("avatar_stored_file_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS "users_avatar_stored_file_idx";
    ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "users_avatar_stored_file_id_stored_files_id_fk";
  `)
  await db.execute(sql`
    ALTER TABLE "users" DROP COLUMN IF EXISTS "avatar_updated_at";
    ALTER TABLE "users" DROP COLUMN IF EXISTS "avatar_stored_file_id";
    ALTER TABLE "users" DROP COLUMN IF EXISTS "organization";
    ALTER TABLE "users" DROP COLUMN IF EXISTS "job_title";
    ALTER TABLE "users" DROP COLUMN IF EXISTS "public_id";
    ALTER TABLE "users" DROP COLUMN IF EXISTS "display_name";
  `)
  // 枚举的取值删不掉（PostgreSQL 不支持删单个取值）：回退之后 avatar 留在类型里。
  // 旧版本的集合配置里没有它：后台的来源类型筛选选不上；已带着它的文件库记录照旧读得出来（旧版本只在各处查自己认识的取值）——没有在旧版本上实测
}
