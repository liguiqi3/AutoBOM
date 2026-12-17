import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 站内通知（平台蓝图 9.6、阶段 3-2）：每个接收人一条，由 notify 模块的服务写入；本人可读、可标已读。
// 通知里只存类型、参数与链接，文案在读取时按界面语言渲染——所以类型是普通文本，新增通知类型不用迁移。
// 另外给 bom-files 加两个时间字段：截止前提醒过、超期后上次提醒是什么时候（复核提醒的定时任务用，平台蓝图 9.6）

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE "notifications" (
    	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    	"kind" varchar NOT NULL,
    	"link" varchar,
    	"target_id" varchar,
    	"read_at" timestamp(3) with time zone,
    	"emailed_at" timestamp(3) with time zone,
    	"data" jsonb,
    	"recipient_id" uuid NOT NULL,
    	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );

    -- 收件箱跟着账号走：账号删了，名下的通知一并删掉。接收人是必填的，照 Payload 默认的 SET NULL 去删账号只会报晦涩的约束错误
    ALTER TABLE "notifications" ADD CONSTRAINT "notifications_recipient_id_users_id_fk" FOREIGN KEY ("recipient_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;

    CREATE INDEX "notifications_recipient_idx" ON "notifications" USING btree ("recipient_id");
    CREATE INDEX "notifications_kind_idx" ON "notifications" USING btree ("kind");
    CREATE INDEX "notifications_target_id_idx" ON "notifications" USING btree ("target_id");
    CREATE INDEX "notifications_read_at_idx" ON "notifications" USING btree ("read_at");
    CREATE INDEX "notifications_updated_at_idx" ON "notifications" USING btree ("updated_at");
    CREATE INDEX "notifications_created_at_idx" ON "notifications" USING btree ("created_at");
    -- 未读数每个打开着的页头每分钟查一次：只扫未读的部分索引
    CREATE INDEX "notifications_unread_idx" ON "notifications" USING btree ("recipient_id", "created_at" DESC) WHERE "read_at" IS NULL;

    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "notifications_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_notifications_fk" FOREIGN KEY ("notifications_id") REFERENCES "public"."notifications"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "payload_locked_documents_rels_notifications_id_idx" ON "payload_locked_documents_rels" USING btree ("notifications_id");

    ALTER TABLE "bom_files" ADD COLUMN "review_due_soon_notified_at" timestamp(3) with time zone;
    ALTER TABLE "bom_files" ADD COLUMN "review_overdue_notified_at" timestamp(3) with time zone;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "bom_files" DROP COLUMN IF EXISTS "review_overdue_notified_at";
    ALTER TABLE "bom_files" DROP COLUMN IF EXISTS "review_due_soon_notified_at";

    DROP INDEX IF EXISTS "payload_locked_documents_rels_notifications_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_notifications_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "notifications_id";

    DROP TABLE IF EXISTS "notifications";
  `)
}
