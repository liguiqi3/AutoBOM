import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Payload } from 'payload'

import {
  applyRowDecisions,
  computeReuseRate,
  countRefdes,
  listMaterialIdsByReuse,
  listMaterialUsageEvents,
  loadMaterialUsageProjects,
  loadMaterialUsageStats,
  loadMaterialUsageSummary,
  loadReuseCountsOfMaterials,
  memoryWatermarkStore,
  usageCustomerScope,
  type CurrentDecisionRow,
  type SqlClient,
} from './usage'
import { buildUsageMockEvents } from './usageMock'

// 物料复用统计（清单第 196 节，需求 R3）的纯逻辑：位号计数、复用率算法、同步的比对与日志、mock 的确定性。
// 涉及数据库的整条链路在 tests/int/materialUsage.int.spec.ts 里对着真实库跑；
// 这里用替身连接核对 SQL 调用（applyRowDecisions 注入连接、读侧替换连接池，都不连库）

// 读侧服务从连接池取连接：换成记录调用的替身（不连库），把每条 SQL 与参数登记下来核对占位符
const db = vi.hoisted(() => ({
  queries: [] as Array<{ text: string; values?: unknown[] }>,
  rowsFor: null as null | ((text: string) => Array<Record<string, unknown>>),
}))

vi.mock('@/lib/db/pool', () => ({
  getDbPool: () => ({
    connect: async () => ({
      query: async (text: string, values?: unknown[]) => {
        db.queries.push({ text, values })
        return { rows: db.rowsFor ? db.rowsFor(text) : [] }
      },
      release: () => undefined,
    }),
  }),
}))

const row = (overrides: Partial<CurrentDecisionRow> = {}): CurrentDecisionRow => ({
  row_id: 'row-1',
  bom_file_id: 'bom-1',
  customer_id: 'customer-1',
  qty: 4,
  refdes: 'C1,C2 C3;C4',
  current_status: 'confirmed',
  project_id: 'project-1',
  project_name: '项目A',
  material_id: 'mat-1',
  reviewed_at: new Date('2026-12-01T08:00:00Z'),
  ...overrides,})

// 记录 SQL 调用的替身连接：existingRows 是「现状表里已有的行」，其余语句只登记不回数据
const fakeClient = (existingRows: unknown[] = []) => {
  const calls: Array<{ text: string; values?: unknown[] }> = []
  const client: SqlClient = {
    query: async (text: string, values?: unknown[]) => {
      calls.push({ text, values })
      if (/FROM material_usages WHERE bom_row_id = ANY/.test(text)) return { rows: existingRows }
      return { rows: [] }
    },
  }
  return { client, calls }
}

describe('countRefdes：位号列按逗号 / 分号 / 空白分隔计数', () => {
  it('数出全部非空的段', () => {
    expect(countRefdes('C1,C2 C3;C4')).toBe(4)
    expect(countRefdes('R1,R1,R2')).toBe(3)
    expect(countRefdes('')).toBe(0)
    expect(countRefdes(null)).toBe(0)
    expect(countRefdes(' , ; ')).toBe(0)
  })
})

describe('computeReuseRate：复用率 = 复用的行数 ÷ 已确认物料的行数', () => {
  it('百分数保留一位小数', () => {
    expect(computeReuseRate(3, 1)).toBe(33.3)
    expect(computeReuseRate(4, 2)).toBe(50)
    expect(computeReuseRate(7, 7)).toBe(100)
  })
  it('没有已确认物料的行时是 null（界面与接口不显示）', () => {
    expect(computeReuseRate(0, 0)).toBeNull()
  })
})

