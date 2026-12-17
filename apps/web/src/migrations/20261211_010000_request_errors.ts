import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 意外错误落库（清单第 141 节）：新表 request_errors——路由回 500 之前记下的一条
// （追踪号、方法、路径、状态码、错误的名称 / 原因 / 代码 / 调用栈、账号、应用版本）。
// 写入在平台基础设施层，直接写 SQL（lib/errors/record.ts）；读取经 platform 模块的 request-errors 集合（后台只读），
// 运维台凭追踪号查；保留期清理在 services/dataRetention.ts（固定 90 天）。
// 索引名、外键名照「按配置推送」生成出来的样子手写；与配置是否一致用 push-vs-migrate.sh 逐项比对。
// 没有存量数据要回填

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE "request_errors" (
    	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    	"request_id" varchar NOT NULL,
    	"method" varchar,
    	"path" varchar,
    	"status" numeric DEFAULT 500 NOT NULL,
    	"error_name" varchar,
    	"error_message" varchar,
    	"error_code" varchar,
    	"stack" varchar,
    	"user_id" uuid,
    	"app_version" varchar,
    	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
    ALTER TABLE "request_errors" ADD CONSTRAINT "request_errors_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    CREATE INDEX "request_errors_request_id_idx" ON "request_errors" USING btree ("request_id");
    CREATE INDEX "request_errors_user_idx" ON "request_errors" USING btree ("user_id");
    CREATE INDEX "request_errors_updated_at_idx" ON "request_errors" USING btree ("updated_at");
    CREATE INDEX "request_errors_created_at_idx" ON "request_errors" USING btree ("created_at");

    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "request_errors_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_request_errors_fk" FOREIGN KEY ("request_errors_id") REFERENCES "public"."request_errors"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "payload_locked_documents_rels_request_errors_id_idx" ON "payload_locked_documents_rels" USING btree ("request_errors_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS "payload_locked_documents_rels_request_errors_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_request_errors_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "request_errors_id";

    DROP TABLE IF EXISTS "request_errors";
  `)
}
