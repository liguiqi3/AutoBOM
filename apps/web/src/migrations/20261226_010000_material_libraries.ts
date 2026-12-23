import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 物料库（清单第 205 节）：物料主数据从「全平台一份」改成按库归属——平台自带的系统库，加上账号自建的私有库。
//   1. 新表 material_libraries（kind：system / private；owner 是建立人，系统库没有）。按固定的 ID 写入系统库这一行，
//      存量数据全部挂到它上面：升级之后所有账号看到的物料与升级前完全一样
//   2. materials、material_parameters、material_aliases 各加一列 library_id（非空，默认系统库——升级过程中旧版本的应用
//      还在跑，它写物料时不带这一列），存量行落到系统库。参数与别名上的这一列是按物料带过来的冗余列：
//      匹配按参数、按别名查候选时要限定在一个库里，带着它查询不用联物料表
//   3. 物料编码的唯一性从全库改成按库：materials_material_code_idx 换成 (library_id, material_code) 的组合唯一。
//      自建库里的物料保留账号自己的编号，不同账号各编各的号
//   4. import_jobs（物料导入的目标库）、staging_material_records、matching_runs（这次匹配对着哪个库）、bom_files
//      （上传时选的库）各加一列，都是可空：早于物料库的记录与别的类型的任务为空，应用按系统库处理
//
// 回退到旧版本：旧代码不认识 library_id，读物料照常（多出来的列它不读），经集合新建物料落到默认的系统库；
// 但旧的物料库快速导入写的是 on conflict (material_code)，全库唯一索引已经换成组合的，那一条导入会报错——
// 回退之后不要跑物料库导入
//
// down 把私有库连同它的物料一并删掉，再删列、删表，并把全库唯一的 material_code 索引建回去。
// 不同库里出现了同一个编码时（自建库导过料）那一步会失败：这是事实状态，留给人工处理，迁移不改写数据

