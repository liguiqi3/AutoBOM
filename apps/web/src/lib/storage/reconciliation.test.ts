import { describe, expect, it } from 'vitest'

import { classifyStorage, typeOfStorageKey } from './reconciliation'
import type { ListedObject } from './objectStorage'

// 存储对账的纯函数部分：对象与记录摆在一起怎么分类。四个口径——对得上、孤儿对象、对象缺失、大小不一致——
// 以及「别的存储位置上的记录不参与比较」

const at = (minutesAgo: number) => new Date(Date.UTC(2026, 11, 5, 10, 0, 0) - minutesAgo * 60_000)
const object = (key: string, size: number, minutesAgo = 60): ListedObject => ({ key, size, lastModified: at(minutesAgo) })
const record = (id: string, storageKey: string, size: number | null, bucket: string | null = 'autobom') => ({ id, storageKey, size, bucket, originalFilename: `${id}.xlsx` })

describe('typeOfStorageKey', () => {
  it('raw/{type}/… 取前缀里的那一段；别的前缀或形状归到 unknown', () => {
    expect(typeOfStorageKey('raw/export/2026/12/05/abc-结果.xlsx')).toBe('export')
    expect(typeOfStorageKey('raw/bom/2026/12/05/abc-BOARD.xlsx')).toBe('bom')
    expect(typeOfStorageKey('raw/materials/x.bin')).toBe('materials')
    expect(typeOfStorageKey('media/2026/12/05/photo.png')).toBe('unknown')
    expect(typeOfStorageKey('raw/Export/2026/x.xlsx')).toBe('unknown')
    expect(typeOfStorageKey('raw/')).toBe('unknown')
  })
})

describe('classifyStorage', () => {
  it('对象与记录一一对应、大小一致：没有孤儿、没有缺失', () => {
    const result = classifyStorage(
      { bucket: 'autobom', objects: [object('raw/export/2026/12/05/a.xlsx', 10), object('raw/bom/2026/12/05/b.xlsx', 20)] },
      [record('r1', 'raw/export/2026/12/05/a.xlsx', 10), record('r2', 'raw/bom/2026/12/05/b.xlsx', 20)],
    )
    expect(result).toMatchObject({ objects: 2, objectBytes: 30, records: 2, recordBytes: 30, otherBucketRecords: 0 })
    expect(result.orphans).toEqual([])
    expect(result.missing).toEqual([])
    expect(result.sizeMismatch).toEqual([])
    expect(result.byType).toEqual([
      { type: 'bom', objects: 1, bytes: 20, orphanObjects: 0, orphanBytes: 0 },
      { type: 'export', objects: 1, bytes: 10, orphanObjects: 0, orphanBytes: 0 },
    ])
  })

  it('对象在、记录没有：孤儿对象，按来源计入分布', () => {
    const result = classifyStorage(
      { bucket: 'autobom', objects: [object('raw/export/2026/12/05/a.xlsx', 10), object('raw/export/2026/12/05/orphan.xlsx', 7), object('raw/rules/x.json', 3)] },
      [record('r1', 'raw/export/2026/12/05/a.xlsx', 10)],
    )
    expect(result.orphans.map((entry) => entry.key)).toEqual(['raw/export/2026/12/05/orphan.xlsx', 'raw/rules/x.json'])
    expect(result.byType).toEqual([
      { type: 'export', objects: 2, bytes: 17, orphanObjects: 1, orphanBytes: 7 },
      { type: 'rules', objects: 1, bytes: 3, orphanObjects: 1, orphanBytes: 3 },
    ])
  })

  it('记录在、对象没有：对象缺失；大小对不上单独列出', () => {
    const result = classifyStorage(
      { bucket: 'autobom', objects: [object('raw/export/2026/12/05/a.xlsx', 12)] },
      [record('r1', 'raw/export/2026/12/05/a.xlsx', 10), record('r2', 'raw/bom/2026/12/05/gone.xlsx', 99)],
    )
    expect(result.missing.map((row) => row.id)).toEqual(['r2'])
    expect(result.sizeMismatch).toEqual([{ id: 'r1', storageKey: 'raw/export/2026/12/05/a.xlsx', originalFilename: 'r1.xlsx', recordSize: 10, objectSize: 12 }])
    expect(result.records).toBe(2)
  })

  it('别的存储位置上的记录不参与比较：不计缺失，它的键也不替对象作保', () => {
    const result = classifyStorage(
      { bucket: 'autobom', objects: [object('raw/bom/2026/12/05/local-only.xlsx', 5)] },
      [record('r1', 'raw/bom/2026/12/05/local-only.xlsx', 5, 'local'), record('r2', 'raw/bom/2026/12/05/elsewhere.xlsx', 5, 'other-bucket')],
    )
    expect(result.otherBucketRecords).toBe(2)
    expect(result.records).toBe(0)
    expect(result.missing).toEqual([])
    // 这条记录在别的位置上：当前这个存储位置里的同名对象没有记录，是孤儿
    expect(result.orphans.map((entry) => entry.key)).toEqual(['raw/bom/2026/12/05/local-only.xlsx'])
  })

  it('记录没有登记大小时不判大小不一致', () => {
    const result = classifyStorage({ bucket: 'autobom', objects: [object('raw/bom/x', 5)] }, [record('r1', 'raw/bom/x', null)])
    expect(result.sizeMismatch).toEqual([])
    expect(result.missing).toEqual([])
  })

  it('两边都是空的', () => {
    expect(classifyStorage({ bucket: 'autobom', objects: [] }, [])).toMatchObject({ objects: 0, objectBytes: 0, records: 0, orphans: [], missing: [] })
    expect(classifyStorage({ bucket: 'autobom', objects: [] }, []).byType).toEqual([])
  })
})
