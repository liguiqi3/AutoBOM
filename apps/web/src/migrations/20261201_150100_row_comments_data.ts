import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 行评论的数据修正（接在 20261201_150000_row_comments 之后）：把「复核：内部备注」补进内置角色。
//   系统管理员、物料工程师（预置里本来就有分派、分诊的人）  review.note
// 只读审计员与普通用户不进这份名单：审计员不参与复核，普通用户只看得到对客户的提问（内部备注是复核人员之间的讨论）。
// 只补缺失的；管理员调整过角色（例如已经收走了人工确认）时，不再替他做决定

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    INSERT INTO "roles_permissions" ("order", "parent_id", "value")
    SELECT (SELECT COALESCE(MAX(p2."order"), -1) + 1 FROM "roles_permissions" p2 WHERE p2."parent_id" = r."id"),
           r."id",
           'review.note'::enum_roles_permissions
      FROM "roles" r
     WHERE r."code" IN ('admin', 'engineer')
       AND EXISTS (SELECT 1 FROM "roles_permissions" p WHERE p."parent_id" = r."id" AND p."value" = 'review.assign')
       AND NOT EXISTS (SELECT 1 FROM "roles_permissions" p WHERE p."parent_id" = r."id" AND p."value" = 'review.note'::enum_roles_permissions)`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DELETE FROM "roles_permissions" p USING "roles" r
     WHERE p."parent_id" = r."id"
       AND r."code" IN ('admin', 'engineer')
       AND p."value" = 'review.note'::enum_roles_permissions`)
}
