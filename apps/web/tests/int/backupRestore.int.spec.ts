import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createBackup, parseDatabaseUrl, restoreBackup, verifyBackup } from '@/lib/backup'

// N6-04 备份与恢复端到端演练（集成测试）：
// 使用独立的一次性源库与目标库（完全不干扰并行运行的其他用例库）+ 独立对象存储目录，
// 真实调用 pg_dump + gzip + manifest + psql 完整验证：创建备份 → 完整性校验 → 安全守卫（无 --yes 拒）→
// --dry-run 预演 → 真实恢复到空库（含覆盖已有脏表）→ 逐表行数与对象字节 100% 一致 → 篡改校验拒绝恢复。
// 带清理的恢复（--prune-objects，演示数据重置用）在这里一并验：不在备份包里的 raw/ 对象删掉、别的不动、核对没通过时不清。
const withDatabaseName = (rawUrl: string, dbName: string): string => {
  const url = new URL(rawUrl)
  url.pathname = `/${dbName}`
  return url.toString()
}

describe('N6-04: 备份与恢复命令行引擎完整演练', () => {
  const baseUrl = process.env.DATABASE_URL
  if (!baseUrl) throw new Error('测试环境缺少 DATABASE_URL')

  const suffix = randomBytes(4).toString('hex')
  const srcDb = `autobom_bk_src_${suffix}`
  const dstDb = `autobom_bk_dst_${suffix}`
  const adminUrl = withDatabaseName(baseUrl, 'postgres')
  const srcUrl = withDatabaseName(baseUrl, srcDb)
  const dstUrl = withDatabaseName(baseUrl, dstDb)

  let workRoot = ''
  let srcObjectsDir = ''
  let dstObjectsDir = ''
  let backupDir = ''

  const dropDb = async (admin: Pool, name: string) => {
    await admin.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`, [name])
    await admin.query(`DROP DATABASE IF EXISTS "${name}"`)
  }

  beforeAll(async () => {
    workRoot = await mkdtemp(path.join(os.tmpdir(), `autobom-bk-drill-${suffix}-`))
    srcObjectsDir = path.join(workRoot, 'src-objects')
    dstObjectsDir = path.join(workRoot, 'dst-objects')
    backupDir = path.join(workRoot, 'bundle')
    await mkdir(srcObjectsDir, { recursive: true })
    await mkdir(dstObjectsDir, { recursive: true })

    // 建立一次性源库与目标库，避免和并行 Vitest 文件共用同一个库产生行数漂移
    const admin = new Pool({ connectionString: adminUrl, max: 1 })
    try {
      await dropDb(admin, srcDb)
      await dropDb(admin, dstDb)
      await admin.query(`CREATE DATABASE "${srcDb}"`)
      await admin.query(`CREATE DATABASE "${dstDb}"`)
    } finally {
      await admin.end()
    }

    // 在源库里创建代表性的核心表、迁移表与测试数据
    const src = new Pool({ connectionString: srcUrl, max: 1 })
    try {
      await src.query(`
        CREATE TABLE payload_migrations (
          id serial PRIMARY KEY,
          name text NOT NULL,
          batch integer NOT NULL,
          created_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE TABLE customers (
          id serial PRIMARY KEY,
          name text NOT NULL,
          code text NOT NULL
        );
        CREATE TABLE stored_files (
          id serial PRIMARY KEY,
          original_filename text NOT NULL,
          storage_key text NOT NULL
        );
        CREATE TABLE bom_files (
          id serial PRIMARY KEY,
          title text NOT NULL,
          customer_id integer REFERENCES customers(id)
        );
        INSERT INTO payload_migrations (name, batch) VALUES
          ('20260915_171949', 1),
          ('20261203_140000_system_settings', 17);
        INSERT INTO customers (name, code) VALUES
          ('测试客户甲', 'CUST-A'),
          ('测试客户乙', 'CUST-B');
        INSERT INTO stored_files (original_filename, storage_key) VALUES
          ('demo-bom.xlsx', 'raw/bom/2026/12/03/demo-bom.xlsx'),
          ('missing-file.xlsx', 'raw/bom/2026/12/03/missing-on-disk.xlsx');
        INSERT INTO bom_files (title, customer_id) VALUES
          ('PCBA-V1', 1),
          ('PCBA-V2', 2);
      `)
    } finally {
      await src.end()
    }

    // 写入一份真实对象文件（故意让第二条 stored_files 缺失，验证告警能力）
    const objFile = path.join(srcObjectsDir, 'raw', 'bom', '2026', '12', '03', 'demo-bom.xlsx')
    await mkdir(path.dirname(objFile), { recursive: true })
    await writeFile(objFile, Buffer.from(`AutoBOM-Backup-Drill-Payload-${suffix}`, 'utf8'))

    // 往目标库塞一张脏表，验证恢复时 cleanSchema 能干净清空旧结构而不残留
    const dst = new Pool({ connectionString: dstUrl, max: 1 })
    try {
      await dst.query(`CREATE TABLE stale_orphan_table (id int); INSERT INTO stale_orphan_table VALUES (999);`)
    } finally {
      await dst.end()
    }
  }, 60_000)

  afterAll(async () => {
    const admin = new Pool({ connectionString: adminUrl, max: 1 })
    try {
      await dropDb(admin, srcDb)
      await dropDb(admin, dstDb)
    } finally {
      await admin.end()
    }
    if (workRoot) await rm(workRoot, { recursive: true, force: true })
  }, 30_000)

  it('完整演练：createBackup → verifyBackup → 安全守卫 → dryRun → restoreBackup → 逐表与文件字节一致性校验', async () => {
    // 1. 创建备份
    const created = await createBackup({
      databaseUrl: srcUrl,
      outDir: backupDir,
      localStorageRootOverride: srcObjectsDir,
    })

    expect(created.manifest.database.postgresVersion).toMatch(/^\d+/)
    expect(created.manifest.database.migrationsCount).toBe(2)
    expect(created.manifest.database.latestMigration).toBe('20261203_140000_system_settings')
    expect(created.manifest.database.tableRowCounts).toMatchObject({
      customers: 2,
      stored_files: 2,
      bom_files: 2,
    })
    expect(created.manifest.storage.objectCount).toBe(1)
    expect(created.manifest.storage.referencedCount).toBe(2)
    expect(created.manifest.storage.missingInStorage).toEqual(['raw/bom/2026/12/03/missing-on-disk.xlsx'])
    // manifest 中不泄露数据库连接串或凭据（sourceDisplay 仅含 host:port/db）
    const rawManifest = await readFile(created.manifestPath, 'utf8')
    const parsedUrl = parseDatabaseUrl(srcUrl)
    expect(created.manifest.database.sourceDisplay).toBe(`${parsedUrl.host}:${parsedUrl.port}/${srcDb}`)
    expect(rawManifest).not.toContain('postgres://')
    expect(rawManifest).not.toContain('postgresql://')

    // 2. 校验备份包
    const verified = await verifyBackup(backupDir)
    expect(verified.ok).toBe(true)
    expect(verified.errors).toEqual([])
    expect(verified.warnings.length).toBeGreaterThanOrEqual(1)

    // 3. 安全守卫：没传 confirm 时拒绝
    await expect(
      restoreBackup({
        fromDir: backupDir,
        databaseUrl: dstUrl,
        confirm: false,
        localStorageRootOverride: dstObjectsDir,
      }),
    ).rejects.toThrow(/--yes/)

    // 4. dry-run：不改动目标库的脏表
    const dry = await restoreBackup({
      fromDir: backupDir,
      databaseUrl: dstUrl,
      dryRun: true,
      localStorageRootOverride: dstObjectsDir,
    })
    expect(dry.dryRun).toBe(true)
    expect(dry.verified).toBe(true)
    const dstCheckBefore = new Pool({ connectionString: dstUrl, max: 1 })
    try {
      const r = await dstCheckBefore.query<{ n: number }>('SELECT count(*)::int AS n FROM stale_orphan_table')
      expect(r.rows[0]?.n).toBe(1)
    } finally {
      await dstCheckBefore.end()
    }

    // 4b. 目标对象目录里已经有了备份之后才上传的文件（演示站被访客用过）与一个 raw/ 之外的对象
    const visitorPath = path.join(dstObjectsDir, 'raw', 'bom', '2026', '12', '08', 'visitor-upload.xlsx')
    const outsidePath = path.join(dstObjectsDir, 'exports', 'outside-raw.xlsx')
    const visitorBytes = Buffer.from('uploaded after the backup', 'utf8')
    await mkdir(path.dirname(visitorPath), { recursive: true })
    await writeFile(visitorPath, visitorBytes)
    await mkdir(path.dirname(outsidePath), { recursive: true })
    await writeFile(outsidePath, Buffer.from('not written by putObject', 'utf8'))

    // 4c. 带清理的预演：只报会删几个，不删
    const dryWithPrune = await restoreBackup({
      fromDir: backupDir,
      databaseUrl: dstUrl,
      dryRun: true,
      pruneObjects: true,
      localStorageRootOverride: dstObjectsDir,
    })
    expect(dryWithPrune.prune).toMatchObject({ backend: 'local', listed: 1, truncated: false, candidates: 1, deleted: 0 })
    expect(existsSync(visitorPath)).toBe(true)

    // 5. 真正恢复到目标库与目标对象目录（没要求清理：备份之后上传的文件原样留着）
    const restored = await restoreBackup({
      fromDir: backupDir,
      databaseUrl: dstUrl,
      confirm: true,
      localStorageRootOverride: dstObjectsDir,
    })
    expect(restored.dryRun).toBe(false)
    expect(restored.verified).toBe(true)
    expect(restored.migrationsMatch).toBe(true)
    expect(restored.mismatches).toEqual([])
    expect(restored.restoredObjects).toBe(1)
    expect(restored.prune).toBeNull()
    expect(existsSync(visitorPath)).toBe(true)

    // 核对目标库内容：脏表已清，业务表内容完全一致
    const dstAfter = new Pool({ connectionString: dstUrl, max: 1 })
    try {
      const stale = await dstAfter.query<{ tablename: string }>(
        `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename = 'stale_orphan_table'`,
      )
      expect(stale.rows).toEqual([])

      const customers = await dstAfter.query<{ code: string; name: string }>('SELECT code, name FROM customers ORDER BY id')
      expect(customers.rows).toEqual([
        { code: 'CUST-A', name: '测试客户甲' },
        { code: 'CUST-B', name: '测试客户乙' },
      ])
      const boms = await dstAfter.query<{ title: string }>('SELECT title FROM bom_files ORDER BY id')
      expect(boms.rows.map((r) => r.title)).toEqual(['PCBA-V1', 'PCBA-V2'])
    } finally {
      await dstAfter.end()
    }

    // 核对恢复后的对象文件字节 100% 一致
    const restoredFile = await readFile(path.join(dstObjectsDir, 'raw', 'bom', '2026', '12', '03', 'demo-bom.xlsx'), 'utf8')
    expect(restoredFile).toBe(`AutoBOM-Backup-Drill-Payload-${suffix}`)

    // 5b. 带清理的恢复：不在备份包里的 raw/ 对象删掉，备份包里的与 raw/ 之外的留着
    const pruned = await restoreBackup({
      fromDir: backupDir,
      databaseUrl: dstUrl,
      confirm: true,
      pruneObjects: true,
      localStorageRootOverride: dstObjectsDir,
    })
    expect(pruned.verified).toBe(true)
    expect(pruned.prune).toEqual({
      backend: 'local',
      listed: 2,
      truncated: false,
      candidates: 1,
      candidateBytes: visitorBytes.byteLength,
      deleted: 1,
      deletedBytes: visitorBytes.byteLength,
      failedDeletes: 0,
      firstError: null,
    })
    expect(pruned.warnings).not.toContain('逐表核对没有通过，没有清理不在备份包里的对象。')
    expect(existsSync(visitorPath)).toBe(false)
    expect(existsSync(outsidePath)).toBe(true)
    expect(await readFile(path.join(dstObjectsDir, 'raw', 'bom', '2026', '12', '03', 'demo-bom.xlsx'), 'utf8')).toBe(
      `AutoBOM-Backup-Drill-Payload-${suffix}`,
    )

    // 5c. 核对没通过时不清：把备份包里的行数快照改错再恢复，备份之后上传的文件必须原样留着
    const manifestPath = path.join(backupDir, 'manifest.json')
    const manifestText = await readFile(manifestPath, 'utf8')
    const wrongManifest = JSON.parse(manifestText) as { database: { tableRowCounts: Record<string, number> } }
    wrongManifest.database.tableRowCounts.customers = 99
    await writeFile(manifestPath, JSON.stringify(wrongManifest, null, 2), 'utf8')
    await writeFile(visitorPath, visitorBytes)
    const unverified = await restoreBackup({
      fromDir: backupDir,
      databaseUrl: dstUrl,
      confirm: true,
      pruneObjects: true,
      localStorageRootOverride: dstObjectsDir,
    })
    expect(unverified.verified).toBe(false)
    expect(unverified.mismatches).toEqual([{ table: 'customers', expected: 99, actual: 2 }])
    expect(unverified.prune).toBeNull()
    expect(unverified.warnings).toContain('逐表核对没有通过，没有清理不在备份包里的对象。')
    expect(existsSync(visitorPath)).toBe(true)
    await writeFile(manifestPath, manifestText, 'utf8')

    // 6. 反向验证：篡改备份包里的对象文件后，restoreBackup 必须在动目标库之前拒绝
    const bundleObj = path.join(backupDir, 'objects', 'raw', 'bom', '2026', '12', '03', 'demo-bom.xlsx')
    await writeFile(bundleObj, Buffer.from('TAMPERED!', 'utf8'))
    await expect(
      restoreBackup({
        fromDir: backupDir,
        databaseUrl: dstUrl,
        confirm: true,
        localStorageRootOverride: dstObjectsDir,
      }),
    ).rejects.toThrow(/校验未通过/)
  }, 60_000)
})