// 系统库的 ID：应用里的常量（modules/materials/services/libraries.ts）与这里是同一个值。
// 迁移一经发布不再随应用代码演进，所以在这里再写一份
const SYSTEM_LIBRARY_ID = '00000000-0000-4000-8000-000000000001'
// 多语句且带参数的 SQL 会走预编译语句，一条预编译语句里不能有多条命令（「cannot insert multiple commands into a
// prepared statement」）。DDL 里的系统库 ID 是写死的常量，直接写成字面量；只有单语句的插入用参数
const SYSTEM_LIBRARY_UUID_SQL = sql.raw(`'${SYSTEM_LIBRARY_ID}'::uuid`)

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TYPE "public"."enum_material_libraries_kind" AS ENUM ('system', 'private');
    CREATE TABLE "material_libraries" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "name" varchar NOT NULL,
      "description" varchar,
      "owner_id" uuid,
      "kind" "public"."enum_material_libraries_kind" DEFAULT 'private' NOT NULL,
      "revision" numeric DEFAULT 1,
      "material_count" numeric DEFAULT 0,
      "content_hash" varchar,
      "last_import_job_id" uuid,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
    ALTER TABLE "material_libraries" ADD CONSTRAINT "material_libraries_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    ALTER TABLE "material_libraries" ADD CONSTRAINT "material_libraries_last_import_job_id_import_jobs_id_fk" FOREIGN KEY ("last_import_job_id") REFERENCES "public"."import_jobs"("id") ON DELETE set null ON UPDATE no action;
    CREATE UNIQUE INDEX "owner_name_idx" ON "material_libraries" USING btree ("owner_id", "name");
    CREATE INDEX "material_libraries_name_idx" ON "material_libraries" USING btree ("name");
    CREATE INDEX "material_libraries_owner_idx" ON "material_libraries" USING btree ("owner_id");
    CREATE INDEX "material_libraries_kind_idx" ON "material_libraries" USING btree ("kind");
    CREATE INDEX "material_libraries_last_import_job_idx" ON "material_libraries" USING btree ("last_import_job_id");
    CREATE INDEX "material_libraries_updated_at_idx" ON "material_libraries" USING btree ("updated_at");
    CREATE INDEX "material_libraries_created_at_idx" ON "material_libraries" USING btree ("created_at");
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "material_libraries_id" uuid;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_material_libraries_fk" FOREIGN KEY ("material_libraries_id") REFERENCES "public"."material_libraries"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "payload_locked_documents_rels_material_libraries_id_idx" ON "payload_locked_documents_rels" USING btree ("material_libraries_id");
  `)

  // 系统库：按固定的 ID 写入（库是从更早的版本升上来、这一行已经不在的，重新 up 时不动已有的）
  await db.execute(sql`
    INSERT INTO "material_libraries" ("id", "name", "kind", "revision", "material_count")
    VALUES (${SYSTEM_LIBRARY_ID}::uuid, '系统物料库', 'system', 1, 0)
    ON CONFLICT ("id") DO NOTHING
  `)

  await db.execute(sql`
    ALTER TABLE "materials" ADD COLUMN "library_id" uuid DEFAULT ${SYSTEM_LIBRARY_UUID_SQL} NOT NULL;
    ALTER TABLE "materials" ADD CONSTRAINT "materials_library_id_material_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."material_libraries"("id") ON DELETE set null ON UPDATE no action;
    CREATE INDEX "materials_library_idx" ON "materials" USING btree ("library_id");
    DROP INDEX IF EXISTS "materials_material_code_idx";
    CREATE UNIQUE INDEX "library_materialCode_idx" ON "materials" USING btree ("library_id", "material_code");

    ALTER TABLE "material_parameters" ADD COLUMN "library_id" uuid DEFAULT ${SYSTEM_LIBRARY_UUID_SQL} NOT NULL;
    ALTER TABLE "material_parameters" ADD CONSTRAINT "material_parameters_library_id_material_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."material_libraries"("id") ON DELETE set null ON UPDATE no action;
    CREATE INDEX "material_parameters_library_idx" ON "material_parameters" USING btree ("library_id");

    ALTER TABLE "material_aliases" ADD COLUMN "library_id" uuid DEFAULT ${SYSTEM_LIBRARY_UUID_SQL} NOT NULL;
    ALTER TABLE "material_aliases" ADD CONSTRAINT "material_aliases_library_id_material_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."material_libraries"("id") ON DELETE set null ON UPDATE no action;
    CREATE INDEX "material_aliases_library_idx" ON "material_aliases" USING btree ("library_id");

    ALTER TABLE "import_jobs" ADD COLUMN "library_id" uuid;
    ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_library_id_material_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."material_libraries"("id") ON DELETE set null ON UPDATE no action;
    CREATE INDEX "import_jobs_library_idx" ON "import_jobs" USING btree ("library_id");

    ALTER TABLE "staging_material_records" ADD COLUMN "library_id" uuid;
    ALTER TABLE "staging_material_records" ADD CONSTRAINT "staging_material_records_library_id_material_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."material_libraries"("id") ON DELETE set null ON UPDATE no action;
    CREATE INDEX "staging_material_records_library_idx" ON "staging_material_records" USING btree ("library_id");

    ALTER TABLE "matching_runs" ADD COLUMN "material_library_id" uuid;
    ALTER TABLE "matching_runs" ADD CONSTRAINT "matching_runs_material_library_id_material_libraries_id_fk" FOREIGN KEY ("material_library_id") REFERENCES "public"."material_libraries"("id") ON DELETE set null ON UPDATE no action;
    CREATE INDEX "matching_runs_material_library_idx" ON "matching_runs" USING btree ("material_library_id");

    ALTER TABLE "bom_files" ADD COLUMN "material_library_id" uuid;
    ALTER TABLE "bom_files" ADD CONSTRAINT "bom_files_material_library_id_material_libraries_id_fk" FOREIGN KEY ("material_library_id") REFERENCES "public"."material_libraries"("id") ON DELETE set null ON UPDATE no action;
    CREATE INDEX "bom_files_material_library_idx" ON "bom_files" USING btree ("material_library_id");

    UPDATE "material_libraries" SET "material_count" = (SELECT count(*) FROM "materials" m WHERE m."library_id" = "material_libraries"."id")
     WHERE "id" = ${SYSTEM_LIBRARY_UUID_SQL};
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS "bom_files_material_library_idx";
    ALTER TABLE "bom_files" DROP CONSTRAINT IF EXISTS "bom_files_material_library_id_material_libraries_id_fk";
    ALTER TABLE "bom_files" DROP COLUMN IF EXISTS "material_library_id";

    DROP INDEX IF EXISTS "matching_runs_material_library_idx";
    ALTER TABLE "matching_runs" DROP CONSTRAINT IF EXISTS "matching_runs_material_library_id_material_libraries_id_fk";
    ALTER TABLE "matching_runs" DROP COLUMN IF EXISTS "material_library_id";

    DROP INDEX IF EXISTS "staging_material_records_library_idx";
    ALTER TABLE "staging_material_records" DROP CONSTRAINT IF EXISTS "staging_material_records_library_id_material_libraries_id_fk";
    ALTER TABLE "staging_material_records" DROP COLUMN IF EXISTS "library_id";

    DROP INDEX IF EXISTS "import_jobs_library_idx";
    ALTER TABLE "import_jobs" DROP CONSTRAINT IF EXISTS "import_jobs_library_id_material_libraries_id_fk";
    ALTER TABLE "import_jobs" DROP COLUMN IF EXISTS "library_id";

    -- 私有库连同它的参数、别名与物料一并删掉（收藏按外键置空）。库里只剩系统库，下面的全库唯一索引才建得回去
    DELETE FROM "material_parameters" WHERE "library_id" <> ${SYSTEM_LIBRARY_UUID_SQL};
    DELETE FROM "material_aliases" WHERE "library_id" <> ${SYSTEM_LIBRARY_UUID_SQL};
    DELETE FROM "materials" WHERE "library_id" <> ${SYSTEM_LIBRARY_UUID_SQL};
    DELETE FROM "material_libraries" WHERE "id" <> ${SYSTEM_LIBRARY_UUID_SQL};

    DROP INDEX IF EXISTS "library_materialCode_idx";
    CREATE UNIQUE INDEX "materials_material_code_idx" ON "materials" USING btree ("material_code");
    DROP INDEX IF EXISTS "materials_library_idx";
    ALTER TABLE "materials" DROP CONSTRAINT IF EXISTS "materials_library_id_material_libraries_id_fk";
    ALTER TABLE "materials" DROP COLUMN IF EXISTS "library_id";

    DROP INDEX IF EXISTS "material_parameters_library_idx";
    ALTER TABLE "material_parameters" DROP CONSTRAINT IF EXISTS "material_parameters_library_id_material_libraries_id_fk";
    ALTER TABLE "material_parameters" DROP COLUMN IF EXISTS "library_id";

    DROP INDEX IF EXISTS "material_aliases_library_idx";
    ALTER TABLE "material_aliases" DROP CONSTRAINT IF EXISTS "material_aliases_library_id_material_libraries_id_fk";
    ALTER TABLE "material_aliases" DROP COLUMN IF EXISTS "library_id";

    DROP INDEX IF EXISTS "payload_locked_documents_rels_material_libraries_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_material_libraries_fk";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "material_libraries_id";

    DROP TABLE IF EXISTS "material_libraries";
    DROP TYPE IF EXISTS "public"."enum_material_libraries_kind";
  `)
}
