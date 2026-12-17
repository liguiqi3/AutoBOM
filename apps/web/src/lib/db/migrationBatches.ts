import type { Pool } from 'pg'

// 迁移批次的整理。payload migrate:down 回退的是「最后一个批次」里的全部迁移。
// 适配器给新迁移记批次号时（@payloadcms/drizzle 3.84 的 migrate）按迁移名的字母序取排在最后的一条、用它的批次号加一，
// 而不是取最大的批次号。本仓库有两个字母开头的迁移名（add-trgm-indexes、sanitize-audit-secrets）永远排在日期前缀的后面，
// 于是此后每次新增的迁移都会落进同一个批次：down 一执行就把它们一次全退掉，回退范围跨版本累积。
// pnpm migrate（scripts/migrate.ts）在每次执行完之后调这里：这一次新增的迁移行归到「此前最大的批次 + 1」，
// migrate:down 按「-batch」取最新批次，就只退最后一次执行的那一批

export type MigrationRow = { id: string; name: string; batch: number | string | null }
type Querier = Pick<Pool, 'query'>

// 开发模式下推送结构写的那一行记的批次号；计算最大批次时不算它
export const DEV_BATCH = -1

const batchOf = (row: MigrationRow) => Number(row.batch)

// 这一次新增的迁移行应当落的批次：此前最大的批次加一（此前没有迁移时为 1）。
// 没有新增、或新增的已经在这个批次上时返回 null（不需要调整）
export const nextMigrationBatch = (before: MigrationRow[], after: MigrationRow[]): { ids: string[]; batch: number } | null => {
  const known = new Set(before.map((row) => row.name))
  const inserted = after.filter((row) => !known.has(row.name) && batchOf(row) !== DEV_BATCH)
  if (inserted.length === 0) return null
  const previous = before.reduce((largest, row) => (batchOf(row) !== DEV_BATCH && batchOf(row) > largest ? batchOf(row) : largest), 0)
  const batch = previous + 1
  return inserted.every((row) => batchOf(row) === batch) ? null : { ids: inserted.map((row) => row.id), batch }
}

// 迁移表里的全部行；表还不存在（全新库）时为空
export const loadMigrationRows = async (db: Querier): Promise<MigrationRow[]> => {
  const table = await db.query<{ name: string | null }>("select to_regclass('public.payload_migrations') as name")
  if (!table.rows[0]?.name) return []
  const { rows } = await db.query<MigrationRow>('select id, name, batch from payload_migrations')
  return rows
}

export const relabelMigrationBatch = async (db: Querier, ids: string[], batch: number) => {
  await db.query('update payload_migrations set batch = $1 where id = any($2::uuid[])', [batch, ids])
}
