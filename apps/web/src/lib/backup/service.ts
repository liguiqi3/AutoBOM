import { existsSync, readFileSync } from 'node:fs'
import { mkdir, open, readFile, rename, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Pool } from 'pg'

import { getLocalStorageRoot, isS3Configured } from '@/lib/storage/objectStorage'

import {
  BACKUP_FORMAT_VERSION,
  BACKUP_TRACKED_TABLES,
  backupManifestSchema,
  maskDatabaseUrl,
  safeRelativeObjectKey,
  sha256File,
  type BackupManifest,
} from './manifest'
import {
  exportAllObjects,
  PRUNE_MAX_OBJECTS,
  pruneObjectsNotInBackup,
  restoreAllObjects,
  type PruneObjectsResult,
} from './objects'
import { dumpDatabaseToGzip, resolvePgBinary, restoreDatabaseFromGzip } from './pgTools'

const readAppVersion = (): string => {
  try {
    const pkgPath = path.join(process.cwd(), 'package.json')
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: string }
    return pkg.version || 'unknown'
  } catch {
    return 'unknown'
  }
}

type DbSnapshotMeta = {
  postgresVersion: string
  migrationsCount: number
  latestMigration: string | null
  tableRowCounts: Record<string, number>
  storedFileKeys: string[]
}

