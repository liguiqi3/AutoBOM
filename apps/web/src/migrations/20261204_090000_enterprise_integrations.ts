import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// v0.29.0：企业级外部系统集成连接器（Odoo PLM / Jira / Confluence）与双向追溯台账。
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TYPE "public"."enum_integration_connections_type" AS ENUM('odoo', 'jira', 'confluence', 'generic_erp');
    CREATE TYPE "public"."enum_integration_connections_mode" AS ENUM('mock', 'live');
    CREATE TYPE "public"."enum_external_links_provider" AS ENUM('odoo', 'jira', 'confluence', 'generic_erp');
    CREATE TYPE "public"."enum_external_links_external_type" AS ENUM('odoo_bom', 'odoo_eco', 'jira_issue', 'confluence_page');
    CREATE TYPE "public"."enum_external_links_sync_status" AS ENUM('synced', 'remote_updated', 'failed');

    CREATE TABLE "integration_connections" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "name" varchar NOT NULL,
      "type" "public"."enum_integration_connections_type" NOT NULL,
      "mode" "public"."enum_integration_connections_mode" DEFAULT 'mock' NOT NULL,
      "base_url" varchar NOT NULL,
      "secret_env_key" varchar,
      "config" jsonb,
      "customer_id" uuid,
      "is_active" boolean DEFAULT true,
      "last_tested_at" timestamp(3) with time zone,
      "last_status" varchar,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );

    CREATE TABLE "external_links" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "connection_id" uuid,
      "provider" "public"."enum_external_links_provider" NOT NULL,
      "external_type" "public"."enum_external_links_external_type" NOT NULL,
      "external_key" varchar NOT NULL,
      "external_url" varchar,
      "local_collection" varchar NOT NULL,
      "local_id" varchar NOT NULL,
      "sync_status" "public"."enum_external_links_sync_status" DEFAULT 'synced' NOT NULL,
      "metadata" jsonb,
      "last_synced_at" timestamp(3) with time zone NOT NULL,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );

    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "integration_connections_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "external_links_id" uuid;

    ALTER TABLE "integration_connections" ADD CONSTRAINT "integration_connections_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "external_links" ADD CONSTRAINT "external_links_connection_id_integration_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."integration_connections"("id") ON DELETE set null ON UPDATE no action;

    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_integration_connections_fk" FOREIGN KEY ("integration_connections_id") REFERENCES "public"."integration_connections"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_external_links_fk" FOREIGN KEY ("external_links_id") REFERENCES "public"."external_links"("id") ON DELETE cascade ON UPDATE no action;

    CREATE INDEX "integration_connections_type_idx" ON "integration_connections" USING btree ("type");
    CREATE INDEX "integration_connections_customer_idx" ON "integration_connections" USING btree ("customer_id");
    CREATE INDEX "integration_connections_is_active_idx" ON "integration_connections" USING btree ("is_active");
    CREATE INDEX "integration_connections_updated_at_idx" ON "integration_connections" USING btree ("updated_at");
    CREATE INDEX "integration_connections_created_at_idx" ON "integration_connections" USING btree ("created_at");

    CREATE INDEX "external_links_connection_idx" ON "external_links" USING btree ("connection_id");
    CREATE INDEX "external_links_provider_idx" ON "external_links" USING btree ("provider");
    CREATE INDEX "external_links_external_type_idx" ON "external_links" USING btree ("external_type");
    CREATE INDEX "external_links_external_key_idx" ON "external_links" USING btree ("external_key");
    CREATE INDEX "external_links_local_collection_idx" ON "external_links" USING btree ("local_collection");
    CREATE INDEX "external_links_local_id_idx" ON "external_links" USING btree ("local_id");
    CREATE INDEX "external_links_sync_status_idx" ON "external_links" USING btree ("sync_status");
    CREATE INDEX "external_links_last_synced_at_idx" ON "external_links" USING btree ("last_synced_at");
    CREATE INDEX "external_links_updated_at_idx" ON "external_links" USING btree ("updated_at");
    CREATE INDEX "external_links_created_at_idx" ON "external_links" USING btree ("created_at");

    CREATE INDEX "payload_locked_documents_rels_integration_connections_id_idx" ON "payload_locked_documents_rels" USING btree ("integration_connections_id");
    CREATE INDEX "payload_locked_documents_rels_external_links_id_idx" ON "payload_locked_documents_rels" USING btree ("external_links_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS "payload_locked_documents_rels_external_links_id_idx";
    DROP INDEX IF EXISTS "payload_locked_documents_rels_integration_connections_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_external_links_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_integration_connections_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "external_links_id";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "integration_connections_id";

    DROP TABLE IF EXISTS "external_links" CASCADE;
    DROP TABLE IF EXISTS "integration_connections" CASCADE;

    DROP TYPE IF EXISTS "public"."enum_external_links_sync_status";
    DROP TYPE IF EXISTS "public"."enum_external_links_external_type";
    DROP TYPE IF EXISTS "public"."enum_external_links_provider";
    DROP TYPE IF EXISTS "public"."enum_integration_connections_mode";
    DROP TYPE IF EXISTS "public"."enum_integration_connections_type";
  `)
}
