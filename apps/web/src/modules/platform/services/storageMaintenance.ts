import { getDbPool } from '@/lib/db/pool'
import { currentStorageBackend, deleteObjects, listRawObjects, RAW_PREFIX, type ListedObject, type StorageBackend } from '@/lib/storage/objectStorage'
import { classifyStorage, type SizeMismatch, type StoredFileRow, type StorageTypeBreakdown } from '@/lib/storage/reconciliation'

// 存储对账与孤儿对象回收（数据维护，平台蓝图 4.10，v0.43.0）。
// 对账：把对象存储 raw/ 前缀下的对象与文件库（stored-files）的记录摆在一起比（分类在 lib/storage/reconciliation.ts），
// 报告孤儿对象、对象缺失与大小不一致；回收：把过了宽限期的孤儿对象删掉。
//
// 回收的四道保险（少一道都可能把还在用的文件删掉）：
//   1. 只看 AutoBOM 自己写对象的 raw/ 前缀，只看当前配置的这一个存储位置；
//   2. 先列对象、后读记录——列完之后才登记的记录一定在读到的记录里，它的对象不会被当成孤儿；
//   3. 宽限期：对象写入之后 N 天之内一律不回收。上传是「先写对象、后登记记录」，正在上传的文件这时在文件库里还没有记录；
//   4. 删之前按存储键再核一次文件库：这一轮读记录之后才登记的键不删。
// 对象缺失与大小不一致只报告，不替人决定怎么处理。
// 文件库是全平台共用的登记表，放在 platform 模块里按表名直接读（与 lib/diagnostics.ts 的存储统计同一做法），不让平台模块反过来依赖转化模块

export const MAINTENANCE_SCAN_MAX_OBJECTS = 200_000
export const MAINTENANCE_SWEEP_MAX_DELETES = 10_000
export const MAINTENANCE_SAMPLE_LIMIT = 20
// 登记不到这么久的记录不参与「对象缺失」的判断：它的对象可能是在这次列举开始之后才写进去的
export const RECORD_SETTLE_MS = 10 * 60 * 1000
const RECORDS_PAGE = 5000
const SWEEP_BATCH = 500
const DAY_MS = 86_400_000

export type StorageOrphanSample = { key: string; size: number; lastModified: string }

export type StorageScanReport = {
  backend: 's3' | 'local'
  bucket: string
  scannedAt: string
  truncated: boolean
  maxObjects: number
  objects: number
  objectBytes: number
  records: number
  recordBytes: number
  otherBucketRecords: number
  orphanObjects: number
  orphanBytes: number
  graceDays: number
  // 过了宽限期、回收时会删的
  reclaimableObjects: number
  reclaimableBytes: number
  // 还在宽限期里的孤儿对象（个数 = orphanObjects − reclaimableObjects）
  missingObjects: number
  sizeMismatch: number
  oldestOrphanAt: string | null
  newestOrphanAt: string | null
  byType: StorageTypeBreakdown[]
}

export type StorageSweepReport = {
  deleted: number
  deletedBytes: number
  failedDeletes: number
  firstError: string | null
  // 这一轮看到、但因为还在宽限期里没动的
  skippedInGrace: number
  // 回收之后还剩的孤儿对象（宽限期里的 + 这一轮没删完的）
  remainingOrphans: number
  // 过了宽限期的比这一轮能删的多：下一轮接着删
  capped: boolean
  maxDeletes: number
}

export type StorageMaintenanceSamples = {
  orphans: StorageOrphanSample[]
  missing: Array<{ id: string; storageKey: string; originalFilename: string | null }>
  sizeMismatch: SizeMismatch[]
  swept: string[]
}

export type StorageReconcileResult = {
  scan: StorageScanReport
  sweep: StorageSweepReport | null
  samples: StorageMaintenanceSamples
}

type RecordRow = StoredFileRow

