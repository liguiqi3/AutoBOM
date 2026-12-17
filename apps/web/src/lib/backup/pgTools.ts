import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip, createGzip } from 'node:zlib'
import { Pool } from 'pg'

import { parseDatabaseUrl } from './manifest'

export type PgBinaryName = 'pg_dump' | 'psql'

const findRepoRoot = (): string => {
  let current = process.cwd()
  for (let depth = 0; depth < 8; depth += 1) {
    if (existsSync(path.join(current, 'pnpm-workspace.yaml'))) return current
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return process.cwd()
}

// 查找 pg_dump / psql 可执行文件，按优先级依次尝试：
//   1. 显式传入的 pgBinDir（或环境变量 PG_BIN_DIR）
//   2. 仓库内隔离开发目录 .local-infra/pgsql/bin（便于 Windows 本机不装全局 PostgreSQL 直接演练）
//   3. 系统 PATH
export const resolvePgBinary = (name: PgBinaryName, pgBinDir?: string): string => {
  const exe = process.platform === 'win32' ? `${name}.exe` : name
  const candidates: string[] = []
  const explicit = pgBinDir || process.env.PG_BIN_DIR
  if (explicit) candidates.push(path.join(path.resolve(explicit), exe))
  candidates.push(path.join(findRepoRoot(), '.local-infra', 'pgsql', 'bin', exe))

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }

  const probe = spawnSync(exe, ['--version'], { stdio: 'ignore' })
  if (!probe.error && probe.status === 0) return exe

  throw new Error(
    `未找到 ${name} 可执行文件。请安装 PostgreSQL 16 客户端（postgresql-client），或通过 --pg-bin / PG_BIN_DIR 指定其所在目录。`,
  )
}

const buildPgEnv = (databaseUrl: string): { args: string[]; env: NodeJS.ProcessEnv } => {
  const parsed = parseDatabaseUrl(databaseUrl)
  const env: NodeJS.ProcessEnv = { ...process.env }
  if (parsed.password) env.PGPASSWORD = parsed.password
  if (parsed.sslMode) env.PGSSLMODE = parsed.sslMode
  const args = ['-h', parsed.host, '-p', String(parsed.port), '-U', parsed.user, '-d', parsed.database]
  return { args, env }
}

export type DumpResult = {
  compressedBytes: number
  uncompressedBytes: number
  sha256: string
}

// 流式执行 pg_dump（纯文本 SQL + --clean --if-exists --no-owner --no-privileges）并实时 gzip 压缩与计算 SHA-256。
// 纯文本 SQL + psql 跨平台兼容性最好（无 pg_restore 策略限制），且经 gzip 压缩后体积与 custom 格式接近
export const dumpDatabaseToGzip = async (input: {
  databaseUrl: string
  outFile: string
  pgBinDir?: string
}): Promise<DumpResult> => {
  const bin = resolvePgBinary('pg_dump', input.pgBinDir)
  const { args, env } = buildPgEnv(input.databaseUrl)
  await mkdir(path.dirname(input.outFile), { recursive: true })

  const child = spawn(
    bin,
    [...args, '--format=plain', '--encoding=UTF8', '--no-owner', '--no-privileges', '--clean', '--if-exists'],
    { env, stdio: ['ignore', 'pipe', 'pipe'] },
  )

  const stderrChunks: Buffer[] = []
  child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk))

  let uncompressedBytes = 0
  let compressedBytes = 0
  const hash = createHash('sha256')

  const countRaw = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      uncompressedBytes += chunk.byteLength
      cb(null, chunk)
    },
  })
  const countAndHashGzip = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      compressedBytes += chunk.byteLength
      hash.update(chunk)
      cb(null, chunk)
    },
  })

  const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.on('error', reject)
    child.on('close', (code, signal) => resolve({ code, signal }))
  })

  await pipeline(child.stdout, countRaw, createGzip({ level: 6 }), countAndHashGzip, createWriteStream(input.outFile))
  const { code, signal } = await exitPromise
  if (code !== 0) {
    const detail = Buffer.concat(stderrChunks).toString('utf8').trim()
    throw new Error(`pg_dump 失败（code=${String(code)}, signal=${String(signal)}）：${detail || '无错误输出'}`)
  }

  return { compressedBytes, uncompressedBytes, sha256: hash.digest('hex') }
}

// 恢复前清空 public schema，避免目标库残留新版本多出来的表/枚举/约束导致恢复失败或遗留脏表
export const resetPublicSchema = async (databaseUrl: string): Promise<void> => {
  const pool = new Pool({ connectionString: databaseUrl, max: 1 })
  try {
    await pool.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;')
  } finally {
    await pool.end()
  }
}

// 流式解压 database.sql.gz 并送入 psql（ON_ERROR_STOP=1，任何 SQL 报错立即中止）
export const restoreDatabaseFromGzip = async (input: {
  databaseUrl: string
  inFile: string
  pgBinDir?: string
  cleanSchema?: boolean
}): Promise<void> => {
  const bin = resolvePgBinary('psql', input.pgBinDir)
  if (input.cleanSchema !== false) {
    await resetPublicSchema(input.databaseUrl)
  }

  const { args, env } = buildPgEnv(input.databaseUrl)
  const child = spawn(bin, [...args, '-v', 'ON_ERROR_STOP=1', '-q', '--no-psqlrc'], {
    env,
    stdio: ['pipe', 'ignore', 'pipe'],
  })

  const stderrChunks: Buffer[] = []
  child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk))

  const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.on('error', reject)
    child.on('close', (code, signal) => resolve({ code, signal }))
  })

  // 如果 psql 提前失败关闭 stdin，避免 pipeline 抛出未捕获 EPIPE 掩盖真正的 psql stderr
  let pipeError: unknown = null
  try {
    await pipeline(createReadStream(input.inFile), createGunzip(), child.stdin)
  } catch (err) {
    pipeError = err
  }

  const { code, signal } = await exitPromise
  if (code !== 0) {
    const detail = Buffer.concat(stderrChunks).toString('utf8').trim()
    throw new Error(`psql 恢复失败（code=${String(code)}, signal=${String(signal)}）：${detail || String(pipeError || '')}`)
  }
  if (pipeError) throw pipeError
}