describe('applyRowDecisions：同步一轮里对一批行的增 / 删 / 刷（替身连接核对 SQL）', () => {
  it('当前结论确认了料而没有现状：建现状并写一条 add 日志（数量按位号数）', async () => {
    const { client, calls } = fakeClient()
    const result = await applyRowDecisions(client, [row()], { batchId: 'batch-1', mode: 'backfill' })
    expect(result).toEqual({ added: 1, removed: 0, updated: 0 })
    const insertUsage = calls.find((call) => /INSERT INTO material_usages/.test(call.text))
    expect(insertUsage).toBeDefined()
    // material, bomFile, bomRow, customer, project, projectName, quantity, refdesCount, firstUsedAt, lastUsedAt, source
    expect(insertUsage!.values!.slice(0, 8)).toEqual(['mat-1', 'bom-1', 'row-1', 'customer-1', 'project-1', '项目A', 4, 4])
    expect(insertUsage!.values![10]).toBe('backfill')
    const insertEvent = calls.find((call) => /INSERT INTO material_usage_events/.test(call.text))
    expect(insertEvent).toBeDefined()
    // kind 在 quantity / refdesCount 之后：add
    expect(insertEvent!.values![8]).toBe('add')
    expect(insertEvent!.values![9]).toBe('backfill')
  })

  it('现状的料与当前结论一致且数据没变：一条写语句都不发（同一轮幂等）', async () => {
    const existing = [
      {
        material_id: 'mat-1',
        bom_row_id: 'row-1',
        bom_file_id: 'bom-1',
        customer_id: 'customer-1',
        project_id: 'project-1',
        project_name: '项目A',
        quantity: 4,
        refdes_count: 4,
        first_used_at: new Date('2026-01-01T00:00:00Z'),
        last_used_at: new Date('2026-12-01T08:00:00Z'),
      },
    ]
    const { client, calls } = fakeClient(existing)
    const result = await applyRowDecisions(client, [row()], { batchId: 'batch-2', mode: 'sync' })
    expect(result).toEqual({ added: 0, removed: 0, updated: 0 })
    expect(calls.filter((call) => /INSERT INTO|UPDATE material_usages|DELETE FROM material_usages/.test(call.text))).toEqual([])
  })

  it('撤销（重新打开）之后不再算用过：删现状并写一条 remove 日志', async () => {
    const existing = [
      {
        material_id: 'mat-1',
        bom_row_id: 'row-1',
        bom_file_id: 'bom-1',
        customer_id: 'customer-1',
        project_id: 'project-1',
        project_name: '项目A',
        quantity: 4,
        refdes_count: 4,
        first_used_at: new Date('2026-01-01T00:00:00Z'),
        last_used_at: new Date('2026-12-01T08:00:00Z'),
      },
    ]
    const { client, calls } = fakeClient(existing)
    // 最新一条结论是「重新打开」：selectedMaterial 为空、行回到待确认
    const reopened = row({ material_id: null, current_status: 'needs_review' })
    const result = await applyRowDecisions(client, [reopened], { batchId: 'batch-3', mode: 'sync' })
    expect(result).toEqual({ added: 0, removed: 1, updated: 0 })
    expect(calls.some((call) => /DELETE FROM material_usages/.test(call.text))).toBe(true)
    const event = calls.find((call) => /INSERT INTO material_usage_events/.test(call.text))
    expect(event!.values![8]).toBe('remove')
  })

  it('行上换绑了料：删旧建新，两条日志（remove 旧的、add 新的）', async () => {
    const existing = [
      {
        material_id: 'mat-1',
        bom_row_id: 'row-1',
        bom_file_id: 'bom-1',
        customer_id: 'customer-1',
        project_id: 'project-1',
        project_name: '项目A',
        quantity: 4,
        refdes_count: 4,
        first_used_at: new Date('2026-01-01T00:00:00Z'),
        last_used_at: new Date('2026-12-01T08:00:00Z'),
      },
    ]
    const { client, calls } = fakeClient(existing)
    const switched = row({ material_id: 'mat-2' })
    const result = await applyRowDecisions(client, [switched], { batchId: 'batch-4', mode: 'sync' })
    expect(result).toEqual({ added: 1, removed: 1, updated: 0 })
    const events = calls.filter((call) => /INSERT INTO material_usage_events/.test(call.text))
    expect(events.map((call) => call.values![8]).sort()).toEqual(['add', 'remove'])
    const deletes = calls.filter((call) => /DELETE FROM material_usages/.test(call.text))
    expect(deletes[0]!.values).toEqual(['row-1', 'mat-1'])
    const inserts = calls.filter((call) => /INSERT INTO material_usages/.test(call.text))
    expect(inserts[0]!.values![0]).toBe('mat-2')
  })

  it('行的数量变了而料没变：只刷新现状，不写日志', async () => {
    const existing = [
      {
        material_id: 'mat-1',
        bom_row_id: 'row-1',
        bom_file_id: 'bom-1',
        customer_id: 'customer-1',
        project_id: 'project-1',
        project_name: '项目A',
        quantity: 2,
        refdes_count: 4,
        first_used_at: new Date('2026-01-01T00:00:00Z'),
        last_used_at: new Date('2026-12-01T08:00:00Z'),
      },
    ]
    const { client, calls } = fakeClient(existing)
    const result = await applyRowDecisions(client, [row()], { batchId: 'batch-5', mode: 'sync' })
    expect(result).toEqual({ added: 0, removed: 0, updated: 1 })
    expect(calls.some((call) => /UPDATE material_usages/.test(call.text))).toBe(true)
    expect(calls.some((call) => /INSERT INTO material_usage_events/.test(call.text))).toBe(false)
  })

  it('当前结论不再确认任何料、行也不在已确认状态：现状跟着删掉', async () => {
    const existing = [
      {
        material_id: 'mat-1',
        bom_row_id: 'row-1',
        bom_file_id: 'bom-1',
        customer_id: 'customer-1',
        project_id: 'project-1',
        project_name: '项目A',
        quantity: 4,
        refdes_count: 4,
        first_used_at: new Date('2026-01-01T00:00:00Z'),
        last_used_at: new Date('2026-12-01T08:00:00Z'),
      },
    ]
    const { client } = fakeClient(existing)
    // 口径：selectedMaterial 非空且行处于已确认才算用过。驳回的行（latest 结论是 reject_all，selectedMaterial 为空）
    const rejected = row({ material_id: null, current_status: 'rejected' })
    const result = await applyRowDecisions(client, [rejected], { batchId: 'batch-6', mode: 'sync' })
    expect(result.removed).toBe(1)
  })

  it('只认「当前结论」：历史上有过确认、最新一条是撤销时不算（看的是最新一条，不是全部结论）', async () => {
    // 现状没有这一行（从未同步过），最新结论是撤销：什么都不建
    const { client, calls } = fakeClient([])
    const reopened = row({ material_id: null, current_status: 'needs_review' })
    const result = await applyRowDecisions(client, [reopened], { batchId: 'batch-7', mode: 'backfill' })
    expect(result).toEqual({ added: 0, removed: 0, updated: 0 })
    expect(calls.some((call) => /INSERT INTO material_usages/.test(call.text))).toBe(false)
    // 没有要写的一条语句都不发：连 BEGIN / COMMIT 也不开
    expect(calls.map((call) => call.text.trim())).toEqual([expect.stringMatching(/^SELECT/)])
  })

  it('行上有料但不在已确认状态（待复核、驳回）：不算用过——没有现状就不建，有现状就删掉', async () => {
    // 「确认了料」要同时满足两点：最新一条结论写了物料、行是已确认。只满足前一点的不算（反例）
    const fresh = fakeClient([])
    const pending = row({ material_id: 'mat-9', current_status: 'needs_review' })
    expect(await applyRowDecisions(fresh.client, [pending], { batchId: 'batch-7b', mode: 'backfill' })).toEqual({ added: 0, removed: 0, updated: 0 })
    expect(fresh.calls.some((call) => /INSERT INTO/.test(call.text))).toBe(false)

    const stale = fakeClient([
      {
        material_id: 'mat-1',
        bom_row_id: 'row-1',
        bom_file_id: 'bom-1',
        customer_id: 'customer-1',
        project_id: 'project-1',
        project_name: '项目A',
        quantity: 4,
        refdes_count: 4,
        first_used_at: new Date('2026-01-01T00:00:00Z'),
        last_used_at: new Date('2026-12-01T08:00:00Z'),
      },
    ])
    const rejected = row({ material_id: 'mat-1', current_status: 'rejected' })
    expect(await applyRowDecisions(stale.client, [rejected], { batchId: 'batch-7c', mode: 'sync' })).toEqual({ added: 0, removed: 1, updated: 0 })
    expect(stale.calls.some((call) => /'remove'/.test(call.text) || (call.values ?? []).includes('remove'))).toBe(true)
  })

  it('一批的写入包在同一个事务里：读完现状之后 BEGIN，日志写完之后 COMMIT（现状与日志要么都落、要么都不落）', async () => {
    const { client, calls } = fakeClient([])
    await applyRowDecisions(client, [row()], { batchId: 'batch-8', mode: 'backfill' })
    const texts = calls.map((call) => call.text.trim())
    expect(texts[0]).toMatch(/^SELECT/)
    expect(texts[1]).toBe('BEGIN')
    expect(texts.at(-1)).toBe('COMMIT')
    expect(texts.slice(2, -1).map((text) => text.split(/\s+/).slice(0, 3).join(' '))).toEqual([
      'INSERT INTO material_usages',
      'INSERT INTO material_usage_events',
    ])
    expect(calls.filter((call) => call.text.trim() === 'BEGIN')).toHaveLength(1)
    expect(calls.some((call) => call.text.trim() === 'ROLLBACK')).toBe(false)
  })

  it('写到一半出错：ROLLBACK 之后把错误原样抛出，这一批的现状与日志都不落', async () => {
    const { client, calls } = fakeClient([])
    const failing: SqlClient = {
      query: async (text, values) => {
        if (/INSERT INTO material_usage_events/.test(text)) throw new Error('disk full')
        return client.query(text, values)
      },
    }
    await expect(applyRowDecisions(failing, [row()], { batchId: 'batch-9', mode: 'sync' })).rejects.toThrow('disk full')
    const texts = calls.map((call) => call.text.trim())
    expect(texts.at(-1)).toBe('ROLLBACK')
    expect(texts).not.toContain('COMMIT')
  })
})

