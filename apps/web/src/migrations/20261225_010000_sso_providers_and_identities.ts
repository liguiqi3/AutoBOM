import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 企业登录的两张表（产品需求 A.5 R7③）：sso_providers（后台配置的提供方，可多家）与
// sso_identities（外部身份与账号的关联）。内置的那一家（slug oidc）不在表里：它的配置在环境变量里，
// 绑定沿用 users.oidc_subject（存量不动）。
//   密钥只存密文：client_secret_encrypted / rsa_private_key_encrypted（AES-256-GCM，密钥由应用秘密派生），
//   只写输入（client_secret / rsa_private_key）的列存在但永远是 NULL——明文在 beforeValidate 钩子里就地加密并删掉。
//   (provider_slug, subject) 的唯一性按一条复合唯一索引保证：同一个外部身份在每家提供方下只能绑一个账号；
//   同一个 subject 出现在两家提供方下是两个不同的外部身份，必须都允许（所以不能给单列加 unique）。
// 索引名、外键名、枚举名照「按配置推送」生成出来的样子手写（对照 compare_sessions 的迁移写法）。
// 没有存量数据要回填。权限枚举的新值 sso.manage 与内置角色的数据在下面两条迁移里（枚举与数据拆两条）
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TYPE "enum_sso_providers_kind" AS ENUM ('oidc', 'oauth2', 'oauth1');
    CREATE TYPE "enum_sso_providers_token_auth_method" AS ENUM ('basic', 'post');
    CREATE TYPE "enum_sso_providers_signature_method" AS ENUM ('HMAC-SHA1', 'RSA-SHA1');
    CREATE TYPE "enum_sso_identities_linked_by" AS ENUM ('self_login', 'self_link', 'admin');

    CREATE TABLE "sso_providers" (
    	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    	"name" varchar NOT NULL,
    	"name_en" varchar,
    	"slug" varchar NOT NULL,
    	"kind" enum_sso_providers_kind NOT NULL,
    	"enabled" boolean DEFAULT false,
    	"login_order" numeric DEFAULT 100,
    	"client_id" varchar NOT NULL,
    	"client_secret" varchar,
    	"client_secret_encrypted" varchar,
    	"issuer_url" varchar,
    	"jwks_uri" varchar,
    	"authorization_endpoint" varchar,
    	"token_endpoint" varchar,
    	"request_token_endpoint" varchar,
    	"access_token_endpoint" varchar,
    	"userinfo_endpoint" varchar,
    	"scopes" varchar,
    	"token_auth_method" enum_sso_providers_token_auth_method DEFAULT 'basic',
    	"use_pkce" boolean DEFAULT true,
    	"signature_method" enum_sso_providers_signature_method DEFAULT 'HMAC-SHA1',
    	"rsa_private_key" varchar,
    	"rsa_private_key_encrypted" varchar,
    	"link_by_email" boolean DEFAULT false,
    	"trust_email" boolean DEFAULT false,
    	"auto_provision" boolean DEFAULT false,
    	"default_role_id" uuid,
    	"subject_field" varchar,
    	"email_field" varchar,
    	"email_verified_field" varchar,
    	"name_field" varchar,
    	"username_field" varchar,
    	"last_login_at" timestamp(3) with time zone,
    	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
    CREATE TABLE "sso_identities" (
    	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    	"user_id" uuid NOT NULL,
    	"provider_slug" varchar NOT NULL,
    	"subject" varchar NOT NULL,
    	"linked_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    	"linked_by" enum_sso_identities_linked_by DEFAULT 'self_login' NOT NULL,
    	"last_login_at" timestamp(3) with time zone,
    	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );

    ALTER TABLE "sso_providers" ADD CONSTRAINT "sso_providers_default_role_id_roles_id_fk" FOREIGN KEY ("default_role_id") REFERENCES "public"."roles"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "sso_identities" ADD CONSTRAINT "sso_identities_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;

    -- slug 的唯一性：字段级 unique 在 Payload 的推送里会生成唯一索引（名字按字段），照它手写
    CREATE UNIQUE INDEX "sso_providers_slug_idx" ON "sso_providers" USING btree ("slug");
    CREATE INDEX "sso_providers_kind_idx" ON "sso_providers" USING btree ("kind");
    CREATE INDEX "sso_providers_enabled_idx" ON "sso_providers" USING btree ("enabled");
    CREATE INDEX "sso_providers_default_role_id_idx" ON "sso_providers" USING btree ("default_role_id");
    CREATE INDEX "sso_providers_last_login_at_idx" ON "sso_providers" USING btree ("last_login_at");
    CREATE INDEX "sso_providers_updated_at_idx" ON "sso_providers" USING btree ("updated_at");
    CREATE INDEX "sso_providers_created_at_idx" ON "sso_providers" USING btree ("created_at");
    -- 同一个外部身份 (provider_slug, subject) 只能绑一个账号；账号被删除时外键连带删除（ON DELETE cascade）
    CREATE UNIQUE INDEX "sso_identities_provider_slug_subject_unique_idx" ON "sso_identities" USING btree ("provider_slug", "subject");
    CREATE INDEX "sso_identities_user_id_idx" ON "sso_identities" USING btree ("user_id");
    CREATE INDEX "sso_identities_provider_slug_idx" ON "sso_identities" USING btree ("provider_slug");
    CREATE INDEX "sso_identities_linked_at_idx" ON "sso_identities" USING btree ("linked_at");
    CREATE INDEX "sso_identities_linked_by_idx" ON "sso_identities" USING btree ("linked_by");
    CREATE INDEX "sso_identities_last_login_at_idx" ON "sso_identities" USING btree ("last_login_at");
    CREATE INDEX "sso_identities_updated_at_idx" ON "sso_identities" USING btree ("updated_at");
    CREATE INDEX "sso_identities_created_at_idx" ON "sso_identities" USING btree ("created_at");

    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "sso_providers_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_sso_providers_fk" FOREIGN KEY ("sso_providers_id") REFERENCES "public"."sso_providers"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "payload_locked_documents_rels_sso_providers_id_idx" ON "payload_locked_documents_rels" USING btree ("sso_providers_id");
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "sso_identities_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_sso_identities_fk" FOREIGN KEY ("sso_identities_id") REFERENCES "public"."sso_identities"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "payload_locked_documents_rels_sso_identities_id_idx" ON "payload_locked_documents_rels" USING btree ("sso_identities_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS "payload_locked_documents_rels_sso_identities_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_sso_identities_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "sso_identities_id";
    DROP INDEX IF EXISTS "payload_locked_documents_rels_sso_providers_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_sso_providers_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "sso_providers_id";

    DROP TABLE IF EXISTS "sso_identities";
    DROP TABLE IF EXISTS "sso_providers";

    DROP TYPE IF EXISTS "enum_sso_identities_linked_by";
    DROP TYPE IF EXISTS "enum_sso_providers_signature_method";
    DROP TYPE IF EXISTS "enum_sso_providers_token_auth_method";
    DROP TYPE IF EXISTS "enum_sso_providers_kind";
  `)
}
