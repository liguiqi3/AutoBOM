import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

// 角色变成数据（平台蓝图 3.8）：角色保存权限点集合与数据范围，账号关联到角色。
// 迁移前：users.role 是四个固定值的枚举，roles.permissions 是形如 {"preset": "admin"} 的 JSON，没有任何读取方。
// 迁移后：roles.permissions 是多选（每个权限点一行，存在 roles_permissions 表），roles.data_scope 是枚举，
//        users.role_id 指向 roles.id。
//
// 下面的权限点清单与四个内置角色的权限集是这一刻的快照（来源：lib/access/permissions.ts 与
// modules/identity/services/builtInRoles.ts）。迁移是不可变的历史：以后调整权限点或预置角色时另写迁移，不要改这里。
// 不引用上面的两个文件也是为了这个——否则在全新的数据库上重放时，写进去的会是「以后」的版本，
// 与之后调整预置数据的迁移叠加后结果说不清

const PERMISSION_CODES = [
  'admin.access',
  'users.read',
  'users.manage',
  'roles.read',
  'roles.manage',
  'rules.read',
  'rules.write',
  'rules.publish',
  'rules.personal',
  'jobs.read',
  'jobs.retry',
  'jobs.import',
  'files.read',
  'audit.read',
  'data.maintain',
  'bom.import',
  'bom.read',
  'bom.review',
  'bom.reparse',
  'bom.export',
  'runs.rerun',
  'exports.read',
  'customers.read',
  'customers.write',
  'materials.read',
  'materials.write',
] as const

type RoleSnapshot = {
  code: string
  name: string
  nameEn: string
  description: string
  descriptionEn: string
  dataScope: 'all' | 'customers' | 'own'
  permissions: readonly string[]
}

// 与迁移前写死在代码里的角色判断一一对应
const BUILT_IN_ROLES: RoleSnapshot[] = [
  {
    code: 'admin',
    name: '系统管理员',
    nameEn: 'System Administrator',
    description: '全部权限。这个角色始终拥有全部权限，不能被删改',
    descriptionEn: 'Every permission. This role always has every permission and cannot be weakened',
    dataScope: 'all',
    permissions: PERMISSION_CODES,
  },
  {
    code: 'engineer',
    name: '物料工程师',
    nameEn: 'Material Engineer',
    description: '维护规则、执行数据导入、处理导入任务，管理客户与物料；不管账号与角色',
    descriptionEn: 'Maintains rules, runs data imports, handles import jobs, manages customers and materials; no account or role management',
    dataScope: 'all',
    permissions: [
      'admin.access',
      'roles.read',
      'rules.read',
      'rules.write',
      'rules.personal',
      'jobs.read',
      'jobs.retry',
      'jobs.import',
      'files.read',
      'audit.read',
      'data.maintain',
      'bom.import',
      'bom.read',
      'bom.review',
      'bom.reparse',
      'bom.export',
      'runs.rerun',
      'exports.read',
      'customers.read',
      'customers.write',
      'materials.read',
      'materials.write',
    ],
  },
  {
    code: 'auditor',
    name: '只读审计员',
    nameEn: 'Read-only Auditor',
    description: '查看规则、导入任务与审计日志，不写任何业务数据',
    descriptionEn: 'Views rules, import jobs and the audit log; never writes business data',
    dataScope: 'all',
    permissions: ['admin.access', 'roles.read', 'rules.read', 'jobs.read', 'files.read', 'audit.read', 'bom.read', 'customers.read', 'materials.read'],
  },
  {
    code: 'user',
    name: '普通用户',
    nameEn: 'User',
    description: '上传 BOM 发起转化，在自己的客户范围内查看、确认、导出，维护个人规则；不进后台',
    descriptionEn: 'Uploads BOMs for conversion; views, reviews and exports within the assigned customers; keeps personal rules; no admin panel',
    dataScope: 'customers',
    permissions: ['rules.personal', 'jobs.read', 'bom.import', 'bom.read', 'bom.review', 'bom.reparse', 'bom.export', 'runs.rerun', 'customers.read', 'materials.read'],
  },
]

