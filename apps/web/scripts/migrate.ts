import 'dotenv/config'

import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import path from 'node:path'
import { Pool } from 'pg'

import { loadMigrationRows, nextMigrationBatch, relabelMigrationBatch } from '../src/lib/db/migrationBatches'

// 执行数据库迁移（透传所有参数给 payload migrate）。
// payload migrate 会先弹确认；在非交互终端（CI、后台任务、脚本）里这个提示没人回答，进程会一直挂着。
// 这里按运行环境区分：人在终端里执行时保留确认，其余情况自动带上 --force
//
// 执行完之后整理迁移的批次号（见 src/lib/db/migrationBatches.ts）：适配器给新增迁移记批次号的方式有毛病，
// 不整理的话 migrate:down 一执行就把此后的迁移一次全退掉。只在执行迁移（不带 migrate:xxx 子命令）时做
const require = createRequire(import.meta.url)
const payloadBin = path.join(path.dirname(require.resolve('payload')), '..', 'bin.js')

const interactive = Boolean(process.stdin.isTTY) && !process.env.CI
const forwarded = process.argv.slice(2)
const args = [payloadBin, 'migrate', ...forwarded, ...(interactive ? [] : ['--force'])]
const runsMigrations = !forwarded.some((arg) => /^migrate:/.test(arg)) && Boolean(process.env.DATABASE_URL)

const main = async () => {
  // 执行之前先记下迁移表里已有的行；表还不存在（全新库）时为空
  const pool = runsMigrations ? new Pool({ connectionString: process.env.DATABASE_URL, max: 1 }) : null
  const before = pool ? await loadMigrationRows(pool).catch(() => null) : null

  const child = spawn(process.execPath, args, { stdio: 'inherit' })
  const exit = await new Promise<number | null>((resolve) => child.on('exit', resolve))

  // 迁移已经成功时才整理；执行之前没读到迁移表（before 为空）也不动——不知道哪些行是这次新增的
  if (pool && exit === 0 && before) {
    try {
      const fix = nextMigrationBatch(before, await loadMigrationRows(pool))
      if (fix) {
        await relabelMigrationBatch(pool, fix.ids, fix.batch)
        console.log(`迁移批次已整理：这次新增的 ${fix.ids.length} 个迁移归入批次 ${fix.batch}`)
      }
    } catch (error) {
      // 迁移本身已经成功，不能让部署以为它失败了：批次号只影响 migrate:down 的回退范围
      console.error(`迁移已经执行完，但批次号没有整理成功（只影响 migrate:down 回退的范围）：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      await pool.end().catch(() => undefined)
    }
  } else {
    await pool?.end().catch(() => undefined)
  }
  process.exit(exit === null ? 1 : exit)
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
