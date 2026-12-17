import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 平台蓝图阶段 8 收官（N8-03）：双因素认证（TOTP 2FA）与 OIDC/SSO 身份绑定字段。
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TYPE "public"."enum_users_auth_methods" ADD VALUE IF NOT EXISTS 'oidc';

    ALTER TABLE "users" ADD COLUMN "totp_enabled" boolean DEFAULT false;
    ALTER TABLE "users" ADD COLUMN "totp_secret_encrypted" varchar;
    ALTER TABLE "users" ADD COLUMN "totp_backup_codes" jsonb;
    ALTER TABLE "users" ADD COLUMN "totp_verified_at" timestamp(3) with time zone;
    ALTER TABLE "users" ADD COLUMN "oidc_subject" varchar;

    CREATE UNIQUE INDEX "users_oidc_subject_idx" ON "users" USING btree ("oidc_subject");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS "users_oidc_subject_idx";
    ALTER TABLE "users" DROP COLUMN IF EXISTS "oidc_subject";
    ALTER TABLE "users" DROP COLUMN IF EXISTS "totp_verified_at";
    ALTER TABLE "users" DROP COLUMN IF EXISTS "totp_backup_codes";
    ALTER TABLE "users" DROP COLUMN IF EXISTS "totp_secret_encrypted";
    ALTER TABLE "users" DROP COLUMN IF EXISTS "totp_enabled";
  `)
}
