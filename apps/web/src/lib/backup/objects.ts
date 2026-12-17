import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'

import { deleteObjects, getLocalStorageRoot, isS3Configured, listRawObjects, RAW_PREFIX } from '@/lib/storage/objectStorage'

import { safeRelativeObjectKey, type BackupObjectEntry } from './manifest'

const DEFAULT_BUCKET = 'autobom'
const LOCAL_BUCKET = 'local'

const createBackupS3Client = () =>
  new S3Client({
    region: process.env.S3_REGION || 'us-east-1',
    endpoint: process.env.S3_ENDPOINT,
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE !== 'false',
    credentials: {
      accessKeyId: process.env.S3_ACCESS_KEY_ID!,
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,
    },
  })

const walkLocalFiles = async (rootDir: string, relPrefix = ''): Promise<string[]> => {
  if (!existsSync(rootDir)) return []
  const dir = relPrefix ? path.join(rootDir, ...relPrefix.split('/')) : rootDir
  const entries = await readdir(dir, { withFileTypes: true })
  const out: string[] = []
  for (const entry of entries) {
    const key = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      out.push(...(await walkLocalFiles(rootDir, key)))
    } else if (entry.isFile()) {
      out.push(key)
    }
  }
  return out
}

export type ExportObjectsResult = {
  backend: 's3' | 'local'
  bucket: string
  endpoint: string
  objects: BackupObjectEntry[]
  totalBytes: number
  missingInStorage: string[]
}

// 导出当前存储后端（S3/RustFS 或本地目录）中的全部对象到 <targetDir>/<key>，并对照 stored_files 列出缺失项
export const exportAllObjects = async (input: {
  targetDir: string
  referencedKeys: string[]
  localRootOverride?: string
}): Promise<ExportObjectsResult> => {
  const useS3 = isS3Configured() && !input.localRootOverride
  const objects: BackupObjectEntry[] = []
  let totalBytes = 0

  if (useS3) {
    const client = createBackupS3Client()
    const bucket = process.env.S3_BUCKET || DEFAULT_BUCKET
    const endpoint = String(process.env.S3_ENDPOINT)
    const keys: string[] = []
    let continuationToken: string | undefined

    do {
      const page = await client.send(
        new ListObjectsV2Command({ Bucket: bucket, ContinuationToken: continuationToken }),
      )
      for (const item of page.Contents ?? []) {
        if (item.Key && !item.Key.endsWith('/')) keys.push(item.Key)
      }
      continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined
    } while (continuationToken)

    keys.sort()
    for (const key of keys) {
      const segments = safeRelativeObjectKey(key)
      const res = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }))
      if (!res.Body) continue
      const buf = Buffer.from(await res.Body.transformToByteArray())
      const sha256 = createHash('sha256').update(buf).digest('hex')
      const dest = path.join(input.targetDir, ...segments)
      await mkdir(path.dirname(dest), { recursive: true })
      await writeFile(dest, buf)
      objects.push({ key, size: buf.byteLength, sha256 })
      totalBytes += buf.byteLength
    }

    const exported = new Set(objects.map((o) => o.key))
    const missingInStorage = input.referencedKeys.filter((k) => !exported.has(k)).sort()
    return { backend: 's3', bucket, endpoint, objects, totalBytes, missingInStorage }
  }

  const rootDir = input.localRootOverride ? path.resolve(input.localRootOverride) : getLocalStorageRoot()
  const keys = (await walkLocalFiles(rootDir)).sort()
  for (const key of keys) {
    const segments = safeRelativeObjectKey(key)
    const src = path.join(rootDir, ...segments)
    const buf = await readFile(src)
    const sha256 = createHash('sha256').update(buf).digest('hex')
    const dest = path.join(input.targetDir, ...segments)
    await mkdir(path.dirname(dest), { recursive: true })
    await writeFile(dest, buf)
    objects.push({ key, size: buf.byteLength, sha256 })
    totalBytes += buf.byteLength
  }

  const exported = new Set(objects.map((o) => o.key))
  const missingInStorage = input.referencedKeys.filter((k) => !exported.has(k)).sort()
  return { backend: 'local', bucket: LOCAL_BUCKET, endpoint: rootDir, objects, totalBytes, missingInStorage }
}

// 将备份包里的对象按原 key 还原到当前存储后端（S3/RustFS 或本地目录）
export const restoreAllObjects = async (input: {
  sourceDir: string
  objects: BackupObjectEntry[]
  localRootOverride?: string
}): Promise<{ restoredCount: number; restoredBytes: number; backend: 's3' | 'local' }> => {
  const useS3 = isS3Configured() && !input.localRootOverride
  let restoredBytes = 0

  if (useS3) {
    const client = createBackupS3Client()
    const bucket = process.env.S3_BUCKET || DEFAULT_BUCKET
    for (const item of input.objects) {
      const segments = safeRelativeObjectKey(item.key)
      const buf = await readFile(path.join(input.sourceDir, ...segments))
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: item.key, Body: buf }))
      restoredBytes += buf.byteLength
    }
    return { restoredCount: input.objects.length, restoredBytes, backend: 's3' }
  }

  const rootDir = input.localRootOverride ? path.resolve(input.localRootOverride) : getLocalStorageRoot()
  await mkdir(rootDir, { recursive: true })
  for (const item of input.objects) {
    const segments = safeRelativeObjectKey(item.key)
    const buf = await readFile(path.join(input.sourceDir, ...segments))
    const dest = path.join(rootDir, ...segments)
    await mkdir(path.dirname(dest), { recursive: true })
    await writeFile(dest, buf)
    restoredBytes += buf.byteLength
  }
  return { restoredCount: input.objects.length, restoredBytes, backend: 'local' }
}

