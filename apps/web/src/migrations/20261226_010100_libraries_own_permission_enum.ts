import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 权限点「物料库：自建维护」（libraries.own，清单第 205 节）：作用域在库里是枚举类型 enum_roles_permissions，新值只能追加。
// 枚举加值与用到它的数据修正不能放在同一个事务里（照 row_comments 的做法），补进内置角色的是下一条迁移
// 20261226_010200_libraries_own_roles。没有存量数据要回填
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TYPE "public"."enum_roles_permissions" ADD VALUE IF NOT EXISTS 'libraries.own';
  `)
}

export async function down(_args: MigrateDownArgs): Promise<void> {
  // 枚举的取值删不掉（PostgreSQL 不支持删单个取值）：回退之后这个取值留在类型里。
  // 旧版本的配置里没有它：角色表单选不上（没有这个权限点），已带着它的角色按推断不影响旧版本运行——没有在旧版本上实测
}
