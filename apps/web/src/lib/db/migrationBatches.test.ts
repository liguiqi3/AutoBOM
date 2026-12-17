import { describe, expect, it } from 'vitest'

import { nextMigrationBatch } from './migrationBatches'

// 开发库的真实形状：批次 1、2 里的迁移名有日期前缀与字母开头的两种，批次 3 是之后新增的（日期前缀）
const row = (id: string, name: string, batch: number) => ({ id, name, batch })
const before = [
  row('a', '20260915_171949', 1),
  row('b', '20261127_040500_roles_as_data', 2),
  row('c', 'add-trgm-indexes', 2),
  row('d', 'sanitize-audit-secrets', 2),
  row('e', '20261127_120000_import_job_rollback', 3),
]

describe('迁移批次的整理', () => {
  it('新增的迁移落进了已有的批次（适配器按迁移名取批次号的毛病）：改到此前最大的批次加一', () => {
    const after = [...before, row('f', '20261129_030000_review_queue', 3), row('g', '20261129_030100_review_queue_data', 3)]
    expect(nextMigrationBatch(before, after)).toEqual({ ids: ['f', 'g'], batch: 4 })
  })

  it('适配器给的批次号本来就对时不调整', () => {
    const after = [...before, row('f', '20261129_030000_review_queue', 4), row('g', '20261129_030100_review_queue_data', 4)]
    expect(nextMigrationBatch(before, after)).toBeNull()
  })

  it('全新库上的第一批：此前没有任何迁移时归入批次 1', () => {
    const after = [row('a', '20260915_171949', 1), row('b', 'add-trgm-indexes', 1)]
    expect(nextMigrationBatch([], after)).toBeNull()
    const misplaced = [row('a', '20260915_171949', 0), row('b', 'add-trgm-indexes', 0)]
    expect(nextMigrationBatch([], misplaced)).toEqual({ ids: ['a', 'b'], batch: 1 })
  })

  it('这一次没有新增迁移时什么都不做', () => {
    expect(nextMigrationBatch(before, before)).toBeNull()
  })

  it('开发模式下推送结构写的那一行（批次 -1）不计入最大批次，也不去改它', () => {
    const withDev = [...before, row('x', 'dev', -1)]
    const after = [...withDev, row('f', '20261129_030000_review_queue', 3)]
    expect(nextMigrationBatch(withDev, after)).toEqual({ ids: ['f'], batch: 4 })
    const onlyDev = [row('a', '20260915_171949', 1)]
    expect(nextMigrationBatch(onlyDev, [...onlyDev, row('x', 'dev', -1)])).toBeNull()
  })
})
