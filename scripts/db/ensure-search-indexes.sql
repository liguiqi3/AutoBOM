-- 物料检索性能索引（幂等，可重复执行）
-- 背景：物料页 contains 筛选生成 ILIKE '%kw%'，B-tree 无法命中，73k 行时全表扫 ~48ms/次，
-- 数据量增长后线性恶化。pg_trgm GIN 索引可让 ILIKE 走索引。
-- 注意：Payload db push（drizzle diff）不认识这些手工索引，若被重建需重跑本脚本：
--   .local-infra/pgsql/bin/psql.exe -p 5433 -U autobom -d autobom -f scripts/db/ensure-search-indexes.sql
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS materials_code_trgm_idx    ON materials USING gin (material_code gin_trgm_ops);
CREATE INDEX IF NOT EXISTS materials_name_trgm_idx    ON materials USING gin (normalized_name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS materials_mfr_pn_trgm_idx  ON materials USING gin (manufacturer_p_n gin_trgm_ops);
CREATE INDEX IF NOT EXISTS materials_mfr_trgm_idx     ON materials USING gin (manufacturer gin_trgm_ops);

-- 列表排序与等值筛选的高频列
CREATE INDEX IF NOT EXISTS materials_material_code_idx ON materials (material_code);
CREATE INDEX IF NOT EXISTS materials_category_idx      ON materials (category);
CREATE INDEX IF NOT EXISTS bom_rows_status_idx         ON bom_rows (current_status);
CREATE INDEX IF NOT EXISTS import_jobs_created_idx     ON import_jobs (created_at DESC);
CREATE INDEX IF NOT EXISTS bom_files_created_idx       ON bom_files (created_at DESC);
CREATE INDEX IF NOT EXISTS matching_runs_created_idx   ON matching_runs (created_at DESC);
