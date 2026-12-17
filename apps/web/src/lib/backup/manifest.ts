import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { z } from 'zod'

// 备份包格式版本（N6-04）：升级格式时递增，恢复端按版本号核对兼容性
export const BACKUP_FORMAT_VERSION = 1 as const

// 备份前后逐表核对行数的核心业务表（不含临时或日志波动敏感的内部序列）。
// 恢复完成后会逐一对比这些表的行数，任何偏差都会在恢复结果里直接标出
export const BACKUP_TRACKED_TABLES = [
  'users',
  'roles',
  'customers',
  'projects',
  'materials',
  'rule_versions',
  'bom_files',
  'bom_rows',
  'matching_runs',
  'bom_row_reviews',
  'bom_status_transitions',
  'stored_files',
  'import_jobs',
  'quotations',
  // 每次计价留下的记录（明细与合计的快照，报价的依据）
  'quotation_revisions',
  'notifications',
  'audit_logs',
] as const

export const backupObjectEntrySchema = z.object({
  key: z.string().min(1),
  size: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
})

export const backupManifestSchema = z.object({
  formatVersion: z.literal(BACKUP_FORMAT_VERSION),
  createdAt: z.string().min(1),
  appVersion: z.string().min(1),
  database: z.object({
    file: z.literal('database.sql.gz'),
    format: z.literal('plain-sql-gzip'),
    postgresVersion: z.string().min(1),
    migrationsCount: z.number().int().nonnegative(),
    latestMigration: z.string().nullable(),
    compressedBytes: z.number().int().nonnegative(),
    uncompressedBytes: z.number().int().nonnegative(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    tableRowCounts: z.record(z.string(), z.number().int().nonnegative()),
    sourceDisplay: z.string().min(1),
  }),
  storage: z.object({
    skipped: z.boolean(),
    backend: z.enum(['s3', 'local']),
    bucket: z.string().min(1),
    endpoint: z.string().min(1),
    objectCount: z.number().int().nonnegative(),
    totalBytes: z.number().int().nonnegative(),
    referencedCount: z.number().int().nonnegative(),
    missingInStorage: z.array(z.string()),
    objects: z.array(backupObjectEntrySchema),
  }),
})

export type BackupObjectEntry = z.infer<typeof backupObjectEntrySchema>
export type BackupManifest = z.infer<typeof backupManifestSchema>

export type ParsedDatabaseUrl = {
  host: string
  port: number
  user: string
  password: string
  database: string
  sslMode?: string
}

// 解析 PostgreSQL 连接串，供 pg_dump / psql 通过独立参数与环境变量传参（口令绝不落入命令行参数或日志）
export const parseDatabaseUrl = (raw: string): ParsedDatabaseUrl => {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error('DATABASE_URL 不是有效的连接串')
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new Error(`DATABASE_URL 协议不支持：${url.protocol}`)
  }
  const database = decodeURIComponent(url.pathname.replace(/^\/+/, ''))
  if (!database) throw new Error('DATABASE_URL 缺少数据库名')
  return {
    host: url.hostname || '127.0.0.1',
    port: url.port ? Number(url.port) : 5432,
    user: decodeURIComponent(url.username || 'postgres'),
    password: decodeURIComponent(url.password || ''),
    database,
    sslMode: url.searchParams.get('sslmode') || undefined,
  }
}

// 脱敏连接串，用于 manifest 与控制台输出，绝不暴露口令
export const maskDatabaseUrl = (raw: string): string => {
  try {
    const parsed = parseDatabaseUrl(raw)
    return `${parsed.host}:${parsed.port}/${parsed.database}`
  } catch {
    return '<invalid-database-url>'
  }
}

// 校验对象键是安全的相对路径，防止恢复被篡改的 manifest 时发生路径穿越
export const safeRelativeObjectKey = (key: string): string[] => {
  if (!key || key.includes('\0') || key.includes('\\') || key.startsWith('/') || /^[A-Za-z]:/.test(key)) {
    throw new Error(`非法的对象路径：${key}`)
  }
  const segments = key.split('/')
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) {
    throw new Error(`对象路径包含不允许的段：${key}`)
  }
  return segments
}

// 流式计算文件 SHA-256，大备份文件不占额外内存
export const sha256File = async (filePath: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })

export const formatBackupBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}
