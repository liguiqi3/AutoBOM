import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 文件管理经开放接口开放（清单第 194 节）：API 密钥的作用域多一个 files:write。
// 作用域在库里是枚举类型 enum_api_keys_scopes，新值只能追加。照 Payload 按配置推送出来的样子手写，
// 与 reviews:write 那条（20261218_010000_api_key_reviews_scope）同款。
// 没有存量数据要回填：已有的密钥不带这个作用域，照旧。
// 文件名的时间戳取 010300、排在焊接那批迁移（20261222_010100_solder_roles_data）与
// solder 作用域迁移（20261222_010200_solder_api_scopes）之后。

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TYPE "public"."enum_api_keys_scopes" ADD VALUE IF NOT EXISTS 'files:write';
  `)
}

export async function down(_args: MigrateDownArgs): Promise<void> {
  // 枚举的取值删不掉（PostgreSQL 不支持删单个取值）：回退之后这个取值留在类型里。
  // 旧版本的配置里没有它：签发密钥时选不上；已经带着它的密钥按推断不影响旧版本运行
  // （旧版本只在各条路由上查密钥带不带它认识的作用域）——没有在旧版本上实测。
}