const loadRecordRows = async (): Promise<RecordRow[]> => {
  const pool = getDbPool()
  const rows: RecordRow[] = []
  // size 是 numeric：驱动取回来是字符串，转成 float8 才是数字（比较大小、累加字节数都靠它是数字）
  const select = `SELECT id, storage_key AS "storageKey", size::float8 AS "size", bucket, original_filename AS "originalFilename", created_at AS "recordedAt"
                    FROM stored_files`
  let after: string | null = null
  // 按主键翻页读，一次读不完时分几批
  for (;;) {
    // 游标显式标类型：不标的话 TypeScript 会顺着循环去推（page → after → cursor → page），推不出来
    const cursor: string | null = after
    const page: { rows: RecordRow[] } = cursor
      ? await pool.query<RecordRow>(`${select} WHERE id > $1::uuid ORDER BY id LIMIT $2`, [cursor, RECORDS_PAGE])
      : await pool.query<RecordRow>(`${select} ORDER BY id LIMIT $1`, [RECORDS_PAGE])
    rows.push(...page.rows)
    if (page.rows.length < RECORDS_PAGE) break
    after = page.rows[page.rows.length - 1].id
  }
  return rows
}

const compareSizeDesc = (a: ListedObject, b: ListedObject) => b.size - a.size || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
const iso = (value: Date) => value.toISOString()

// 过了宽限期的界线（毫秒时间戳）：对象的写入时间早于它才可回收。宽限期按整天算
export const reclaimCutoff = (now: Date, graceDays: number) => now.getTime() - Math.max(0, Math.floor(graceDays)) * DAY_MS

// 回收给定清单里的孤儿对象：每一批删之前按存储键再核一次文件库（第四道保险），有记录的键不删；
// raw/ 前缀之外的键也不删（第一道保险在删除点再守一次：清单由调用方算好传进来，这里不替它担保前缀）。
// 清单由 reconcileStorage 算好传入；单独拿出来是为了「删前复核」能被确定性地验证——把一个有记录的键塞进清单，它必须被拦下。
// 返回删了多少、多少字节与实际删掉的键（样例用）
export const sweepOrphanObjects = async (options: {
  backend: StorageBackend
  targets: ListedObject[]
}): Promise<{ deleted: number; deletedBytes: number; failedDeletes: number; firstError: string | null; sweptKeys: string[] }> => {
  const outcome = { deleted: 0, deletedBytes: 0, failedDeletes: 0, firstError: null as string | null, sweptKeys: [] as string[] }
  const pool = getDbPool()
  for (let at = 0; at < options.targets.length; at += SWEEP_BATCH) {
    const batch = options.targets.slice(at, at + SWEEP_BATCH)
    const referenced = new Set(
      (
        await pool.query<{ storage_key: string }>('SELECT storage_key FROM stored_files WHERE storage_key = ANY($1::text[])', [batch.map((object) => object.key)])
      ).rows.map((row) => row.storage_key),
    )
    const sizeOf = new Map(batch.map((object) => [object.key, object.size]))
    const keys = batch.map((object) => object.key).filter((key) => key.startsWith(RAW_PREFIX) && !referenced.has(key))
    const result = await deleteObjects(options.backend.bucket, keys)
    const bytesOf = (list: string[]) => list.reduce((sum, key) => sum + (sizeOf.get(key) ?? 0), 0)
    outcome.deleted += result.deleted
    outcome.deletedBytes += bytesOf(keys) - bytesOf(result.failedKeys)
    outcome.failedDeletes += result.failed
    outcome.firstError ??= result.firstError
    if (result.deleted > 0) outcome.sweptKeys.push(...keys)
  }
  return outcome
}

