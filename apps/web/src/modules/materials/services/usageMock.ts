import type { Payload } from 'payload'

import { getDbPool } from '@/lib/db/pool'

import { type UsageSource, countRefdes } from './usage'

// 演示数据（清单第 196 节，需求 R3）：对演示库（虚构客户 + 示例 BOM）当前用到的物料里入选的那一部分，造几次虚构的「别的项目里的复用」。
// 只写 material-usage-events（source = mock）：复用次数与项目数这些统计口径数的是现状（material-usages），mock 不掺进去；
// 复用率的「在这份 BOM 首次导入之前、别的项目已经用过」按日志的历史判断，演示库靠它让复用率看得见。
// 入选与否只看物料（见 isMockReusedMaterial），约四成入选：每一只都造的话，演示库上每份 BOM 的复用率都是 100%，看不出这个指标在分辨什么。
// 可重复运行：按 (material, bomFile, bomRow, source) 去重，已有的不重复写；库里已有、这一轮不再造的（物料不再入选，或现状已经不在）
// 撤掉——mock 日志是从现状推导出来的演示数据，撤的时候只按主键删 source = mock 的行，别的日志不动。
// 全部由确定性散列推导——同样的数据再跑一遍，得到的时刻与项目名完全一样（services/usage.test.ts 里有确定性的用例）。
// 只针对演示库：客户范围按编号 DEMO- 前缀圈（seed:demo 建的演示客户都是这个前缀），别的库跑它一个事件也不会写。

// 虚构的项目名：全部是「示例」风格的编造名称，不像真实项目。数据（不跟界面语言走）
const MOCK_PROJECT_NAMES = [
  '示例-智能温控器',
  '示例-车载充电模块',
  '示例-工业网关',
  '示例-无线传感节点',
  '示例-电源适配板',
  '示例-显示控制板',
  '示例-电机驱动器',
  '示例-环境监测仪',
  '示例-蓝牙音箱',
  '示例-路由器主板',
  '示例-电子墨水屏驱动',
  '示例-门禁控制板',
]

