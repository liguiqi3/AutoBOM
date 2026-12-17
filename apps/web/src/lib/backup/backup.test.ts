import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'

import {
  BACKUP_FORMAT_VERSION,
  maskDatabaseUrl,
  parseDatabaseUrl,
  pruneObjectsNotInBackup,
  restoreBackup,
  safeRelativeObjectKey,
  verifyBackup,
  type BackupManifest,
} from './index'

const sha256 = (buf: Buffer) => createHash('sha256').update(buf).digest('hex')

describe('backup manifest & safety helpers (N6-04)', () => {
  const temps: string[] = []
  const makeTemp = async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'autobom-backup-unit-'))
    temps.push(dir)
    return dir
  }

  afterEach(async () => {
    for (const dir of temps.splice(0)) {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('parseDatabaseUrl 与 maskDatabaseUrl 正确解析并隐藏口令', () => {
    const parsed = parseDatabaseUrl('postgres://admin:s3cr%40t@db.internal:5433/autobom_prod?sslmode=require')
    expect(parsed).toEqual({
      host: 'db.internal',
      port: 5433,
      user: 'admin',
      password: 's3cr@t',
      database: 'autobom_prod',
      sslMode: 'require',
    })
    expect(maskDatabaseUrl('postgres://admin:s3cr%40t@db.internal:5433/autobom_prod')).toBe('db.internal:5433/autobom_prod')
    expect(maskDatabaseUrl('postgres://admin:secret@localhost/autobom')).not.toContain('secret')
    expect(() => parseDatabaseUrl('http://localhost/foo')).toThrow(/协议不支持/)
    expect(() => parseDatabaseUrl('postgres://localhost/')).toThrow(/缺少数据库名/)
  })

  it('safeRelativeObjectKey 放行合法相对路径并拒绝路径穿越与绝对路径', () => {
    expect(safeRelativeObjectKey('raw/bom/2026/12/03/abc-demo.xlsx')).toEqual(['raw', 'bom', '2026', '12', '03', 'abc-demo.xlsx'])
    for (const bad of ['', '../escape.txt', 'a/../b', '/etc/passwd', 'a\\b', 'C:/win.txt', 'a/./b', 'a\0b']) {
      expect(() => safeRelativeObjectKey(bad), `should reject ${JSON.stringify(bad)}`).toThrow()
    }
  })

  const buildValidBundle = async (dir: string) => {
    const sqlGz = gzipSync(Buffer.from('-- AutoBOM test dump\nSELECT 1;\n', 'utf8'))
    await writeFile(path.join(dir, 'database.sql.gz'), sqlGz)
    const objBuf = Buffer.from('excel-binary-content-123', 'utf8')
    const objKey = 'raw/bom/2026/12/03/sample.xlsx'
    const objPath = path.join(dir, 'objects', ...objKey.split('/'))
    await mkdir(path.dirname(objPath), { recursive: true })
    await writeFile(objPath, objBuf)

    const manifest: BackupManifest = {
      formatVersion: BACKUP_FORMAT_VERSION,
      createdAt: '2026-12-03T00:00:00.000Z',
      appVersion: '0.26.0',
      database: {
        file: 'database.sql.gz',
        format: 'plain-sql-gzip',
        postgresVersion: '16.9',
        migrationsCount: 28,
        latestMigration: '20261203_140000_system_settings',
        compressedBytes: sqlGz.byteLength,
        uncompressedBytes: 29,
        sha256: sha256(sqlGz),
        tableRowCounts: { users: 7 },
        sourceDisplay: '127.0.0.1:5433/autobom',
      },
      storage: {
        skipped: false,
        backend: 'local',
        bucket: 'local',
        endpoint: '/tmp/objects',
        objectCount: 1,
        totalBytes: objBuf.byteLength,
        referencedCount: 1,
        missingInStorage: [],
        objects: [{ key: objKey, size: objBuf.byteLength, sha256: sha256(objBuf) }],
      },
    }
    await writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')
    return { manifest, objPath }
  }

  it('verifyBackup 校验通过完整备份包，并拦截篡改 SQL / 篡改对象 / 缺失对象 / 路径穿越', async () => {
    const dir = await makeTemp()
    const { manifest, objPath } = await buildValidBundle(dir)
    expect((await verifyBackup(dir)).ok).toBe(true)

    // 篡改对象 1 字节
    const origObj = Buffer.from('excel-binary-content-123', 'utf8')
    await writeFile(objPath, Buffer.from('excel-binary-content-999', 'utf8'))
    const badObj = await verifyBackup(dir)
    expect(badObj.ok).toBe(false)
    expect(badObj.errors.join('\n')).toMatch(/SHA-256/)
    await writeFile(objPath, origObj)

    // 篡改 database.sql.gz 非 gzip 魔数与校验和
    await writeFile(path.join(dir, 'database.sql.gz'), Buffer.from('not-gzip-at-all', 'utf8'))
    const badSql = await verifyBackup(dir)
    expect(badSql.ok).toBe(false)
    expect(badSql.errors.join('\n')).toMatch(/gzip/)

    // 恶意 manifest 路径穿越
    const evil: BackupManifest = {
      ...manifest,
      storage: {
        ...manifest.storage,
        objects: [{ key: '../outside.txt', size: 1, sha256: '0'.repeat(64) }],
      },
    }
    await writeFile(path.join(dir, 'manifest.json'), JSON.stringify(evil), 'utf8')
    const badPath = await verifyBackup(dir)
    expect(badPath.ok).toBe(false)
    expect(badPath.errors.join('\n')).toMatch(/非法的对象路径|不允许的段/)
  })

  it('restoreBackup 未传 confirm 且非 dryRun 时拒绝执行', async () => {
    const dir = await makeTemp()
    await buildValidBundle(dir)
    await expect(
      restoreBackup({
        fromDir: dir,
        databaseUrl: 'postgres://nobody:nobody@127.0.0.1:5433/none',
        confirm: false,
      }),
    ).rejects.toThrow(/--yes/)
  })

  describe('pruneObjectsNotInBackup：恢复之后清掉不在备份包里的 raw/ 对象', () => {
    const keptKey = 'raw/bom/2026/12/03/kept.xlsx'
    const visitorKey = 'raw/bom/2026/12/03/aaa-visitor-upload.xlsx'
    // 存一个对象目录：备份包里的一个、备份之后访客上传的一个、raw/ 之外的一个
    const buildStorage = async () => {
      const root = await makeTemp()
      const write = async (key: string, text: string) => {
        const file = path.join(root, ...key.split('/'))
        await mkdir(path.dirname(file), { recursive: true })
        await writeFile(file, Buffer.from(text, 'utf8'))
      }
      await write(keptKey, 'k'.repeat(10))
      await write(visitorKey, 'v'.repeat(30))
      await write('exports/outside-raw.xlsx', 'o'.repeat(40))
      const exists = async (key: string) => existsSync(path.join(root, ...key.split('/')))
      return { root, exists }
    }

    it('只删不在备份包里的 raw/ 对象：备份包里的与 raw/ 之外的都留着', async () => {
      const { root, exists } = await buildStorage()
      const result = await pruneObjectsNotInBackup({ keepKeys: [keptKey, 'raw/export/2026/12/08/old.xlsx'], localRootOverride: root })
      expect(result).toEqual({
        backend: 'local',
        listed: 2,
        truncated: false,
        candidates: 1,
        candidateBytes: 30,
        deleted: 1,
        deletedBytes: 30,
        failedDeletes: 0,
        firstError: null,
      })
      expect(await exists(visitorKey)).toBe(false)
      expect(await exists(keptKey)).toBe(true)
      expect(await exists('exports/outside-raw.xlsx')).toBe(true)
    })

    it('预演只数不删', async () => {
      const { root, exists } = await buildStorage()
      const result = await pruneObjectsNotInBackup({ keepKeys: [keptKey], localRootOverride: root, dryRun: true })
      expect(result).toMatchObject({ candidates: 1, candidateBytes: 30, deleted: 0, deletedBytes: 0 })
      expect(await exists(visitorKey)).toBe(true)
    })

    it('对象列不完时不删：清单不全时「不在备份包里」不可靠', async () => {
      const { root, exists } = await buildStorage()
      const result = await pruneObjectsNotInBackup({ keepKeys: [keptKey], localRootOverride: root, maxObjects: 1 })
      expect(result).toMatchObject({ listed: 1, truncated: true, candidates: 1, deleted: 0 })
      expect(await exists(visitorKey)).toBe(true)
      expect(await exists(keptKey)).toBe(true)
    })

    it('存储位置里还没有 raw/ 目录时什么也不做', async () => {
      const root = await makeTemp()
      const result = await pruneObjectsNotInBackup({ keepKeys: [keptKey], localRootOverride: root })
      expect(result).toMatchObject({ listed: 0, truncated: false, candidates: 0, deleted: 0, failedDeletes: 0 })
    })
  })
})