// 清理时最多列这么多对象：到了这个数说明没列完，这一步不下结论、也不删
export const PRUNE_MAX_OBJECTS = 200_000

export type PruneObjectsResult = {
  backend: 's3' | 'local'
  // 当前存储位置 raw/ 前缀下列到了多少对象
  listed: number
  // 列到了上限、没有列完：这时不删
  truncated: boolean
  // 不在备份包里的对象（没列完时只算列到的那一部分）
  candidates: number
  candidateBytes: number
  deleted: number
  deletedBytes: number
  failedDeletes: number
  firstError: string | null
}

// 恢复之后清掉不在备份包里的 raw/ 对象（--prune-objects，演示数据重置用）。
// 备份包里的键就是恢复后的文件库里登记的键，「不在备份包里」等于「恢复之后没有人引用」。三道保险：
//   1. 只看 AutoBOM 自己写对象的 raw/ 前缀，只看恢复时写入的这一个存储位置；raw/ 之外的对象不动；
//   2. 对象列不完（到了上限）就不删：清单不全时「不在备份包里」这个结论不可靠；
//   3. 只在恢复与逐表核对都通过之后由调用方执行（见 service.ts 的 restoreBackup）。
// 备份之后上传的文件会被删掉、找不回来，所以它是可选的；恢复要停着应用做，正在上传的文件这时也在删除之列。
// 数据维护台的回收有宽限期（上传是「先写对象、后登记记录」），刚上传的文件它不删，所以恢复到初始状态不能靠它收尾
export const pruneObjectsNotInBackup = async (input: {
  keepKeys: string[]
  localRootOverride?: string
  maxObjects?: number
  dryRun?: boolean
}): Promise<PruneObjectsResult> => {
  const maxObjects = Math.max(1, Math.min(input.maxObjects ?? PRUNE_MAX_OBJECTS, PRUNE_MAX_OBJECTS))
  const useS3 = isS3Configured() && !input.localRootOverride
  const keep = new Set(input.keepKeys)
  const result: PruneObjectsResult = {
    backend: useS3 ? 's3' : 'local',
    listed: 0,
    truncated: false,
    candidates: 0,
    candidateBytes: 0,
    deleted: 0,
    deletedBytes: 0,
    failedDeletes: 0,
    firstError: null,
  }

  // 列出当前存储位置 raw/ 下的对象（和恢复写入的是同一个位置）。本地目录先收集再按键排序，截断的位置才和 S3 一致
  const objects: Array<{ key: string; size: number }> = []
  let bucket = LOCAL_BUCKET
  if (useS3) {
    const listing = await listRawObjects({ maxObjects })
    bucket = listing.bucket
    objects.push(...listing.objects)
    result.truncated = listing.truncated
  } else {
    const rootDir = path.resolve(input.localRootOverride ?? getLocalStorageRoot())
    const rawDir = path.join(rootDir, ...RAW_PREFIX.split('/').filter(Boolean))
    const keys = existsSync(rawDir) ? (await walkLocalFiles(rootDir, RAW_PREFIX.replace(/\/$/, ''))).sort() : []
    result.truncated = keys.length > maxObjects
    for (const key of keys.slice(0, maxObjects)) {
      objects.push({ key, size: (await stat(path.join(rootDir, ...safeRelativeObjectKey(key)))).size })
    }
  }
  result.listed = objects.length

  const extra = objects.filter((object) => !keep.has(object.key))
  result.candidates = extra.length
  result.candidateBytes = extra.reduce((sum, object) => sum + object.size, 0)
  if (input.dryRun || result.truncated || extra.length === 0) return result

  if (!useS3) {
    const rootDir = path.resolve(input.localRootOverride ?? getLocalStorageRoot())
    for (const object of extra) {
      try {
        await rm(path.join(rootDir, ...safeRelativeObjectKey(object.key)), { force: true })
        result.deleted += 1
        result.deletedBytes += object.size
      } catch (error) {
        result.failedDeletes += 1
        result.firstError ??= error instanceof Error ? error.message : String(error)
      }
    }
    return result
  }

  const outcome = await deleteObjects(bucket, extra.map((object) => object.key))
  const failedKeys = new Set(outcome.failedKeys)
  result.deleted = outcome.deleted
  result.deletedBytes = extra.reduce((sum, object) => sum + (failedKeys.has(object.key) ? 0 : object.size), 0)
  result.failedDeletes = outcome.failed
  result.firstError = outcome.firstError
  return result
}
