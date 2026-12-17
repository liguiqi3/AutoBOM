import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 平台蓝图阶段 6 第三轮（N6-01）：新增事务任务外箱表 job_outbox（与业务写库在同一 PostgreSQL 事务内入队）
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TYPE "public"."enum_job_outbox_queue_name" AS ENUM(
      'import-queue',
      'matching-queue',
      'export-queue',
      'notification-queue',
      'quotation-queue'
    );
    CREATE TYPE "public"."enum_job_outbox_status" AS ENUM('pending', 'dispatched', 'failed');

    CREATE TABLE "job_outbox" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "queue_name" "enum_job_outbox_queue_name" NOT NULL,
      "job_name" varchar NOT NULL,
      "job_id" varchar NOT NULL,
      "payload_data" jsonb NOT NULL,
      "job_options" jsonb,
      "status" "enum_job_outbox_status" DEFAULT 'pending' NOT NULL,
      "attempts" numeric DEFAULT 0 NOT NULL,
      "last_error" varchar,
      "dispatched_at" timestamp(3) with time zone,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );

    CREATE INDEX "job_outbox_queue_name_idx" ON "job_outbox" USING btree ("queue_name");
    CREATE INDEX "job_outbox_job_id_idx" ON "job_outbox" USING btree ("job_id");
    CREATE INDEX "job_outbox_status_idx" ON "job_outbox" USING btree ("status");
    CREATE INDEX "job_outbox_updated_at_idx" ON "job_outbox" USING btree ("updated_at");
    CREATE INDEX "job_outbox_created_at_idx" ON "job_outbox" USING btree ("created_at");

    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "job_outbox_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_job_outbox_fk" FOREIGN KEY ("job_outbox_id") REFERENCES "public"."job_outbox"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "payload_locked_documents_rels_job_outbox_id_idx" ON "payload_locked_documents_rels" USING btree ("job_outbox_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS "payload_locked_documents_rels_job_outbox_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_job_outbox_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "job_outbox_id";

    DROP TABLE IF EXISTS "job_outbox";
    DROP TYPE IF EXISTS "public"."enum_job_outbox_status";
    DROP TYPE IF EXISTS "public"."enum_job_outbox_queue_name";
  `)
}
