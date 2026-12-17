import 'dotenv/config'

import path from 'node:path'

import { createBackup, formatBackupBytes } from '../src/lib/backup'
import { getArg } from './args'

// 命令行备份工具（N6-04）：打包 PostgreSQL 数据库（pg_dump + gzip）、对象存储全部文件与 SHA-256 清单。
// 用法：
//   pnpm backup [--out ./backups/autobom-20261203] [--skip-objects] [--pg-bin /path/to/pg/bin] [--json]
const hasFlag = (name: string) => process.argv.includes(`--${name}`)

const timestamp = () => {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

const main = async () => {
  const databaseUrl = process.env.DATABASE_URL
  if (!databaseUrl) throw new Error('缺少环境变量 DATABASE_URL')

  const defaultOut = path.resolve(process.cwd(), '..', '..', 'backups', `autobom-backup-${timestamp()}`)
  const outDir = path.resolve(getArg('out') || defaultOut)
  const skipObjects = hasFlag('skip-objects')
  const pgBinDir = getArg('pg-bin')
  const jsonOutput = hasFlag('json')

  const result = await createBackup({
    databaseUrl,
    outDir,
    skipObjects,
    pgBinDir,
  })

  if (jsonOutput) {
    console.log(JSON.stringify(result, null, 2))
    return
  }

  const { manifest } = result
  console.log(`✔ 备份完成（耗时 ${(result.durationMs / 1000).toFixed(2)}s）`)
  console.log(`  目录：${result.outDir}`)
  console.log(`  清单：${result.manifestPath}`)
  console.log(
    `  数据库：${manifest.database.sourceDisplay}（PG ${manifest.database.postgresVersion}，迁移 ${manifest.database.migrationsCount} 条）`,
  )
  console.log(
    `  SQL 归档：${formatBackupBytes(manifest.database.compressedBytes)}（原始 ${formatBackupBytes(manifest.database.uncompressedBytes)}，SHA-256 ${manifest.database.sha256.slice(0, 12)}…）`,
  )
  if (manifest.storage.skipped) {
    console.log('  对象存储：已跳过（--skip-objects）')
  } else {
    console.log(
      `  对象存储：${manifest.storage.backend.toUpperCase()} · ${manifest.storage.bucket}，共 ${manifest.storage.objectCount} 个文件（${formatBackupBytes(manifest.storage.totalBytes)}）`,
    )
    if (manifest.storage.missingInStorage.length > 0) {
      console.warn(`  ! 警告：stored_files 中有 ${manifest.storage.missingInStorage.length} 条记录在对象存储中缺失，详见 manifest.json`)
    }
  }
}

main().catch((error: unknown) => {
  console.error(`✘ 备份失败：${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})
