import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 导入任务的回滚（平台蓝图阶段 2-补，清单 N2-02）：import-jobs 原先只有 rollbackable（布尔）与 rolledBackAt 两个字段，
// 没有任何实现。回滚在队列里执行，需要能看到进行中与失败两种状态，所以加 rollback_status 与 rollback_error。
// 同时新增权限点 jobs.rollback：角色的权限点是枚举类型存的，要先把值加进枚举。
//
// 这个迁移只改表结构。往角色里补这个权限点、改正存量任务上的「可回滚」标记在下一个迁移里做——
// Payload 把每个迁移放在一个事务里执行，而 PostgreSQL 不允许在同一个事务里使用刚加进枚举的值

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TYPE "enum_import_jobs_rollback_status" AS ENUM ('rolling_back', 'rolled_back', 'failed');

    ALTER TABLE "import_jobs" ADD COLUMN "rollback_status" enum_import_jobs_rollback_status;
    ALTER TABLE "import_jobs" ADD COLUMN "rollback_error" varchar;
    CREATE INDEX "import_jobs_rollback_status_idx" ON "import_jobs" USING btree ("rollback_status");

    ALTER TYPE "enum_roles_permissions" ADD VALUE IF NOT EXISTS 'jobs.rollback';
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  // 枚举值 jobs.rollback 留在 enum_roles_permissions 里：PostgreSQL 不能从枚举类型里删掉单个值（只能重建类型），
  // 而回滚到上一版之后没有任何代码会读它，留着无害。下一个迁移的 down 会删掉引用它的行
  await db.execute(sql`
    DROP INDEX IF EXISTS "import_jobs_rollback_status_idx";
    ALTER TABLE "import_jobs" DROP COLUMN IF EXISTS "rollback_error";
    ALTER TABLE "import_jobs" DROP COLUMN IF EXISTS "rollback_status";
    DROP TYPE IF EXISTS "enum_import_jobs_rollback_status";
  `)
}
