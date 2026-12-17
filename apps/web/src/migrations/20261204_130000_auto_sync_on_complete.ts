import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// v0.36.0：外部系统连接增加「转化完成后自动同步」——开关、开启人与开启时间。
// 自动同步以开启人的身份执行，事后能追溯是谁授权把 BOM 内容自动写到外部系统的。
// 开关默认关闭；开启人与开启时间由集合的 beforeChange 钩子在开关由关变开时写入
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "integration_connections" ADD COLUMN "auto_sync_on_complete" boolean DEFAULT false;
    ALTER TABLE "integration_connections" ADD COLUMN "auto_sync_enabled_by_id" uuid;
    ALTER TABLE "integration_connections" ADD COLUMN "auto_sync_enabled_at" timestamp(3) with time zone;
    ALTER TABLE "integration_connections" ADD CONSTRAINT "integration_connections_auto_sync_enabled_by_id_users_id_fk" FOREIGN KEY ("auto_sync_enabled_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    CREATE INDEX "integration_connections_auto_sync_enabled_by_idx" ON "integration_connections" USING btree ("auto_sync_enabled_by_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS "integration_connections_auto_sync_enabled_by_idx";
    ALTER TABLE "integration_connections" DROP CONSTRAINT IF EXISTS "integration_connections_auto_sync_enabled_by_id_users_id_fk";
    ALTER TABLE "integration_connections" DROP COLUMN IF EXISTS "auto_sync_enabled_at";
    ALTER TABLE "integration_connections" DROP COLUMN IF EXISTS "auto_sync_enabled_by_id";
    ALTER TABLE "integration_connections" DROP COLUMN IF EXISTS "auto_sync_on_complete";
  `)
}