describe('buildUsageMockEvents：演示数据的确定性', () => {
  const now = new Date('2026-12-19T00:00:00Z')
  const customers = ['demo-customer-1', 'demo-customer-2', 'demo-customer-3']
  const base = {
    materialId: 'mat-1',
    bomFileId: 'bom-1',
    bomRowId: 'row-1',
    customerId: 'demo-customer-1',
    quantity: 6,
    refdesCount: 6,
  }

  it('同样的输入得到完全一样的输出（可重复运行的前提）', () => {
    const first = buildUsageMockEvents({ rows: [base], customerIds: customers, now })
    const second = buildUsageMockEvents({ rows: [base], customerIds: customers, now })
    expect(first).toEqual(second)
  })

  it('每一行现状造一条 mock 记录：kind add、source mock、时间在最近两年内且不晚于 now', () => {
    const rows = [base, { ...base, bomRowId: 'row-2', materialId: 'mat-2' }]
    const drafts = buildUsageMockEvents({ rows, customerIds: customers, now })
    expect(drafts).toHaveLength(2)
    for (const draft of drafts) {
      expect(draft.kind).toBe('add')
      expect(draft.source).toBe('mock')
      const at = Date.parse(draft.occurredAt)
      expect(at).toBeLessThanOrEqual(now.getTime())
      expect(at).toBeGreaterThan(now.getTime() - 2 * 365 * 24 * 60 * 60 * 1000)
      expect(draft.quantity).toBe(6)
      expect(draft.refdesCount).toBe(6)
    }
    // 不同的行得到不同的时刻（散列推开）；项目名都是「示例」开头的虚构名称
    expect(drafts[0]!.projectName).toContain('示例-')
    expect(drafts[1]!.projectName).toContain('示例-')
    expect(drafts[0]!.occurredAt).not.toEqual(drafts[1]!.occurredAt)
  })

  it('虚构复用的客户尽量避开这行 BOM 本来的客户；没有演示客户时一条也不造', () => {
    const drafts = buildUsageMockEvents({ rows: [base], customerIds: customers, now })
    expect(drafts[0]!.customerId).not.toBe('demo-customer-1')
    expect(buildUsageMockEvents({ rows: [base], customerIds: [], now })).toEqual([])
  })
})