export const reconcileStorage = async (options: {
  now: Date
  graceDays: number
  sweep: boolean
  maxObjects?: number
  maxDeletes?: number
}): Promise<StorageReconcileResult> => {
  const { now } = options
  const graceDays = Math.max(0, Math.floor(options.graceDays))
  const cutoff = reclaimCutoff(now, graceDays)
  const maxObjects = Math.max(1, Math.min(options.maxObjects ?? MAINTENANCE_SCAN_MAX_OBJECTS, MAINTENANCE_SCAN_MAX_OBJECTS))

  // 第二道保险：先列对象、后读记录
  const listing = await listRawObjects({ maxObjects })
  const rows = await loadRecordRows()
  const classified = classifyStorage(listing, rows)

  // 刚登记的记录不参与「对象缺失」的判断；样例按登记时间倒序（最近登记的排在前面）
  const settledAt = now.getTime() - RECORD_SETTLE_MS
  const missing = classified.missing
    .filter((row) => !row.recordedAt || row.recordedAt.getTime() <= settledAt)
    .sort((a, b) => (b.recordedAt?.getTime() ?? 0) - (a.recordedAt?.getTime() ?? 0))

  // 第三道保险：宽限期
  const reclaimable = classified.orphans.filter((object) => object.lastModified.getTime() < cutoff)
  let oldestOrphanAt: string | null = null
  let newestOrphanAt: string | null = null
  for (const object of classified.orphans) {
    if (oldestOrphanAt === null || object.lastModified.toISOString() < oldestOrphanAt) oldestOrphanAt = object.lastModified.toISOString()
    if (newestOrphanAt === null || object.lastModified.toISOString() > newestOrphanAt) newestOrphanAt = object.lastModified.toISOString()
  }
  const scan: StorageScanReport = {
    backend: listing.backend,
    bucket: listing.bucket,
    scannedAt: iso(now),
    truncated: listing.truncated,
    maxObjects,
    objects: classified.objects,
    objectBytes: classified.objectBytes,
    records: classified.records,
    recordBytes: classified.recordBytes,
    otherBucketRecords: classified.otherBucketRecords,
    orphanObjects: classified.orphans.length,
    orphanBytes: classified.orphans.reduce((sum, object) => sum + object.size, 0),
    graceDays,
    reclaimableObjects: reclaimable.length,
    reclaimableBytes: reclaimable.reduce((sum, object) => sum + object.size, 0),
    missingObjects: missing.length,
    sizeMismatch: classified.sizeMismatch.length,
    oldestOrphanAt,
    newestOrphanAt,
    byType: classified.byType,
  }
  const samples: StorageMaintenanceSamples = {
    orphans: [...classified.orphans].sort(compareSizeDesc).slice(0, MAINTENANCE_SAMPLE_LIMIT).map((object) => ({ key: object.key, size: object.size, lastModified: iso(object.lastModified) })),
    missing: missing.slice(0, MAINTENANCE_SAMPLE_LIMIT).map((row) => ({ id: row.id, storageKey: row.storageKey, originalFilename: row.originalFilename })),
    sizeMismatch: classified.sizeMismatch.slice(0, MAINTENANCE_SAMPLE_LIMIT),
    swept: [],
  }
  if (!options.sweep) return { scan, sweep: null, samples }

  // 第四道保险在 sweepOrphanObjects 里：删之前按存储键再核一次文件库
  const maxDeletes = Math.max(0, Math.min(options.maxDeletes ?? MAINTENANCE_SWEEP_MAX_DELETES, MAINTENANCE_SWEEP_MAX_DELETES))
  const targets = reclaimable.slice(0, maxDeletes)
  const outcome = await sweepOrphanObjects({ backend: listing, targets })
  const sweep: StorageSweepReport = {
    deleted: outcome.deleted,
    deletedBytes: outcome.deletedBytes,
    failedDeletes: outcome.failedDeletes,
    firstError: outcome.firstError,
    skippedInGrace: classified.orphans.length - reclaimable.length,
    remainingOrphans: classified.orphans.length - outcome.deleted,
    capped: reclaimable.length > maxDeletes,
    maxDeletes,
  }
  samples.swept = outcome.sweptKeys.slice(0, MAINTENANCE_SAMPLE_LIMIT)
  return { scan, sweep, samples }
}

// 当前的存储位置（后台的数据维护页在没扫描过时也要显示看的是哪个桶、哪个目录）
export const describeStorageBackend = () => {
  const backend = currentStorageBackend()
  return { backend: backend.backend, bucket: backend.bucket }
}

