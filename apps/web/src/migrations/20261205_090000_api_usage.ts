import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 开放 API 用量与每日转化额度（v0.41.0）：
// - api_keys 加一列每日转化额度（daily_conversion_quota），留空表示不限制；
// - 新表 api_usage_daily：每个 API 密钥每天一行，只由 modules/platform/services/apiUsage.ts 用 SQL 累加
//   （请求数、转化次数与行数、被限流与被拒绝的次数、各接口的请求数），额度预留靠同一行上的原子累加。
// 「一天」按 API_USAGE_TIMEZONE（默认 Asia/Shanghai）的自然日算，day 就是那个时区下的 YYYY-MM-DD。
// 对密钥的关联可空：密钥被删除后置空，用量历史保留，靠密钥前缀（key_prefix）仍能认出是哪把密钥。
// 索引名 key_day_idx 是 Payload 按关联字段名 key 与 day 拼出来的（不带表名前缀），照推送出来的结构手写。

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "api_keys" ADD COLUMN "daily_conversion_quota" numeric;

    CREATE TABLE "api_usage_daily" (
    	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    	"key_id" uuid,
    	"key_prefix" varchar NOT NULL,
    	"day" varchar NOT NULL,
    	"requests" numeric DEFAULT 0,
    	"conversions" numeric DEFAULT 0,
    	"converted_rows" numeric DEFAULT 0,
    	"rate_limited" numeric DEFAULT 0,
    	"denied" numeric DEFAULT 0,
    	"endpoints" jsonb,
    	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
    ALTER TABLE "api_usage_daily" ADD CONSTRAINT "api_usage_daily_key_id_api_keys_id_fk" FOREIGN KEY ("key_id") REFERENCES "public"."api_keys"("id") ON DELETE set null ON UPDATE no action;
    CREATE UNIQUE INDEX "key_day_idx" ON "api_usage_daily" USING btree ("key_id", "day");
    CREATE INDEX "api_usage_daily_created_at_idx" ON "api_usage_daily" USING btree ("created_at");
    CREATE INDEX "api_usage_daily_day_idx" ON "api_usage_daily" USING btree ("day");
    CREATE INDEX "api_usage_daily_key_idx" ON "api_usage_daily" USING btree ("key_id");
    CREATE INDEX "api_usage_daily_updated_at_idx" ON "api_usage_daily" USING btree ("updated_at");

    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "api_usage_daily_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_api_usage_daily_fk" FOREIGN KEY ("api_usage_daily_id") REFERENCES "public"."api_usage_daily"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "payload_locked_documents_rels_api_usage_daily_id_idx" ON "payload_locked_documents_rels" USING btree ("api_usage_daily_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS "payload_locked_documents_rels_api_usage_daily_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_api_usage_daily_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "api_usage_daily_id";

    DROP TABLE IF EXISTS "api_usage_daily";
    ALTER TABLE "api_keys" DROP COLUMN IF EXISTS "daily_conversion_quota";
  `)
}
