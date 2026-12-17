import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_users_auth_methods" AS ENUM('email_password', 'phone_password', 'sms_code', 'email_code');
  CREATE TYPE "public"."enum_users_role" AS ENUM('admin', 'engineer', 'user', 'auditor');
  CREATE TYPE "public"."enum_users_status" AS ENUM('active', 'pending_verification', 'disabled', 'locked');
  CREATE TYPE "public"."enum_roles_status" AS ENUM('active', 'inactive');
  CREATE TYPE "public"."enum_customers_status" AS ENUM('active', 'inactive');
  CREATE TYPE "public"."enum_materials_lifecycle_status" AS ENUM('active', 'trial', 'eol', 'unknown');
  CREATE TYPE "public"."enum_material_aliases_alias_type" AS ENUM('manufacturerPN', 'supplierPN', 'customerPN', 'legacyName');
  CREATE TYPE "public"."enum_stored_files_source_type" AS ENUM('bom', 'materials', 'truth', 'rules', 'export');
  CREATE TYPE "public"."enum_bom_files_parse_status" AS ENUM('uploaded', 'parsing', 'parsed', 'matching', 'completed', 'failed');
  CREATE TYPE "public"."enum_bom_rows_current_status" AS ENUM('unprocessed', 'parsed', 'matched', 'needs_review', 'confirmed', 'rejected', 'ignored');
  CREATE TYPE "public"."enum_rule_versions_status" AS ENUM('draft', 'published', 'archived');
  CREATE TYPE "public"."enum_matching_runs_status" AS ENUM('queued', 'running', 'completed', 'failed', 'cancelled');
  CREATE TYPE "public"."enum_matching_candidates_match_source" AS ENUM('pn', 'precise', 'gear', 'rule', 'truth');
  CREATE TYPE "public"."enum_matching_candidates_review_status" AS ENUM('pending', 'confirmed', 'rejected');
  CREATE TYPE "public"."enum_bom_row_reviews_action" AS ENUM('confirm_candidate', 'manual_bind', 'reject_all', 'mark_pending', 'ignore_row');
  CREATE TYPE "public"."enum_import_jobs_job_type" AS ENUM('rule_import', 'material_import', 'truth_import', 'bom_import');
  CREATE TYPE "public"."enum_import_jobs_status" AS ENUM('queued', 'running', 'completed', 'failed', 'cancelled', 'skipped');
  CREATE TYPE "public"."enum_verification_tokens_channel" AS ENUM('email', 'sms');
  CREATE TYPE "public"."enum_verification_tokens_purpose" AS ENUM('register', 'login', 'reset-password', 'verify');
  CREATE TYPE "public"."enum_verification_tokens_status" AS ENUM('active', 'consumed', 'expired');
  CREATE TYPE "public"."enum_staging_rule_records_validation_status" AS ENUM('pending', 'valid', 'invalid', 'committed', 'skipped');
  CREATE TYPE "public"."enum_staging_material_records_validation_status" AS ENUM('pending', 'valid', 'invalid', 'committed', 'skipped');
  CREATE TYPE "public"."enum_staging_truth_records_validation_status" AS ENUM('pending', 'valid', 'invalid', 'committed', 'skipped');
  CREATE TYPE "public"."enum_staging_bom_rows_validation_status" AS ENUM('pending', 'valid', 'invalid', 'committed', 'skipped');
  CREATE TABLE "users_auth_methods" (
  	"order" integer NOT NULL,
  	"parent_id" uuid NOT NULL,
  	"value" "enum_users_auth_methods",
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL
  );
  
  CREATE TABLE "users_sessions" (
  	"_order" integer NOT NULL,
  	"_parent_id" uuid NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"created_at" timestamp(3) with time zone,
  	"expires_at" timestamp(3) with time zone NOT NULL
  );
  
  CREATE TABLE "users" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"username" varchar,
  	"phone" varchar,
  	"role" "enum_users_role" DEFAULT 'user' NOT NULL,
  	"status" "enum_users_status" DEFAULT 'pending_verification' NOT NULL,
  	"email_verified_at" timestamp(3) with time zone,
  	"phone_verified_at" timestamp(3) with time zone,
  	"last_login_at" timestamp(3) with time zone,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"email" varchar NOT NULL,
  	"reset_password_token" varchar,
  	"reset_password_expiration" timestamp(3) with time zone,
  	"salt" varchar,
  	"hash" varchar,
  	"_verified" boolean,
  	"_verificationtoken" varchar,
  	"login_attempts" numeric DEFAULT 0,
  	"lock_until" timestamp(3) with time zone
  );
  
  CREATE TABLE "users_rels" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"order" integer,
  	"parent_id" uuid NOT NULL,
  	"path" varchar NOT NULL,
  	"customers_id" uuid
  );
  
  CREATE TABLE "roles" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"name" varchar NOT NULL,
  	"code" varchar NOT NULL,
  	"permissions" jsonb DEFAULT '{}'::jsonb NOT NULL,
  	"is_system" boolean DEFAULT false,
  	"status" "enum_roles_status" DEFAULT 'active' NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "customers_aliases" (
  	"_order" integer NOT NULL,
  	"_parent_id" uuid NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"value" varchar NOT NULL
  );
  
  CREATE TABLE "customers" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"name" varchar NOT NULL,
  	"code" varchar NOT NULL,
  	"status" "enum_customers_status" DEFAULT 'active' NOT NULL,
  	"contact_info" jsonb,
  	"notes" varchar,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "materials" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"material_code" varchar NOT NULL,
  	"normalized_name" varchar NOT NULL,
  	"category" varchar,
  	"manufacturer" varchar,
  	"manufacturer_p_n" varchar,
  	"default_package" varchar,
  	"lifecycle_status" "enum_materials_lifecycle_status" DEFAULT 'unknown',
  	"source_import_job_id" uuid,
  	"library_order" numeric,
  	"is_active" boolean DEFAULT true,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "material_parameters" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"material_id" uuid NOT NULL,
  	"category" varchar,
  	"package" varchar,
  	"capacitance" varchar,
  	"resistance" varchar,
  	"tolerance" varchar,
  	"voltage" varchar,
  	"power" varchar,
  	"inductance" varchar,
  	"frequency" varchar,
  	"temperature" varchar,
  	"extra_parameters" jsonb,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "material_aliases" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"material_id" uuid NOT NULL,
  	"alias_type" "enum_material_aliases_alias_type" NOT NULL,
  	"alias_value" varchar NOT NULL,
  	"vendor_name" varchar,
  	"is_primary" boolean DEFAULT false,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "stored_files" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"filename" varchar NOT NULL,
  	"original_filename" varchar NOT NULL,
  	"mime_type" varchar,
  	"size" numeric NOT NULL,
  	"sha256" varchar NOT NULL,
  	"storage_key" varchar NOT NULL,
  	"bucket" varchar NOT NULL,
  	"uploaded_by_id" uuid,
  	"source_type" "enum_stored_files_source_type" DEFAULT 'bom' NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "media" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"alt" varchar NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"url" varchar,
  	"thumbnail_u_r_l" varchar,
  	"filename" varchar,
  	"mime_type" varchar,
  	"filesize" numeric,
  	"width" numeric,
  	"height" numeric,
  	"focal_x" numeric,
  	"focal_y" numeric
  );
  
  CREATE TABLE "bom_files" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"file_id" uuid NOT NULL,
  	"customer_id" uuid NOT NULL,
  	"version_label" varchar NOT NULL,
  	"source" varchar DEFAULT 'web-upload',
  	"hash" varchar NOT NULL,
  	"parse_status" "enum_bom_files_parse_status" DEFAULT 'uploaded' NOT NULL,
  	"row_count" numeric DEFAULT 0,
  	"uploaded_by_id" uuid,
  	"import_job_id" uuid,
  	"notes" varchar,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "bom_rows" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"bom_file_id" uuid NOT NULL,
  	"customer_id" uuid NOT NULL,
  	"row_no" numeric NOT NULL,
  	"raw_data" jsonb NOT NULL,
  	"customer_part_number" varchar,
  	"manufacturer_p_n" varchar,
  	"description" varchar,
  	"refdes" varchar,
  	"qty" numeric,
  	"package_raw" varchar,
  	"layer" varchar,
  	"normalized_data" jsonb,
  	"parse_errors" jsonb,
  	"current_status" "enum_bom_rows_current_status" DEFAULT 'unprocessed',
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "truth_records" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"input_signature" varchar NOT NULL,
  	"expected_material_id" uuid,
  	"category" varchar,
  	"package" varchar,
  	"expected_params" jsonb,
  	"source_import_job_id" uuid,
  	"rule_version_id" uuid,
  	"notes" varchar,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "rule_versions" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"version_code" varchar NOT NULL,
  	"status" "enum_rule_versions_status" DEFAULT 'draft',
  	"description" varchar,
  	"hash" varchar NOT NULL,
  	"published_at" timestamp(3) with time zone,
  	"created_by_id" uuid,
  	"source_import_job_id" uuid,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "classification_rules" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"rule_version_id" uuid NOT NULL,
  	"name" varchar NOT NULL,
  	"priority" numeric DEFAULT 100,
  	"conditions" jsonb NOT NULL,
  	"outputs" jsonb NOT NULL,
  	"enabled" boolean DEFAULT true,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "regex_patterns" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"rule_version_id" uuid NOT NULL,
  	"name" varchar NOT NULL,
  	"pattern" varchar NOT NULL,
  	"flags" varchar DEFAULT 'i',
  	"target_field" varchar NOT NULL,
  	"extract_type" varchar NOT NULL,
  	"priority" numeric DEFAULT 100,
  	"enabled" boolean DEFAULT true,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "package_rules_aliases" (
  	"_order" integer NOT NULL,
  	"_parent_id" uuid NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"value" varchar NOT NULL
  );
  
  CREATE TABLE "package_rules" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"rule_version_id" uuid NOT NULL,
  	"normalized_package" varchar NOT NULL,
  	"dimensions" jsonb,
  	"priority" numeric DEFAULT 100,
  	"enabled" boolean DEFAULT true,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "bom_import_profiles" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"customer_id" uuid NOT NULL,
  	"profile_name" varchar NOT NULL,
  	"sheet_rules" jsonb DEFAULT '{}'::jsonb,
  	"header_mappings" jsonb DEFAULT '{}'::jsonb,
  	"row_start_rules" jsonb DEFAULT '{}'::jsonb,
  	"required_fields" jsonb DEFAULT '[]'::jsonb,
  	"preprocess_rules" jsonb DEFAULT '{}'::jsonb,
  	"is_default" boolean DEFAULT false,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "matching_runs" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"bom_file_id" uuid NOT NULL,
  	"customer_id" uuid NOT NULL,
  	"rule_version_id" uuid NOT NULL,
  	"status" "enum_matching_runs_status" DEFAULT 'queued' NOT NULL,
  	"started_at" timestamp(3) with time zone,
  	"finished_at" timestamp(3) with time zone,
  	"duration_ms" numeric,
  	"stats" jsonb,
  	"triggered_by_id" uuid,
  	"error_message" varchar,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "matching_candidates" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"matching_run_id" uuid NOT NULL,
  	"bom_row_id" uuid NOT NULL,
  	"customer_id" uuid NOT NULL,
  	"material_id" uuid,
  	"rank" numeric NOT NULL,
  	"score" numeric NOT NULL,
  	"match_source" "enum_matching_candidates_match_source" DEFAULT 'rule',
  	"reason_summary" varchar,
  	"score_breakdown" jsonb,
  	"review_status" "enum_matching_candidates_review_status" DEFAULT 'pending',
  	"is_selected" boolean DEFAULT false,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "bom_row_reviews" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"bom_row_id" uuid NOT NULL,
  	"matching_run_id" uuid NOT NULL,
  	"customer_id" uuid NOT NULL,
  	"selected_candidate_id" uuid,
  	"selected_material_id" uuid,
  	"action" "enum_bom_row_reviews_action" NOT NULL,
  	"comment" varchar,
  	"reviewed_by_id" uuid NOT NULL,
  	"reviewed_at" timestamp(3) with time zone NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "import_jobs" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"job_type" "enum_import_jobs_job_type" NOT NULL,
  	"source_file_id" uuid,
  	"source_hash" varchar,
  	"status" "enum_import_jobs_status" DEFAULT 'queued' NOT NULL,
  	"staging_stats" jsonb,
  	"final_stats" jsonb,
  	"error_details" jsonb,
  	"retry_count" numeric DEFAULT 0,
  	"rollbackable" boolean DEFAULT false,
  	"rolled_back_at" timestamp(3) with time zone,
  	"triggered_by_id" uuid,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "audit_logs" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"actor_id" uuid,
  	"module" varchar NOT NULL,
  	"action" varchar NOT NULL,
  	"target_type" varchar NOT NULL,
  	"target_id" varchar NOT NULL,
  	"before_data" jsonb,
  	"after_data" jsonb,
  	"meta" jsonb,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "verification_tokens" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"channel" "enum_verification_tokens_channel" NOT NULL,
  	"target" varchar NOT NULL,
  	"purpose" "enum_verification_tokens_purpose" NOT NULL,
  	"token_hash" varchar NOT NULL,
  	"expires_at" timestamp(3) with time zone NOT NULL,
  	"consumed_at" timestamp(3) with time zone,
  	"status" "enum_verification_tokens_status" DEFAULT 'active',
  	"provider_payload" jsonb,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "staging_rule_records" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"import_job_id" uuid NOT NULL,
  	"source_file_id" uuid,
  	"row_no" numeric,
  	"raw_payload" jsonb NOT NULL,
  	"normalized_payload" jsonb,
  	"validation_status" "enum_staging_rule_records_validation_status" DEFAULT 'pending',
  	"validation_errors" jsonb,
  	"dedupe_key" varchar,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "staging_material_records" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"import_job_id" uuid NOT NULL,
  	"source_file_id" uuid,
  	"row_no" numeric,
  	"raw_payload" jsonb NOT NULL,
  	"normalized_payload" jsonb,
  	"validation_status" "enum_staging_material_records_validation_status" DEFAULT 'pending',
  	"validation_errors" jsonb,
  	"dedupe_key" varchar,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "staging_truth_records" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"import_job_id" uuid NOT NULL,
  	"source_file_id" uuid,
  	"row_no" numeric,
  	"raw_payload" jsonb NOT NULL,
  	"normalized_payload" jsonb,
  	"validation_status" "enum_staging_truth_records_validation_status" DEFAULT 'pending',
  	"validation_errors" jsonb,
  	"dedupe_key" varchar,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "staging_bom_rows" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"import_job_id" uuid NOT NULL,
  	"source_file_id" uuid,
  	"row_no" numeric,
  	"raw_payload" jsonb NOT NULL,
  	"normalized_payload" jsonb,
  	"validation_status" "enum_staging_bom_rows_validation_status" DEFAULT 'pending',
  	"validation_errors" jsonb,
  	"dedupe_key" varchar,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "payload_kv" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"key" varchar NOT NULL,
  	"data" jsonb NOT NULL
  );
  
  CREATE TABLE "payload_locked_documents" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"global_slug" varchar,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "payload_locked_documents_rels" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"order" integer,
  	"parent_id" uuid NOT NULL,
  	"path" varchar NOT NULL,
  	"users_id" uuid,
  	"roles_id" uuid,
  	"customers_id" uuid,
  	"materials_id" uuid,
  	"material_parameters_id" uuid,
  	"material_aliases_id" uuid,
  	"stored_files_id" uuid,
  	"media_id" uuid,
  	"bom_files_id" uuid,
  	"bom_rows_id" uuid,
  	"truth_records_id" uuid,
  	"rule_versions_id" uuid,
  	"classification_rules_id" uuid,
  	"regex_patterns_id" uuid,
  	"package_rules_id" uuid,
  	"bom_import_profiles_id" uuid,
  	"matching_runs_id" uuid,
  	"matching_candidates_id" uuid,
  	"bom_row_reviews_id" uuid,
  	"import_jobs_id" uuid,
  	"audit_logs_id" uuid,
  	"verification_tokens_id" uuid,
  	"staging_rule_records_id" uuid,
  	"staging_material_records_id" uuid,
  	"staging_truth_records_id" uuid,
  	"staging_bom_rows_id" uuid
  );
  
  CREATE TABLE "payload_preferences" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"key" varchar,
  	"value" jsonb,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "payload_preferences_rels" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"order" integer,
  	"parent_id" uuid NOT NULL,
  	"path" varchar NOT NULL,
  	"users_id" uuid
  );
  
  CREATE TABLE "payload_migrations" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"name" varchar,
  	"batch" numeric,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  ALTER TABLE "users_auth_methods" ADD CONSTRAINT "users_auth_methods_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "users_sessions" ADD CONSTRAINT "users_sessions_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "users_rels" ADD CONSTRAINT "users_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "users_rels" ADD CONSTRAINT "users_rels_customers_fk" FOREIGN KEY ("customers_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "customers_aliases" ADD CONSTRAINT "customers_aliases_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "materials" ADD CONSTRAINT "materials_source_import_job_id_import_jobs_id_fk" FOREIGN KEY ("source_import_job_id") REFERENCES "public"."import_jobs"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "material_parameters" ADD CONSTRAINT "material_parameters_material_id_materials_id_fk" FOREIGN KEY ("material_id") REFERENCES "public"."materials"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "material_aliases" ADD CONSTRAINT "material_aliases_material_id_materials_id_fk" FOREIGN KEY ("material_id") REFERENCES "public"."materials"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "stored_files" ADD CONSTRAINT "stored_files_uploaded_by_id_users_id_fk" FOREIGN KEY ("uploaded_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "bom_files" ADD CONSTRAINT "bom_files_file_id_stored_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."stored_files"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "bom_files" ADD CONSTRAINT "bom_files_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "bom_files" ADD CONSTRAINT "bom_files_uploaded_by_id_users_id_fk" FOREIGN KEY ("uploaded_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "bom_files" ADD CONSTRAINT "bom_files_import_job_id_import_jobs_id_fk" FOREIGN KEY ("import_job_id") REFERENCES "public"."import_jobs"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "bom_rows" ADD CONSTRAINT "bom_rows_bom_file_id_bom_files_id_fk" FOREIGN KEY ("bom_file_id") REFERENCES "public"."bom_files"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "bom_rows" ADD CONSTRAINT "bom_rows_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "truth_records" ADD CONSTRAINT "truth_records_expected_material_id_materials_id_fk" FOREIGN KEY ("expected_material_id") REFERENCES "public"."materials"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "truth_records" ADD CONSTRAINT "truth_records_source_import_job_id_import_jobs_id_fk" FOREIGN KEY ("source_import_job_id") REFERENCES "public"."import_jobs"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "truth_records" ADD CONSTRAINT "truth_records_rule_version_id_rule_versions_id_fk" FOREIGN KEY ("rule_version_id") REFERENCES "public"."rule_versions"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "rule_versions" ADD CONSTRAINT "rule_versions_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "rule_versions" ADD CONSTRAINT "rule_versions_source_import_job_id_import_jobs_id_fk" FOREIGN KEY ("source_import_job_id") REFERENCES "public"."import_jobs"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "classification_rules" ADD CONSTRAINT "classification_rules_rule_version_id_rule_versions_id_fk" FOREIGN KEY ("rule_version_id") REFERENCES "public"."rule_versions"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "regex_patterns" ADD CONSTRAINT "regex_patterns_rule_version_id_rule_versions_id_fk" FOREIGN KEY ("rule_version_id") REFERENCES "public"."rule_versions"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "package_rules_aliases" ADD CONSTRAINT "package_rules_aliases_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."package_rules"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "package_rules" ADD CONSTRAINT "package_rules_rule_version_id_rule_versions_id_fk" FOREIGN KEY ("rule_version_id") REFERENCES "public"."rule_versions"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "bom_import_profiles" ADD CONSTRAINT "bom_import_profiles_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "matching_runs" ADD CONSTRAINT "matching_runs_bom_file_id_bom_files_id_fk" FOREIGN KEY ("bom_file_id") REFERENCES "public"."bom_files"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "matching_runs" ADD CONSTRAINT "matching_runs_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "matching_runs" ADD CONSTRAINT "matching_runs_rule_version_id_rule_versions_id_fk" FOREIGN KEY ("rule_version_id") REFERENCES "public"."rule_versions"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "matching_runs" ADD CONSTRAINT "matching_runs_triggered_by_id_users_id_fk" FOREIGN KEY ("triggered_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "matching_candidates" ADD CONSTRAINT "matching_candidates_matching_run_id_matching_runs_id_fk" FOREIGN KEY ("matching_run_id") REFERENCES "public"."matching_runs"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "matching_candidates" ADD CONSTRAINT "matching_candidates_bom_row_id_bom_rows_id_fk" FOREIGN KEY ("bom_row_id") REFERENCES "public"."bom_rows"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "matching_candidates" ADD CONSTRAINT "matching_candidates_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "matching_candidates" ADD CONSTRAINT "matching_candidates_material_id_materials_id_fk" FOREIGN KEY ("material_id") REFERENCES "public"."materials"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "bom_row_reviews" ADD CONSTRAINT "bom_row_reviews_bom_row_id_bom_rows_id_fk" FOREIGN KEY ("bom_row_id") REFERENCES "public"."bom_rows"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "bom_row_reviews" ADD CONSTRAINT "bom_row_reviews_matching_run_id_matching_runs_id_fk" FOREIGN KEY ("matching_run_id") REFERENCES "public"."matching_runs"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "bom_row_reviews" ADD CONSTRAINT "bom_row_reviews_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "bom_row_reviews" ADD CONSTRAINT "bom_row_reviews_selected_candidate_id_matching_candidates_id_fk" FOREIGN KEY ("selected_candidate_id") REFERENCES "public"."matching_candidates"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "bom_row_reviews" ADD CONSTRAINT "bom_row_reviews_selected_material_id_materials_id_fk" FOREIGN KEY ("selected_material_id") REFERENCES "public"."materials"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "bom_row_reviews" ADD CONSTRAINT "bom_row_reviews_reviewed_by_id_users_id_fk" FOREIGN KEY ("reviewed_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_source_file_id_stored_files_id_fk" FOREIGN KEY ("source_file_id") REFERENCES "public"."stored_files"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_triggered_by_id_users_id_fk" FOREIGN KEY ("triggered_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "staging_rule_records" ADD CONSTRAINT "staging_rule_records_import_job_id_import_jobs_id_fk" FOREIGN KEY ("import_job_id") REFERENCES "public"."import_jobs"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "staging_rule_records" ADD CONSTRAINT "staging_rule_records_source_file_id_stored_files_id_fk" FOREIGN KEY ("source_file_id") REFERENCES "public"."stored_files"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "staging_material_records" ADD CONSTRAINT "staging_material_records_import_job_id_import_jobs_id_fk" FOREIGN KEY ("import_job_id") REFERENCES "public"."import_jobs"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "staging_material_records" ADD CONSTRAINT "staging_material_records_source_file_id_stored_files_id_fk" FOREIGN KEY ("source_file_id") REFERENCES "public"."stored_files"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "staging_truth_records" ADD CONSTRAINT "staging_truth_records_import_job_id_import_jobs_id_fk" FOREIGN KEY ("import_job_id") REFERENCES "public"."import_jobs"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "staging_truth_records" ADD CONSTRAINT "staging_truth_records_source_file_id_stored_files_id_fk" FOREIGN KEY ("source_file_id") REFERENCES "public"."stored_files"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "staging_bom_rows" ADD CONSTRAINT "staging_bom_rows_import_job_id_import_jobs_id_fk" FOREIGN KEY ("import_job_id") REFERENCES "public"."import_jobs"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "staging_bom_rows" ADD CONSTRAINT "staging_bom_rows_source_file_id_stored_files_id_fk" FOREIGN KEY ("source_file_id") REFERENCES "public"."stored_files"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."payload_locked_documents"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_users_fk" FOREIGN KEY ("users_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_roles_fk" FOREIGN KEY ("roles_id") REFERENCES "public"."roles"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_customers_fk" FOREIGN KEY ("customers_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_materials_fk" FOREIGN KEY ("materials_id") REFERENCES "public"."materials"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_material_parameters_fk" FOREIGN KEY ("material_parameters_id") REFERENCES "public"."material_parameters"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_material_aliases_fk" FOREIGN KEY ("material_aliases_id") REFERENCES "public"."material_aliases"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_stored_files_fk" FOREIGN KEY ("stored_files_id") REFERENCES "public"."stored_files"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_media_fk" FOREIGN KEY ("media_id") REFERENCES "public"."media"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_bom_files_fk" FOREIGN KEY ("bom_files_id") REFERENCES "public"."bom_files"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_bom_rows_fk" FOREIGN KEY ("bom_rows_id") REFERENCES "public"."bom_rows"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_truth_records_fk" FOREIGN KEY ("truth_records_id") REFERENCES "public"."truth_records"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_rule_versions_fk" FOREIGN KEY ("rule_versions_id") REFERENCES "public"."rule_versions"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_classification_rules_fk" FOREIGN KEY ("classification_rules_id") REFERENCES "public"."classification_rules"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_regex_patterns_fk" FOREIGN KEY ("regex_patterns_id") REFERENCES "public"."regex_patterns"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_package_rules_fk" FOREIGN KEY ("package_rules_id") REFERENCES "public"."package_rules"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_bom_import_profiles_fk" FOREIGN KEY ("bom_import_profiles_id") REFERENCES "public"."bom_import_profiles"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_matching_runs_fk" FOREIGN KEY ("matching_runs_id") REFERENCES "public"."matching_runs"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_matching_candidates_fk" FOREIGN KEY ("matching_candidates_id") REFERENCES "public"."matching_candidates"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_bom_row_reviews_fk" FOREIGN KEY ("bom_row_reviews_id") REFERENCES "public"."bom_row_reviews"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_import_jobs_fk" FOREIGN KEY ("import_jobs_id") REFERENCES "public"."import_jobs"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_audit_logs_fk" FOREIGN KEY ("audit_logs_id") REFERENCES "public"."audit_logs"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_verification_tokens_fk" FOREIGN KEY ("verification_tokens_id") REFERENCES "public"."verification_tokens"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_staging_rule_records_fk" FOREIGN KEY ("staging_rule_records_id") REFERENCES "public"."staging_rule_records"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_staging_material_records_fk" FOREIGN KEY ("staging_material_records_id") REFERENCES "public"."staging_material_records"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_staging_truth_records_fk" FOREIGN KEY ("staging_truth_records_id") REFERENCES "public"."staging_truth_records"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_staging_bom_rows_fk" FOREIGN KEY ("staging_bom_rows_id") REFERENCES "public"."staging_bom_rows"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_preferences_rels" ADD CONSTRAINT "payload_preferences_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."payload_preferences"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_preferences_rels" ADD CONSTRAINT "payload_preferences_rels_users_fk" FOREIGN KEY ("users_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "users_auth_methods_order_idx" ON "users_auth_methods" USING btree ("order");
  CREATE INDEX "users_auth_methods_parent_idx" ON "users_auth_methods" USING btree ("parent_id");
  CREATE INDEX "users_sessions_order_idx" ON "users_sessions" USING btree ("_order");
  CREATE INDEX "users_sessions_parent_id_idx" ON "users_sessions" USING btree ("_parent_id");
  CREATE UNIQUE INDEX "users_username_idx" ON "users" USING btree ("username");
  CREATE UNIQUE INDEX "users_phone_idx" ON "users" USING btree ("phone");
  CREATE INDEX "users_updated_at_idx" ON "users" USING btree ("updated_at");
  CREATE INDEX "users_created_at_idx" ON "users" USING btree ("created_at");
  CREATE UNIQUE INDEX "users_email_idx" ON "users" USING btree ("email");
  CREATE INDEX "users_rels_order_idx" ON "users_rels" USING btree ("order");
  CREATE INDEX "users_rels_parent_idx" ON "users_rels" USING btree ("parent_id");
  CREATE INDEX "users_rels_path_idx" ON "users_rels" USING btree ("path");
  CREATE INDEX "users_rels_customers_id_idx" ON "users_rels" USING btree ("customers_id");
  CREATE UNIQUE INDEX "roles_code_idx" ON "roles" USING btree ("code");
  CREATE INDEX "roles_status_idx" ON "roles" USING btree ("status");
  CREATE INDEX "roles_updated_at_idx" ON "roles" USING btree ("updated_at");
  CREATE INDEX "roles_created_at_idx" ON "roles" USING btree ("created_at");
  CREATE INDEX "customers_aliases_order_idx" ON "customers_aliases" USING btree ("_order");
  CREATE INDEX "customers_aliases_parent_id_idx" ON "customers_aliases" USING btree ("_parent_id");
  CREATE INDEX "customers_name_idx" ON "customers" USING btree ("name");
  CREATE UNIQUE INDEX "customers_code_idx" ON "customers" USING btree ("code");
  CREATE INDEX "customers_status_idx" ON "customers" USING btree ("status");
  CREATE INDEX "customers_updated_at_idx" ON "customers" USING btree ("updated_at");
  CREATE INDEX "customers_created_at_idx" ON "customers" USING btree ("created_at");
  CREATE UNIQUE INDEX "materials_material_code_idx" ON "materials" USING btree ("material_code");
  CREATE INDEX "materials_normalized_name_idx" ON "materials" USING btree ("normalized_name");
  CREATE INDEX "materials_category_idx" ON "materials" USING btree ("category");
  CREATE INDEX "materials_manufacturer_idx" ON "materials" USING btree ("manufacturer");
  CREATE INDEX "materials_manufacturer_p_n_idx" ON "materials" USING btree ("manufacturer_p_n");
  CREATE INDEX "materials_default_package_idx" ON "materials" USING btree ("default_package");
  CREATE INDEX "materials_lifecycle_status_idx" ON "materials" USING btree ("lifecycle_status");
  CREATE INDEX "materials_source_import_job_idx" ON "materials" USING btree ("source_import_job_id");
  CREATE INDEX "materials_library_order_idx" ON "materials" USING btree ("library_order");
  CREATE INDEX "materials_is_active_idx" ON "materials" USING btree ("is_active");
  CREATE INDEX "materials_updated_at_idx" ON "materials" USING btree ("updated_at");
  CREATE INDEX "materials_created_at_idx" ON "materials" USING btree ("created_at");
  CREATE INDEX "material_parameters_material_idx" ON "material_parameters" USING btree ("material_id");
  CREATE INDEX "material_parameters_category_idx" ON "material_parameters" USING btree ("category");
  CREATE INDEX "material_parameters_package_idx" ON "material_parameters" USING btree ("package");
  CREATE INDEX "material_parameters_capacitance_idx" ON "material_parameters" USING btree ("capacitance");
  CREATE INDEX "material_parameters_resistance_idx" ON "material_parameters" USING btree ("resistance");
  CREATE INDEX "material_parameters_tolerance_idx" ON "material_parameters" USING btree ("tolerance");
  CREATE INDEX "material_parameters_voltage_idx" ON "material_parameters" USING btree ("voltage");
  CREATE INDEX "material_parameters_power_idx" ON "material_parameters" USING btree ("power");
  CREATE INDEX "material_parameters_inductance_idx" ON "material_parameters" USING btree ("inductance");
  CREATE INDEX "material_parameters_updated_at_idx" ON "material_parameters" USING btree ("updated_at");
  CREATE INDEX "material_parameters_created_at_idx" ON "material_parameters" USING btree ("created_at");
  CREATE INDEX "material_aliases_material_idx" ON "material_aliases" USING btree ("material_id");
  CREATE INDEX "material_aliases_alias_value_idx" ON "material_aliases" USING btree ("alias_value");
  CREATE INDEX "material_aliases_updated_at_idx" ON "material_aliases" USING btree ("updated_at");
  CREATE INDEX "material_aliases_created_at_idx" ON "material_aliases" USING btree ("created_at");
  CREATE INDEX "stored_files_original_filename_idx" ON "stored_files" USING btree ("original_filename");
  CREATE INDEX "stored_files_sha256_idx" ON "stored_files" USING btree ("sha256");
  CREATE UNIQUE INDEX "stored_files_storage_key_idx" ON "stored_files" USING btree ("storage_key");
  CREATE INDEX "stored_files_uploaded_by_idx" ON "stored_files" USING btree ("uploaded_by_id");
  CREATE INDEX "stored_files_source_type_idx" ON "stored_files" USING btree ("source_type");
  CREATE INDEX "stored_files_updated_at_idx" ON "stored_files" USING btree ("updated_at");
  CREATE INDEX "stored_files_created_at_idx" ON "stored_files" USING btree ("created_at");
  CREATE INDEX "media_updated_at_idx" ON "media" USING btree ("updated_at");
  CREATE INDEX "media_created_at_idx" ON "media" USING btree ("created_at");
  CREATE UNIQUE INDEX "media_filename_idx" ON "media" USING btree ("filename");
  CREATE INDEX "bom_files_file_idx" ON "bom_files" USING btree ("file_id");
  CREATE INDEX "bom_files_customer_idx" ON "bom_files" USING btree ("customer_id");
  CREATE INDEX "bom_files_hash_idx" ON "bom_files" USING btree ("hash");
  CREATE INDEX "bom_files_parse_status_idx" ON "bom_files" USING btree ("parse_status");
  CREATE INDEX "bom_files_uploaded_by_idx" ON "bom_files" USING btree ("uploaded_by_id");
  CREATE INDEX "bom_files_import_job_idx" ON "bom_files" USING btree ("import_job_id");
  CREATE INDEX "bom_files_updated_at_idx" ON "bom_files" USING btree ("updated_at");
  CREATE INDEX "bom_files_created_at_idx" ON "bom_files" USING btree ("created_at");
  CREATE INDEX "bom_rows_bom_file_idx" ON "bom_rows" USING btree ("bom_file_id");
  CREATE INDEX "bom_rows_customer_idx" ON "bom_rows" USING btree ("customer_id");
  CREATE INDEX "bom_rows_customer_part_number_idx" ON "bom_rows" USING btree ("customer_part_number");
  CREATE INDEX "bom_rows_manufacturer_p_n_idx" ON "bom_rows" USING btree ("manufacturer_p_n");
  CREATE INDEX "bom_rows_refdes_idx" ON "bom_rows" USING btree ("refdes");
  CREATE INDEX "bom_rows_current_status_idx" ON "bom_rows" USING btree ("current_status");
  CREATE INDEX "bom_rows_updated_at_idx" ON "bom_rows" USING btree ("updated_at");
  CREATE INDEX "bom_rows_created_at_idx" ON "bom_rows" USING btree ("created_at");
  CREATE INDEX "truth_records_input_signature_idx" ON "truth_records" USING btree ("input_signature");
  CREATE INDEX "truth_records_expected_material_idx" ON "truth_records" USING btree ("expected_material_id");
  CREATE INDEX "truth_records_category_idx" ON "truth_records" USING btree ("category");
  CREATE INDEX "truth_records_package_idx" ON "truth_records" USING btree ("package");
  CREATE INDEX "truth_records_source_import_job_idx" ON "truth_records" USING btree ("source_import_job_id");
  CREATE INDEX "truth_records_rule_version_idx" ON "truth_records" USING btree ("rule_version_id");
  CREATE INDEX "truth_records_updated_at_idx" ON "truth_records" USING btree ("updated_at");
  CREATE INDEX "truth_records_created_at_idx" ON "truth_records" USING btree ("created_at");
  CREATE UNIQUE INDEX "rule_versions_version_code_idx" ON "rule_versions" USING btree ("version_code");
  CREATE INDEX "rule_versions_status_idx" ON "rule_versions" USING btree ("status");
  CREATE INDEX "rule_versions_hash_idx" ON "rule_versions" USING btree ("hash");
  CREATE INDEX "rule_versions_created_by_idx" ON "rule_versions" USING btree ("created_by_id");
  CREATE INDEX "rule_versions_source_import_job_idx" ON "rule_versions" USING btree ("source_import_job_id");
  CREATE INDEX "rule_versions_updated_at_idx" ON "rule_versions" USING btree ("updated_at");
  CREATE INDEX "rule_versions_created_at_idx" ON "rule_versions" USING btree ("created_at");
  CREATE INDEX "classification_rules_rule_version_idx" ON "classification_rules" USING btree ("rule_version_id");
  CREATE INDEX "classification_rules_name_idx" ON "classification_rules" USING btree ("name");
  CREATE INDEX "classification_rules_priority_idx" ON "classification_rules" USING btree ("priority");
  CREATE INDEX "classification_rules_enabled_idx" ON "classification_rules" USING btree ("enabled");
  CREATE INDEX "classification_rules_updated_at_idx" ON "classification_rules" USING btree ("updated_at");
  CREATE INDEX "classification_rules_created_at_idx" ON "classification_rules" USING btree ("created_at");
  CREATE INDEX "regex_patterns_rule_version_idx" ON "regex_patterns" USING btree ("rule_version_id");
  CREATE INDEX "regex_patterns_name_idx" ON "regex_patterns" USING btree ("name");
  CREATE INDEX "regex_patterns_target_field_idx" ON "regex_patterns" USING btree ("target_field");
  CREATE INDEX "regex_patterns_priority_idx" ON "regex_patterns" USING btree ("priority");
  CREATE INDEX "regex_patterns_enabled_idx" ON "regex_patterns" USING btree ("enabled");
  CREATE INDEX "regex_patterns_updated_at_idx" ON "regex_patterns" USING btree ("updated_at");
  CREATE INDEX "regex_patterns_created_at_idx" ON "regex_patterns" USING btree ("created_at");
  CREATE INDEX "package_rules_aliases_order_idx" ON "package_rules_aliases" USING btree ("_order");
  CREATE INDEX "package_rules_aliases_parent_id_idx" ON "package_rules_aliases" USING btree ("_parent_id");
  CREATE INDEX "package_rules_rule_version_idx" ON "package_rules" USING btree ("rule_version_id");
  CREATE INDEX "package_rules_normalized_package_idx" ON "package_rules" USING btree ("normalized_package");
  CREATE INDEX "package_rules_priority_idx" ON "package_rules" USING btree ("priority");
  CREATE INDEX "package_rules_enabled_idx" ON "package_rules" USING btree ("enabled");
  CREATE INDEX "package_rules_updated_at_idx" ON "package_rules" USING btree ("updated_at");
  CREATE INDEX "package_rules_created_at_idx" ON "package_rules" USING btree ("created_at");
  CREATE INDEX "bom_import_profiles_customer_idx" ON "bom_import_profiles" USING btree ("customer_id");
  CREATE INDEX "bom_import_profiles_is_default_idx" ON "bom_import_profiles" USING btree ("is_default");
  CREATE INDEX "bom_import_profiles_updated_at_idx" ON "bom_import_profiles" USING btree ("updated_at");
  CREATE INDEX "bom_import_profiles_created_at_idx" ON "bom_import_profiles" USING btree ("created_at");
  CREATE INDEX "matching_runs_bom_file_idx" ON "matching_runs" USING btree ("bom_file_id");
  CREATE INDEX "matching_runs_customer_idx" ON "matching_runs" USING btree ("customer_id");
  CREATE INDEX "matching_runs_rule_version_idx" ON "matching_runs" USING btree ("rule_version_id");
  CREATE INDEX "matching_runs_status_idx" ON "matching_runs" USING btree ("status");
  CREATE INDEX "matching_runs_triggered_by_idx" ON "matching_runs" USING btree ("triggered_by_id");
  CREATE INDEX "matching_runs_updated_at_idx" ON "matching_runs" USING btree ("updated_at");
  CREATE INDEX "matching_runs_created_at_idx" ON "matching_runs" USING btree ("created_at");
  CREATE INDEX "matching_candidates_matching_run_idx" ON "matching_candidates" USING btree ("matching_run_id");
  CREATE INDEX "matching_candidates_bom_row_idx" ON "matching_candidates" USING btree ("bom_row_id");
  CREATE INDEX "matching_candidates_customer_idx" ON "matching_candidates" USING btree ("customer_id");
  CREATE INDEX "matching_candidates_material_idx" ON "matching_candidates" USING btree ("material_id");
  CREATE INDEX "matching_candidates_rank_idx" ON "matching_candidates" USING btree ("rank");
  CREATE INDEX "matching_candidates_review_status_idx" ON "matching_candidates" USING btree ("review_status");
  CREATE INDEX "matching_candidates_is_selected_idx" ON "matching_candidates" USING btree ("is_selected");
  CREATE INDEX "matching_candidates_updated_at_idx" ON "matching_candidates" USING btree ("updated_at");
  CREATE INDEX "matching_candidates_created_at_idx" ON "matching_candidates" USING btree ("created_at");
  CREATE INDEX "bom_row_reviews_bom_row_idx" ON "bom_row_reviews" USING btree ("bom_row_id");
  CREATE INDEX "bom_row_reviews_matching_run_idx" ON "bom_row_reviews" USING btree ("matching_run_id");
  CREATE INDEX "bom_row_reviews_customer_idx" ON "bom_row_reviews" USING btree ("customer_id");
  CREATE INDEX "bom_row_reviews_selected_candidate_idx" ON "bom_row_reviews" USING btree ("selected_candidate_id");
  CREATE INDEX "bom_row_reviews_selected_material_idx" ON "bom_row_reviews" USING btree ("selected_material_id");
  CREATE INDEX "bom_row_reviews_action_idx" ON "bom_row_reviews" USING btree ("action");
  CREATE INDEX "bom_row_reviews_reviewed_by_idx" ON "bom_row_reviews" USING btree ("reviewed_by_id");
  CREATE INDEX "bom_row_reviews_updated_at_idx" ON "bom_row_reviews" USING btree ("updated_at");
  CREATE INDEX "bom_row_reviews_created_at_idx" ON "bom_row_reviews" USING btree ("created_at");
  CREATE INDEX "import_jobs_job_type_idx" ON "import_jobs" USING btree ("job_type");
  CREATE INDEX "import_jobs_source_file_idx" ON "import_jobs" USING btree ("source_file_id");
  CREATE INDEX "import_jobs_source_hash_idx" ON "import_jobs" USING btree ("source_hash");
  CREATE INDEX "import_jobs_status_idx" ON "import_jobs" USING btree ("status");
  CREATE INDEX "import_jobs_retry_count_idx" ON "import_jobs" USING btree ("retry_count");
  CREATE INDEX "import_jobs_triggered_by_idx" ON "import_jobs" USING btree ("triggered_by_id");
  CREATE INDEX "import_jobs_updated_at_idx" ON "import_jobs" USING btree ("updated_at");
  CREATE INDEX "import_jobs_created_at_idx" ON "import_jobs" USING btree ("created_at");
  CREATE INDEX "audit_logs_actor_idx" ON "audit_logs" USING btree ("actor_id");
  CREATE INDEX "audit_logs_module_idx" ON "audit_logs" USING btree ("module");
  CREATE INDEX "audit_logs_action_idx" ON "audit_logs" USING btree ("action");
  CREATE INDEX "audit_logs_target_type_idx" ON "audit_logs" USING btree ("target_type");
  CREATE INDEX "audit_logs_target_id_idx" ON "audit_logs" USING btree ("target_id");
  CREATE INDEX "audit_logs_updated_at_idx" ON "audit_logs" USING btree ("updated_at");
  CREATE INDEX "audit_logs_created_at_idx" ON "audit_logs" USING btree ("created_at");
  CREATE INDEX "verification_tokens_channel_idx" ON "verification_tokens" USING btree ("channel");
  CREATE INDEX "verification_tokens_target_idx" ON "verification_tokens" USING btree ("target");
  CREATE INDEX "verification_tokens_purpose_idx" ON "verification_tokens" USING btree ("purpose");
  CREATE INDEX "verification_tokens_expires_at_idx" ON "verification_tokens" USING btree ("expires_at");
  CREATE INDEX "verification_tokens_status_idx" ON "verification_tokens" USING btree ("status");
  CREATE INDEX "verification_tokens_updated_at_idx" ON "verification_tokens" USING btree ("updated_at");
  CREATE INDEX "verification_tokens_created_at_idx" ON "verification_tokens" USING btree ("created_at");
  CREATE INDEX "staging_rule_records_import_job_idx" ON "staging_rule_records" USING btree ("import_job_id");
  CREATE INDEX "staging_rule_records_source_file_idx" ON "staging_rule_records" USING btree ("source_file_id");
  CREATE INDEX "staging_rule_records_validation_status_idx" ON "staging_rule_records" USING btree ("validation_status");
  CREATE INDEX "staging_rule_records_dedupe_key_idx" ON "staging_rule_records" USING btree ("dedupe_key");
  CREATE INDEX "staging_rule_records_updated_at_idx" ON "staging_rule_records" USING btree ("updated_at");
  CREATE INDEX "staging_rule_records_created_at_idx" ON "staging_rule_records" USING btree ("created_at");
  CREATE INDEX "staging_material_records_import_job_idx" ON "staging_material_records" USING btree ("import_job_id");
  CREATE INDEX "staging_material_records_source_file_idx" ON "staging_material_records" USING btree ("source_file_id");
  CREATE INDEX "staging_material_records_validation_status_idx" ON "staging_material_records" USING btree ("validation_status");
  CREATE INDEX "staging_material_records_dedupe_key_idx" ON "staging_material_records" USING btree ("dedupe_key");
  CREATE INDEX "staging_material_records_updated_at_idx" ON "staging_material_records" USING btree ("updated_at");
  CREATE INDEX "staging_material_records_created_at_idx" ON "staging_material_records" USING btree ("created_at");
  CREATE INDEX "staging_truth_records_import_job_idx" ON "staging_truth_records" USING btree ("import_job_id");
  CREATE INDEX "staging_truth_records_source_file_idx" ON "staging_truth_records" USING btree ("source_file_id");
  CREATE INDEX "staging_truth_records_validation_status_idx" ON "staging_truth_records" USING btree ("validation_status");
  CREATE INDEX "staging_truth_records_dedupe_key_idx" ON "staging_truth_records" USING btree ("dedupe_key");
  CREATE INDEX "staging_truth_records_updated_at_idx" ON "staging_truth_records" USING btree ("updated_at");
  CREATE INDEX "staging_truth_records_created_at_idx" ON "staging_truth_records" USING btree ("created_at");
  CREATE INDEX "staging_bom_rows_import_job_idx" ON "staging_bom_rows" USING btree ("import_job_id");
  CREATE INDEX "staging_bom_rows_source_file_idx" ON "staging_bom_rows" USING btree ("source_file_id");
  CREATE INDEX "staging_bom_rows_validation_status_idx" ON "staging_bom_rows" USING btree ("validation_status");
  CREATE INDEX "staging_bom_rows_dedupe_key_idx" ON "staging_bom_rows" USING btree ("dedupe_key");
  CREATE INDEX "staging_bom_rows_updated_at_idx" ON "staging_bom_rows" USING btree ("updated_at");
  CREATE INDEX "staging_bom_rows_created_at_idx" ON "staging_bom_rows" USING btree ("created_at");
  CREATE UNIQUE INDEX "payload_kv_key_idx" ON "payload_kv" USING btree ("key");
  CREATE INDEX "payload_locked_documents_global_slug_idx" ON "payload_locked_documents" USING btree ("global_slug");
  CREATE INDEX "payload_locked_documents_updated_at_idx" ON "payload_locked_documents" USING btree ("updated_at");
  CREATE INDEX "payload_locked_documents_created_at_idx" ON "payload_locked_documents" USING btree ("created_at");
  CREATE INDEX "payload_locked_documents_rels_order_idx" ON "payload_locked_documents_rels" USING btree ("order");
  CREATE INDEX "payload_locked_documents_rels_parent_idx" ON "payload_locked_documents_rels" USING btree ("parent_id");
  CREATE INDEX "payload_locked_documents_rels_path_idx" ON "payload_locked_documents_rels" USING btree ("path");
  CREATE INDEX "payload_locked_documents_rels_users_id_idx" ON "payload_locked_documents_rels" USING btree ("users_id");
  CREATE INDEX "payload_locked_documents_rels_roles_id_idx" ON "payload_locked_documents_rels" USING btree ("roles_id");
  CREATE INDEX "payload_locked_documents_rels_customers_id_idx" ON "payload_locked_documents_rels" USING btree ("customers_id");
  CREATE INDEX "payload_locked_documents_rels_materials_id_idx" ON "payload_locked_documents_rels" USING btree ("materials_id");
  CREATE INDEX "payload_locked_documents_rels_material_parameters_id_idx" ON "payload_locked_documents_rels" USING btree ("material_parameters_id");
  CREATE INDEX "payload_locked_documents_rels_material_aliases_id_idx" ON "payload_locked_documents_rels" USING btree ("material_aliases_id");
  CREATE INDEX "payload_locked_documents_rels_stored_files_id_idx" ON "payload_locked_documents_rels" USING btree ("stored_files_id");
  CREATE INDEX "payload_locked_documents_rels_media_id_idx" ON "payload_locked_documents_rels" USING btree ("media_id");
  CREATE INDEX "payload_locked_documents_rels_bom_files_id_idx" ON "payload_locked_documents_rels" USING btree ("bom_files_id");
  CREATE INDEX "payload_locked_documents_rels_bom_rows_id_idx" ON "payload_locked_documents_rels" USING btree ("bom_rows_id");
  CREATE INDEX "payload_locked_documents_rels_truth_records_id_idx" ON "payload_locked_documents_rels" USING btree ("truth_records_id");
  CREATE INDEX "payload_locked_documents_rels_rule_versions_id_idx" ON "payload_locked_documents_rels" USING btree ("rule_versions_id");
  CREATE INDEX "payload_locked_documents_rels_classification_rules_id_idx" ON "payload_locked_documents_rels" USING btree ("classification_rules_id");
  CREATE INDEX "payload_locked_documents_rels_regex_patterns_id_idx" ON "payload_locked_documents_rels" USING btree ("regex_patterns_id");
  CREATE INDEX "payload_locked_documents_rels_package_rules_id_idx" ON "payload_locked_documents_rels" USING btree ("package_rules_id");
  CREATE INDEX "payload_locked_documents_rels_bom_import_profiles_id_idx" ON "payload_locked_documents_rels" USING btree ("bom_import_profiles_id");
  CREATE INDEX "payload_locked_documents_rels_matching_runs_id_idx" ON "payload_locked_documents_rels" USING btree ("matching_runs_id");
  CREATE INDEX "payload_locked_documents_rels_matching_candidates_id_idx" ON "payload_locked_documents_rels" USING btree ("matching_candidates_id");
  CREATE INDEX "payload_locked_documents_rels_bom_row_reviews_id_idx" ON "payload_locked_documents_rels" USING btree ("bom_row_reviews_id");
  CREATE INDEX "payload_locked_documents_rels_import_jobs_id_idx" ON "payload_locked_documents_rels" USING btree ("import_jobs_id");
  CREATE INDEX "payload_locked_documents_rels_audit_logs_id_idx" ON "payload_locked_documents_rels" USING btree ("audit_logs_id");
  CREATE INDEX "payload_locked_documents_rels_verification_tokens_id_idx" ON "payload_locked_documents_rels" USING btree ("verification_tokens_id");
  CREATE INDEX "payload_locked_documents_rels_staging_rule_records_id_idx" ON "payload_locked_documents_rels" USING btree ("staging_rule_records_id");
  CREATE INDEX "payload_locked_documents_rels_staging_material_records_i_idx" ON "payload_locked_documents_rels" USING btree ("staging_material_records_id");
  CREATE INDEX "payload_locked_documents_rels_staging_truth_records_id_idx" ON "payload_locked_documents_rels" USING btree ("staging_truth_records_id");
  CREATE INDEX "payload_locked_documents_rels_staging_bom_rows_id_idx" ON "payload_locked_documents_rels" USING btree ("staging_bom_rows_id");
  CREATE INDEX "payload_preferences_key_idx" ON "payload_preferences" USING btree ("key");
  CREATE INDEX "payload_preferences_updated_at_idx" ON "payload_preferences" USING btree ("updated_at");
  CREATE INDEX "payload_preferences_created_at_idx" ON "payload_preferences" USING btree ("created_at");
  CREATE INDEX "payload_preferences_rels_order_idx" ON "payload_preferences_rels" USING btree ("order");
  CREATE INDEX "payload_preferences_rels_parent_idx" ON "payload_preferences_rels" USING btree ("parent_id");
  CREATE INDEX "payload_preferences_rels_path_idx" ON "payload_preferences_rels" USING btree ("path");
  CREATE INDEX "payload_preferences_rels_users_id_idx" ON "payload_preferences_rels" USING btree ("users_id");
  CREATE INDEX "payload_migrations_updated_at_idx" ON "payload_migrations" USING btree ("updated_at");
  CREATE INDEX "payload_migrations_created_at_idx" ON "payload_migrations" USING btree ("created_at");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DROP TABLE "users_auth_methods" CASCADE;
  DROP TABLE "users_sessions" CASCADE;
  DROP TABLE "users" CASCADE;
  DROP TABLE "users_rels" CASCADE;
  DROP TABLE "roles" CASCADE;
  DROP TABLE "customers_aliases" CASCADE;
  DROP TABLE "customers" CASCADE;
  DROP TABLE "materials" CASCADE;
  DROP TABLE "material_parameters" CASCADE;
  DROP TABLE "material_aliases" CASCADE;
  DROP TABLE "stored_files" CASCADE;
  DROP TABLE "media" CASCADE;
  DROP TABLE "bom_files" CASCADE;
  DROP TABLE "bom_rows" CASCADE;
  DROP TABLE "truth_records" CASCADE;
  DROP TABLE "rule_versions" CASCADE;
  DROP TABLE "classification_rules" CASCADE;
  DROP TABLE "regex_patterns" CASCADE;
  DROP TABLE "package_rules_aliases" CASCADE;
  DROP TABLE "package_rules" CASCADE;
  DROP TABLE "bom_import_profiles" CASCADE;
  DROP TABLE "matching_runs" CASCADE;
  DROP TABLE "matching_candidates" CASCADE;
  DROP TABLE "bom_row_reviews" CASCADE;
  DROP TABLE "import_jobs" CASCADE;
  DROP TABLE "audit_logs" CASCADE;
  DROP TABLE "verification_tokens" CASCADE;
  DROP TABLE "staging_rule_records" CASCADE;
  DROP TABLE "staging_material_records" CASCADE;
  DROP TABLE "staging_truth_records" CASCADE;
  DROP TABLE "staging_bom_rows" CASCADE;
  DROP TABLE "payload_kv" CASCADE;
  DROP TABLE "payload_locked_documents" CASCADE;
  DROP TABLE "payload_locked_documents_rels" CASCADE;
  DROP TABLE "payload_preferences" CASCADE;
  DROP TABLE "payload_preferences_rels" CASCADE;
  DROP TABLE "payload_migrations" CASCADE;
  DROP TYPE "public"."enum_users_auth_methods";
  DROP TYPE "public"."enum_users_role";
  DROP TYPE "public"."enum_users_status";
  DROP TYPE "public"."enum_roles_status";
  DROP TYPE "public"."enum_customers_status";
  DROP TYPE "public"."enum_materials_lifecycle_status";
  DROP TYPE "public"."enum_material_aliases_alias_type";
  DROP TYPE "public"."enum_stored_files_source_type";
  DROP TYPE "public"."enum_bom_files_parse_status";
  DROP TYPE "public"."enum_bom_rows_current_status";
  DROP TYPE "public"."enum_rule_versions_status";
  DROP TYPE "public"."enum_matching_runs_status";
  DROP TYPE "public"."enum_matching_candidates_match_source";
  DROP TYPE "public"."enum_matching_candidates_review_status";
  DROP TYPE "public"."enum_bom_row_reviews_action";
  DROP TYPE "public"."enum_import_jobs_job_type";
  DROP TYPE "public"."enum_import_jobs_status";
  DROP TYPE "public"."enum_verification_tokens_channel";
  DROP TYPE "public"."enum_verification_tokens_purpose";
  DROP TYPE "public"."enum_verification_tokens_status";
  DROP TYPE "public"."enum_staging_rule_records_validation_status";
  DROP TYPE "public"."enum_staging_material_records_validation_status";
  DROP TYPE "public"."enum_staging_truth_records_validation_status";
  DROP TYPE "public"."enum_staging_bom_rows_validation_status";`)
}