describe('水位存取（内存实现，注入给同步服务）', () => {
  it('初值是 null，set 之后读得回', async () => {
    const store = memoryWatermarkStore()
    expect(await store.get()).toBeNull()
    await store.set('2026-12-19T00:00:00.000Z')
    expect(await store.get()).toBe('2026-12-19T00:00:00.000Z')
  })
})

describe('usageCustomerScope：与集合 read 策略（scoped）同一个判定的三种结果', () => {
  const reader = { id: 1, roleCode: 'material_engineer', permissions: ['materials.read'] } as const

  it('全局范围（dataScope all）不收窄；系统管理员角色同样看全部', () => {
    expect(usageCustomerScope({ ...reader, dataScope: 'all' })).toEqual({ kind: 'all' })
    expect(usageCustomerScope({ id: 1, roleCode: 'admin', dataScope: 'all' })).toEqual({ kind: 'all' })
  })

  it('客户范围受限给出客户清单（关系给对象或 ID 都认），SQL 里按它收窄', () => {
    expect(usageCustomerScope({ ...reader, dataScope: 'customers', accessibleCustomers: ['c1', 'c2'] })).toEqual({
      kind: 'customers',
      customerIds: ['c1', 'c2'],
    })
    expect(usageCustomerScope({ ...reader, dataScope: 'customers', accessibleCustomers: [{ id: 'c1' }] })).toEqual({
      kind: 'customers',
      customerIds: ['c1'],
    })
  })

  it('own 范围、空的客户清单、缺账号都是拒绝：使用数据什么都不给', () => {
    expect(usageCustomerScope({ ...reader, dataScope: 'own' })).toEqual({ kind: 'deny' })
    expect(usageCustomerScope({ ...reader, dataScope: 'customers', accessibleCustomers: [] })).toEqual({ kind: 'deny' })
    expect(usageCustomerScope({ ...reader, dataScope: null })).toEqual({ kind: 'deny' })
    expect(usageCustomerScope(null)).toEqual({ kind: 'deny' })
  })
})

