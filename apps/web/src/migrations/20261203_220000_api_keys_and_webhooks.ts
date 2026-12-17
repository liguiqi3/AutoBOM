import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 平台蓝图阶段 8（N8-01 + N8-02）：开放 API 密钥（api_keys）、出站 Webhook（webhooks）与投递日志（webhook_deliveries）。
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TYPE "public"."enum_api_keys_scopes" AS ENUM(
      'boms:read',
      'boms:write',
      'materials:read',
      'materials:write',
      'deliveries:read',
      'deliveries:write',
      'reports:read',
      'webhooks:manage'
    );
    CREATE TYPE "public"."enum_webhooks_events" AS ENUM(
      'bom.import.completed',
      'bom.import.failed',
      'bom.review.approved',
      'bom.review.rejected',
      'bom.delivered',
      'bom.export.completed',
      'delivery.created'
    );
    CREATE TYPE "public"."enum_webhook_deliveries_status" AS ENUM('pending', 'delivered', 'failed');

    CREATE TABLE "api_keys" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "name" varchar NOT NULL,
      "key_prefix" varchar NOT NULL,
      "key_hash" varchar NOT NULL,
      "owner_id" uuid NOT NULL,
      "rate_limit_per_minute" numeric DEFAULT 120 NOT NULL,
      "is_active" boolean DEFAULT true,
      "expires_at" timestamp(3) with time zone,
      "last_used_at" timestamp(3) with time zone,
      "last_used_ip" varchar,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );

    CREATE TABLE "api_keys_scopes" (
      "order" integer NOT NULL,
      "parent_id" uuid NOT NULL,
      "value" "public"."enum_api_keys_scopes",
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL
    );

    CREATE TABLE "api_keys_rels" (
      "id" serial PRIMARY KEY NOT NULL,
      "order" integer,
      "parent_id" uuid NOT NULL,
      "path" varchar NOT NULL,
      "customers_id" uuid
    );

    CREATE TABLE "webhooks" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "name" varchar NOT NULL,
      "url" varchar NOT NULL,
      "signing_secret" varchar NOT NULL,
      "customer_id" uuid,
      "is_active" boolean DEFAULT true,
      "max_retries" numeric DEFAULT 3 NOT NULL,
      "timeout_ms" numeric DEFAULT 8000 NOT NULL,
      "last_delivered_at" timestamp(3) with time zone,
      "last_status" varchar,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );

    CREATE TABLE "webhooks_events" (
      "order" integer NOT NULL,
      "parent_id" uuid NOT NULL,
      "value" "public"."enum_webhooks_events",
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL
    );

    CREATE TABLE "webhook_deliveries" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "webhook_id" uuid NOT NULL,
      "event" varchar NOT NULL,
      "delivery_key" varchar NOT NULL,
      "target_url" varchar NOT NULL,
      "status" "public"."enum_webhook_deliveries_status" DEFAULT 'pending' NOT NULL,
      "http_status" numeric,
      "attempts" numeric DEFAULT 0 NOT NULL,
      "duration_ms" numeric,
      "request_body" jsonb,
      "response_snippet" varchar,
      "error_message" varchar,
      "delivered_at" timestamp(3) with time zone,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );

    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "api_keys_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "webhooks_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "webhook_deliveries_id" uuid;

    ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "api_keys_scopes" ADD CONSTRAINT "api_keys_scopes_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."api_keys"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "api_keys_rels" ADD CONSTRAINT "api_keys_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."api_keys"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "api_keys_rels" ADD CONSTRAINT "api_keys_rels_customers_fk" FOREIGN KEY ("customers_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;

    ALTER TABLE "webhooks" ADD CONSTRAINT "webhooks_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "webhooks_events" ADD CONSTRAINT "webhooks_events_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."webhooks"("id") ON DELETE cascade ON UPDATE no action;

    ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_webhook_id_webhooks_id_fk" FOREIGN KEY ("webhook_id") REFERENCES "public"."webhooks"("id") ON DELETE set null ON UPDATE no action;

    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_api_keys_fk" FOREIGN KEY ("api_keys_id") REFERENCES "public"."api_keys"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_webhooks_fk" FOREIGN KEY ("webhooks_id") REFERENCES "public"."webhooks"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_webhook_deliveries_fk" FOREIGN KEY ("webhook_deliveries_id") REFERENCES "public"."webhook_deliveries"("id") ON DELETE cascade ON UPDATE no action;

    CREATE INDEX "api_keys_key_prefix_idx" ON "api_keys" USING btree ("key_prefix");
    CREATE UNIQUE INDEX "api_keys_key_hash_idx" ON "api_keys" USING btree ("key_hash");
    CREATE INDEX "api_keys_owner_idx" ON "api_keys" USING btree ("owner_id");
    CREATE INDEX "api_keys_is_active_idx" ON "api_keys" USING btree ("is_active");
    CREATE INDEX "api_keys_updated_at_idx" ON "api_keys" USING btree ("updated_at");
    CREATE INDEX "api_keys_created_at_idx" ON "api_keys" USING btree ("created_at");

    CREATE INDEX "api_keys_scopes_order_idx" ON "api_keys_scopes" USING btree ("order");
    CREATE INDEX "api_keys_scopes_parent_idx" ON "api_keys_scopes" USING btree ("parent_id");

    CREATE INDEX "api_keys_rels_order_idx" ON "api_keys_rels" USING btree ("order");
    CREATE INDEX "api_keys_rels_parent_idx" ON "api_keys_rels" USING btree ("parent_id");
    CREATE INDEX "api_keys_rels_path_idx" ON "api_keys_rels" USING btree ("path");
    CREATE INDEX "api_keys_rels_customers_id_idx" ON "api_keys_rels" USING btree ("customers_id");

    CREATE INDEX "webhooks_customer_idx" ON "webhooks" USING btree ("customer_id");
    CREATE INDEX "webhooks_is_active_idx" ON "webhooks" USING btree ("is_active");
    CREATE INDEX "webhooks_updated_at_idx" ON "webhooks" USING btree ("updated_at");
    CREATE INDEX "webhooks_created_at_idx" ON "webhooks" USING btree ("created_at");

    CREATE INDEX "webhooks_events_order_idx" ON "webhooks_events" USING btree ("order");
    CREATE INDEX "webhooks_events_parent_idx" ON "webhooks_events" USING btree ("parent_id");

    CREATE INDEX "webhook_deliveries_webhook_idx" ON "webhook_deliveries" USING btree ("webhook_id");
    CREATE INDEX "webhook_deliveries_event_idx" ON "webhook_deliveries" USING btree ("event");
    CREATE UNIQUE INDEX "webhook_deliveries_delivery_key_idx" ON "webhook_deliveries" USING btree ("delivery_key");
    CREATE INDEX "webhook_deliveries_status_idx" ON "webhook_deliveries" USING btree ("status");
    CREATE INDEX "webhook_deliveries_updated_at_idx" ON "webhook_deliveries" USING btree ("updated_at");
    CREATE INDEX "webhook_deliveries_created_at_idx" ON "webhook_deliveries" USING btree ("created_at");

    CREATE INDEX "payload_locked_documents_rels_api_keys_id_idx" ON "payload_locked_documents_rels" USING btree ("api_keys_id");
    CREATE INDEX "payload_locked_documents_rels_webhooks_id_idx" ON "payload_locked_documents_rels" USING btree ("webhooks_id");
    CREATE INDEX "payload_locked_documents_rels_webhook_deliveries_id_idx" ON "payload_locked_documents_rels" USING btree ("webhook_deliveries_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS "payload_locked_documents_rels_webhook_deliveries_id_idx";
    DROP INDEX IF EXISTS "payload_locked_documents_rels_webhooks_id_idx";
    DROP INDEX IF EXISTS "payload_locked_documents_rels_api_keys_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_webhook_deliveries_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_webhooks_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_api_keys_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "webhook_deliveries_id";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "webhooks_id";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "api_keys_id";

    DROP TABLE IF EXISTS "webhook_deliveries" CASCADE;
    DROP TABLE IF EXISTS "webhooks_events" CASCADE;
    DROP TABLE IF EXISTS "webhooks" CASCADE;
    DROP TABLE IF EXISTS "api_keys_rels" CASCADE;
    DROP TABLE IF EXISTS "api_keys_scopes" CASCADE;
    DROP TABLE IF EXISTS "api_keys" CASCADE;

    DROP TYPE IF EXISTS "public"."enum_webhook_deliveries_status";
    DROP TYPE IF EXISTS "public"."enum_webhooks_events";
    DROP TYPE IF EXISTS "public"."enum_api_keys_scopes";
  `)
}
