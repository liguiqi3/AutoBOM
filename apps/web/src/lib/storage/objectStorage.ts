import { createHash } from 'crypto'
import { existsSync } from 'fs'
import { mkdir, readdir, readFile, rm, stat as fsStat, writeFile } from 'fs/promises'
import path from 'path'

import { DeleteObjectCommand, DeleteObjectsCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'

export type StoredObjectType = 'bom' | 'materials' | 'truth' | 'rules' | 'export' | 'prices' | 'customers' | 'avatar'

export type PutObjectInput = {
  type: StoredObjectType
  originalFilename: string
  buffer: Buffer
  contentType: string
}

export type StoredObject = {
  filename: string
  storageKey: string
  bucket: string
  size: number
  sha256: string
  storage: 's3' | 'local'
}

const DEFAULT_BUCKET = 'autobom'
const LOCAL_BUCKET = 'local'

// AutoBOM 自己写进对象存储的对象都在这个前缀下（putObject → buildStorageKey）。桶里别的前缀不是它写的，对账与回收一概不看
export const RAW_PREFIX = 'raw/'

// 与 /api/health 的 S3 探测保持一致：三项环境变量齐全才启用 S3，否则降级本地文件系统
export const isS3Configured = () =>
  Boolean(process.env.S3_ENDPOINT && process.env.S3_ACCESS_KEY_ID && process.env.S3_SECRET_ACCESS_KEY)

let s3Client: S3Client | null = null

const getS3Client = () => {
  if (!s3Client) {
    s3Client = new S3Client({
      region: process.env.S3_REGION || 'us-east-1',
      endpoint: process.env.S3_ENDPOINT,
      forcePathStyle: process.env.S3_FORCE_PATH_STYLE !== 'false',
      credentials: {
        accessKeyId: process.env.S3_ACCESS_KEY_ID!,
        secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,
      },
    })
  }
  return s3Client
}

const getS3Bucket = () => process.env.S3_BUCKET || DEFAULT_BUCKET

// 本地回退模式的根目录：<仓库根>/storage/objects；可用 LOCAL_STORAGE_ROOT 覆盖
export const getLocalStorageRoot = () => {
  if (process.env.LOCAL_STORAGE_ROOT) return path.resolve(process.env.LOCAL_STORAGE_ROOT)
  let current = process.cwd()
  for (let depth = 0; depth < 8; depth += 1) {
    if (existsSync(path.join(current, 'pnpm-workspace.yaml'))) {
      return path.join(current, 'storage', 'objects')
    }
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return path.join(process.cwd(), 'storage', 'objects')
}

// 清洗文件名用于对象 Key：保留中文与常见符号，剔除路径分隔符与控制字符。
// 只取最后一段：Windows 浏览器上传的文件名可能带着反斜杠路径（..\..\报告\导出结果.xlsx），先把反斜杠当成路径分隔符——
// Linux 上 path.basename 不认反斜杠，整串会被当成文件名、反斜杠换成下划线（持续集成里的用例抓到：.._.._报告_导出结果.xlsx）
const sanitizeFilename = (filename: string) => {
  const base = path.posix.basename(filename.trim().replace(/\\/g, '/')) || 'unnamed'
  const cleaned = base.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
  return cleaned.slice(0, 180) || 'unnamed'
}

// 对象存储路径规范：raw/{type}/{yyyy}/{mm}/{dd}/{sha256}-{filename}
export const buildStorageKey = (type: StoredObjectType, sha256: string, filename: string) => {
  const now = new Date()
  const yyyy = String(now.getFullYear()).padStart(4, '0')
  const mm = String(now.getMonth() + 1).padStart(2, '0')
  const dd = String(now.getDate()).padStart(2, '0')
  return `raw/${type}/${yyyy}/${mm}/${dd}/${sha256}-${filename}`
}

export const putObject = async (input: PutObjectInput): Promise<StoredObject> => {
  const sha256 = createHash('sha256').update(input.buffer).digest('hex')
  const filename = sanitizeFilename(input.originalFilename)
  const storageKey = buildStorageKey(input.type, sha256, filename)
  const size = input.buffer.byteLength

  if (isS3Configured()) {
    const bucket = getS3Bucket()
    await getS3Client().send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: storageKey,
        Body: input.buffer,
        ContentType: input.contentType || 'application/octet-stream',
      }),
    )
    return { filename, storageKey, bucket, size, sha256, storage: 's3' }
  }

  const target = path.join(getLocalStorageRoot(), ...storageKey.split('/'))
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, input.buffer)
  return { filename, storageKey, bucket: LOCAL_BUCKET, size, sha256, storage: 'local' }
}

// 本地回退模式下校验 key 不越过根目录，避免路径穿越
const resolveLocalObjectPath = (storageKey: string) => {
  const root = getLocalStorageRoot()
  const target = path.resolve(root, ...storageKey.split('/'))
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new Error(`非法的对象存储 key：${storageKey}`)
  }
  return target
}

export const getObjectBuffer = async (bucket: string, storageKey: string): Promise<Buffer> => {
  if (isS3Configured()) {
    const result = await getS3Client().send(
      new GetObjectCommand({ Bucket: bucket || getS3Bucket(), Key: storageKey }),
    )
    const body = result.Body
    if (!body) throw new Error(`对象存储中找不到文件：${storageKey}`)
    const bytes = await body.transformToByteArray()
    return Buffer.from(bytes)
  }

  return readFile(resolveLocalObjectPath(storageKey))
}