describe('读侧查询的占位符与参数一一对应（替身连接池，不连库）', () => {
  const payload = null as unknown as Payload
  const materialId = '00000000-0000-4000-8000-000000000001'
  // 全局范围与客户范围受限两种调用人：受限账号的 SQL 里范围条件占 $2，最容易暴露分页占位符写死不重排的问题
  const allUser = { id: 1, roleCode: 'material_engineer', dataScope: 'all' } as const
  const scopedUser = { id: 2, roleCode: 'material_engineer', dataScope: 'customers', accessibleCustomers: ['c1', 'c2'] } as const

  beforeEach(() => {
    db.queries = []
    // 按语句形状回数据：计数语句给非零计数（项目列表在总数为 0 时不发明细查询），明细语句给一行能映射的数据，其余回空
    db.rowsFor = (text) => {
      if (/SELECT count\(\*\) AS count/.test(text)) return [{ count: '6' }]
      if (/GROUP BY u\.customer_id, c\.name, u\.project_name/.test(text)) {
        return [
          {
            customer_id: 'c1',
            customer_name: '示例客户',
            project_name: '示例项目',
            bom_count: '2',
            first_used_at: new Date('2026-01-01T00:00:00Z'),
            last_used_at: new Date('2026-12-01T00:00:00Z'),
          },
        ]
      }
      return []
    }
  })

  // 一条 SQL 的占位符编号要从 1 起连续、最大编号与参数个数一致；没有占位符的语句不应带参数。
  // 可选的范围条件占掉 $2 之后，后面的 LIMIT / OFFSET 若不跟着重排，这里就会红
  const expectPlaceholdersMatchParams = (call: { text: string; values?: unknown[] }) => {
    const numbers = [...call.text.matchAll(/\$(\d+)/g)].map((match) => Number(match[1]))
    const params = call.values ?? []
    if (numbers.length === 0) {
      expect(params, `没有占位符的语句不应带参数：${call.text}`).toEqual([])
      return
    }
    const max = Math.max(...numbers)
    expect(new Set(numbers), `占位符编号应从 1 起连续：${call.text}`).toEqual(new Set(Array.from({ length: max }, (_, index) => index + 1)))
    expect(max, `占位符最大编号应与参数个数一致：${call.text}`).toBe(params.length)
  }

  const expectEveryQueryWellFormed = () => {
    expect(db.queries.length).toBeGreaterThan(0)
    for (const call of db.queries) expectPlaceholdersMatchParams(call)
  }

  it('客户范围受限的项目列表明细查询：范围条件占 $2，LIMIT / OFFSET 顺延为 $3 / $4', async () => {
    await loadMaterialUsageProjects(payload, materialId, { page: 2, limit: 10 }, scopedUser)
    expectEveryQueryWellFormed()
    const detail = db.queries.find((call) => /GROUP BY u\.customer_id, c\.name, u\.project_name/.test(call.text))!
    expect(detail.text).toContain('u.customer_id = ANY($2)')
    expect(detail.text).toContain('LIMIT $3 OFFSET $4')
    // 占位符与实参按位对应：物料 ID、客户清单、limit、offset
    expect(detail.values).toEqual([materialId, ['c1', 'c2'], 10, 10])
  })

  it('全局范围的项目列表明细查询：没有范围条件，LIMIT / OFFSET 是 $2 / $3', async () => {
    await loadMaterialUsageProjects(payload, materialId, { page: 2, limit: 10 }, allUser)
    expectEveryQueryWellFormed()
    const detail = db.queries.find((call) => /GROUP BY u\.customer_id, c\.name, u\.project_name/.test(call.text))!
    expect(detail.text).not.toContain('ANY(')
    expect(detail.text).toContain('LIMIT $2 OFFSET $3')
    expect(detail.values).toEqual([materialId, 10, 10])
  })

  it('使用日志明细查询同口径：受限账号的范围条件占 $2、分页顺延；全局账号没有范围条件', async () => {
    await listMaterialUsageEvents(payload, materialId, { page: 2, limit: 20 }, scopedUser)
    expectEveryQueryWellFormed()
    const scopedDetail = db.queries.find((call) => /ORDER BY e\.occurred_at DESC/.test(call.text))!
    expect(scopedDetail.text).toContain('e.customer_id = ANY($2)')
    expect(scopedDetail.text).toContain('LIMIT $3 OFFSET $4')
    expect(scopedDetail.values).toEqual([materialId, ['c1', 'c2'], 20, 20])

    db.queries = []
    await listMaterialUsageEvents(payload, materialId, { page: 2, limit: 20 }, allUser)
    expectEveryQueryWellFormed()
    const detail = db.queries.find((call) => /ORDER BY e\.occurred_at DESC/.test(call.text))!
    expect(detail.text).not.toContain('ANY(')
    expect(detail.text).toContain('LIMIT $2 OFFSET $3')
    expect(detail.values).toEqual([materialId, 20, 20])
  })

  it('其余读侧查询（总览、复用次数、按复用排序、统计）两种入参下每条 SQL 都对得上', async () => {
    for (const user of [allUser, scopedUser]) {
      db.queries = []
      await loadMaterialUsageSummary(payload, materialId, user)
      await loadReuseCountsOfMaterials(payload, [materialId], user)
      await listMaterialIdsByReuse(payload, { q: '示例' }, { page: 1, limit: 20 }, user)
      // 统计的 customerId 要是 UUID（不是 UUID 的直接回零统计、一条查询都不发，这里核不到 SQL）
      await loadMaterialUsageStats(payload, { customerId: '00000000-0000-4000-8000-000000000002' }, user)
      expectEveryQueryWellFormed()
      // 范围条件要真的落进每一条读侧查询（不只是占位符对得上）：受限账号的几条查询里各有一条带客户清单的条件，全局账号一条都没有
      const texts = db.queries.map((call) => call.text.replace(/\s+/g, ' '))
      const scopedPatterns = [
        /FROM material_usages WHERE material_id = \$1 AND customer_id = ANY\(\$2\)/, // 总览
        /WHERE material_id = ANY\(\$1\) AND customer_id = ANY\(\$2\)/, // 复用次数
        /FROM material_usages WHERE customer_id = ANY\(\$2\)/, // 按复用排序（关键字占 $1）
        /WHERE u\.customer_id = \$1 AND u\.customer_id = ANY\(\$2\)/, // 统计（按客户筛占 $1）
        /WHERE used_rows\.customer_id = ANY\(\$2\)/, // 按客户的复用率
      ]
      for (const pattern of scopedPatterns) {
        expect(texts.some((text) => pattern.test(text)), `${user.dataScope}：查询里带不带范围条件 ${pattern}`).toBe(user === scopedUser)
      }
    }
  })
})