// 写入一个内置角色：有就补齐名称、说明、数据范围与权限点，没有就新建。已有的角色记录不换 ID（账号正关联着它）
const upsertBuiltInRole = async ({ db }: MigrateUpArgs, role: RoleSnapshot): Promise<void> => {
  await db.execute(sql`
    INSERT INTO "roles" ("name", "name_en", "code", "description", "description_en", "data_scope", "is_system", "status")
    SELECT ${role.name}, ${role.nameEn}, ${role.code}, ${role.description}, ${role.descriptionEn}, ${role.dataScope}::enum_roles_data_scope, true, 'active'::enum_roles_status
    WHERE NOT EXISTS (SELECT 1 FROM "roles" WHERE "code" = ${role.code})`)
  await db.execute(sql`
    UPDATE "roles"
       SET "name" = ${role.name},
           "name_en" = ${role.nameEn},
           "description" = ${role.description},
           "description_en" = ${role.descriptionEn},
           "data_scope" = ${role.dataScope}::enum_roles_data_scope,
           "is_system" = true
     WHERE "code" = ${role.code}`)
  await db.execute(sql`DELETE FROM "roles_permissions" WHERE "parent_id" = (SELECT "id" FROM "roles" WHERE "code" = ${role.code})`)
  for (const [order, permission] of role.permissions.entries()) {
    await db.execute(sql`
      INSERT INTO "roles_permissions" ("order", "parent_id", "value")
      SELECT ${order}, "id", ${permission}::enum_roles_permissions FROM "roles" WHERE "code" = ${role.code}`)
  }
}

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  // 1. 角色表：权限点改成多选（每个权限点一行），新增英文名称、说明与数据范围
  await db.execute(sql`
    CREATE TYPE "enum_roles_permissions" AS ENUM (
      'admin.access', 'users.read', 'users.manage', 'roles.read', 'roles.manage',
      'rules.read', 'rules.write', 'rules.publish', 'rules.personal',
      'jobs.read', 'jobs.retry', 'jobs.import', 'files.read', 'audit.read', 'data.maintain',
      'bom.import', 'bom.read', 'bom.review', 'bom.reparse', 'bom.export', 'runs.rerun', 'exports.read',
      'customers.read', 'customers.write', 'materials.read', 'materials.write'
    );
    CREATE TYPE "enum_roles_data_scope" AS ENUM ('all', 'customers', 'own');

    ALTER TABLE "roles" ADD COLUMN "name_en" varchar;
    ALTER TABLE "roles" ADD COLUMN "description" varchar;
    ALTER TABLE "roles" ADD COLUMN "description_en" varchar;
    ALTER TABLE "roles" ADD COLUMN "data_scope" enum_roles_data_scope DEFAULT 'customers' NOT NULL;

    CREATE TABLE "roles_permissions" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "order" integer NOT NULL,
      "parent_id" uuid NOT NULL,
      "value" enum_roles_permissions
    );
    CREATE INDEX "roles_permissions_order_idx" ON "roles_permissions" USING btree ("order");
    CREATE INDEX "roles_permissions_parent_idx" ON "roles_permissions" USING btree ("parent_id");
    ALTER TABLE "roles_permissions" ADD CONSTRAINT "roles_permissions_parent_fk"
      FOREIGN KEY ("parent_id") REFERENCES "public"."roles"("id") ON DELETE cascade ON UPDATE no action;`)

  // 2. 写入四个内置角色（预置数据）
  for (const role of BUILT_IN_ROLES) await upsertBuiltInRole({ db, payload, req } as MigrateUpArgs, role)

  // 旧字段没有任何读取方，到这里已经换成了多选
  await db.execute(sql`ALTER TABLE "roles" DROP COLUMN "permissions";`)

  // 3. 账号：旧的「角色编码」枚举换成指向角色记录的外键。先按编码对上角色记录，对不上的归到「普通用户」；
  //    仍然对不上（库里连普通用户角色都没有）时让非空约束报错，整次迁移回滚
  await db.execute(sql`ALTER TABLE "users" ADD COLUMN "role_id" uuid;`)
  await db.execute(sql`UPDATE "users" u SET "role_id" = r."id" FROM "roles" r WHERE r."code" = u."role"::text;`)
  await db.execute(sql`UPDATE "users" SET "role_id" = (SELECT "id" FROM "roles" WHERE "code" = 'user' LIMIT 1) WHERE "role_id" IS NULL;`)
  await db.execute(sql`ALTER TABLE "users" ALTER COLUMN "role_id" SET NOT NULL;`)
  await db.execute(sql`
    ALTER TABLE "users" DROP COLUMN "role";
    DROP TYPE "enum_users_role";
    CREATE INDEX "users_role_idx" ON "users" USING btree ("role_id");
    ALTER TABLE "users" ADD CONSTRAINT "users_role_id_roles_id_fk"
      FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE set null ON UPDATE no action;`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  // 回滚：账号的角色按角色记录的编码写回枚举；不是内置编码的角色（自定义角色）一律归到「普通用户」
  await db.execute(sql`CREATE TYPE "enum_users_role" AS ENUM ('admin', 'engineer', 'user', 'auditor');`)
  await db.execute(sql`ALTER TABLE "users" ADD COLUMN "role" enum_users_role DEFAULT 'user' NOT NULL;`)
  await db.execute(sql`
    UPDATE "users" u SET "role" = CASE WHEN r."code" IN ('admin', 'engineer', 'user', 'auditor') THEN r."code" ELSE 'user' END::enum_users_role
      FROM "roles" r WHERE r."id" = u."role_id";`)

  await db.execute(sql`
    ALTER TABLE "users" DROP CONSTRAINT "users_role_id_roles_id_fk";
    ALTER TABLE "users" DROP COLUMN "role_id";
    ALTER TABLE "roles" ADD COLUMN "permissions" jsonb DEFAULT '{}' NOT NULL;`)

  // 旧字段里写回迁移前的形状，内置角色之外的角色写成空对象
  await db.execute(sql`
    UPDATE "roles" SET "permissions" = CASE
      WHEN "code" IN ('admin', 'engineer', 'user', 'auditor') THEN jsonb_build_object('preset', "code")
      ELSE '{}'::jsonb END;`)

  await db.execute(sql`
    DROP TABLE "roles_permissions" CASCADE;
    DROP TYPE "enum_roles_permissions";
    ALTER TABLE "roles" DROP COLUMN "data_scope";
    ALTER TABLE "roles" DROP COLUMN "description_en";
    ALTER TABLE "roles" DROP COLUMN "description";
    ALTER TABLE "roles" DROP COLUMN "name_en";
    DROP TYPE "enum_roles_data_scope";`)
}
