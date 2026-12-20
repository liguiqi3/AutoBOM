import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 焊接板的数据修正（接在 20261222_010000_solder_boards 之后）：把「BOM焊接」的两个权限点补进内置角色。
// 给法与 bom.read / bom.import 一一对应（代码里 builtInRoles.ts 也是这么写的）：
//   solder.read   → 有 bom.read 的内置角色都给（系统管理员、物料工程师、只读审计员、普通用户）
//   solder.upload → 有 bom.import 的内置角色都给（系统管理员、物料工程师、普通用户；审计员不给）
// 只补缺失的；管理员调整过角色（例如已经收走了 BOM：查看）时，不再替他做决定

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    INSERT INTO "roles_permissions" ("order", "parent_id", "value")
    SELECT (SELECT COALESCE(MAX(p2."order"), -1) + 1 FROM "roles_permissions" p2 WHERE p2."parent_id" = r."id"),
           r."id",
           v."value"::enum_roles_permissions
      FROM "roles" r
      CROSS JOIN (VALUES ('solder.read'), ('solder.upload')) AS v("value")
     WHERE ((v."value" = 'solder.read'
             AND EXISTS (SELECT 1 FROM "roles_permissions" p WHERE p."parent_id" = r."id" AND p."value" = 'bom.read'))
         OR (v."value" = 'solder.upload'
             AND EXISTS (SELECT 1 FROM "roles_permissions" p WHERE p."parent_id" = r."id" AND p."value" = 'bom.import')))
       AND NOT EXISTS (
         SELECT 1 FROM "roles_permissions" p
          WHERE p."parent_id" = r."id" AND p."value" = v."value"::enum_roles_permissions)
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  // down 一律删掉所有角色的 solder.read / solder.upload，不分是这条迁移给的还是管理员后来授的：
  // 回滚的语义就是回到这条迁移执行之前——那时权限枚举里还没有这两个值（010000 才加上，PG 的枚举值
  // 加上了就删不掉，见它的 down），任何角色都不可能带着它们。只删「有 bom.* 对应点的」反而会在
  // 回滚后的世界里留下当时不可能存在的权限行；演练整链 down 时按这里理解，不用再推一遍
  await db.execute(sql`
    DELETE FROM "roles_permissions" p
     WHERE p."value" IN ('solder.read', 'solder.upload')
  `)
}
