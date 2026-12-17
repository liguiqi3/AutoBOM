import 'dotenv/config'

import path from 'node:path'

import { formatBackupBytes, restoreBackup, verifyBackup } from '../src/lib/backup'
import { getArg, requireArg } from './args'

// 命令行恢复与校验工具（N6-04）：先强制校验 manifest 与全部 SHA-256，再恢复 PostgreSQL 与对象存储并逐表核对行数。
// 用法：
//   pnpm restore -- --from ./backups/autobom-xxx --verify-only
//   pnpm restore -- --from ./backups/autobom-xxx --dry-run
//   pnpm restore -- --from ./backups/autobom-xxx --yes [--skip-objects] [--prune-objects] [--no-clean-schema] [--pg-bin /path/to/pg/bin] [--json]
// --prune-objects：恢复并核对通过之后，删掉当前存储位置里不在备份包里的 raw/ 对象（演示数据重置用，删掉的找不回来）
const hasFlag = (name: string) => process.argv.includes(`--${name}`)

const main = async () => {
  const fromDir = path.resolve(requireArg('from'))
  const verifyOnly = hasFlag('verify-only')
  const dryRun = hasFlag('dry-run')
  const confirm = hasFlag('yes')
  const skipObjects = hasFlag('skip-objects')
  const pruneObjects = hasFlag('prune-objects')
  const cleanSchema = !hasFlag('no-clean-schema')
  const pgBinDir = getArg('pg-bin')
  const jsonOutput = hasFlag('json')

  if (verifyOnly) {
    const report = await verifyBackup(fromDir)
    if (jsonOutput) {
      console.log(JSON.stringify(report, null, 2))
    } else if (report.ok && report.manifest) {
      console.log(`✔ 备份包校验通过：${fromDir}`)
      console.log(
        `  创建时间：${report.manifest.createdAt} · 应用 v${report.manifest.appVersion} · PG ${report.manifest.database.postgresVersion} · 迁移 ${report.manifest.database.migrationsCount} 条`,
      )
      console.log(
        `  SQL：${formatBackupBytes(report.manifest.database.compressedBytes)} · 对象：${report.manifest.storage.objectCount} 个（${formatBackupBytes(report.manifest.storage.totalBytes)}）`,
      )
      for (const warn of report.warnings) console.warn(`  ! ${warn}`)
    } else {
      console.error(`✘ 备份包校验失败：${fromDir}`)
      for (const err of report.errors) console.error(`  - ${err}`)
    }
    process.exit(report.ok ? 0 : 1)
  }

  const databaseUrl = process.env.DATABASE_URL
  if (!databaseUrl) throw new Error('缺少环境变量 DATABASE_URL')

  const result = await restoreBackup({
    fromDir,
    databaseUrl,
    confirm,
    dryRun,
    skipObjects,
    pruneObjects,
    cleanSchema,
    pgBinDir,
  })

  // 清理没做干净（有没删掉的，或者对象太多没列完）也算没完成：调用的人要的是「回到备份时的样子」
  const pruneIncomplete = Boolean(result.prune && (result.prune.failedDeletes > 0 || result.prune.truncated))

  if (jsonOutput) {
    console.log(JSON.stringify(result, null, 2))
    if (!result.verified || pruneIncomplete) process.exit(1)
    return
  }

  if (result.dryRun) {
    console.log(`✔ 预演通过（未修改目标库与对象存储，耗时 ${(result.durationMs / 1000).toFixed(2)}s）`)
    console.log(`  备份来源：${result.fromDir}`)
    console.log(`  目标库：${result.targetDisplay}`)
    console.log(`  预计恢复对象：${result.restoredObjects} 个（${formatBackupBytes(result.restoredObjectBytes)}）`)
    if (result.prune) {
      console.log(
        result.prune.candidates > 0
          ? `  预计清理对象：存储位置 raw/ 下有 ${result.prune.listed} 个对象，其中 ${result.prune.candidates} 个（${formatBackupBytes(result.prune.candidateBytes)}）不在备份包里，正式执行时会删掉`
          : `  预计清理对象：存储位置 raw/ 下的 ${result.prune.listed} 个对象都在备份包里，没有要删的`,
      )
    }
    for (const warn of result.warnings) console.warn(`  ! ${warn}`)
    console.log('  确认执行请将 --dry-run 替换为 --yes。')
    return
  }

  console.log(`${result.verified ? '✔' : '!'} 恢复完成（耗时 ${(result.durationMs / 1000).toFixed(2)}s）`)
  console.log(`  目标库：${result.targetDisplay}`)
  console.log(`  恢复对象：${result.restoredObjects} 个（${formatBackupBytes(result.restoredObjectBytes)}）`)
  console.log(`  迁移核对：${result.migrationsMatch ? '一致' : '不一致'}`)
  if (result.mismatches.length === 0) {
    console.log('  核心表行数核对：全部一致')
  } else {
    console.error('  核心表行数存在差异：')
    for (const m of result.mismatches) {
      console.error(`    - ${m.table}: 期望 ${m.expected}，实际 ${m.actual}`)
    }
  }
  if (result.prune && !result.prune.truncated) {
    if (result.prune.candidates === 0) {
      console.log(`  清理对象：存储位置 raw/ 下的 ${result.prune.listed} 个对象都在备份包里，没有要删的`)
    } else {
      const mark = result.prune.failedDeletes === 0 ? '✔' : '!'
      console.log(
        `  ${mark} 清理对象：不在备份包里的 ${result.prune.candidates} 个对象删掉了 ${result.prune.deleted} 个（${formatBackupBytes(result.prune.deletedBytes)}）`,
      )
    }
  }
  for (const warn of result.warnings) console.warn(`  ! ${warn}`)
  if (!result.verified || pruneIncomplete) process.exit(1)
}

main().catch((error: unknown) => {
  console.error(`✘ 恢复失败：${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})
