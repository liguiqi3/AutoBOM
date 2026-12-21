import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// sso.manage 的数据修正（接在 20261225_010100_sso_permission_enum 之后）：把「企业登录：管理」补进内置角色。
//   系统管理员  sso.manage（内置角色清单里只有系统管理员有：admin 的权限集是全集，见 builtInRoles.ts）
// 物料工程师、只读审计员与普通用户不进这份名单：配企业登录是部署级的管理动作，交账号与角色那一组管。
// 只补缺失的；管理员调整过角色（例如已经收走了别的权限）时，不再替他做决定
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    INSERT INTO "roles_permissions" ("order", "parent_id", "value")
    SELECT (SELECT COALESCE(MAX(p2."order"), -1) + 1 FROM "roles_permissions" p2 WHERE p2."parent_id" = r."id"),
           r."id",
           'sso.manage'::enum_roles_permissions
      FROM "roles" r
     WHERE r."code" = 'admin'
       AND EXISTS (SELECT 1 FROM "roles_permissions" p WHERE p."parent_id" = r."id" AND p."value" = 'admin.access')
       AND NOT EXISTS (SELECT 1 FROM "roles_permissions" p WHERE p."parent_id" = r."id" AND p."value" = 'sso.manage'::enum_roles_permissions)`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DELETE FROM "roles_permissions" p USING "roles" r
     WHERE p."parent_id" = r."id"
       AND r."code" = 'admin'
       AND p."value" = 'sso.manage'::enum_roles_permissions`)
}