// 对象不在了（文件库里有记录、对象存储里没有这个键）：S3 回 NoSuchKey（RustFS 上有的调用回的是 NotFound），
// 本地回退模式是文件系统的 ENOENT。只认这几种——网络、凭据、权限的错不算，那些按意外错误处理。
// 读取的调用方用它把「对象不在了」回成一句看得懂的说明，不回 SDK 或文件系统的原文
export const isObjectMissingError = (error: unknown): boolean => {
  if (typeof error !== 'object' || error === null) return false
  const candidate = error as { name?: unknown; code?: unknown }
  return candidate.name === 'NoSuchKey' || candidate.name === 'NotFound' || candidate.name === 'NoSuchBucket' || candidate.code === 'ENOENT'
}

// 删除对象存储里的一个对象。本地回退模式下文件不存在时视为成功。
// 删除文件库的记录时调用：一条记录对应一个对象（存储键唯一），记录没了对象就是垃圾
export const deleteObject = async (bucket: string, storageKey: string): Promise<void> => {
  if (isS3Configured()) {
    await getS3Client().send(new DeleteObjectCommand({ Bucket: bucket || getS3Bucket(), Key: storageKey }))
    return
  }
  await rm(resolveLocalObjectPath(storageKey), { force: true })
}

export type StorageBackend = { backend: 's3' | 'local'; bucket: string }

// 现在用的是哪个存储位置：配了 S3 就是配置里的桶，否则是本地目录（文件库里这类记录的 bucket 记为 local）
export const currentStorageBackend = (): StorageBackend =>
  isS3Configured() ? { backend: 's3', bucket: getS3Bucket() } : { backend: 'local', bucket: LOCAL_BUCKET }

export type ListedObject = { key: string; size: number; lastModified: Date }

export type RawObjectListing = StorageBackend & {
  objects: ListedObject[]
  // 对象太多、这一轮没列完（到了 maxObjects）就停在这里：结论只覆盖列到的部分
  truncated: boolean
}

const S3_PAGE_SIZE = 1000

const walkLocal = async (dir: string, prefix: string, out: ListedObject[]): Promise<void> => {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) await walkLocal(full, `${prefix}${entry.name}/`, out)
    else if (entry.isFile()) {
      const info = await fsStat(full)
      out.push({ key: `${prefix}${entry.name}`, size: info.size, lastModified: info.mtime })
    }
  }
}

// 列出 raw/ 前缀下的对象（数据维护的存储对账用）。只列、不读内容；最多列 maxObjects 个。
// S3 按键的字典序分页返回；本地目录先收集再按键排序，两边截断的位置才一致
export const listRawObjects = async (options: { maxObjects: number }): Promise<RawObjectListing> => {
  const maxObjects = Math.max(1, options.maxObjects)
  if (!isS3Configured()) {
    const objects: ListedObject[] = []
    await walkLocal(path.join(getLocalStorageRoot(), ...RAW_PREFIX.split('/').filter(Boolean)), RAW_PREFIX, objects)
    objects.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    const truncated = objects.length > maxObjects
    return { ...currentStorageBackend(), objects: truncated ? objects.slice(0, maxObjects) : objects, truncated }
  }

  const bucket = getS3Bucket()
  const objects: ListedObject[] = []
  let continuationToken: string | undefined
  let truncated = false
  while (objects.length < maxObjects) {
    const page = await getS3Client().send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: RAW_PREFIX,
        MaxKeys: Math.min(S3_PAGE_SIZE, maxObjects - objects.length),
        ContinuationToken: continuationToken,
      }),
    )
    for (const item of page.Contents ?? []) {
      if (item.Key && typeof item.Size === 'number' && item.LastModified) {
        objects.push({ key: item.Key, size: item.Size, lastModified: item.LastModified })
      }
    }
    if (!page.IsTruncated || !page.NextContinuationToken) break
    continuationToken = page.NextContinuationToken
    truncated = objects.length >= maxObjects
  }
  return { backend: 's3', bucket, objects, truncated }
}

// failedKeys：没删掉的那些键（本地模式直接记；S3 的批量删除会把出错的条目带回来）
export type DeleteObjectsResult = { deleted: number; failed: number; failedKeys: string[]; firstError: string | null }

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 500)

// 批量删除对象（数据维护回收孤儿对象用）。S3 一次请求最多删 1000 个，本地目录逐个删、文件不存在视为成功。
// 返回删掉了几个、几个没删掉：没删掉的下一轮再试，不让整轮维护停下来
export const deleteObjects = async (bucket: string, keys: string[]): Promise<DeleteObjectsResult> => {
  const result: DeleteObjectsResult = { deleted: 0, failed: 0, failedKeys: [], firstError: null }
  if (keys.length === 0) return result

  if (!isS3Configured()) {
    for (const key of keys) {
      try {
        await rm(resolveLocalObjectPath(key), { force: true })
        result.deleted += 1
      } catch (error) {
        result.failed += 1
        result.failedKeys.push(key)
        result.firstError ??= errorText(error)
      }
    }
    return result
  }

  for (let at = 0; at < keys.length; at += S3_PAGE_SIZE) {
    const chunk = keys.slice(at, at + S3_PAGE_SIZE)
    try {
      const response = await getS3Client().send(
        new DeleteObjectsCommand({ Bucket: bucket || getS3Bucket(), Delete: { Objects: chunk.map((Key) => ({ Key })), Quiet: true } }),
      )
      const errors = response.Errors ?? []
      result.deleted += chunk.length - errors.length
      // S3 没带回出错条目的键时，按这一批都失败处理，宁可多报
      const failedKeys = errors.map((item) => item.Key ?? '').filter(Boolean)
      result.failedKeys.push(...(failedKeys.length === errors.length ? failedKeys : chunk))
      result.failed += errors.length
      result.firstError ??= errors[0]?.Message ?? null
    } catch (error) {
      result.failed += chunk.length
      result.failedKeys.push(...chunk)
      result.firstError ??= errorText(error)
    }
  }
  return result
}
