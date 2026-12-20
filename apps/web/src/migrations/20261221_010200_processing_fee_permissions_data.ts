import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 加工费的数据修正（接在 20261221_010100_processing_fee_library 之后）：把两个新权限点补进内置角色。
//   能看报价单的角色（系统管理员、物料工程师、只读审计员）  加工费：查看
//   能维护价格的角色（系统管理员、物料工程师）              加工费：维护（建草稿、上调、发布、映射）
// 普通用户不给（照 prices.* 的给法：普通用户看不到成本）。只补缺失的；管理员调整过某个角色时，不再替他做决定
// （与 20261130_090100_quotation_data 同一套写法）

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    INSERT INTO "roles_permissions" ("order", "parent_id", "value")
    SELECT (SELECT COALESCE(MAX(p2."order"), -1) + 1 FROM "roles_permissions" p2 WHERE p2."parent_id" = r."id"),
           r."id",
           v."value"::enum_roles_permissions
      FROM "roles" r
      CROSS JOIN (VALUES ('fees.read')) AS v("value")
     WHERE r."code" IN ('admin', 'engineer', 'auditor')
       AND EXISTS (SELECT 1 FROM "roles_permissions" p WHERE p."parent_id" = r."id" AND p."value" = 'admin.access')
       AND NOT EXISTS (SELECT 1 FROM "roles_permissions" p WHERE p."parent_id" = r."id" AND p."value" = v."value"::enum_roles_permissions)`)

  await db.execute(sql`
    INSERT INTO "roles_permissions" ("order", "parent_id", "value")
    SELECT (SELECT COALESCE(MAX(p2."order"), -1) + 1 FROM "roles_permissions" p2 WHERE p2."parent_id" = r."id"),
           r."id",
           v."value"::enum_roles_permissions
      FROM "roles" r
      CROSS JOIN (VALUES ('fees.manage')) AS v("value")
     WHERE r."code" IN ('admin', 'engineer')
       AND EXISTS (SELECT 1 FROM "roles_permissions" p WHERE p."parent_id" = r."id" AND p."value" = 'prices.manage')
       AND NOT EXISTS (SELECT 1 FROM "roles_permissions" p WHERE p."parent_id" = r."id" AND p."value" = v."value"::enum_roles_permissions)`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DELETE FROM "roles_permissions" p USING "roles" r
     WHERE p."parent_id" = r."id"
       AND r."code" IN ('admin', 'engineer', 'auditor')
       AND p."value" IN ('fees.read', 'fees.manage')`)
}
