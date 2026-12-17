import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 复核队列（平台蓝图第 9 节、阶段 3-1，清单 N3-01）：一份 BOM 是复核的工作单位。
// bom-files 加上项目、优先级、截止时间、负责人与完成时间；customers 加上复核时限（小时，用来算默认的截止时间）。
// 同时新增三个权限点：review.claim（领取）、review.assign（分派）、review.triage（分诊）——
// 角色的权限点是枚举类型存的，要先把值加进枚举。
//
// 这个迁移只改表结构。往内置角色里补这三个权限点在下一个迁移里做——
// Payload 把每个迁移放在一个事务里执行，而 PostgreSQL 不允许在同一个事务里使用刚加进枚举的值

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TYPE "enum_bom_files_review_priority" AS ENUM ('normal', 'high', 'urgent');

    ALTER TABLE "bom_files" ADD COLUMN "project_name" varchar;
    ALTER TABLE "bom_files" ADD COLUMN "review_priority" enum_bom_files_review_priority DEFAULT 'normal';
    ALTER TABLE "bom_files" ADD COLUMN "review_due_at" timestamp with time zone;
    ALTER TABLE "bom_files" ADD COLUMN "review_assignee_id" uuid;
    ALTER TABLE "bom_files" ADD COLUMN "review_assigned_by_id" uuid;
    ALTER TABLE "bom_files" ADD COLUMN "review_assigned_at" timestamp with time zone;
    ALTER TABLE "bom_files" ADD COLUMN "review_completed_at" timestamp with time zone;

    CREATE INDEX "bom_files_project_name_idx" ON "bom_files" USING btree ("project_name");
    CREATE INDEX "bom_files_review_priority_idx" ON "bom_files" USING btree ("review_priority");
    CREATE INDEX "bom_files_review_due_at_idx" ON "bom_files" USING btree ("review_due_at");
    CREATE INDEX "bom_files_review_assignee_idx" ON "bom_files" USING btree ("review_assignee_id");
    CREATE INDEX "bom_files_review_completed_at_idx" ON "bom_files" USING btree ("review_completed_at");

    ALTER TABLE "bom_files"
      ADD CONSTRAINT "bom_files_review_assignee_id_users_id_fk"
      FOREIGN KEY ("review_assignee_id") REFERENCES "users"("id") ON DELETE SET NULL;
    ALTER TABLE "bom_files"
      ADD CONSTRAINT "bom_files_review_assigned_by_id_users_id_fk"
      FOREIGN KEY ("review_assigned_by_id") REFERENCES "users"("id") ON DELETE SET NULL;

    ALTER TABLE "customers" ADD COLUMN "review_sla_hours" numeric;

    ALTER TYPE "enum_roles_permissions" ADD VALUE IF NOT EXISTS 'review.claim';
    ALTER TYPE "enum_roles_permissions" ADD VALUE IF NOT EXISTS 'review.assign';
    ALTER TYPE "enum_roles_permissions" ADD VALUE IF NOT EXISTS 'review.triage';
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  // 三个枚举值留在 enum_roles_permissions 里：PostgreSQL 不能从枚举类型里删掉单个值（只能重建类型），
  // 而回退到上一版之后没有任何代码会读它们，留着无害。下一个迁移的 down 会删掉引用它们的行
  await db.execute(sql`
    ALTER TABLE "customers" DROP COLUMN IF EXISTS "review_sla_hours";

    ALTER TABLE "bom_files" DROP CONSTRAINT IF EXISTS "bom_files_review_assigned_by_id_users_id_fk";
    ALTER TABLE "bom_files" DROP CONSTRAINT IF EXISTS "bom_files_review_assignee_id_users_id_fk";

    DROP INDEX IF EXISTS "bom_files_review_completed_at_idx";
    DROP INDEX IF EXISTS "bom_files_review_assignee_idx";
    DROP INDEX IF EXISTS "bom_files_review_due_at_idx";
    DROP INDEX IF EXISTS "bom_files_review_priority_idx";
    DROP INDEX IF EXISTS "bom_files_project_name_idx";

    ALTER TABLE "bom_files" DROP COLUMN IF EXISTS "review_completed_at";
    ALTER TABLE "bom_files" DROP COLUMN IF EXISTS "review_assigned_at";
    ALTER TABLE "bom_files" DROP COLUMN IF EXISTS "review_assigned_by_id";
    ALTER TABLE "bom_files" DROP COLUMN IF EXISTS "review_assignee_id";
    ALTER TABLE "bom_files" DROP COLUMN IF EXISTS "review_due_at";
    ALTER TABLE "bom_files" DROP COLUMN IF EXISTS "review_priority";
    ALTER TABLE "bom_files" DROP COLUMN IF EXISTS "project_name";

    DROP TYPE IF EXISTS "enum_bom_files_review_priority";
  `)
}