// 采集数据库元信息与核心业务表行数，写入 manifest 供恢复后逐表比对
export const collectDatabaseMeta = async (databaseUrl: string): Promise<DbSnapshotMeta> => {
  const pool = new Pool({ connectionString: databaseUrl, max: 1 })
  try {
    const verRes = await pool.query<{ version: string }>(`SELECT current_setting('server_version') AS version`)
    const postgresVersion = verRes.rows[0]?.version || 'unknown'

    const migRes = await pool
      .query<{ n: number; latest: string | null }>(
        `SELECT count(*)::int AS n,
                (SELECT name FROM payload_migrations ORDER BY batch DESC, created_at DESC LIMIT 1) AS latest
           FROM payload_migrations`,
      )
      .catch(() => ({ rows: [{ n: 0, latest: null }] }))

    const existingTablesRes = await pool.query<{ tablename: string }>(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public'`,
    )
    const existing = new Set(existingTablesRes.rows.map((r) => r.tablename))

    const tableRowCounts: Record<string, number> = {}
    for (const table of BACKUP_TRACKED_TABLES) {
      if (!existing.has(table)) continue
      const countRes = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM "${table}"`)
      tableRowCounts[table] = Number(countRes.rows[0]?.n || 0)
    }

    let storedFileKeys: string[] = []
    if (existing.has('stored_files')) {
      const keyRes = await pool.query<{ storage_key: string | null }>(
        `SELECT storage_key FROM stored_files WHERE storage_key IS NOT NULL AND storage_key <> ''`,
      )
      storedFileKeys = keyRes.rows.map((r) => r.storage_key!).filter(Boolean)
    }

    return {
      postgresVersion,
      migrationsCount: Number(migRes.rows[0]?.n || 0),
      latestMigration: migRes.rows[0]?.latest ?? null,
      tableRowCounts,
      storedFileKeys,
    }
  } finally {
    await pool.end()
  }
}

export type CreateBackupOptions = {
  databaseUrl: string
  outDir: string
  skipObjects?: boolean
  pgBinDir?: string
  localStorageRootOverride?: string
}

export type CreateBackupResult = {
  outDir: string
  manifestPath: string
  manifest: BackupManifest
  durationMs: number
}

// 创建完整备份包（database.sql.gz + objects/ + manifest.json）
export const createBackup = async (options: CreateBackupOptions): Promise<CreateBackupResult> => {
  const startedAt = Date.now()
  const outDir = path.resolve(options.outDir)
  await mkdir(outDir, { recursive: true })

  const meta = await collectDatabaseMeta(options.databaseUrl)
  const dumpFile = path.join(outDir, 'database.sql.gz')
  const dump = await dumpDatabaseToGzip({
    databaseUrl: options.databaseUrl,
    outFile: dumpFile,
    pgBinDir: options.pgBinDir,
  })

  let storage: BackupManifest['storage']
  if (options.skipObjects) {
    const useS3 = isS3Configured() && !options.localStorageRootOverride
    storage = {
      skipped: true,
      backend: useS3 ? 's3' : 'local',
      bucket: useS3 ? process.env.S3_BUCKET || 'autobom' : 'local',
      endpoint: useS3
        ? String(process.env.S3_ENDPOINT)
        : options.localStorageRootOverride
          ? path.resolve(options.localStorageRootOverride)
          : getLocalStorageRoot(),
      objectCount: 0,
      totalBytes: 0,
      referencedCount: meta.storedFileKeys.length,
      missingInStorage: [],
      objects: [],
    }
  } else {
    const objectsDir = path.join(outDir, 'objects')
    await mkdir(objectsDir, { recursive: true })
    const exported = await exportAllObjects({
      targetDir: objectsDir,
      referencedKeys: meta.storedFileKeys,
      localRootOverride: options.localStorageRootOverride,
    })
    storage = {
      skipped: false,
      backend: exported.backend,
      bucket: exported.bucket,
      endpoint: exported.endpoint,
      objectCount: exported.objects.length,
      totalBytes: exported.totalBytes,
      referencedCount: meta.storedFileKeys.length,
      missingInStorage: exported.missingInStorage,
      objects: exported.objects,
    }
  }

  const manifest: BackupManifest = {
    formatVersion: BACKUP_FORMAT_VERSION,
    createdAt: new Date().toISOString(),
    appVersion: readAppVersion(),
    database: {
      file: 'database.sql.gz',
      format: 'plain-sql-gzip',
      postgresVersion: meta.postgresVersion,
      migrationsCount: meta.migrationsCount,
      latestMigration: meta.latestMigration,
      compressedBytes: dump.compressedBytes,
      uncompressedBytes: dump.uncompressedBytes,
      sha256: dump.sha256,
      tableRowCounts: meta.tableRowCounts,
      sourceDisplay: maskDatabaseUrl(options.databaseUrl),
    },
    storage,
  }

  const manifestPath = path.join(outDir, 'manifest.json')
  const tmpPath = `${manifestPath}.tmp`
  await writeFile(tmpPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  await rename(tmpPath, manifestPath)

  return { outDir, manifestPath, manifest, durationMs: Date.now() - startedAt }
}

export type VerifyBackupResult = {
  ok: boolean
  errors: string[]
  warnings: string[]
  manifest?: BackupManifest
}

// 校验备份包完整性：manifest 结构、database.sql.gz 魔数与 SHA-256、每份对象文件的路径安全与 SHA-256
export const verifyBackup = async (backupDir: string): Promise<VerifyBackupResult> => {
  const dir = path.resolve(backupDir)
  const errors: string[] = []
  const warnings: string[] = []
  const manifestPath = path.join(dir, 'manifest.json')

  if (!existsSync(manifestPath)) {
    return { ok: false, errors: [`缺少清单文件：${manifestPath}`], warnings }
  }

  let rawJson: unknown
  try {
    rawJson = JSON.parse(await readFile(manifestPath, 'utf8'))
  } catch (err) {
    return { ok: false, errors: [`manifest.json 解析失败：${err instanceof Error ? err.message : String(err)}`], warnings }
  }

  const parsed = backupManifestSchema.safeParse(rawJson)
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((issue) => `manifest 字段无效（${issue.path.join('.')}）：${issue.message}`),
      warnings,
    }
  }

  const manifest = parsed.data

  // 校验 database.sql.gz
  const dumpPath = path.join(dir, manifest.database.file)
  if (!existsSync(dumpPath)) {
    errors.push(`缺少数据库备份文件：${manifest.database.file}`)
  } else {
    const info = await stat(dumpPath)
    if (info.size !== manifest.database.compressedBytes) {
      errors.push(`database.sql.gz 大小不符：期望 ${manifest.database.compressedBytes}，实际 ${info.size}`)
    }
    const fh = await open(dumpPath, 'r')
    try {
      const magic = Buffer.alloc(2)
      await fh.read(magic, 0, 2, 0)
      if (magic[0] !== 0x1f || magic[1] !== 0x8b) {
        errors.push('database.sql.gz 不是有效的 gzip 压缩文件')
      }
    } finally {
      await fh.close()
    }
    const actualSha = await sha256File(dumpPath)
    if (actualSha !== manifest.database.sha256) {
      errors.push(`database.sql.gz SHA-256 校验失败：期望 ${manifest.database.sha256}，实际 ${actualSha}`)
    }
  }

  // 校验对象文件
  if (manifest.storage.skipped) {
    warnings.push('本次备份未包含对象存储文件（skipObjects=true）。')
  } else {
    const objectsRoot = path.join(dir, 'objects')
    for (const item of manifest.storage.objects) {
      let segments: string[]
      try {
        segments = safeRelativeObjectKey(item.key)
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err))
        continue
      }
      const filePath = path.join(objectsRoot, ...segments)
      if (!existsSync(filePath)) {
        errors.push(`缺少对象文件：${item.key}`)
        continue
      }
      const info = await stat(filePath)
      if (info.size !== item.size) {
        errors.push(`对象大小不符（${item.key}）：期望 ${item.size}，实际 ${info.size}`)
        continue
      }
      const actualSha = await sha256File(filePath)
      if (actualSha !== item.sha256) {
        errors.push(`对象 SHA-256 校验失败（${item.key}）：期望 ${item.sha256}，实际 ${actualSha}`)
      }
    }
    if (manifest.storage.missingInStorage.length > 0) {
      warnings.push(`备份时有 ${manifest.storage.missingInStorage.length} 条 stored_files 记录在对象存储中缺失。`)
    }
  }

  return { ok: errors.length === 0, errors, warnings, manifest }
}

export type RestoreBackupOptions = {
  fromDir: string
  databaseUrl: string
  confirm?: boolean
  dryRun?: boolean
  skipObjects?: boolean
  // 恢复并核对通过之后，删掉当前存储位置里不在备份包里的 raw/ 对象（演示数据重置用；不可恢复）
  pruneObjects?: boolean
  cleanSchema?: boolean
  pgBinDir?: string
  localStorageRootOverride?: string
}

export type RestoreMismatch = {
  table: string
  expected: number
  actual: number
}

export type RestoreBackupResult = {
  dryRun: boolean
  fromDir: string
  targetDisplay: string
  verified: boolean
  migrationsMatch: boolean
  mismatches: RestoreMismatch[]
  restoredObjects: number
  restoredObjectBytes: number
  // 没要求清理、或核对没通过而没做时是 null
  prune: PruneObjectsResult | null
  warnings: string[]
  durationMs: number
}

// 要不要清理、清哪些：备份包里的键就是要留的键。备份里没有对象（--skip-objects 或备份时跳过了）就没有「留哪些」的依据，不清
const prunePlan = (options: RestoreBackupOptions, manifest: BackupManifest) =>
  options.pruneObjects && !options.skipObjects && !manifest.storage.skipped
    ? { keepKeys: manifest.storage.objects.map((object) => object.key), localRootOverride: options.localStorageRootOverride }
    : null

// 恢复备份包：先强制校验完整度与 SHA-256，非演练模式必须显式传入 confirm=true，恢复后逐表比对行数
export const restoreBackup = async (options: RestoreBackupOptions): Promise<RestoreBackupResult> => {
  const startedAt = Date.now()
  const fromDir = path.resolve(options.fromDir)
  const targetDisplay = maskDatabaseUrl(options.databaseUrl)

  if (!options.dryRun && !options.confirm) {
    throw new Error('恢复操作会覆盖目标数据库。如确认执行请传入 --yes（confirm: true），或先用 --dry-run 核对恢复计划。')
  }

  const check = await verifyBackup(fromDir)
  if (!check.ok || !check.manifest) {
    throw new Error(`备份包校验未通过，已中止恢复（目标库未做任何改动）：\n- ${check.errors.join('\n- ')}`)
  }
  const manifest = check.manifest

  // 确认 psql 可用且目标库可连通
  resolvePgBinary('psql', options.pgBinDir)
  const probePool = new Pool({ connectionString: options.databaseUrl, max: 1 })
  try {
    await probePool.query('SELECT 1')
  } finally {
    await probePool.end()
  }

  if (options.dryRun) {
    // 清理在预演里只列不删：把「会删掉几个」报给调用的人
    const plan = prunePlan(options, manifest)
    return {
      dryRun: true,
      fromDir,
      targetDisplay,
      verified: true,
      migrationsMatch: true,
      mismatches: [],
      restoredObjects: options.skipObjects || manifest.storage.skipped ? 0 : manifest.storage.objectCount,
      restoredObjectBytes: options.skipObjects || manifest.storage.skipped ? 0 : manifest.storage.totalBytes,
      prune: plan ? await pruneObjectsNotInBackup({ ...plan, dryRun: true }) : null,
      warnings: check.warnings,
      durationMs: Date.now() - startedAt,
    }
  }

  await restoreDatabaseFromGzip({
    databaseUrl: options.databaseUrl,
    inFile: path.join(fromDir, manifest.database.file),
    pgBinDir: options.pgBinDir,
    cleanSchema: options.cleanSchema,
  })

  let restoredObjects = 0
  let restoredObjectBytes = 0
  if (!options.skipObjects && !manifest.storage.skipped) {
    const objResult = await restoreAllObjects({
      sourceDir: path.join(fromDir, 'objects'),
      objects: manifest.storage.objects,
      localRootOverride: options.localStorageRootOverride,
    })
    restoredObjects = objResult.restoredCount
    restoredObjectBytes = objResult.restoredBytes
  }

  // 恢复后逐表核对行数与迁移记录
  const after = await collectDatabaseMeta(options.databaseUrl)
  const mismatches: RestoreMismatch[] = []
  for (const [table, expected] of Object.entries(manifest.database.tableRowCounts)) {
    const actual = after.tableRowCounts[table] ?? -1
    if (actual !== expected) mismatches.push({ table, expected, actual })
  }
  const migrationsMatch =
    after.migrationsCount === manifest.database.migrationsCount && after.latestMigration === manifest.database.latestMigration
  const verified = mismatches.length === 0 && migrationsMatch
  const warnings = [...check.warnings]

  // 清理是删东西：只在恢复与逐表核对都通过之后做（第三道保险）。核对没通过时存储里的东西一概不动，等人来看
  let prune: PruneObjectsResult | null = null
  const plan = prunePlan(options, manifest)
  if (plan) {
    if (verified) {
      prune = await pruneObjectsNotInBackup(plan)
      if (prune.truncated) warnings.push(`存储位置 raw/ 下的对象超过了 ${PRUNE_MAX_OBJECTS} 个、没有列完，这次没有清理不在备份包里的对象。`)
      if (prune.failedDeletes > 0) warnings.push(`有 ${prune.failedDeletes} 个不在备份包里的对象没有删掉：${prune.firstError}`)
    } else {
      warnings.push('逐表核对没有通过，没有清理不在备份包里的对象。')
    }
  }

  return {
    dryRun: false,
    fromDir,
    targetDisplay,
    verified,
    migrationsMatch,
    mismatches,
    restoredObjects,
    restoredObjectBytes,
    prune,
    warnings,
    durationMs: Date.now() - startedAt,
  }
}