// FNV-1a 32 位散列：把记录的 ID 变成稳定的伪随机数（不引依赖、跨平台一致）
const hashOf = (value: string): number => {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

// 入选比例（百分数）：一批物料里大约这么多比例的物料被当作「别的项目用过」
const MOCK_REUSE_PERCENT = 40

// 这只料要不要给它造虚构的复用：只看物料 ID——同一只料在几份 BOM 里要么都造、要么都不造（像「常被复用的料」）
export const isMockReusedMaterial = (materialId: string): boolean => hashOf(`${materialId}|mock-reuse`) % 100 < MOCK_REUSE_PERCENT

export type UsageMockRow = {
  materialId: string
  bomFileId: string
  bomRowId: string
  // 这行 BOM 本来的客户：造出来的虚构复用尽量落在别的客户名下（同一个客户也可以有别的项目）
  customerId: string | null
  quantity: number | null
  refdesCount: number
}

export type UsageMockEventDraft = {
  materialId: string
  bomFileId: string
  bomRowId: string
  customerId: string | null
  projectName: string
  quantity: number | null
  refdesCount: number
  kind: 'add'
  source: UsageSource
  occurredAt: string
}

// 确定性地造 mock 事件：入选物料在演示库里的每一行现状一条（同一行再确认也不会多造——去重键就是 (material, bomFile, bomRow, source)）；
// 没入选的物料一条也不造。
// 时间散布在最近两年内（不含今天）；项目名与客户按 ID 的散列挑，同样的输入得到同样的输出
export const buildUsageMockEvents = (input: { rows: UsageMockRow[]; customerIds: string[]; now: Date }): UsageMockEventDraft[] => {
  const { rows, customerIds, now } = input
  if (customerIds.length === 0) return []
  const TWO_YEARS_MS = 2 * 365 * 24 * 60 * 60 * 1000
  const ONE_DAY_MS = 24 * 60 * 60 * 1000
  return rows.filter((row) => isMockReusedMaterial(row.materialId)).map((row) => {
    const base = `${row.materialId}|${row.bomFileId}|${row.bomRowId}`
    const first = hashOf(base)
    // 客户尽量避开这行 BOM 本来的客户：只有一个演示客户时只能落它名下
    let index = first % customerIds.length
    if (customerIds[index] === row.customerId && customerIds.length > 1) index = (index + 1) % customerIds.length
    const projectName = MOCK_PROJECT_NAMES[hashOf(`${base}|project`) % MOCK_PROJECT_NAMES.length]!
    const occurredAt = new Date(now.getTime() - ((first % (TWO_YEARS_MS - ONE_DAY_MS)) + ONE_DAY_MS))
    return {
      materialId: row.materialId,
      bomFileId: row.bomFileId,
      bomRowId: row.bomRowId,
      customerId: customerIds[index]!,
      projectName,
      quantity: row.quantity,
      refdesCount: row.refdesCount,
      kind: 'add',
      source: 'mock',
      occurredAt: occurredAt.toISOString(),
    }
  })
}

// 找出演示库的现状（演示客户名下、示例 BOM 用到的料），把还没有 mock 记录的那些补上，把这一轮不再造的撤掉。
// 返回拟造、写入与撤掉的条数
export const applyUsageMock = async (
  payload: Payload,
  { now = new Date() }: { now?: Date } = {},
): Promise<{ drafted: number; inserted: number; removed: number }> => {
  void payload
  const client = await getDbPool().connect()
  try {
    const customers = await client.query<{ id: string }>(`SELECT id FROM customers WHERE code LIKE 'DEMO-%' ORDER BY id`)
    // 没有演示客户：这一步与这个库无关，什么都不动
    if (customers.rows.length === 0) return { drafted: 0, inserted: 0, removed: 0 }
    const usages = await client.query<{
      material_id: string
      bom_file_id: string
      bom_row_id: string
      customer_id: string | null
      quantity: number | string | null
      refdes: string | null
    }>(
      `SELECT u.material_id, u.bom_file_id, u.bom_row_id, u.customer_id, u.quantity, r.refdes
       FROM material_usages u
       JOIN bom_files bf ON bf.id = u.bom_file_id
       JOIN customers c ON c.id = bf.customer_id
       LEFT JOIN bom_rows r ON r.id = u.bom_row_id
       WHERE c.code LIKE 'DEMO-%'`,
    )
    // 现状为空时不提前返回：这一轮一条也不造，库里原有的 mock 记录就都该撤掉
    // 位号数按行上的位号列现数：现状里的 refdes_count 是同步时的快照，行改过之后以行为准
    const rows: UsageMockRow[] = usages.rows.map((row) => ({
      materialId: row.material_id,
      bomFileId: row.bom_file_id,
      bomRowId: row.bom_row_id,
      customerId: row.customer_id,
      quantity: row.quantity === null ? null : Number(row.quantity),
      refdesCount: countRefdes(row.refdes),
    }))
    const drafts = buildUsageMockEvents({ rows, customerIds: customers.rows.map((row) => row.id), now })
    // 去重：这只料 + 这份 BOM + 这一行已经有 mock 记录的不重复写
    const keyOf = (materialId: string, bomFileId: string, bomRowId: string | null) => `${materialId}|${bomFileId}|${bomRowId ?? ''}`
    const existing = await client.query<{ id: string; material_id: string; bom_file_id: string; bom_row_id: string | null }>(
      `SELECT id, material_id, bom_file_id, bom_row_id FROM material_usage_events WHERE source = 'mock'`,
    )
    const existingKeys = new Set(existing.rows.map((row) => keyOf(row.material_id, row.bom_file_id, row.bom_row_id)))
    const fresh = drafts.filter((draft) => !existingKeys.has(keyOf(draft.materialId, draft.bomFileId, draft.bomRowId)))
    for (const draft of fresh) {
      await client.query(
        `INSERT INTO material_usage_events
           (material_id, bom_file_id, bom_row_id, customer_id, project_name, quantity, refdes_count, kind, source, occurred_at, sync_batch)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'add', 'mock', $8, 'mock')`,
        [
          draft.materialId,
          draft.bomFileId,
          draft.bomRowId,
          draft.customerId,
          draft.projectName,
          draft.quantity,
          draft.refdesCount,
          new Date(draft.occurredAt),
        ],
      )
    }
    // 撤掉：库里已有、这一轮没有再造的（物料按新的规则不再入选，或这一行现状已经不在）。
    // 只按主键删、删的时候再核一遍来源；清理 SQL 只按主键（按别的条件批量删曾险些删光一张表）
    const draftKeys = new Set(drafts.map((draft) => keyOf(draft.materialId, draft.bomFileId, draft.bomRowId)))
    const stale = existing.rows.filter((row) => !draftKeys.has(keyOf(row.material_id, row.bom_file_id, row.bom_row_id)))
    for (const row of stale) {
      await client.query(`DELETE FROM material_usage_events WHERE id = $1 AND source = 'mock'`, [row.id])
    }
    return { drafted: drafts.length, inserted: fresh.length, removed: stale.length }
  } finally {
    client.release()
  }
}
