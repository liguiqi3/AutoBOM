import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 四眼审批（平台蓝图 9.4、阶段 3-5）：客户上的「交付前需第二人审批」，BOM 上的审批状态与经过。
//   customers.review_approval_required            勾选，默认否
//   bom_files.review_approval_status              not_required / pending / approved / rejected，默认 not_required
//   bom_files.review_approval_requested_by_id / _at   申请的人与时间
//   bom_files.review_approval_decided_by_id / _at / _note   审批的人、时间、说明（驳回原因）
// 这些字段只由 review 模块的 approval.ts 与 lock.ts 在锁住 BOM 的事务里写；集合的变更钩子拦下后台表单与 REST 的修改。
// 另外给权限枚举加一个值「复核：四眼审批」（review.approve）：加枚举值与用到它的数据修正不能放在同一个事务里，
// 补进内置角色的是下一条迁移 20261202_090100_review_approval_data

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TYPE "enum_roles_permissions" ADD VALUE IF NOT EXISTS 'review.approve';

    ALTER TABLE "customers" ADD COLUMN "review_approval_required" boolean DEFAULT false;

    CREATE TYPE "enum_bom_files_review_approval_status" AS ENUM ('not_required', 'pending', 'approved', 'rejected');
    ALTER TABLE "bom_files" ADD COLUMN "review_approval_status" "enum_bom_files_review_approval_status" DEFAULT 'not_required';
    ALTER TABLE "bom_files" ADD COLUMN "review_approval_requested_by_id" uuid;
    ALTER TABLE "bom_files" ADD COLUMN "review_approval_requested_at" timestamp(3) with time zone;
    ALTER TABLE "bom_files" ADD COLUMN "review_approval_decided_by_id" uuid;
    ALTER TABLE "bom_files" ADD COLUMN "review_approval_decided_at" timestamp(3) with time zone;
    ALTER TABLE "bom_files" ADD COLUMN "review_approval_note" varchar;

    ALTER TABLE "bom_files" ADD CONSTRAINT "bom_files_review_approval_requested_by_id_users_id_fk" FOREIGN KEY ("review_approval_requested_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "bom_files" ADD CONSTRAINT "bom_files_review_approval_decided_by_id_users_id_fk" FOREIGN KEY ("review_approval_decided_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;

    CREATE INDEX "bom_files_review_approval_status_idx" ON "bom_files" USING btree ("review_approval_status");
    CREATE INDEX "bom_files_review_approval_requested_by_idx" ON "bom_files" USING btree ("review_approval_requested_by_id");
    -- 关系字段即使没写 index: true，Payload 也会建索引
    CREATE INDEX "bom_files_review_approval_decided_by_idx" ON "bom_files" USING btree ("review_approval_decided_by_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS "bom_files_review_approval_decided_by_idx";
    DROP INDEX IF EXISTS "bom_files_review_approval_requested_by_idx";
    DROP INDEX IF EXISTS "bom_files_review_approval_status_idx";

    ALTER TABLE "bom_files" DROP CONSTRAINT IF EXISTS "bom_files_review_approval_decided_by_id_users_id_fk";
    ALTER TABLE "bom_files" DROP CONSTRAINT IF EXISTS "bom_files_review_approval_requested_by_id_users_id_fk";
    ALTER TABLE "bom_files" DROP COLUMN IF EXISTS "review_approval_note";
    ALTER TABLE "bom_files" DROP COLUMN IF EXISTS "review_approval_decided_at";
    ALTER TABLE "bom_files" DROP COLUMN IF EXISTS "review_approval_decided_by_id";
    ALTER TABLE "bom_files" DROP COLUMN IF EXISTS "review_approval_requested_at";
    ALTER TABLE "bom_files" DROP COLUMN IF EXISTS "review_approval_requested_by_id";
    ALTER TABLE "bom_files" DROP COLUMN IF EXISTS "review_approval_status";
    DROP TYPE IF EXISTS "enum_bom_files_review_approval_status";

    ALTER TABLE "customers" DROP COLUMN IF EXISTS "review_approval_required";
    -- 枚举值 review.approve 在 PostgreSQL 里加上了就删不掉（要重建类型）：down 不处理它
  `)
}
