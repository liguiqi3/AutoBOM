import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  // pg_trgm 扩展（若不存在则创建）
  await db.execute(sql`CREATE EXTENSION IF NOT EXISTS pg_trgm;`)
  // Payload 在事务中执行 migration；CONCURRENTLY 在事务块内非法。
  // 在部署维护窗口建索引，避免大表迁移期间长时间阻塞业务写入。
  await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_materials_code_trgm ON materials USING gin (material_code gin_trgm_ops);`)
  await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_materials_pn_trgm ON materials USING gin (manufacturer_p_n gin_trgm_ops);`)
  await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_materials_name_trgm ON materials USING gin (normalized_name gin_trgm_ops);`)
  await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_materials_manufacturer_trgm ON materials USING gin (manufacturer gin_trgm_ops);`)
  await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_alias_value_trgm ON material_aliases USING gin (alias_value gin_trgm_ops);`)
  await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_materials_category_trgm ON materials USING gin (category gin_trgm_ops);`)
  await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_materials_pkg_trgm ON materials USING gin (default_package gin_trgm_ops);`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`DROP INDEX IF EXISTS idx_materials_code_trgm;`)
  await db.execute(sql`DROP INDEX IF EXISTS idx_materials_pn_trgm;`)
  await db.execute(sql`DROP INDEX IF EXISTS idx_materials_name_trgm;`)
  await db.execute(sql`DROP INDEX IF EXISTS idx_materials_manufacturer_trgm;`)
  await db.execute(sql`DROP INDEX IF EXISTS idx_alias_value_trgm;`)
  await db.execute(sql`DROP INDEX IF EXISTS idx_materials_category_trgm;`)
  await db.execute(sql`DROP INDEX IF EXISTS idx_materials_pkg_trgm;`)
}
