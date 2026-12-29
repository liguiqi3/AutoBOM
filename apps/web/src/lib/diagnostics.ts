import { readAppVersion } from '@/lib/appVersion'
import { DEFAULT_SYSTEM_SETTINGS, loadSystemSettings } from '@/lib/settings'
import { loadCapacityReport, type CapacityReport } from '@/lib/capacity'
import { loadCapacityTrendReport, type CapacityTrendReport } from '@/lib/capacityTrendStore'
import { countActiveBomLocks } from '@/lib/db/bomMutex'
import { getDbPool } from '@/lib/db/pool'
import { runHealthChecks, type HealthReport } from '@/lib/health/checks'
import { messagingChannelStatus, messagingCheck, type CheckLine } from '@/lib/messaging'

// 存储管理与系统诊断（平台蓝图 4.10 / N6-03）：
//   1. 存储统计：按 source_type 统计 stored_files 数量与字节数、Top 20 最大文件、当前存储后端（S3 / 本地目录）
//   2. 系统诊断：应用版本、Node 版本、运行内存/时长、PostgreSQL 版本与已执行迁移（数量/最新批次/最近记录）、
//      依赖健康探测（DB / Redis / S3）、消息与 IM 渠道检查、活跃 BOM 互斥锁数量

export type StorageBySource = {
  sourceType: string
  fileCount: number
  totalBytes: number
}

export type LargestStoredFile = {
  id: string
  originalFilename: string
  sourceType: string
  size: number
  bucket: string
  storageKey: string
  createdAt: string
}

export type StorageReport = {
  backend: 's3' | 'local'
  bucket: string
  endpoint: string
  totalFiles: number
  totalBytes: number
  bySource: StorageBySource[]
  largestFiles: LargestStoredFile[]
}

export type MigrationEntry = {
  name: string
  batch: number
  createdAt: string
}

export type SystemDiagnosticsReport = {
  appVersion: string
  nodeVersion: string
  platform: string
  uptimeSeconds: number
  memoryRssMb: number
  postgresVersion: string
  migrationsCount: number
  latestBatch: number
  recentMigrations: MigrationEntry[]
  activeBomLocks: number
  health: HealthReport
  messaging: {
    ok: boolean
    channels: ReturnType<typeof messagingChannelStatus>
    lines: CheckLine[]
  }
  storage: StorageReport
  capacity: CapacityReport
  capacityTrend: CapacityTrendReport
}

// 应用版本读一次留着（实现在 lib/appVersion.ts）；指标端点的 autobom_build_info（lib/metrics/collect.ts）与集成用例从这里取
export { readAppVersion }

export const loadStorageReport = async (): Promise<StorageReport> => {
  const pool = getDbPool()
  const [bySourceRes, largestRes] = await Promise.all([
    pool.query<{ source_type: string | null; file_count: number; total_bytes: string }>(
      `SELECT COALESCE(source_type::text, 'unknown') AS source_type,
              count(*)::int AS file_count,
              COALESCE(sum(size), 0)::bigint AS total_bytes
         FROM stored_files
        GROUP BY 1
        ORDER BY total_bytes DESC`,
    ),
    pool.query<{
      id: string
      original_filename: string | null
      source_type: string | null
      size: number | null
      bucket: string | null
      storage_key: string | null
      created_at: Date
    }>(
      `SELECT id, original_filename, source_type::text AS source_type, size, bucket, storage_key, created_at
         FROM stored_files
        ORDER BY size DESC NULLS LAST, created_at DESC
        LIMIT 20`,
    ),
  ])

  const bySource: StorageBySource[] = bySourceRes.rows.map((row) => ({
    sourceType: row.source_type || 'unknown',
    fileCount: Number(row.file_count || 0),
    totalBytes: Number(row.total_bytes || 0),
  }))
  const totalFiles = bySource.reduce((acc, row) => acc + row.fileCount, 0)
  const totalBytes = bySource.reduce((acc, row) => acc + row.totalBytes, 0)
  const s3Enabled = Boolean(process.env.S3_ENDPOINT && process.env.S3_ACCESS_KEY_ID && process.env.S3_SECRET_ACCESS_KEY)

  return {
    backend: s3Enabled ? 's3' : 'local',
    bucket: process.env.S3_BUCKET || 'autobom',
    endpoint: s3Enabled ? String(process.env.S3_ENDPOINT) : 'storage/objects',
    totalFiles,
    totalBytes,
    bySource,
    largestFiles: largestRes.rows.map((row) => ({
      id: row.id,
      originalFilename: row.original_filename || row.id,
      sourceType: row.source_type || 'unknown',
      size: Number(row.size || 0),
      bucket: row.bucket || 'autobom',
      storageKey: row.storage_key || '',
      createdAt: row.created_at.toISOString(),
    })),
  }
}

export const loadSystemDiagnostics = async (): Promise<SystemDiagnosticsReport> => {
  const pool = getDbPool()
  const [pgVerRes, migCountRes, recentMigRes, health, activeBomLocks, storage, capacity] = await Promise.all([
    pool
      .query<{ version: string }>(`SELECT current_setting('server_version') AS version`)
      .catch(() => ({ rows: [{ version: 'unknown' }] })),
    pool
      .query<{ n: number; max_batch: number }>('SELECT count(*)::int AS n, COALESCE(max(batch), 0)::int AS max_batch FROM payload_migrations')
      .catch(() => ({ rows: [{ n: 0, max_batch: 0 }] })),
    pool
      .query<{ name: string; batch: number; created_at: Date }>(
        'SELECT name, batch, created_at FROM payload_migrations ORDER BY batch DESC, created_at DESC LIMIT 10',
      )
      .catch(() => ({ rows: [] })),
    runHealthChecks(),
    countActiveBomLocks().catch(() => 0),
    loadStorageReport(),
    loadCapacityReport(),
  ])
  const settings = await loadSystemSettings().catch(() => DEFAULT_SYSTEM_SETTINGS)
  const capacityTrend = await loadCapacityTrendReport({
    days: 14,
    alertSettings: { warnPct: settings.capacityAlertWarnPct, criticalPct: settings.capacityAlertCriticalPct },
  }).catch(() => ({
    generatedAt: new Date().toISOString(),
    days: 0,
    alertSettings: { warnPct: settings.capacityAlertWarnPct, criticalPct: settings.capacityAlertCriticalPct },
    points: [],
    summary: { peakConnectionPct: 0, peakSessionExpired: 0, latest: null, level: 'ok' as const },
  }))

  const msgCheck = messagingCheck()
  return {
    appVersion: readAppVersion(),
    nodeVersion: process.version,
    platform: `${process.platform}/${process.arch}`,
    uptimeSeconds: Math.round(process.uptime()),
    memoryRssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
    postgresVersion: pgVerRes.rows[0]?.version || 'unknown',
    migrationsCount: Number(migCountRes.rows[0]?.n || 0),
    latestBatch: Number(migCountRes.rows[0]?.max_batch || 0),
    recentMigrations: recentMigRes.rows.map((row) => ({
      name: row.name,
      batch: Number(row.batch || 0),
      createdAt: row.created_at.toISOString(),
    })),
    activeBomLocks,
    health,
    messaging: {
      ok: msgCheck.ok,
      channels: messagingChannelStatus(),
      lines: msgCheck.lines,
    },
    storage,
    capacity,
    capacityTrend,
  }
}
