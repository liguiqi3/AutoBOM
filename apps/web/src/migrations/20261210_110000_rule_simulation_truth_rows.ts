import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 拿真值表核对发布前仿真（清单第 140 节）：
// - rule_simulation_rows 的差异类型（枚举 enum_rule_simulation_rows_kind）多一个值 truth_mismatch：拿真值表核对、对不上的行；
// - rule_simulation_rows 多一列 truth（jsonb）：这一行命中的真值记录说了什么（类别、期望物料），差异行上是 jsonb 的 null。
// 没有存量数据要回填：升级前留下的仿真记录只有差异行
//
// down：PostgreSQL 去不掉枚举里的一个值，只能把类型重建一遍。同一个事务里先删后建同名枚举会报「已经存在」，
// 所以先把旧类型改名让出名字，按原来的四个值重建，这一列改回去之后再把旧类型删掉

export async function up({ db }: MigrateUpArgs): Promise<void> {
  // 按配置推送过结构的开发库里这个值、这一列已经有了：加了也不报错
  await db.execute(sql`
    ALTER TYPE "public"."enum_rule_simulation_rows_kind" ADD VALUE IF NOT EXISTS 'truth_mismatch';
    ALTER TABLE "rule_simulation_rows" ADD COLUMN IF NOT EXISTS "truth" jsonb;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "rule_simulation_rows" ALTER COLUMN "kind" TYPE varchar USING "kind"::varchar;
    DELETE FROM "rule_simulation_rows" WHERE "kind" = 'truth_mismatch';
    ALTER TYPE "public"."enum_rule_simulation_rows_kind" RENAME TO "enum_rule_simulation_rows_kind_old";
    CREATE TYPE "public"."enum_rule_simulation_rows_kind" AS ENUM('lost', 'changed', 'gained', 'score_changed');
    ALTER TABLE "rule_simulation_rows" ALTER COLUMN "kind" TYPE "public"."enum_rule_simulation_rows_kind" USING "kind"::"public"."enum_rule_simulation_rows_kind";
    DROP TYPE "public"."enum_rule_simulation_rows_kind_old";
    ALTER TABLE "rule_simulation_rows" DROP COLUMN IF EXISTS "truth";
  `)
}
