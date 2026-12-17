// @vitest-environment node
import { CreateBucketCommand, DeleteBucketCommand, DeleteObjectCommand, HeadBucketCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { pruneObjectsNotInBackup } from '@/lib/backup'
import { getObjectBuffer, isS3Configured, putObject } from '@/lib/storage/objectStorage'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

// 原始文件（BOM、导出结果等）的存取，两种模式各验证一遍：
//   本地回退  没配置 S3 时落在 LOCAL_STORAGE_ROOT 目录下
//   S3        配置了 S3_ENDPOINT 时走真实的 S3 兼容服务（CI 里是 RustFS 服务容器；本地可用 docker compose 起一套）
// 存储模块在每次调用时读取环境变量，所以用例可以现场切换模式。
// S3 用例写入配置里的存储桶，键名带唯一前缀，结束后删除
const marker = `int-storage-${Date.now().toString(36)}`
const content = Buffer.from(`AutoBOM 存储验证 ${marker}\n`.repeat(50))

describe('对象存储：本地回退', () => {
  let root = ''

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'autobom-storage-'))
    // 清掉进程里可能存在的 S3 配置，强制走本地回退
    for (const key of ['S3_ENDPOINT', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY']) vi.stubEnv(key, '')
    vi.stubEnv('LOCAL_STORAGE_ROOT', root)
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })

  it('未配置 S3 时落到本地目录，读回的内容一致', async () => {
    expect(isS3Configured()).toBe(false)
    const stored = await putObject({ type: 'bom', originalFilename: '客户 BOM.xlsx', buffer: content, contentType: 'application/octet-stream' })

    expect(stored).toMatchObject({ storage: 'local', bucket: 'local', filename: '客户 BOM.xlsx', size: content.byteLength })
    // 对象键规范：raw/{类型}/{年}/{月}/{日}/{sha256}-{文件名}
    expect(stored.storageKey).toMatch(/^raw\/bom\/\d{4}\/\d{2}\/\d{2}\/[0-9a-f]{64}-客户 BOM\.xlsx$/)
    expect(await readFile(path.join(root, ...stored.storageKey.split('/')))).toEqual(content)
    expect(await getObjectBuffer(stored.bucket, stored.storageKey)).toEqual(content)
  })

  it('文件名里的路径被清掉，不能写到目录之外', async () => {
    const stored = await putObject({ type: 'export', originalFilename: '..\\..\\报告\\导出结果.xlsx', buffer: content, contentType: '' })
    expect(stored.filename).toBe('导出结果.xlsx')
    expect(stored.storageKey).toMatch(/^raw\/export\/\d{4}\/\d{2}\/\d{2}\/[0-9a-f]{64}-导出结果\.xlsx$/)
  })

  it('越界的对象键被拒绝', async () => {
    await expect(getObjectBuffer('local', '../../../etc/passwd')).rejects.toThrow('非法的对象存储 key')
  })
})

