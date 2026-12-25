// @vitest-environment node
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from 'fs/promises'
import os from 'os'
import path from 'path'

import { CreateBucketCommand, DeleteBucketCommand, DeleteObjectsCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { GET as getDeskRoute } from '@/app/api/admin/maintenance/route'
import { POST as postRunRoute } from '@/app/api/admin/maintenance/runs/route'
import config from '@/payload.config'
import { deniedMessage } from '@/lib/access/policy'
import { getDbPool } from '@/lib/db/pool'
import { getMaintenanceQueue } from '@/lib/queue/queues'
import { readSystemSettings } from '@/lib/settings'
import { currentStorageBackend, deleteObjects, isS3Configured, listRawObjects, putObject, RAW_PREFIX } from '@/lib/storage/objectStorage'
import { ensureStoredFileRecord } from '@/lib/storage/storedFiles'
import {
  claimMaintenanceRun,
  countActiveMaintenanceRuns,
  countRetentionCandidates,
  finishMaintenanceRun,
  hasScheduledMaintenanceSince,
  listMaintenanceRuns,
  loadMaintenanceDesk,
  MAINTENANCE_RUN_JOB,
  pruneOperationalLogs,
  reconcileStorage,
  requestMaintenanceRun,
  sweepOrphanObjects,
} from '@/modules/platform'
import { processMaintenanceRunJob, runScheduledMaintenance } from '@/worker/maintenanceWorker'
import { appLogin } from '../helpers/appLogin'
import { roleId } from '../helpers/roles'
import { lockTeardown } from '../helpers/teardownLock'

// 分类函数包一层，只记下每次对账交给它的存储位置与记录清单，其余照旧：对账读的是全库的文件记录，
// 「别的存储位置上的记录」这个数里混着别的用例的记录，并行用例的收尾随时会删掉自己的，前后两次的差不是确定的。
// 要核对的是「本用例登记在别的存储位置上的那一条确实交给了分类函数、只计数、不参与比较」，所以看这份清单
type HandedRows = { bucket: string; rows: Array<{ id: string; bucket: string | null }> }
const classifyCalls = vi.hoisted(() => [] as HandedRows[])
vi.mock('@/lib/storage/reconciliation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/storage/reconciliation')>()
  return {
    ...actual,
    classifyStorage: (listing: { bucket: string }, rows: Array<{ id: string; bucket: string | null }>) => {
      classifyCalls.push({ bucket: listing.bucket, rows: rows.map((row) => ({ id: row.id, bucket: row.bucket })) })
      return actual.classifyStorage(
        listing as Parameters<typeof actual.classifyStorage>[0],
        rows as Parameters<typeof actual.classifyStorage>[1],
      )
    },
  }
})

// 数据维护（平台蓝图 4.10，v0.43.0，真实数据库 + 对象存储）：存储对账、孤儿对象回收、保留期清理、维护记录、人工发起与每日维护。
// 对账与清理都是全库、全存储范围的，而用例是并行跑的：本用例用一块私有的存储空间——本地回退模式是一个临时目录
// （LOCAL_STORAGE_ROOT），配了 S3 时是自己建的一个桶（并把 S3_BUCKET 指过去）。别的用例的对象进不来，回收也碰不到它们；
// 它们的记录还在库里，所以「记录数」「对象缺失」这类与记录有关的数按前后两次的差来断言。
// S3 上对象的写入时间改不了：靠「把时钟拨到 40 天之后」让对象变旧；本地目录直接改文件的修改时间。
// 自建的记录、对象、外箱、投递日志、订阅与队列任务全部按 ID（按键）清理

const DAY = 86_400_000
const ORIGIN = 'http://localhost:3000'
const PASSWORD = 'Maintenance@123456'
const s3 = isS3Configured()
const dayKey = (value: Date) => value.toISOString().slice(0, 10)

