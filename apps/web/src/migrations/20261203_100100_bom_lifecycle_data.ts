import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// BOM 生命周期与冻结的数据修正（接在 20261203_100000_bom_lifecycle_and_derivation 之后）：
// 把「BOM：状态流转与冻结」（bom.lifecycle）补进内置角色：系统管理员与物料工程师。
// 只补缺失的；管理员调整过角色（例如已经收走了数据维护或分诊）时，不再替其做决定。

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    INSERT INTO "roles_permissions" ("order", "parent_id", "value")
    SELECT (SELECT COALESCE(MAX(p2."order"), -1) + 1 FROM "roles_permissions" p2 WHERE p2."parent_id" = r."id"),
           r."id",
           'bom.lifecycle'::enum_roles_permissions
      FROM "roles" r
     WHERE r."code" IN ('admin', 'engineer')
       AND EXISTS (SELECT 1 FROM "roles_permissions" p WHERE p."parent_id" = r."id" AND p."value" = 'review.triage')
       AND NOT EXISTS (SELECT 1 FROM "roles_permissions" p WHERE p."parent_id" = r."id" AND p."value" = 'bom.lifecycle'::enum_roles_permissions)`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DELETE FROM "roles_permissions" p USING "roles" r
     WHERE p."parent_id" = r."id"
       AND r."code" IN ('admin', 'engineer')
       AND p."value" = 'bom.lifecycle'::enum_roles_permissions`)
}
