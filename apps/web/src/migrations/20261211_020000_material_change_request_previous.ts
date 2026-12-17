import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 变更申请记下改动之前的值（清单第 143 节）：material_change_requests 加一列 previous_changes（jsonb，可空）。
// 审批通过时在同一个事务里写入：目标物料各拟变更字段改之前的值，与拟变更内容（proposed_changes）同一口径；
// 读取在列表接口与物料数据治理页（已通过的申请显示「改之前 → 改之后」）。
// 列名、类型照「按配置推送」生成出来的样子手写（json 字段是 jsonb、可空）；没有存量数据要回填——
// 这一版之前通过的申请没有记改之前的值，留空，页面上只显示拟改为

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "material_change_requests" ADD COLUMN "previous_changes" jsonb;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "material_change_requests" DROP COLUMN IF EXISTS "previous_changes";
  `)
}
