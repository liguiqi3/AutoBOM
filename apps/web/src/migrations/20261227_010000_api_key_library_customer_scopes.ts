import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// API 密钥作用域加三个值（清单第 206 节）：物料库的读取与维护、客户列表的读取。
// 作用域在库里是枚举类型 enum_api_keys_scopes，新值只能追加；照既有迁移的写法手写，不涉及存量数据
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TYPE "public"."enum_api_keys_scopes" ADD VALUE IF NOT EXISTS 'libraries:read';
    ALTER TYPE "public"."enum_api_keys_scopes" ADD VALUE IF NOT EXISTS 'libraries:write';
    ALTER TYPE "public"."enum_api_keys_scopes" ADD VALUE IF NOT EXISTS 'customers:read';
  `)
}

export async function down(_args: MigrateDownArgs): Promise<void> {
  // 枚举的取值删不掉（PostgreSQL 不支持删单个取值）：回退之后这三个取值留在类型里。
  // 旧版本的配置里没有它们：已带着它们的密钥在旧版本里只影响密钥页的作用域显示，不影响别的接口
}