describe('v0.43.0：数据维护', () => {
  const marker = `mnt-${randomBytes(5).toString('hex')}`
  const testStartedAt = new Date(Date.now() - 60_000)
  let payload: Payload
  let privateRoot = ''
  let privateBucket = ''
  let client: S3Client | null = null
  const savedEnv = { LOCAL_STORAGE_ROOT: process.env.LOCAL_STORAGE_ROOT, S3_BUCKET: process.env.S3_BUCKET }
  const storedIds: string[] = []
  const userIds: string[] = []
  const runIds: string[] = []
  const requestErrorIds: string[] = []
  const webhookIds: string[] = []
  const outboxIds: string[] = []
  const queueJobIds: string[] = []
  const sessions = { admin: '', auditor: '' }
  let adminId = ''
  let auditorId = ''

  const keyOf = (name: string) => `${RAW_PREFIX}export/2026/11/01/${marker}-${name}.bin`
  // raw/ 前缀之外的对象（例如媒体文件）：不归对账管，回收也碰不到
  const outsideKeyOf = (name: string) => `media/2026/11/${marker}-${name}.bin`
  const fileOf = (key: string) => path.join(privateRoot, ...key.split('/'))
  const bucketNow = () => currentStorageBackend().bucket
  // S3：把时钟拨到 40 天之后，刚写进去的对象就成了 40 天前的；本地：时钟用真实的，对象的新旧看文件时间
  const later = () => (s3 ? new Date(Date.now() + 40 * DAY) : new Date())

  const plant = async (key: string, bytes: number, ageDays = 0) => {
    const body = Buffer.alloc(bytes, 1)
    if (s3) await client!.send(new PutObjectCommand({ Bucket: privateBucket, Key: key, Body: body }))
    else {
      await mkdir(path.dirname(fileOf(key)), { recursive: true })
      await writeFile(fileOf(key), body)
      if (ageDays > 0) {
        const at = new Date(Date.now() - ageDays * DAY)
        await utimes(fileOf(key), at, at)
      }
    }
  }
  const plantOutside = async (name: string) => {
    const key = outsideKeyOf(name)
    await plant(key, 64, 40)
    return key
  }
  const objectExists = async (key: string) => {
    if (s3) {
      // 对象不在时 S3 抛的是 NotFound（RustFS 上错误名后还跟着 UnknownError，按状态码判最稳）
      return client!.send(new HeadObjectCommand({ Bucket: privateBucket, Key: key })).then(
        () => true,
        (error: unknown) => {
          const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode
          if (status === 404 || (error as { name?: string }).name === 'NotFound') return false
          throw error
        },
      )
    }
    return stat(fileOf(key)).then(
      () => true,
      () => false,
    )
  }

  const record = async (input: { storageKey: string; size: number; bucket?: string }) => {
    const created = await payload.create({
      collection: 'stored-files',
      data: {
        filename: `${marker}-${randomBytes(4).toString('hex')}.bin`,
        originalFilename: `${marker}.bin`,
        mimeType: 'application/octet-stream',
        size: input.size,
        sha256: randomBytes(16).toString('hex'),
        storageKey: input.storageKey,
        bucket: input.bucket ?? bucketNow(),
        sourceType: 'export',
      },
      overrideAccess: true,
    })
    storedIds.push(String(created.id))
    return created
  }

  const signIn = async (slug: string, roleCode: 'admin' | 'auditor') => {
    const email = `${marker}-${slug}@autobom.local`
    const user = await payload.create({
      collection: 'users',
      data: { email, username: `${marker}-${slug}`, password: PASSWORD, role: await roleId(payload, roleCode), status: 'active', _verified: true } as never,
      overrideAccess: true,
    })
    userIds.push(String(user.id))
    const { token } = await appLogin(payload, { email, password: PASSWORD })
    return { id: String(user.id), cookie: `payload-token=${token}` }
  }
  // 按访问控制读写（带本人、不绕过）：判断权限要用的字段（roleCode 等）由读取钩子按关联的角色补出来
  const docOf = (userId: string) => payload.findByID({ collection: 'users', id: userId, depth: 1, overrideAccess: true })
  const readAs = async (userId: string) => payload.find({ collection: 'maintenance-runs', user: await docOf(userId), overrideAccess: false, limit: 1 })

  const runOf = async (id: string) => {
    const rows = await getDbPool().query<{ status: string; kind: string; origin: string; summary: unknown; samples: unknown; error: string | null; requested_by_id: string | null }>(
      'SELECT status::text AS status, kind::text AS kind, origin::text AS origin, summary, samples, error, requested_by_id FROM maintenance_runs WHERE id = $1::uuid',
      [id],
    )
    return rows.rows[0] ?? null
  }

  // 直接在库里造一条维护记录（保留期清理用）
  const seedRun = async (status: 'completed' | 'running', createdAt: Date) => {
    const { rows } = await getDbPool().query<{ id: string }>(
      "INSERT INTO maintenance_runs (kind, origin, status, created_at, finished_at) VALUES ('storage_scan', 'manual', $1, $2, $3) RETURNING id",
      [status, createdAt, status === 'completed' ? createdAt : null],
    )
    runIds.push(rows[0].id)
    return rows[0].id
  }

  const exists = async (table: 'job_outbox' | 'webhook_deliveries' | 'maintenance_runs', id: string) =>
    (await getDbPool().query(`SELECT 1 FROM ${table} WHERE id = $1::uuid`, [id])).rows.length > 0

  beforeAll(async () => {
    payload = await getPayload({ config })
    if (s3) {
      // 桶名只能用小写字母、数字与连字符
      privateBucket = `autobom-maint-${marker}`
      process.env.S3_BUCKET = privateBucket
      client = new S3Client({
        region: process.env.S3_REGION || 'us-east-1',
        endpoint: process.env.S3_ENDPOINT,
        forcePathStyle: process.env.S3_FORCE_PATH_STYLE !== 'false',
        credentials: { accessKeyId: process.env.S3_ACCESS_KEY_ID!, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY! },
      })
      await client.send(new CreateBucketCommand({ Bucket: privateBucket }))
    } else {
      privateRoot = await mkdtemp(path.join(os.tmpdir(), 'autobom-maint-'))
      process.env.LOCAL_STORAGE_ROOT = privateRoot
    }
    const admin = await signIn('admin', 'admin')
    adminId = admin.id
    sessions.admin = admin.cookie
    const auditor = await signIn('auditor', 'auditor')
    sessions.auditor = auditor.cookie
    auditorId = auditor.id
  })

  afterAll(async () => {
    const db = await getDbPool().connect()
    try {
      await db.query('BEGIN')
      // 与其它并行用例文件的收尾事务排队执行，不让两边互相等对方锁住的通知行（成因见 helpers/teardownLock.ts）
      await lockTeardown(db)
      // 本用例写的审计：对象是本用例的记录，或者来自数据维护且写于本用例开始之后
      await db.query(
        "DELETE FROM audit_logs WHERE target_id = ANY($1::text[]) OR (actor_id = ANY($2::uuid[])) OR (meta->>'source' = 'data-maintenance' AND created_at >= $3)",
        [[...storedIds, ...runIds, ...webhookIds], userIds, testStartedAt],
      )
      await db.query('DELETE FROM webhook_deliveries WHERE webhook_id = ANY($1::uuid[])', [webhookIds])
      await db.query('DELETE FROM webhooks WHERE id = ANY($1::uuid[])', [webhookIds])
      await db.query('DELETE FROM job_outbox WHERE id = ANY($1::uuid[]) OR job_id = ANY($2::text[])', [outboxIds, queueJobIds])
      await db.query('DELETE FROM maintenance_runs WHERE id = ANY($1::uuid[]) OR requested_by_id = ANY($2::uuid[])', [runIds, userIds])
      if (requestErrorIds.length > 0) await db.query('DELETE FROM request_errors WHERE request_id = ANY($1::text[])', [requestErrorIds])
      await db.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [storedIds])
      await db.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
      await db.query('COMMIT')
    } catch (error) {
      await db.query('ROLLBACK')
      throw error
    } finally {
      db.release()
    }
    // 只移除本用例入队的任务；队列连不上时跳过
    for (const jobId of queueJobIds) await getMaintenanceQueue().remove(jobId).catch(() => false)
    if (s3 && client) {
      const listed = await client.send(new ListObjectsV2Command({ Bucket: privateBucket }))
      const keys = (listed.Contents ?? []).map((item) => item.Key ?? '').filter(Boolean)
      if (keys.length > 0) await client.send(new DeleteObjectsCommand({ Bucket: privateBucket, Delete: { Objects: keys.map((Key) => ({ Key })) } }))
      await client.send(new DeleteBucketCommand({ Bucket: privateBucket }))
      client.destroy()
    } else {
      await rm(privateRoot, { recursive: true, force: true })
    }
    if (savedEnv.S3_BUCKET === undefined) delete process.env.S3_BUCKET
    else process.env.S3_BUCKET = savedEnv.S3_BUCKET
    if (savedEnv.LOCAL_STORAGE_ROOT === undefined) delete process.env.LOCAL_STORAGE_ROOT
    else process.env.LOCAL_STORAGE_ROOT = savedEnv.LOCAL_STORAGE_ROOT
  })

  it('对账：对得上的、孤儿对象、对象缺失、大小不一致各归各类；别的存储位置上的记录与 raw/ 之外的对象不参与', async () => {
    const now = later()
    const before = await reconcileStorage({ now, graceDays: 30, sweep: false })

    // 对得上的：对象经文件库的登记入口入库
    const referenced = await putObject({ type: 'export', originalFilename: `${marker}-ref.bin`, buffer: Buffer.alloc(100, 2), contentType: 'application/octet-stream' })
    const reference = await ensureStoredFileRecord(payload, {
      storageKey: referenced.storageKey,
      filename: referenced.filename,
      originalFilename: `${marker}-ref.bin`,
      mimeType: 'application/octet-stream',
      size: referenced.size,
      sha256: referenced.sha256,
      bucket: referenced.bucket,
      sourceType: 'export',
    })
    storedIds.push(String(reference.id))
    // 孤儿：过了宽限期的（40 天）、还在宽限期里的（20 天）与刚写进去的
    await plant(keyOf('orphan-old'), 300, 40)
    await plant(keyOf('orphan-recent'), 250, 20)
    await plant(keyOf('orphan-fresh'), 200)
    // 大小不一致
    await plant(keyOf('mismatch'), 5)
    const mismatch = await record({ storageKey: keyOf('mismatch'), size: 99 })
    // 对象缺失：记录在、对象没有。刚登记的记录不判（它的对象可能正在上传），登记满 10 分钟之后才算。
    // S3 上时钟拨过了 40 天，刚登记的记录在那里也早已「登记满 10 分钟」
    const missing = await record({ storageKey: keyOf('missing'), size: 7 })
    const justRegistered = await reconcileStorage({ now, graceDays: 30, sweep: false })
    expect(justRegistered.scan.missingObjects - before.scan.missingObjects).toBe(s3 ? 1 : 0)
    await getDbPool().query("UPDATE stored_files SET created_at = now() - interval '1 hour' WHERE id = $1::uuid", [missing.id])
    // 别的存储位置上的记录；raw/ 前缀之外的对象
    const elsewhere = await record({ storageKey: keyOf('elsewhere'), size: 1, bucket: 'other-bucket' })
    const outside = await plantOutside('keep')

    const callsBefore = classifyCalls.length
    const after = await reconcileStorage({ now, graceDays: 30, sweep: false })
    expect(after.sweep).toBeNull()
    expect(after.scan.backend).toBe(s3 ? 's3' : 'local')
    expect(after.scan.truncated).toBe(false)
    expect(after.scan.graceDays).toBe(30)
    expect(after.scan.objects - before.scan.objects).toBe(5)
    expect(after.scan.objectBytes - before.scan.objectBytes).toBe(100 + 300 + 250 + 200 + 5)
    expect(after.scan.records - before.scan.records).toBeGreaterThanOrEqual(3)
    expect(after.scan.recordBytes - before.scan.recordBytes).toBeGreaterThanOrEqual(100 + 99 + 7)
    // 这一次对账交给分类函数的记录清单里，有本用例登记在别的存储位置上的那一条；它只计数，不在「对象缺失」里
    expect(classifyCalls.length - callsBefore).toBe(1)
    const handed = classifyCalls[classifyCalls.length - 1]
    expect(handed.bucket).toBe(after.scan.bucket)
    const otherRows = handed.rows.filter((row) => row.bucket !== handed.bucket)
    expect(otherRows).toContainEqual({ id: String(elsewhere.id), bucket: 'other-bucket' })
    expect(after.scan.otherBucketRecords).toBe(otherRows.length)
    expect(after.samples.missing.map((sample) => sample.id)).not.toContain(String(elsewhere.id))
    expect(after.scan.orphanObjects - before.scan.orphanObjects).toBe(3)
    expect(after.scan.orphanBytes - before.scan.orphanBytes).toBe(750)
    // 过了宽限期才可回收：本地模式下只有 40 天前的那一个（20 天前的还在宽限期里）；
    // S3 上靠拨时钟让所有对象都变成 40 天前的，所以那里三个都可回收
    expect(after.scan.reclaimableObjects - before.scan.reclaimableObjects).toBe(s3 ? 3 : 1)
    expect(after.scan.reclaimableBytes - before.scan.reclaimableBytes).toBe(s3 ? 750 : 300)
    expect(after.scan.missingObjects - before.scan.missingObjects).toBe(1)
    expect(after.scan.sizeMismatch - before.scan.sizeMismatch).toBe(1)
    // 样例：最大的孤儿排前面（按大小倒序）；缺失（最近登记的在前）与大小不一致带着记录
    const mine = after.samples.orphans.filter((sample) => sample.key.includes(marker))
    expect(mine.map((sample) => sample.size)).toEqual([300, 250, 200])
    expect(after.samples.sizeMismatch).toEqual([expect.objectContaining({ id: String(mismatch.id), recordSize: 99, objectSize: 5 })])
    expect(after.samples.missing.map((sample) => sample.id)).toContain(String(missing.id))
    const exportBefore = before.scan.byType.find((row) => row.type === 'export')?.orphanObjects ?? 0
    expect(after.scan.byType.find((row) => row.type === 'export')?.orphanObjects).toBe(exportBefore + 3)

    // 时钟在真实时间、宽限期 30 天：刚写进去的对象都还在宽限期里（本地模式下只有 40 天前的那一个可回收）
    const fresh = await reconcileStorage({ now: new Date(), graceDays: 30, sweep: false })
    expect(fresh.scan.reclaimableObjects - before.scan.reclaimableObjects).toBe(s3 ? 0 : 1)
    expect(fresh.scan.reclaimableBytes - before.scan.reclaimableBytes).toBe(s3 ? 0 : 300)
    expect(await objectExists(outside)).toBe(true)
  })

  it('回收：删掉过了宽限期的孤儿对象；有记录的、宽限期里的与 raw/ 之外的对象都不动；再回收一次什么都不删', async () => {
    const referenced = await getDbPool().query<{ storage_key: string }>('SELECT storage_key FROM stored_files WHERE original_filename = $1', [`${marker}-ref.bin`])
    expect(referenced.rows).toHaveLength(1)

    const result = await reconcileStorage({ now: later(), graceDays: 30, sweep: true })
    expect(result.sweep).toMatchObject({ failedDeletes: 0, firstError: null, capped: false, maxDeletes: 10_000, skippedInGrace: s3 ? 0 : 2 })
    expect(result.sweep?.deleted).toBe(s3 ? 3 : 1)
    expect(result.sweep?.deletedBytes).toBe(s3 ? 750 : 300)
    expect(result.sweep?.remainingOrphans).toBe(s3 ? 0 : 2)
    expect(result.samples.swept).toContain(keyOf('orphan-old'))

    expect(await objectExists(keyOf('orphan-old'))).toBe(false)
    expect(await objectExists(keyOf('orphan-recent'))).toBe(!s3)
    expect(await objectExists(keyOf('orphan-fresh'))).toBe(!s3)
    expect(await objectExists(referenced.rows[0]!.storage_key)).toBe(true)
    expect(await objectExists(keyOf('mismatch'))).toBe(true)
    expect(await objectExists(outsideKeyOf('keep'))).toBe(true)

    const again = await reconcileStorage({ now: later(), graceDays: 30, sweep: true })
    expect(again.sweep).toMatchObject({ deleted: 0, deletedBytes: 0, failedDeletes: 0 })
  })

  it('删前复核：清单里混进一个文件库里已经有记录的键和一个 raw/ 之外的键，它们必须被拦下，其余的照删', async () => {
    await plant(keyOf('guard-kept'), 11, 40)
    await plant(keyOf('guard-gone'), 13, 40)
    // 这个对象被当成孤儿放进了清单，可它在删之前已经被登记了
    await record({ storageKey: keyOf('guard-kept'), size: 11 })
    const outside = await plantOutside('guard')
    const targets = [
      { key: keyOf('guard-kept'), size: 11, lastModified: new Date(Date.now() - 40 * DAY) },
      { key: keyOf('guard-gone'), size: 13, lastModified: new Date(Date.now() - 40 * DAY) },
      { key: outside, size: 64, lastModified: new Date(Date.now() - 40 * DAY) },
    ]

    const outcome = await sweepOrphanObjects({ backend: { backend: s3 ? ('s3' as const) : ('local' as const), bucket: bucketNow() }, targets })

    expect(outcome).toEqual({ deleted: 1, deletedBytes: 13, failedDeletes: 0, firstError: null, sweptKeys: [keyOf('guard-gone')] })
    expect(await objectExists(keyOf('guard-kept'))).toBe(true)
    expect(await objectExists(keyOf('guard-gone'))).toBe(false)
    expect(await objectExists(outside)).toBe(true)
    if (!s3) {
      // 本地回退：删一个不存在的文件视为成功（上一轮已经删掉的键再出现在清单里不算失败）
      expect(await deleteObjects(bucketNow(), [keyOf('guard-gone')])).toEqual({ deleted: 1, failed: 0, failedKeys: [], firstError: null })
    }
  })

  it('回收有上限：一轮最多删 maxDeletes 个，剩下的留给下一轮，报告里写明没删完', async () => {
    // 按键的字典序删：cap-1、cap-2 先，cap-3 留到下一轮
    for (const name of ['cap-1', 'cap-2', 'cap-3']) await plant(keyOf(name), 10, 40)

    const first = await reconcileStorage({ now: later(), graceDays: 30, sweep: true, maxDeletes: 2 })
    expect(first.sweep).toMatchObject({ deleted: 2, deletedBytes: 20, capped: true, maxDeletes: 2, failedDeletes: 0 })
    expect(first.sweep?.remainingOrphans).toBeGreaterThanOrEqual(1)
    expect(first.samples.swept).toEqual([keyOf('cap-1'), keyOf('cap-2')])
    expect(await objectExists(keyOf('cap-1'))).toBe(false)
    expect(await objectExists(keyOf('cap-2'))).toBe(false)
    expect(await objectExists(keyOf('cap-3'))).toBe(true)

    const second = await reconcileStorage({ now: later(), graceDays: 30, sweep: true, maxDeletes: 2 })
    // 本地模式下宽限期里的那两个孤儿还在，可回收的只剩 cap-3
    expect(second.sweep).toMatchObject({ deleted: 1, capped: false })
    expect(await objectExists(keyOf('cap-3'))).toBe(false)
  })

  it('列举有上限：到了上限就停，报告里写明没列完', async () => {
    const listing = await listRawObjects({ maxObjects: 1 })
    expect(listing.objects).toHaveLength(1)
    expect(listing.truncated).toBe(true)
    const result = await reconcileStorage({ now: later(), graceDays: 30, sweep: false, maxObjects: 1 })
    expect(result.scan.maxObjects).toBe(1)
    expect(result.scan.objects).toBe(1)
    expect(result.scan.truncated).toBe(true)
  })

  it('保留期清理：只清已派发的外箱、已送达的投递日志、已结束的维护记录与 90 天前的接口错误记录；真的删掉了才写审计；保留天数配 0 一条都不清', async () => {
    const pool = getDbPool()
    const now = new Date()
    const ago = (days: number) => new Date(now.getTime() - days * DAY)
    const webhook = (
      await pool.query<{ id: string }>(
        `INSERT INTO webhooks (name, url, signing_secret, max_retries, timeout_ms, is_active, created_at, updated_at)
         VALUES ($1, 'https://example.test/hook', 'secret', 3, 8000, true, now(), now()) RETURNING id`,
        [`${marker}-hook`],
      )
    ).rows[0]!
    webhookIds.push(webhook.id)
    let counter = 0
    const seedOutbox = async (status: 'dispatched' | 'pending' | 'failed', createdAt: Date, dispatchedAt: Date | null) => {
      counter += 1
      const { rows } = await pool.query<{ id: string }>(
        `INSERT INTO job_outbox (queue_name, job_name, job_id, payload_data, status, attempts, created_at, updated_at, dispatched_at)
         VALUES ('import-queue', 'bom-import', $1, '{}'::jsonb, $2, 1, $3, $3, $4) RETURNING id`,
        [`${marker}-outbox-${counter}`, status, createdAt, dispatchedAt],
      )
      outboxIds.push(rows[0]!.id)
      return rows[0]!.id
    }
    const seedDelivery = async (status: 'delivered' | 'failed' | 'pending', createdAt: Date, deliveredAt: Date | null) => {
      counter += 1
      const { rows } = await pool.query<{ id: string }>(
        `INSERT INTO webhook_deliveries (webhook_id, event, delivery_key, target_url, status, attempts, created_at, updated_at, delivered_at)
         VALUES ($1, 'bom.import.completed', $2, 'https://example.test/hook', $3, 1, $4, $4, $5) RETURNING id`,
        [webhook.id, `${marker}-delivery-${counter}`, status, createdAt, deliveredAt],
      )
      return rows[0]!.id
    }

    const oldDispatched = await seedOutbox('dispatched', ago(45), ago(45))
    const newDispatched = await seedOutbox('dispatched', ago(1), ago(1))
    const oldPending = await seedOutbox('pending', ago(45), null)
    const oldFailed = await seedOutbox('failed', ago(45), null)
    const oldDelivered = await seedDelivery('delivered', ago(100), ago(100))
    const newDelivered = await seedDelivery('delivered', ago(2), ago(2))
    const oldFailedDelivery = await seedDelivery('failed', ago(100), null)
    const oldPendingDelivery = await seedDelivery('pending', ago(100), null)
    const oldRun = await seedRun('completed', ago(100))
    const newRun = await seedRun('completed', ago(1))
    const oldRunning = await seedRun('running', ago(100))
    // 接口错误记录（保留期固定 90 天，不走系统设置）：直接在库里造一旧一新两条
    const seedRequestError = async (requestId: string, createdAt: Date) => {
      await pool.query('INSERT INTO request_errors (request_id, path, error_message, created_at) VALUES ($1, $2, $3, $4)', [requestId, `/api/${marker}`, 'seeded', createdAt])
      requestErrorIds.push(requestId)
      return requestId
    }
    const oldRequestError = await seedRequestError(`0LD${randomBytes(5).toString('hex').toUpperCase()}`.slice(0, 12), ago(100))
    const newRequestError = await seedRequestError(`NEW${randomBytes(5).toString('hex').toUpperCase()}`.slice(0, 12), ago(1))
    const requestErrorExists = async (requestId: string) =>
      (await pool.query('SELECT 1 FROM request_errors WHERE request_id = $1', [requestId])).rows.length > 0
    // 已过期与仍有效的登录会话（users_sessions 的 id 是 varchar）：清理只删过期的，有效的留着
    const seedSession = async (tag: string, expiresAt: Date) => {
      const id = `${marker}-${tag}-${randomBytes(4).toString('hex')}`
      await pool.query('INSERT INTO users_sessions (_order, _parent_id, id, created_at, expires_at) VALUES (1, $1, $2, $3, $4)', [
        adminId,
        id,
        now,
        expiresAt,
      ])
      return id
    }
    const expiredSession = await seedSession('expired', new Date(now.getTime() - 60_000))
    const activeSession = await seedSession('active', new Date(now.getTime() + 3_600_000))
    const sessionExists = async (id: string) => (await pool.query('SELECT 1 FROM users_sessions WHERE id = $1', [id])).rows.length > 0

    const settings = { jobOutboxRetentionDays: 30, webhookDeliveryRetentionDays: 90 }
    const candidates = await countRetentionCandidates(settings, now)
    expect(candidates.jobOutbox).toBeGreaterThanOrEqual(1)
    expect(candidates.webhookDeliveries).toBeGreaterThanOrEqual(1)
    expect(candidates.maintenanceRuns).toBeGreaterThanOrEqual(1)
    expect(candidates.requestErrors).toBeGreaterThanOrEqual(1)
    expect(candidates.expiredSessions).toBeGreaterThanOrEqual(1)
    const keepAll = await countRetentionCandidates({ jobOutboxRetentionDays: 0, webhookDeliveryRetentionDays: 0 }, now)
    expect(keepAll.jobOutbox).toBe(0)
    expect(keepAll.webhookDeliveries).toBe(0)
    // 两类可配置的配 0 之后，固定保留期与过期即清的两类照旧计数
    expect(keepAll.requestErrors).toBe(candidates.requestErrors)
    expect(keepAll.expiredSessions).toBeGreaterThanOrEqual(1)

    const { report, errors } = await pruneOperationalLogs(payload, { now, settings })
    expect(errors).toEqual([])
    expect(report.jobOutbox).toEqual({ retentionDays: 30, deleted: expect.any(Number) })
    expect(report.webhookDeliveries).toEqual({ retentionDays: 90, deleted: expect.any(Number) })
    expect(report.maintenanceRuns).toEqual({ retentionDays: 90, deleted: expect.any(Number) })
    expect(report.requestErrors).toEqual({ retentionDays: 90, deleted: expect.any(Number) })
    expect(report.expiredSessions).toEqual({ retentionDays: 0, deleted: expect.any(Number) })
    expect(report.jobOutbox.deleted).toBeGreaterThanOrEqual(1)
    expect(report.webhookDeliveries.deleted).toBeGreaterThanOrEqual(1)
    expect(report.maintenanceRuns.deleted).toBeGreaterThanOrEqual(1)
    expect(report.requestErrors.deleted).toBeGreaterThanOrEqual(1)
    expect(report.expiredSessions.deleted).toBeGreaterThanOrEqual(1)
    expect(await requestErrorExists(oldRequestError)).toBe(false)
    expect(await requestErrorExists(newRequestError)).toBe(true)
    expect(await sessionExists(expiredSession)).toBe(false)
    expect(await sessionExists(activeSession)).toBe(true)

    expect(await exists('job_outbox', oldDispatched)).toBe(false)
    expect(await exists('job_outbox', newDispatched)).toBe(true)
    expect(await exists('job_outbox', oldPending)).toBe(true)
    expect(await exists('job_outbox', oldFailed)).toBe(true)
    expect(await exists('webhook_deliveries', oldDelivered)).toBe(false)
    expect(await exists('webhook_deliveries', newDelivered)).toBe(true)
    expect(await exists('webhook_deliveries', oldFailedDelivery)).toBe(true)
    expect(await exists('webhook_deliveries', oldPendingDelivery)).toBe(true)
    expect(await exists('maintenance_runs', oldRun)).toBe(false)
    expect(await exists('maintenance_runs', newRun)).toBe(true)
    expect(await exists('maintenance_runs', oldRunning)).toBe(true)

    // 审计：五类各一条，对象是各自的截止日（过期会话是清理时刻），快照里记着删了多少与保留天数
    const audits = await pool.query<{ action: string; target_id: string; after_data: { deleted?: number; retentionDays?: number; before?: string } }>(
      "SELECT action, target_id, after_data FROM audit_logs WHERE meta->>'source' = 'data-maintenance' AND action IN ('prune_job_outbox', 'prune_webhook_deliveries', 'prune_maintenance_runs', 'prune_request_errors', 'prune_expired_sessions') AND created_at >= $1 ORDER BY action",
      [testStartedAt],
    )
    expect(audits.rows.map((row) => row.action)).toEqual([
      'prune_expired_sessions',
      'prune_job_outbox',
      'prune_maintenance_runs',
      'prune_request_errors',
      'prune_webhook_deliveries',
    ])
    for (const row of audits.rows) {
      const days = row.action === 'prune_job_outbox' ? 30 : row.action === 'prune_expired_sessions' ? 0 : 90
      expect(row.target_id).toBe(dayKey(ago(days)))
      expect(row.after_data?.retentionDays).toBe(days)
      expect(row.after_data?.deleted).toBeGreaterThanOrEqual(1)
      expect(row.after_data?.before).toBe(ago(days).toISOString())
    }

    // 再清一次：什么都不删，也就不再写审计
    const second = await pruneOperationalLogs(payload, { now, settings })
    expect(second.report.jobOutbox.deleted).toBe(0)
    expect(second.report.webhookDeliveries.deleted).toBe(0)
    expect(second.report.requestErrors.deleted).toBe(0)
    expect(second.report.expiredSessions.deleted).toBe(0)
    const auditsAgain = await pool.query(
      "SELECT action FROM audit_logs WHERE meta->>'source' = 'data-maintenance' AND action LIKE 'prune_%' AND created_at >= $1",
      [testStartedAt],
    )
    expect(auditsAgain.rows.length).toBe(audits.rows.length)

    // 保留天数配 0：什么都不删
    const kept = await seedOutbox('dispatched', ago(200), ago(200))
    const nothing = await pruneOperationalLogs(payload, { now, settings: { jobOutboxRetentionDays: 0, webhookDeliveryRetentionDays: 0 } })
    expect(nothing.report).toEqual({
      jobOutbox: { retentionDays: 0, deleted: 0 },
      webhookDeliveries: { retentionDays: 0, deleted: 0 },
      maintenanceRuns: { retentionDays: 90, deleted: 0 },
      requestErrors: { retentionDays: 90, deleted: 0 },
      expiredSessions: { retentionDays: 0, deleted: 0 },
    })
    expect(await exists('job_outbox', kept)).toBe(true)
    expect(await requestErrorExists(newRequestError)).toBe(true)
  })

  it('人工发起：建一条排队中的记录并与写外箱同一事务；Worker 认领后执行，重复投递不再执行', async () => {
    const before = (await countActiveMaintenanceRuns()).queued
    const { runId } = await requestMaintenanceRun(payload, { kind: 'storage_scan', requestedBy: adminId })
    runIds.push(runId)
    queueJobIds.push(`maintenance-run-${runId}`)
    expect(await runOf(runId)).toMatchObject({ status: 'queued', kind: 'storage_scan', origin: 'manual', requested_by_id: adminId, summary: null })
    expect((await countActiveMaintenanceRuns()).queued).toBe(before + 1)

    // 外箱里的那条：受理时已经尽力投递到队列（Redis 连得上时是已派发）
    const outbox = await getDbPool().query<{ id: string; status: string; job_name: string }>('SELECT id, status::text AS status, job_name FROM job_outbox WHERE job_id = $1', [`maintenance-run-${runId}`])
    expect(outbox.rows[0]).toMatchObject({ job_name: MAINTENANCE_RUN_JOB, status: expect.stringMatching(/^(dispatched|pending)$/) })
    outboxIds.push(outbox.rows[0]!.id)

    // 重复投递不重复执行：两次并发认领，只有一次真的执行
    const job = { data: { runId }, attemptsMade: 0, opts: {}, id: `maintenance-run-${runId}` } as never
    const outcomes = await Promise.all([processMaintenanceRunJob(payload, job, { now: later() }), processMaintenanceRunJob(payload, job, { now: later() })])
    expect(outcomes.filter((outcome) => 'skipped' in outcome)).toHaveLength(1)
    expect(outcomes.filter((outcome) => 'status' in outcome && outcome.status === 'completed')).toHaveLength(1)

    const run = await runOf(runId)
    expect(run).toMatchObject({ status: 'completed', kind: 'storage_scan', error: null })
    const summary = run!.summary as { storage?: { objects: number }; sweep?: unknown }
    expect(summary.storage).toBeTruthy()
    expect(summary.sweep).toBeNull()
    expect((run!.samples as { orphans: unknown[] } | null)?.orphans).toEqual(expect.any(Array))
    // 再投递一次：记录已经结束，什么都不做
    expect(await processMaintenanceRunJob(payload, job, { now: later() })).toEqual({ skipped: true, reason: 'not-queued' })
    // 认领是「比较并设置」：只认排队中的记录，已经结束的不能再认领
    expect(await claimMaintenanceRun(runId)).toBe(false)
    const queuedId = await requestMaintenanceRun(payload, { kind: 'retention', requestedBy: adminId }).then((run) => run.runId)
    runIds.push(queuedId)
    queueJobIds.push(`maintenance-run-${queuedId}`)
    expect(await claimMaintenanceRun(queuedId)).toBe(true)
    const claimed = await getDbPool().query<{ status: string; started_at: Date | null }>(
      'SELECT status::text AS status, started_at FROM maintenance_runs WHERE id = $1::uuid',
      [queuedId],
    )
    expect(claimed.rows[0]!.status).toBe('running')
    expect(claimed.rows[0]!.started_at).not.toBeNull()
    expect(await claimMaintenanceRun(queuedId)).toBe(false)
    await finishMaintenanceRun(queuedId, { status: 'completed', summary: {} })

    const listed = await listMaintenanceRuns(50)
    expect(listed.map((row) => row.id)).toContain(runId)
  })

  it('建记录与写外箱在同一个事务里：外箱写不进去时，记录也不留', async () => {
    const countRetentionRuns = async () =>
      (await getDbPool().query<{ n: number }>("SELECT count(*)::int AS n FROM maintenance_runs WHERE requested_by_id = $1::uuid AND kind = 'retention'", [adminId]))
        .rows[0]!.n
    const beforeRuns = await countRetentionRuns()
    const original = payload.create
    let blocked = 0
    ;(payload as unknown as { create: unknown }).create = async (args: Record<string, unknown>) => {
      if (args.collection === 'job-outbox') {
        blocked += 1
        throw new Error('外箱写不进去')
      }
      return (original as unknown as (input: unknown) => unknown)(args)
    }
    try {
      await expect(requestMaintenanceRun(payload, { kind: 'retention', requestedBy: adminId })).rejects.toThrow('外箱写不进去')
    } finally {
      ;(payload as unknown as { create: unknown }).create = original
    }
    expect(blocked).toBe(1)
    // 这一类、这个人名下的记录一条都没多（前面别的用例发起过的还在，所以比前后两次的条数）
    expect(await countRetentionRuns()).toBe(beforeRuns)
  })

  it('每日维护：对账 + 保留期清理，记录由 Worker 建、以完成收尾；回收与否跟着系统设置', async () => {
    const settings = await readSystemSettings(payload, { fresh: true })
    const { runId } = await runScheduledMaintenance(payload, { now: later() })
    runIds.push(runId)
    const run = await runOf(runId)
    expect(run).toMatchObject({ status: 'completed', kind: 'scheduled', origin: 'scheduled', requested_by_id: null, error: null })
    const summary = run!.summary as { storage?: unknown; sweep?: unknown; retention?: unknown; errors?: string[] }
    expect(summary.storage).toBeTruthy()
    expect(summary.retention).toBeTruthy()
    expect(summary.errors).toBeUndefined()
    expect(summary.sweep === null).toBe(!settings.autoReclaimOrphanObjects)
    expect(await hasScheduledMaintenanceSince(new Date(Date.now() - 60_000))).toBe(true)
    expect(await hasScheduledMaintenanceSince(new Date(Date.now() + DAY))).toBe(false)
  })

  it('路由与后台数据：没有登录 401；能进后台但没有「数据维护」权限点 403；发起回收要确认；有权限的拿到对账结果与维护记录', async () => {
    const url = `${ORIGIN}/api/admin/maintenance`
    const sameOrigin = { 'sec-fetch-site': 'same-origin' }
    // 每日维护测过把时钟拨到 40 天之后（S3 模式下），那时的过期会话清理会把测试账号早先的会话删掉——这里重新登录拿新会话
    const freshCookie = async (slug: 'admin' | 'auditor') =>
      `payload-token=${(await appLogin(payload, { email: `${marker}-${slug}@autobom.local`, password: PASSWORD })).token}`
    const auditorCookie = await freshCookie('auditor')
    const adminCookie = await freshCookie('admin')
    expect((await getDeskRoute(new Request(url))).status).toBe(401)

    const auditorGet = await getDeskRoute(new Request(url, { headers: { cookie: auditorCookie, ...sameOrigin } }))
    expect(auditorGet.status).toBe(403)
    expect(await auditorGet.json()).toMatchObject({ success: false, message: deniedMessage('data.maintain') })
    const auditorPost = await postRunRoute(
      new Request(`${url}/runs`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie: auditorCookie, ...sameOrigin }, body: JSON.stringify({ kind: 'storage_scan' }) }),
    )
    expect(auditorPost.status).toBe(403)
    // 维护记录这个集合本身：审计员（能进后台）按访问控制读会被拒绝，有权限点的账号读得到
    await expect(readAs(auditorId)).rejects.toMatchObject({ name: 'Forbidden', status: 403 })

    const adminHeaders = { 'Content-Type': 'application/json', cookie: adminCookie, ...sameOrigin }
    const ok = await getDeskRoute(new Request(url, { headers: adminHeaders }))
    expect(ok.status).toBe(200)
    const body = (await ok.json()) as { desk: Awaited<ReturnType<typeof loadMaintenanceDesk>> }
    expect(body.desk.storage).toEqual({ backend: s3 ? 's3' : 'local', bucket: bucketNow() })
    expect(body.desk.settings).toMatchObject({ orphanObjectGraceDays: expect.any(Number), autoReclaimOrphanObjects: expect.any(Boolean), jobOutboxRetentionDays: expect.any(Number), webhookDeliveryRetentionDays: expect.any(Number) })
    expect(body.desk.lastStorage?.scan).toBeTruthy()
    expect(body.desk.lastStorage?.sweep === null).toBe(true)
    expect(body.desk.retentionCandidates).toEqual({
      jobOutbox: expect.any(Number),
      webhookDeliveries: expect.any(Number),
      maintenanceRuns: expect.any(Number),
      requestErrors: expect.any(Number),
      expiredSessions: expect.any(Number),
    })
    expect(body.desk.runs.map((run) => run.origin)).toContain('scheduled')
    expect(body.desk.runs.map((run) => run.origin)).toContain('manual')
    expect((await readAs(adminId)).totalDocs).toBeGreaterThan(0)
    // 记录只由服务用 SQL 追加：有权限点的账号也不能经接口新建、改、删
    const admin = await docOf(adminId)
    const anyRun = body.desk.runs[0]!
    await expect(
      payload.create({ collection: 'maintenance-runs', data: { kind: 'storage_scan', origin: 'manual', status: 'queued' }, user: admin, overrideAccess: false }),
    ).rejects.toMatchObject({ name: 'Forbidden', status: 403 })
    await expect(
      payload.update({ collection: 'maintenance-runs', id: anyRun.id, data: { error: '改坏' }, user: admin, overrideAccess: false }),
    ).rejects.toMatchObject({ name: 'Forbidden', status: 403 })
    await expect(payload.delete({ collection: 'maintenance-runs', id: anyRun.id, user: admin, overrideAccess: false })).rejects.toMatchObject({
      name: 'Forbidden',
      status: 403,
    })
    expect(await runOf(anyRun.id)).toMatchObject({ status: anyRun.status, error: anyRun.error })

    const post = (data: unknown) => postRunRoute(new Request(`${url}/runs`, { method: 'POST', headers: adminHeaders, body: JSON.stringify(data) }))
    expect((await post({ kind: 'storage_sweep' })).status).toBe(422)
    expect((await post({ kind: 'scheduled' })).status).toBe(422)
    const scanned = await post({ kind: 'storage_scan', confirm: true })
    expect(scanned.status).toBe(202)
    const scanRunId = ((await scanned.json()) as { runId: string }).runId
    runIds.push(scanRunId)
    queueJobIds.push(`maintenance-run-${scanRunId}`)

    const accepted = await post({ kind: 'storage_sweep', confirm: true })
    expect(accepted.status).toBe(202)
    const created = (await accepted.json()) as { runId: string }
    runIds.push(created.runId)
    queueJobIds.push(`maintenance-run-${created.runId}`)
    expect(await runOf(created.runId)).toMatchObject({ status: 'queued', kind: 'storage_sweep', requested_by_id: adminId })
    // 两次发起各有一条外箱记录，任务 ID 各不相同（一样的话队列会把后一次当成重复任务而不执行）
    const jobs = await getDbPool().query<{ job_id: string; run_id: string }>(
      "SELECT job_id, payload_data->>'runId' AS run_id FROM job_outbox WHERE job_id LIKE 'maintenance-run-%' AND payload_data->>'runId' = ANY($1::text[])",
      [[scanRunId, created.runId]],
    )
    const byRun = (a: { run_id: string }, b: { run_id: string }) => a.run_id.localeCompare(b.run_id)
    expect(jobs.rows.map((row) => ({ job_id: row.job_id, run_id: row.run_id })).sort(byRun)).toEqual(
      [created.runId, scanRunId].sort((a, b) => a.localeCompare(b)).map((run) => ({ job_id: `maintenance-run-${run}`, run_id: run })),
    )
    // 发起了回收：认领并执行，审计的发起人是点的人，样例里带着删掉的键
    const outcome = await processMaintenanceRunJob(payload, { data: { runId: created.runId }, attemptsMade: 0, opts: {}, id: `maintenance-run-${created.runId}` } as never, { now: later() })
    expect(outcome).toEqual({ runId: created.runId, status: 'completed' })
    const swept = (await runOf(created.runId))!.summary as { sweep: { deleted: number } | null }
    // 本用例私有空间里还留着宽限期内的那个孤儿（S3 上是大小不一致与对得上的对象，没有孤儿）
    if (swept.sweep && swept.sweep.deleted > 0) {
      const audits = await getDbPool().query<{ actor_id: string | null; target_id: string; after_data: { deleted: number } }>(
        "SELECT actor_id, target_id, after_data FROM audit_logs WHERE action = 'sweep_storage_objects' AND target_id = $1",
        [created.runId],
      )
      expect(audits.rows[0]).toMatchObject({ actor_id: adminId, target_id: created.runId, after_data: { deleted: expect.any(Number) } })
    }
    const fresh = await getDeskRoute(new Request(url, { headers: adminHeaders }))
    const latest = (await fresh.json()) as { desk: Awaited<ReturnType<typeof loadMaintenanceDesk>> }
    // 最近一次带着存储结果的记录：每日维护或这次回收（谁后完成谁在前）
    expect(['scheduled', 'storage_sweep']).toContain(latest.desk.lastStorage?.kind)
  })
})
