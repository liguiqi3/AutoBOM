import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// libraries.own 的数据修正（接在 20261226_010100_libraries_own_permission_enum 之后）：把「物料库：自建维护」补进内置角色。
// 给法（代码里 builtInRoles.ts 也是这么写的）：
//   物料工程师  有 materials.write 的给（系统管理员、物料工程师）——维护物料的人也能建自己的库
//   普通用户    有 bom.import 且没有 materials.write 的给——上传 BOM 的人可以导入自己的物料数据、匹配时用自己的库
//   只读审计员  不给：它不写任何业务数据
// 只补缺失的；管理员调整过角色（例如已经收走了别的权限）时，不再替他做决定
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    INSERT INTO "roles_permissions" ("order", "parent_id", "value")
    SELECT (SELECT COALESCE(MAX(p2."order"), -1) + 1 FROM "roles_permissions" p2 WHERE p2."parent_id" = r."id"),
           r."id",
           'libraries.own'::enum_roles_permissions
      FROM "roles" r
     WHERE (EXISTS (SELECT 1 FROM "roles_permissions" p WHERE p."parent_id" = r."id" AND p."value" IN ('materials.write', 'bom.import')))
       AND NOT EXISTS (SELECT 1 FROM "roles_permissions" p WHERE p."parent_id" = r."id" AND p."value" = 'libraries.own'::enum_roles_permissions)
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  // down 一律删掉所有角色的 libraries.own，不分是这条迁移给的还是管理员后来授的：
  // 回滚的语义就是回到这条迁移执行之前——那时权限枚举里还没有这个值（010100 才加上，PG 的枚举值加上了就删不掉，见它的 down）
  await db.execute(sql`
    DELETE FROM "roles_permissions" p
     WHERE p."value" = 'libraries.own'
  `)
}
