import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 成本与报价的数据修正（接在 20261130_090000_quotation 之后）：把五个新权限点补进内置角色。
//   能进后台、能看物料的角色（系统管理员、物料工程师、只读审计员）  价格：查看、报价单：查看
//   另外能维护物料的角色（系统管理员、物料工程师）                  价格：维护、报价单：创建与计价、报价单：发布
// 普通用户不进后台，默认拿不到——成本与毛利是敏感数据（平台蓝图 3.8 的字段级权限还没做，先用权限点把住）。
// 只补缺失的；管理员调整过某个角色（例如已经收走了进后台的权限）时，不再替他做决定

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    INSERT INTO "roles_permissions" ("order", "parent_id", "value")
    SELECT (SELECT COALESCE(MAX(p2."order"), -1) + 1 FROM "roles_permissions" p2 WHERE p2."parent_id" = r."id"),
           r."id",
           v."value"::enum_roles_permissions
      FROM "roles" r
      CROSS JOIN (VALUES ('prices.read'), ('quotes.read')) AS v("value")
     WHERE r."code" IN ('admin', 'engineer', 'auditor')
       AND EXISTS (SELECT 1 FROM "roles_permissions" p WHERE p."parent_id" = r."id" AND p."value" = 'admin.access')
       AND NOT EXISTS (SELECT 1 FROM "roles_permissions" p WHERE p."parent_id" = r."id" AND p."value" = v."value"::enum_roles_permissions)`)

  await db.execute(sql`
    INSERT INTO "roles_permissions" ("order", "parent_id", "value")
    SELECT (SELECT COALESCE(MAX(p2."order"), -1) + 1 FROM "roles_permissions" p2 WHERE p2."parent_id" = r."id"),
           r."id",
           v."value"::enum_roles_permissions
      FROM "roles" r
      CROSS JOIN (VALUES ('prices.manage'), ('quotes.create'), ('quotes.issue')) AS v("value")
     WHERE r."code" IN ('admin', 'engineer')
       AND EXISTS (SELECT 1 FROM "roles_permissions" p WHERE p."parent_id" = r."id" AND p."value" = 'materials.write')
       AND NOT EXISTS (SELECT 1 FROM "roles_permissions" p WHERE p."parent_id" = r."id" AND p."value" = v."value"::enum_roles_permissions)`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DELETE FROM "roles_permissions" p USING "roles" r
     WHERE p."parent_id" = r."id"
       AND r."code" IN ('admin', 'engineer', 'auditor')
       AND p."value" IN ('prices.read', 'prices.manage', 'quotes.read', 'quotes.create', 'quotes.issue')`)
}
