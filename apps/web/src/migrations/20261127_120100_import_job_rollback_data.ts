import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 导入任务回滚的数据修正（接着 20261127_120000_import_job_rollback）：
// 1. 新权限点 jobs.rollback 补给内置的「物料工程师」与「系统管理员」——只补缺失的，且只补给仍然持有「重试」的角色：
//    管理员调整过这个角色（例如已经去掉了重试）时不替他做决定。系统管理员在判断上始终拥有全部权限（不依赖存下来的权限集），
//    补上只是为了让后台的角色表单里它是勾满的
// 2. 存量任务上的「可回滚」标记按实际支持的类型改正。此前上传、数据导入、重新解析三个入口一律写 true，但回滚从来没有实现；
//    现在只有 BOM 转化（含重新解析，每次都会新建一份 BOM）与「新建了草稿版本」的规则导入可以回滚

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    INSERT INTO "roles_permissions" ("order", "parent_id", "value")
    SELECT (SELECT COALESCE(MAX(p2."order"), -1) + 1 FROM "roles_permissions" p2 WHERE p2."parent_id" = r."id"),
           r."id",
           'jobs.rollback'::enum_roles_permissions
      FROM "roles" r
     WHERE r."code" IN ('engineer', 'admin')
       AND EXISTS (SELECT 1 FROM "roles_permissions" p WHERE p."parent_id" = r."id" AND p."value" = 'jobs.retry')
       AND NOT EXISTS (SELECT 1 FROM "roles_permissions" p WHERE p."parent_id" = r."id" AND p."value" = 'jobs.rollback')`)

  await db.execute(sql`
    UPDATE "import_jobs" SET "rollbackable" = false
     WHERE "job_type" IN ('truth_import', 'material_import')
        OR ("job_type" = 'rule_import' AND "final_stats"->>'reusedExistingVersion' = 'true')`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DELETE FROM "roles_permissions" p USING "roles" r
     WHERE p."parent_id" = r."id" AND r."code" IN ('engineer', 'admin') AND p."value" = 'jobs.rollback'`)
  // 「可回滚」标记不还原：迁移前的值本来就与事实不符，留着改正后的值
}
