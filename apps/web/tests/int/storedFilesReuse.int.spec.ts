// @vitest-environment node
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { deleteObject, getObjectBuffer } from '@/lib/storage/objectStorage'
import { ensureStoredFileRecord } from '@/lib/storage/storedFiles'
import { createBomConversionExport } from '@/modules/bom'
import { withFrozenClock } from '../helpers/frozenClock'

// 文件库（stored-files）的登记入口（真实数据库 + 环境变量配置的对象存储：本地回退或 S3）：
// 对象存储 key 由 sha256 + 文件名 + 日期决定，而 storageKey 唯一。同一天写入内容与文件名都相同的对象会命中同一个 key——
// 导出就是这样：工作簿里带着创建时间（精确到秒），同一秒内、内容相同的两次导出字节完全相同。
// 登记入口先按 key 查、有就复用；两处同时登记同一个 key 时后到的取回先到的那条。用例自建的记录与对象按 ID、按键清理

describe('文件库登记：同一个存储键复用同一条记录', () => {
  let payload: Payload
  const marker = `sfr-${Date.now().toString(36)}`
  const storedIds: string[] = []
  const objects: Array<{ bucket: string; storageKey: string }> = []

  beforeAll(async () => {
    payload = await getPayload({ config })
  })

  afterAll(async () => {
    // 对象按存储键删（这些键只有本用例在用），记录按 ID 删
    for (const object of objects) await deleteObject(object.bucket, object.storageKey).catch(() => undefined)
    const pool = getDbPool()
    await pool.query('DELETE FROM audit_logs WHERE target_id = ANY($1::text[])', [storedIds])
    await pool.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [storedIds])
  })

  const input = (suffix: string, overrides: Partial<Parameters<typeof ensureStoredFileRecord>[1]> = {}) => ({
    storageKey: `int/${marker}-${suffix}.bin`,
    filename: `${marker}-${suffix}.bin`,
    originalFilename: `${marker}-${suffix}.bin`,
    mimeType: 'application/octet-stream',
    size: 16,
    sha256: `${marker}-${suffix}`,
    bucket: 'int',
    sourceType: 'export' as const,
    ...overrides,
  })

  const record = async (id: string) => payload.findByID({ collection: 'stored-files', id, depth: 0, overrideAccess: true }).catch(() => null)

  const rowsWithKey = async (storageKey: string) =>
    (await getDbPool().query<{ id: string }>('SELECT id FROM stored_files WHERE storage_key = $1', [storageKey])).rows

  it('同一个键登记两次拿到同一条记录：不新建、不报错，先登记的内容不变', async () => {
    const first = await ensureStoredFileRecord(payload, input('same', { originalFilename: '第一份.xlsx' }))
    storedIds.push(String(first.id))
    const second = await ensureStoredFileRecord(payload, input('same', { originalFilename: '第二份.xlsx', size: 32 }))
    expect(String(second.id)).toBe(String(first.id))
    expect(await record(String(first.id))).toMatchObject({ originalFilename: '第一份.xlsx', size: 16 })
    expect(await rowsWithKey(input('same').storageKey)).toHaveLength(1)
  })

  it('两处同时登记同一个键：后到的取回先到的那条，两边拿到同一条记录', async () => {
    // 把交错摆成确定的顺序：两边都先查过（都查不到）之后才允许第一条新建——
    // 不摆的话这一对调用多半被串行化（后一边查的时候先一边已经建好），走不到「新建撞上唯一约束再取回」那一步
    // Payload 把 Local API 的方法挂在实例自己身上（不在原型上）：还原时把原来的函数原样赋回去，不能 delete
    const patch = payload as unknown as { find: unknown; create: unknown }
    const originalFind = payload.find
    const originalCreate = payload.create
    let finds = 0
    let release = () => undefined as void
    const bothLooked = new Promise<void>((resolve) => {
      release = resolve
    })
    patch.find = async (args: Record<string, unknown>) => {
      const result = await originalFind(args as never)
      finds += 1
      if (finds >= 2) release()
      return result
    }
    patch.create = async (args: Record<string, unknown>) => {
      if (finds < 2) await bothLooked
      return originalCreate(args as never)
    }
    const [a, b] = await Promise.all([ensureStoredFileRecord(payload, input('race')), ensureStoredFileRecord(payload, input('race'))]).finally(() => {
      patch.find = originalFind
      patch.create = originalCreate
    })
    storedIds.push(String(a.id), String(b.id))
    expect(String(a.id)).toBe(String(b.id))
    expect(await rowsWithKey(input('race').storageKey)).toHaveLength(1)
  })

  it('键不同就是两条记录', async () => {
    const a = await ensureStoredFileRecord(payload, input('key-a'))
    const b = await ensureStoredFileRecord(payload, input('key-b'))
    storedIds.push(String(a.id), String(b.id))
    expect(String(a.id)).not.toBe(String(b.id))
    expect(await rowsWithKey(input('key-a').storageKey)).toHaveLength(1)
    expect(await rowsWithKey(input('key-b').storageKey)).toHaveLength(1)
  })

  it('BOM 转化导出：同一秒内、内容相同的两次导出复用同一条记录，对象还在', async () => {
    // 冻住时间：工作簿里的创建时间与压缩包条目的时间都不再走，两次导出逐字节相同（时刻取「现在」，原因见 withFrozenClock）
    await withFrozenClock(new Date(), async () => {
      const exportInput = {
        bomFile: { id: `${marker}-bom`, versionLabel: `${marker}-BOARD-V1.xlsx` },
        rows: [
          { id: `${marker}-row-1`, rowNo: 1, rawData: { 序号: 1 }, customerPartNumber: 'C1', manufacturerPN: 'MPN-1', description: '电阻 10k 0603', qty: 10, refdes: 'R1,R2', normalizedData: {}, currentStatus: 'matched' },
          { id: `${marker}-row-2`, rowNo: 2, rawData: { 序号: 2 }, customerPartNumber: 'C2', manufacturerPN: 'MPN-2', description: '电容 100nF 0402', qty: 4, refdes: 'C1', normalizedData: {}, currentStatus: 'needs_review' },
        ],
        candidatesByRow: new Map(),
        customerName: `${marker}-客户`,
      }
      const first = await createBomConversionExport(payload, exportInput)
      storedIds.push(String(first.id))
      const second = await createBomConversionExport(payload, exportInput)
      expect(String(second.id)).toBe(String(first.id))

      const doc = await record(String(first.id))
      expect(doc?.sourceType).toBe('export')
      objects.push({ bucket: doc!.bucket, storageKey: doc!.storageKey })
      // 第二次写覆盖的是同一个键：对象读得回来，大小与记录一致
      const bytes = await getObjectBuffer(doc!.bucket, doc!.storageKey)
      expect(bytes.byteLength).toBe(doc!.size)
      expect(await rowsWithKey(doc!.storageKey)).toHaveLength(1)
    })
  })
})
