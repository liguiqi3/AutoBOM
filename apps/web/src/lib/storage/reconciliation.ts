import { RAW_PREFIX, type ListedObject, type RawObjectListing } from './objectStorage'

// 存储对账的纯函数部分（数据维护，平台蓝图 4.10）：把「对象存储里列出来的对象」与「文件库里的记录」摆在一起比，
// 分成四类。不碰数据库、不碰对象存储，两边的输入由调用方取好后传进来，所以可以单独测。
//   对得上      对象与记录一一对应，大小一致
//   孤儿对象    对象在、文件库里没有这个键的记录——上传之后没来得及登记、或者记录被删了对象没跟着删。回收的就是这一类
//   对象缺失    记录在、对象存储里没有这个键——只报告，不替调用方猜该怎么处理（多半要从备份恢复）
//   大小不一致  记录与对象都在，但字节数对不上——只报告
// 只有「记录所在的存储位置」与这次列出来的一致才比：另一套存储里的记录（比如切到 S3 之前留下的本地文件）在这里看不到对象，不算缺失

export type StoredFileRow = {
  id: string
  storageKey: string
  size: number | null
  bucket: string | null
  originalFilename: string | null
  // 记录是什么时候登记的：刚登记的记录可能晚于这次列举，调用方不把它算成「对象缺失」。这里不参与分类
  recordedAt?: Date | null
}

export type SizeMismatch = {
  id: string
  storageKey: string
  originalFilename: string | null
  recordSize: number
  objectSize: number
}

export type StorageTypeBreakdown = {
  type: string
  objects: number
  bytes: number
  orphanObjects: number
  orphanBytes: number
}

export type StorageClassification = {
  objects: number
  objectBytes: number
  // 这次列出来的存储位置上有记录的条数；别的存储位置上的记录只计数
  records: number
  recordBytes: number
  otherBucketRecords: number
  orphans: ListedObject[]
  missing: StoredFileRow[]
  sizeMismatch: SizeMismatch[]
  byType: StorageTypeBreakdown[]
}

// 键的前缀是哪一类来源：raw/export/… → export。不在 raw/ 前缀下、或者不是 raw/{type}/… 这个形状的归到 unknown
export const typeOfStorageKey = (key: string): string => {
  if (!key.startsWith(RAW_PREFIX)) return 'unknown'
  const type = key.slice(RAW_PREFIX.length).split('/')[0] || ''
  return /^[a-z]+$/.test(type) ? type : 'unknown'
}

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

export const classifyStorage = (listing: Pick<RawObjectListing, 'objects' | 'bucket'>, rows: StoredFileRow[]): StorageClassification => {
  const objectByKey = new Map<string, ListedObject>()
  const breakdown = new Map<string, StorageTypeBreakdown>()
  let objectBytes = 0
  for (const object of listing.objects) {
    objectByKey.set(object.key, object)
    objectBytes += object.size
    const type = typeOfStorageKey(object.key)
    const row = breakdown.get(type) ?? { type, objects: 0, bytes: 0, orphanObjects: 0, orphanBytes: 0 }
    row.objects += 1
    row.bytes += object.size
    breakdown.set(type, row)
  }

  // 同一个存储位置上有记录的键：对象有记录就不是孤儿
  const recordKeys = new Set<string>()
  const missing: StoredFileRow[] = []
  const sizeMismatch: SizeMismatch[] = []
  let recordCount = 0
  let recordBytes = 0
  let otherBucketRecords = 0
  for (const row of rows) {
    if (row.bucket !== listing.bucket) {
      otherBucketRecords += 1
      continue
    }
    recordKeys.add(row.storageKey)
    recordCount += 1
    recordBytes += row.size ?? 0
    const object = objectByKey.get(row.storageKey)
    if (!object) missing.push(row)
    else if (row.size !== null && row.size !== object.size) {
      sizeMismatch.push({
        id: row.id,
        storageKey: row.storageKey,
        originalFilename: row.originalFilename,
        recordSize: row.size,
        objectSize: object.size,
      })
    }
  }

  const orphans: ListedObject[] = []
  for (const object of listing.objects) {
    if (recordKeys.has(object.key)) continue
    orphans.push(object)
    const row = breakdown.get(typeOfStorageKey(object.key))
    if (row) {
      row.orphanObjects += 1
      row.orphanBytes += object.size
    }
  }

  return {
    objects: listing.objects.length,
    objectBytes,
    records: recordCount,
    recordBytes,
    otherBucketRecords,
    orphans,
    missing,
    sizeMismatch,
    byType: [...breakdown.values()].sort((a, b) => compareText(a.type, b.type)),
  }
}
