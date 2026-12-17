import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TABLE "user_regex_rules" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"owner_id" uuid NOT NULL,
  	"name" varchar NOT NULL,
  	"pattern" varchar NOT NULL,
  	"flags" varchar DEFAULT 'i',
  	"priority" numeric DEFAULT 100,
  	"enabled" boolean DEFAULT true,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "user_regex_rules_rels" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"order" integer,
  	"parent_id" uuid NOT NULL,
  	"path" varchar NOT NULL,
  	"customers_id" uuid
  );
  
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "user_regex_rules_id" uuid;
  ALTER TABLE "user_regex_rules" ADD CONSTRAINT "user_regex_rules_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "user_regex_rules_rels" ADD CONSTRAINT "user_regex_rules_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."user_regex_rules"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "user_regex_rules_rels" ADD CONSTRAINT "user_regex_rules_rels_customers_fk" FOREIGN KEY ("customers_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "user_regex_rules_owner_idx" ON "user_regex_rules" USING btree ("owner_id");
  CREATE INDEX "user_regex_rules_name_idx" ON "user_regex_rules" USING btree ("name");
  CREATE INDEX "user_regex_rules_priority_idx" ON "user_regex_rules" USING btree ("priority");
  CREATE INDEX "user_regex_rules_enabled_idx" ON "user_regex_rules" USING btree ("enabled");
  CREATE INDEX "user_regex_rules_updated_at_idx" ON "user_regex_rules" USING btree ("updated_at");
  CREATE INDEX "user_regex_rules_created_at_idx" ON "user_regex_rules" USING btree ("created_at");
  CREATE INDEX "user_regex_rules_rels_order_idx" ON "user_regex_rules_rels" USING btree ("order");
  CREATE INDEX "user_regex_rules_rels_parent_idx" ON "user_regex_rules_rels" USING btree ("parent_id");
  CREATE INDEX "user_regex_rules_rels_path_idx" ON "user_regex_rules_rels" USING btree ("path");
  CREATE INDEX "user_regex_rules_rels_customers_id_idx" ON "user_regex_rules_rels" USING btree ("customers_id");
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_user_regex_rules_fk" FOREIGN KEY ("user_regex_rules_id") REFERENCES "public"."user_regex_rules"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "payload_locked_documents_rels_user_regex_rules_id_idx" ON "payload_locked_documents_rels" USING btree ("user_regex_rules_id");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "user_regex_rules" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "user_regex_rules_rels" DISABLE ROW LEVEL SECURITY;
  DROP TABLE "user_regex_rules" CASCADE;
  DROP TABLE "user_regex_rules_rels" CASCADE;
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT "payload_locked_documents_rels_user_regex_rules_fk";
  
  DROP INDEX "payload_locked_documents_rels_user_regex_rules_id_idx";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "user_regex_rules_id";`)
}
