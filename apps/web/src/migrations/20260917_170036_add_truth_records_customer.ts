import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "truth_records" ADD COLUMN "customer_id" uuid;
  ALTER TABLE "truth_records" ADD CONSTRAINT "truth_records_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "truth_records_customer_idx" ON "truth_records" USING btree ("customer_id");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "truth_records" DROP CONSTRAINT "truth_records_customer_id_customers_id_fk";
  
  DROP INDEX "truth_records_customer_idx";
  ALTER TABLE "truth_records" DROP COLUMN "customer_id";`)
}
