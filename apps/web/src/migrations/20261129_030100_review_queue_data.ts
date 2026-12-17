import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 复核队列的数据修正（接着 20261129_030000_review_queue），两件事：
// 1) 把三个新权限点补进内置角色的权限集——只补缺失的，且只补给仍然持有「BOM：人工确认」的角色（不能复核的人也不该领取或分派）：
//      物料工程师、系统管理员   领取、分派、分诊
//      普通用户               领取（在自己的客户范围内）
//    管理员调整过某个角色（例如已经去掉了人工确认）时不替他做决定。系统管理员在判断上始终拥有全部权限，
//    补上只是为了让后台的角色表单里它是勾满的
//    管理员自己加的角色不受影响：要给它们开这些权限点，在后台的角色表单里勾选
// 2) 存量 BOM 补记「复核完成」时间：升级之后队列按这个时间判断一份 BOM 是否已经处理完，
//    匹配已完成、并且已经没有待处理行的 BOM 不补的话会算作「未完成」。时间取这份 BOM 上最后一次人工确认的时间，没有确认记录的取最后更新时间。
//    还有待处理行的 BOM 保持未完成，升级后直接出现在队列里——这正是它们本来的状态

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    INSERT INTO "roles_permissions" ("order", "parent_id", "value")
    SELECT (SELECT COALESCE(MAX(p2."order"), -1) + 1 FROM "roles_permissions" p2 WHERE p2."parent_id" = r."id"),
           r."id",
           v."value"::enum_roles_permissions
      FROM "roles" r
      CROSS JOIN (VALUES ('review.claim'), ('review.assign'), ('review.triage')) AS v("value")
     WHERE r."code" IN ('engineer', 'admin')
       AND EXISTS (SELECT 1 FROM "roles_permissions" p WHERE p."parent_id" = r."id" AND p."value" = 'bom.review')
       AND NOT EXISTS (SELECT 1 FROM "roles_permissions" p WHERE p."parent_id" = r."id" AND p."value" = v."value"::enum_roles_permissions)`)

  await db.execute(sql`
    INSERT INTO "roles_permissions" ("order", "parent_id", "value")
    SELECT (SELECT COALESCE(MAX(p2."order"), -1) + 1 FROM "roles_permissions" p2 WHERE p2."parent_id" = r."id"),
           r."id",
           'review.claim'::enum_roles_permissions
      FROM "roles" r
     WHERE r."code" = 'user'
       AND EXISTS (SELECT 1 FROM "roles_permissions" p WHERE p."parent_id" = r."id" AND p."value" = 'bom.review')
       AND NOT EXISTS (SELECT 1 FROM "roles_permissions" p WHERE p."parent_id" = r."id" AND p."value" = 'review.claim')`)

  await db.execute(sql`
    UPDATE "bom_files" bf
       SET "review_completed_at" = COALESCE(
             (SELECT max(rv."reviewed_at") FROM "bom_row_reviews" rv JOIN "bom_rows" br ON br."id" = rv."bom_row_id" WHERE br."bom_file_id" = bf."id"),
             bf."updated_at")
     WHERE bf."parse_status" = 'completed'
       AND bf."review_completed_at" IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM "bom_rows" br
          WHERE br."bom_file_id" = bf."id" AND br."current_status" IN ('matched', 'needs_review')
       )`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DELETE FROM "roles_permissions" p USING "roles" r
     WHERE p."parent_id" = r."id"
       AND r."code" IN ('engineer', 'admin', 'user')
       AND p."value" IN ('review.claim', 'review.assign', 'review.triage')`)
}