describe.skipIf(!isS3Configured())('对象存储：S3 兼容服务（配置了 S3_* 时执行）', () => {
  const bucket = process.env.S3_BUCKET || 'autobom'
  // 客户端在收集用例时就建好，用的是进程里真实的 S3 配置
  const client = new S3Client({
    region: process.env.S3_REGION || 'us-east-1',
    endpoint: process.env.S3_ENDPOINT,
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE !== 'false',
    credentials: { accessKeyId: process.env.S3_ACCESS_KEY_ID!, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY! },
  })
  const keys: string[] = []

  // 存储桶应当已经存在（CI 与 docker compose 里由建桶步骤负责）；这里兜底建一次，便于对着自备的 S3 服务单独跑
  beforeAll(async () => {
    try {
      await client.send(new HeadBucketCommand({ Bucket: bucket }))
    } catch (error) {
      if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode !== 404) throw error
      await client.send(new CreateBucketCommand({ Bucket: bucket }))
    }
  })

  afterAll(async () => {
    for (const Key of keys) await client.send(new DeleteObjectCommand({ Bucket: bucket, Key })).catch(() => undefined)
    client.destroy()
  })

  it('写入后读回的内容一致，键名里的中文与空格保持原样', async () => {
    const stored = await putObject({
      type: 'bom',
      originalFilename: `${marker} 客户 BOM 导出.xlsx`,
      buffer: content,
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    })
    keys.push(stored.storageKey)

    // 对象键规范：raw/{类型}/{年}/{月}/{日}/{sha256}-{文件名}
    expect(stored.storageKey).toMatch(new RegExp(`^raw/bom/\\d{4}/\\d{2}/\\d{2}/[0-9a-f]{64}-${marker} 客户 BOM 导出\\.xlsx$`))
    expect(stored).toMatchObject({ storage: 's3', bucket, size: content.byteLength })
    expect(await getObjectBuffer(stored.bucket, stored.storageKey)).toEqual(content)
  })

  it('大文件分片上传后内容一致', async () => {
    // 超过 SDK 的单次上传阈值（5 MB），走分片上传
    const big = Buffer.alloc(6 * 1024 * 1024 + 123, 7)
    big.write(marker)
    const stored = await putObject({ type: 'export', originalFilename: `${marker}-big.xlsx`, buffer: big, contentType: 'application/octet-stream' })
    keys.push(stored.storageKey)

    expect((await getObjectBuffer(stored.bucket, stored.storageKey)).equals(big)).toBe(true)
  })

  it('读取不存在的键时报明确的错误', async () => {
    await expect(getObjectBuffer(bucket, `raw/bom/1999/01/01/${marker}-missing.xlsx`)).rejects.toMatchObject({ name: 'NoSuchKey' })
  })
})

describe.skipIf(!isS3Configured())('备份恢复的清理：只删不在备份包里的 raw/ 对象（配置了 S3_* 时执行）', () => {
  // 在单独的测试桶里做：清理会删掉桶里 raw/ 下所有不在清单里的对象，对着共用的桶做会删到别的用例的文件
  const bucket = `autobom-prune-${Date.now().toString(36)}`
  const client = new S3Client({
    region: process.env.S3_REGION || 'us-east-1',
    endpoint: process.env.S3_ENDPOINT,
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE !== 'false',
    credentials: { accessKeyId: process.env.S3_ACCESS_KEY_ID!, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY! },
  })
  const body = Buffer.from(`AutoBOM prune ${Date.now().toString(36)}`)
  const keptKey = 'raw/bom/2026/12/03/kept.xlsx'
  const visitorKey = 'raw/bom/2026/12/03/aaa-visitor-upload.xlsx'
  const outsideKey = 'exports/outside-raw.txt'

  beforeAll(async () => {
    // 应用从 S3_BUCKET 读桶名：把它指到测试桶
    vi.stubEnv('S3_BUCKET', bucket)
    await client.send(new CreateBucketCommand({ Bucket: bucket }))
    for (const Key of [keptKey, visitorKey, outsideKey]) await client.send(new PutObjectCommand({ Bucket: bucket, Key, Body: body }))
  }, 30_000)

  afterAll(async () => {
    const listed = await client.send(new ListObjectsV2Command({ Bucket: bucket }))
    for (const item of listed.Contents ?? []) {
      if (item.Key) await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: item.Key })).catch(() => undefined)
    }
    await client.send(new DeleteBucketCommand({ Bucket: bucket })).catch(() => undefined)
    client.destroy()
    vi.unstubAllEnvs()
  }, 30_000)

  it('备份包里的对象与 raw/ 之外的对象留着，不在备份包里的 raw/ 对象删掉', async () => {
    const result = await pruneObjectsNotInBackup({ keepKeys: [keptKey] })
    expect(result).toEqual({
      backend: 's3',
      listed: 2,
      truncated: false,
      candidates: 1,
      candidateBytes: body.byteLength,
      deleted: 1,
      deletedBytes: body.byteLength,
      failedDeletes: 0,
      firstError: null,
    })

    const head = (Key: string) => client.send(new HeadObjectCommand({ Bucket: bucket, Key }))
    await expect(head(keptKey)).resolves.toMatchObject({ ContentLength: body.byteLength })
    await expect(head(visitorKey)).rejects.toMatchObject({ name: 'NotFound' })
    await expect(head(outsideKey)).resolves.toMatchObject({ ContentLength: body.byteLength })
  })
})
