import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 开放 API 用量的额度提醒记录（v0.42.0）：
// api_usage_daily 加一列 quota_alerts（jsonb，可空）——今天已经提醒过哪些额度阈值，形如 {"80": 10, "100": 10}：
// 键是阈值（百分比），值是提醒当时的每日转化额度。同一个额度下每个阈值每天只提醒一次；
// 额度调整之后每个阈值对应的次数变了，按新额度重新提醒。
// 由 Worker 的额度提醒经 modules/platform/services/apiUsageAlerts.ts 用「比较并设置」的 UPDATE 写入：多个 Worker 同时跑，同一条提醒只会发出一次

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "api_usage_daily" ADD COLUMN "quota_alerts" jsonb;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "api_usage_daily" DROP COLUMN IF EXISTS "quota_alerts";
  `)
}
