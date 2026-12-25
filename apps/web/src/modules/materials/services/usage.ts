import { randomUUID } from 'node:crypto'

import type { CollectionBeforeDeleteHook, Payload, PayloadRequest } from 'payload'

import { scopeConstraint, type Actor } from '@/lib/access/policy'
import { getDbPool } from '@/lib/db/pool'
import { transactionClientOf } from '@/lib/db/transactionClient'
import { getRedisConnection } from '@/lib/queue/queues'
import { PublicError } from '@/lib/utils/errors'

import { libraryScopeOf } from './libraries'

// 物料复用统计（清单第 196 节，需求 R3）。口径（维护人已定）：
//   1. 复用的来源是复核结论：bom-row-reviews 只追加，一行的「当前结论」按 created_at 最新的一条取；
//      只有确认候选 / 手工绑定这两种结论会写出 selectedMaterial（撤销、驳回、待处理、忽略都不写），
//      所以「最新一条结论的 selectedMaterial 非空、行状态是 confirmed」就是「这份 BOM 用了这只料」。
//      撤销是追加「重新打开」：之后这一行不再算用过。本模块不改复核模块（那是经过并发与锁验证的代码），用定时同步推导。
//   2. 现状在 material_usages（(物料, BOM 行) 唯一），历史在 material_usage_events（只追加，add / remove）。
//   3. 统计：一只物料的复用次数 = 用过它的 BOM 份数；项目数 = 用过它的 (客户, 项目名) 去重；
//      一份 BOM 的复用率 = 用到「在这份 BOM 首次导入之前、已经在别的项目里用过（按使用日志的 add 事件判断，含演示数据）」的物料的行数
//      ÷ 已确认物料的行数；企业 / 团队按客户筛。不在物料上放冗余计数字段，按需用 SQL 聚合（索引建在 material、customer、bom_file 上）。
//
// 写入全部走 SQL（扫描与比对是全库性的，量大；platform 的 maintenanceRuns 先例）：
// INSERT / UPDATE 时字符串参数由 PostgreSQL 按列类型收进枚举，不用显式 CAST（枚举类型名由适配器生成为 enum_表_列）。
// 同步一轮拿一把数据库级的咨询锁：Worker 的定时轮与管理员手动触发同时到达时，后到的直接跳过（幂等，等下一轮）。
//
// 水位：上一轮处理到的 bom_row_reviews.created_at 上界，存 Redis（键见 WATERMARK_KEY）。
// 每轮处理 [水位, 本轮开始时刻) 窗口里的复核结论，结束时把水位推到本轮开始时刻——本轮进行中新写出的结论落在下一轮的窗口里。
// Redis 被清空只影响标签：下一轮按「第一次运行」处理（source 记 backfill），比对逻辑照旧幂等，不产生脏数据。
//
// 读侧的客户范围（与两个集合的 read 策略同一个判定，清单第 196 节的口径）：material-usages / material-usage-events
// 的 read 都是 scoped('materials.read', { customer: 'customer' })——客户范围受限的账号只看得到自己客户名下的使用数据。
// 下面的读侧服务用平台层 policy.ts 的 scopeConstraint 得到同一个判定，再落进 SQL 的 customer_id 条件；
// 判定为拒绝（own 范围没有可用的范围字段、客户清单为空）时什么都不给。物料主数据本身是全局的（materials 的
// read 是 allow('materials.read')），物料列表的行不按客户收窄，收窄的只是「复用次数」这类从使用表聚合出来的数。
// BOM 级复用率（loadBomReuseSummary）例外：它按 BOM 本身的访问控制收窄（bom.read + canAccessCustomer），
// 分子数的就是「别的项目先用过」的历史，按调用人的客户范围再收窄会把指标算坏。

const WATERMARK_KEY = 'autobom:material-usage:sync:watermark'
// 一轮同步的互斥锁：任意固定的常数（与全局扫描锁 helpers/globalScanLock.ts 的用法一致，不与它共用同一个数）
const SYNC_LOCK_ID = 2026121901

const CHUNK = 500
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type UsageEventKind = 'add' | 'remove'
export type UsageSource = 'sync' | 'backfill' | 'mock'

export type UsageSyncSummary = {
  // backfill = 第一次运行（没有水位）；sync = 增量；skipped = 已有一轮在跑
  mode: 'backfill' | 'sync' | 'skipped'
  batchId: string
  // 本轮窗口里的复核结论条数与涉及到的行数
  reviewsScanned: number
  rowsConsidered: number
  added: number
  removed: number
  updated: number
  // 轮结束后的水位（本轮开始时刻）
  watermark: string
  durationMs: number
}

// 水位的存取（注入用：单元测试给内存实现，不必连 Redis）
export type UsageWatermarkStore = {
  get(): Promise<string | null>
  set(value: string): Promise<void>
}

export const redisWatermarkStore = (): UsageWatermarkStore => ({
  get: async () => {
    const redis = getRedisConnection()
    const value = await redis.get(WATERMARK_KEY)
    return typeof value === 'string' && value !== '' ? value : null
  },
  set: async (value: string) => {
    await getRedisConnection().set(WATERMARK_KEY, value)
  },
})

export const memoryWatermarkStore = (initial: string | null = null): UsageWatermarkStore => {
  let value = initial
  return {
    get: async () => value,
    set: async (next: string) => {
      value = next
    },
  }
}

// 行上的位号列是逗号 / 分号 / 空白分隔的文本：数一数非空的段
export const countRefdes = (refdes: string | null | undefined): number =>
  (refdes || '')
    .split(/[,;\s]+/)
    .filter((piece) => piece.length > 0)
    .length

// pg 把 numeric 列取回来是字符串，写进 WHERE / INSERT 之前统一成数
const numberOf = (value: unknown): number | null => {
  if (value === null || value === undefined) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

// 复用率的算法（纯函数，单测盯它）：分子 / 分母 → 百分数一位小数；没有已确认物料的行时是 null（界面与接口不显示）
export const computeReuseRate = (confirmedRows: number, reusedRows: number): number | null => {
  if (confirmedRows <= 0) return null
  return Math.round((reusedRows / confirmedRows) * 1000) / 10
}

export type CurrentDecisionRow = {
  row_id: string
  bom_file_id: string
  customer_id: string | null
  qty: number | string | null
  refdes: string | null
  current_status: string
  project_id: string | null
  project_name: string | null
  material_id: string | null
  reviewed_at: Date | null
}

type ExistingUsage = {
  material_id: string
  bom_row_id: string
  bom_file_id: string
  customer_id: string | null
  project_id: string | null
  project_name: string
  quantity: number | string | null
  refdes_count: number | string | null
  first_used_at: Date
  last_used_at: Date
}

// 一轮同步：读「上一次水位之后有过变化的 BOM 行」的当前结论 → 与 material_usages 的现状比对 → 增 / 删并写日志。
// 水位在一轮全部成功之后才推进：中途失败的行下一轮原样再来，幂等
export const syncMaterialUsages = async (
  payload: Payload,
  { now = new Date(), store, logger }: { now?: Date; store?: UsageWatermarkStore; logger?: Payload['logger'] } = {},
): Promise<UsageSyncSummary> => {
  const startedAt = Date.now()
  const batchId = randomUUID()
  const watermarkStore = store ?? redisWatermarkStore()
  const log = logger ?? payload.logger

  // 只允许一轮在跑：Worker 的定时轮与管理员的手动触发并发到达时，后到的跳过
  const client = await getDbPool().connect()
  let acquired = false
  try {
    const lock = await client.query<{ locked: boolean }>('SELECT pg_try_advisory_lock($1) AS locked', [SYNC_LOCK_ID])
    acquired = lock.rows[0]?.locked === true
    if (!acquired) {
      return {
        mode: 'skipped',
        batchId,
        reviewsScanned: 0,
        rowsConsidered: 0,
        added: 0,
        removed: 0,
        updated: 0,
        watermark: (await watermarkStore.get()) ?? '',
        durationMs: Date.now() - startedAt,
      }
    }

    const previous = await watermarkStore.get()
    const mode: 'backfill' | 'sync' = previous ? 'sync' : 'backfill'
    const from = previous ? new Date(previous) : new Date(0)
    const upper = new Date(now.getTime())

    // 窗口里的复核结论条数：统计口径的原料，也给日志一个量级
    const scanned = await client.query<{ count: string }>(
      'SELECT count(*) AS count FROM bom_row_reviews WHERE created_at >= $1 AND created_at < $2',
      [from, upper],
    )
    const reviewsScanned = Number(scanned.rows[0]?.count ?? 0)
    let added = 0
    let removed = 0
    let updated = 0
    let rowsConsidered = 0

    // 按行 ID 做键集分页：变过的行一批一批处理，一轮里每行恰好过一遍
    let cursor = ''
    for (;;) {
      const chunk = await client.query<CurrentDecisionRow>(
        `WITH changed AS (
           SELECT DISTINCT bom_row_id
           FROM bom_row_reviews
           WHERE created_at >= $1 AND created_at < $2 AND bom_row_id::text > $3
           ORDER BY bom_row_id
           LIMIT ${CHUNK}
         )
         SELECT r.id AS row_id, r.bom_file_id, r.customer_id, r.qty, r.refdes, r.current_status::text AS current_status,
                bf.project_id, COALESCE(bf.project_name, '') AS project_name,
                rev.selected_material_id AS material_id, rev.reviewed_at
         FROM changed c
         JOIN bom_rows r ON r.id = c.bom_row_id
         LEFT JOIN bom_files bf ON bf.id = r.bom_file_id
         LEFT JOIN LATERAL (
           SELECT brr.selected_material_id, brr.reviewed_at
           FROM bom_row_reviews brr
           WHERE brr.bom_row_id = c.bom_row_id
           ORDER BY brr.created_at DESC, brr.id DESC
           LIMIT 1
         ) rev ON true
         ORDER BY r.id`,
        [from, upper, cursor],
      )
      const rows = chunk.rows
      if (rows.length === 0) break
      rowsConsidered += rows.length
      const result = await applyRowDecisions(client, rows, { batchId, mode })
      added += result.added
      removed += result.removed
      updated += result.updated
      cursor = rows[rows.length - 1]!.row_id
      if (rows.length < CHUNK) break
    }

    // 全部成功才推进水位：本轮开始时刻。本轮进行中新写出的结论 created_at >= upper，下一轮的窗口照收
    await watermarkStore.set(upper.toISOString())
    if (mode === 'backfill' || added + removed > 0) {
      log?.info?.({ batchId, mode, reviewsScanned, rowsConsidered, added, removed, updated }, 'material usage sync round completed')
    }
    return {
      mode,
      batchId,
      reviewsScanned,
      rowsConsidered,
      added,
      removed,
      updated,
      watermark: upper.toISOString(),
      durationMs: Date.now() - startedAt,
    }
  } finally {
    if (acquired) await client.query('SELECT pg_advisory_unlock($1)', [SYNC_LOCK_ID]).catch(() => undefined)
    client.release()
  }
}

// 对一批行做增 / 删 / 刷：
//   当前结论确认了料而没有现状 → 建（写 add 日志）；现状的料与当前结论不一致、或当前结论不再确认任何料 → 删（写 remove 日志）；
//   料没变但行的数量 / 位号 / 项目变了 → 刷新现状（不写日志：使用关系本身没有变，再跑一遍不会重复刷）。
// client 只要长得像 pg 的连接（单元测试用替身核对 SQL 调用），真实路径传的是连接池里的连接
export type SqlClient = { query: (text: string, values?: unknown[]) => Promise<{ rows: unknown[] }> }

// 单元测试注入替身连接核对 SQL 调用，所以这里导出（服务内部的一步，不进对外文档）
export const applyRowDecisions = async (
  client: SqlClient,
  rows: CurrentDecisionRow[],
  { batchId, mode }: { batchId: string; mode: 'backfill' | 'sync' },
): Promise<{ added: number; removed: number; updated: number }> => {
  const existing = await client.query(
    `SELECT material_id, bom_row_id, bom_file_id, customer_id, project_id, COALESCE(project_name, '') AS project_name,
            quantity, refdes_count, first_used_at, last_used_at
     FROM material_usages WHERE bom_row_id = ANY($1)`,
    [rows.map((row) => row.row_id)],
  )
  const existingByRow = new Map<string, ExistingUsage>()
  for (const usage of existing.rows as ExistingUsage[]) existingByRow.set(usage.bom_row_id, usage)

  const insertUsages: unknown[][] = []
  const insertEvents: unknown[][] = []
  const removeEvents: unknown[][] = []
  const deletes: Array<{ rowId: string; materialId: string }> = []
  const refreshes: Array<{ row: CurrentDecisionRow; usage: ExistingUsage }> = []
  let added = 0
  let removed = 0
  let updated = 0

  for (const row of rows) {
    // 当前结论确认的料：最新一条结论写了 selectedMaterial 且行状态是已确认。其余结论（撤销 / 驳回 / 待处理 / 忽略）都不写 selectedMaterial
    const confirmed = row.material_id !== null && row.current_status === 'confirmed' ? String(row.material_id) : null
    const usage = existingByRow.get(row.row_id)
    if (usage && (confirmed === null || confirmed !== usage.material_id)) {
      deletes.push({ rowId: usage.bom_row_id, materialId: usage.material_id })
      removeEvents.push([
        usage.material_id,
        usage.bom_file_id,
        usage.bom_row_id,
        usage.customer_id,
        usage.project_id,
        usage.project_name,
        numberOf(usage.quantity),
        numberOf(usage.refdes_count),
        'remove',
        mode,
        row.reviewed_at ?? new Date(),
        batchId,
      ])
      removed += 1
    }
    if (confirmed !== null) {
      const refdesCount = countRefdes(row.refdes)
      if (!usage || usage.material_id !== confirmed) {
        insertUsages.push([
          confirmed,
          row.bom_file_id,
          row.row_id,
          row.customer_id,
          row.project_id,
          row.project_name,
          numberOf(row.qty),
          refdesCount,
          row.reviewed_at ?? new Date(),
          row.reviewed_at ?? new Date(),
          mode,
        ])
        insertEvents.push([
          confirmed,
          row.bom_file_id,
          row.row_id,
          row.customer_id,
          row.project_id,
          row.project_name,
          numberOf(row.qty),
          refdesCount,
          'add',
          mode,
          row.reviewed_at ?? new Date(),
          batchId,
        ])
        added += 1
      } else {
        refreshes.push({ row, usage })
      }
    }
  }

  // 这一批的写入放在同一个事务里：现状与日志要么都落、要么都不落。两条连接各自提交的话，进程恰好在「改现状」与「写日志」
  // 之间被杀（部署重启就会），就留下「现状变了、日志缺了」——下一轮料没变就走刷新分支，缺的 add / remove 日志永远不会补上
  if (deletes.length + insertUsages.length + refreshes.length + insertEvents.length + removeEvents.length === 0) return { added, removed, updated }
  await client.query('BEGIN')
  try {
    // 删现状（(物料, 行) 一条）
    for (const item of deletes) {
      await client.query('DELETE FROM material_usages WHERE bom_row_id = $1 AND material_id = $2', [item.rowId, item.materialId])
    }
    // 建现状：(物料, 行) 唯一，同一条重复到达时什么都不做（幂等的最后一道防线）
    for (const values of insertUsages) {
      await client.query(
        `INSERT INTO material_usages
           (material_id, bom_file_id, bom_row_id, customer_id, project_id, project_name, quantity, refdes_count, first_used_at, last_used_at, source)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (material_id, bom_row_id) DO NOTHING`,
        values,
      )
    }
    // 刷新现状：数量 / 位号 / 项目变了，或同一只料被再次确认（last_used_at 只前进不后退）。全部相等时一条 UPDATE 也不发（幂等）
    for (const { row, usage } of refreshes) {
      const quantity = numberOf(row.qty)
      const refdesCount = countRefdes(row.refdes)
      const lastUsedAt = row.reviewed_at && row.reviewed_at > usage.last_used_at ? row.reviewed_at : usage.last_used_at
      if (
        numberOf(usage.quantity) !== quantity ||
        numberOf(usage.refdes_count) !== refdesCount ||
        usage.project_id !== row.project_id ||
        usage.project_name !== row.project_name ||
        (usage.last_used_at?.getTime() ?? 0) !== (lastUsedAt?.getTime() ?? 0)
      ) {
        await client.query(
          `UPDATE material_usages SET quantity = $1, refdes_count = $2, project_id = $3, project_name = $4, last_used_at = $5
           WHERE material_id = $6 AND bom_row_id = $7`,
          [quantity, refdesCount, row.project_id, row.project_name, lastUsedAt, usage.material_id, usage.bom_row_id],
        )
        updated += 1
      }
    }
    // 日志只追加：add 与 remove 都是历史，不覆盖不删除
    for (const values of [...insertEvents, ...removeEvents]) {
      await client.query(
        `INSERT INTO material_usage_events
           (material_id, bom_file_id, bom_row_id, customer_id, project_id, project_name, quantity, refdes_count, kind, source, occurred_at, sync_batch)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        values,
      )
    }
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  }
  return { added, removed, updated }
}

// ── 硬删的清理 ────────────────────────────────────────────────────────────────────────
// 行删除的正常路径被复核模块的守卫挡住（行下有确认记录就不许删，而现状必然伴随确认记录）。
// 这个钩子是兜底：万一现状还在而行被删（例如未来的维护流程先清了候选与确认记录），跟着把现状清掉并记一条 remove 日志，
// 不让统计数到一行已经不存在的 BOM 行。挂在 bom-rows 的 beforeDelete 上（bom 模块 → 物料模块的公开入口，不构成环）
export const cleanupUsagesOfBomRow =
  (): CollectionBeforeDeleteHook =>
  async ({ id, req }) => {
    await removeUsagesOfBomRow(req.payload, String(id), req)
  }

// 清掉一行 BOM 的使用现状，并为每一条记一条 remove 日志（sync_batch 记 cleanup:row-delete）。返回清掉的条数。
// 传了 req（挂在删除钩子上）就跟着这次删除的事务走：删除回滚时清理与日志一起回滚，不会留下「行还在、日志却说它被删过」；
// 另开连接写的话，删除之后失败回滚，那些写入已经提交、收不回来。没传 req（或请求不带事务）时自己开一个事务
export const removeUsagesOfBomRow = async (payload: Payload, rowId: string, req?: PayloadRequest): Promise<number> => {
  const transactional = req ? await transactionClientOf(payload, req) : undefined
  if (transactional) return removeUsagesWith(transactional, rowId)
  const client = await getDbPool().connect()
  try {
    await client.query('BEGIN')
    try {
      const removed = await removeUsagesWith(client, rowId)
      await client.query('COMMIT')
      return removed
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw error
    }
  } finally {
    client.release()
  }
}

const removeUsagesWith = async (client: SqlClient, rowId: string): Promise<number> => {
  const usages = await client.query(
    `SELECT material_id, bom_row_id, bom_file_id, customer_id, project_id, COALESCE(project_name, '') AS project_name,
            quantity, refdes_count, first_used_at, last_used_at
     FROM material_usages WHERE bom_row_id = $1`,
    [rowId],
  )
  if (usages.rows.length === 0) return 0
  const now = new Date()
  for (const usage of usages.rows as ExistingUsage[]) {
    await client.query(
      `INSERT INTO material_usage_events
         (material_id, bom_file_id, bom_row_id, customer_id, project_id, project_name, quantity, refdes_count, kind, source, occurred_at, sync_batch)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'remove', 'sync', $9, 'cleanup:row-delete')`,
      [
        usage.material_id,
        usage.bom_file_id,
        usage.bom_row_id,
        usage.customer_id,
        usage.project_id,
        usage.project_name,
        numberOf(usage.quantity),
        numberOf(usage.refdes_count),
        now,
      ],
    )
  }
  await client.query('DELETE FROM material_usages WHERE bom_row_id = $1', [rowId])
  return usages.rows.length
}

// ── 读侧：物料的使用总览 / 项目列表 ─────────────────────────────────────────────────────

// 使用数据的客户范围，三种结果（平台层 scopeConstraint 的落法）：全局范围不收窄；客户范围受限给客户清单；
// 判定为拒绝时什么都不给（own 范围没有可用的范围字段、可用的客户清单为空等）
export type UsageCustomerScope =
  | { kind: 'all' }
  | { kind: 'customers'; customerIds: string[] }
  | { kind: 'deny' }

// 与集合 read 策略（scoped('materials.read', { customer: 'customer' })）同一个判定，读侧服务都用它收窄
export const usageCustomerScope = (user: Actor): UsageCustomerScope => {
  const constraint = scopeConstraint(user, { customer: 'customer' })
  if (constraint === true) return { kind: 'all' }
  if (constraint === false) return { kind: 'deny' }
  const inList = constraint.customer as { in?: readonly unknown[] } | undefined
  const customerIds = Array.isArray(inList?.in) ? inList.in.map((id) => String(id)) : []
  return customerIds.length > 0 ? { kind: 'customers', customerIds } : { kind: 'deny' }
}

// 同一个判定落进 SQL：col 是这条查询里指向客户 ID 的列，paramIndex 是这个条件的参数位（从 1 起）。
// 只在客户范围受限时给条件；全局范围与拒绝两种情况由调用方各自处理（不收窄 / 不查询）
export const usageScopeClause = (scope: UsageCustomerScope, col: string, paramIndex: number): { clause: string; values: unknown[] } => {
  if (scope.kind !== 'customers') return { clause: '', values: [] }
  return { clause: ` AND ${col} = ANY($${paramIndex})`, values: [scope.customerIds] }
}

export type MaterialUsageSummary = {
  // 用过这只料的 BOM 份数（复用次数）
  bomCount: number
  // 用过它的项目数（客户 + 项目名 去重）
  projectCount: number
  firstUsedAt: string | null
  lastUsedAt: string | null
}

export type MaterialUsageProject = {
  customerId: string
  customerName: string
  projectName: string
  // 这个项目里用到这只料的 BOM 份数
  bomCount: number
  firstUsedAt: string
  lastUsedAt: string
  // 这个项目里用到这只料的 BOM（最多 5 份，带名字，详情页直接给链接）
  boms: Array<{ id: string; label: string }>
}

const iso = (value: Date | null | undefined) => (value ? value.toISOString() : null)

export const loadMaterialUsageSummary = async (payload: Payload, materialId: string, user: Actor): Promise<MaterialUsageSummary> => {
  void payload
  const scope = usageCustomerScope(user)
  if (scope.kind === 'deny') return { bomCount: 0, projectCount: 0, firstUsedAt: null, lastUsedAt: null }
  const client = await getDbPool().connect()
  try {
    const scopeFilter = usageScopeClause(scope, 'customer_id', 2)
    const result = await client.query<{ boms: string; projects: string; first_used_at: Date | null; last_used_at: Date | null }>(
      `SELECT count(DISTINCT bom_file_id) AS boms,
              count(DISTINCT (COALESCE(customer_id::text, ''), project_name)) AS projects,
              min(first_used_at) AS first_used_at, max(last_used_at) AS last_used_at
       FROM material_usages WHERE material_id = $1${scopeFilter.clause}`,
      [materialId, ...scopeFilter.values],
    )
    const row = result.rows[0]
    return {
      bomCount: Number(row?.boms ?? 0),
      projectCount: Number(row?.projects ?? 0),
      firstUsedAt: iso(row?.first_used_at),
      lastUsedAt: iso(row?.last_used_at),
    }
  } finally {
    client.release()
  }
}

// 项目列表（物料详情页）：按 (客户, 项目名) 分组，每组带用到这只料的 BOM（最多 5 份）与时间。按最近使用倒序分页
export const loadMaterialUsageProjects = async (
  payload: Payload,
  materialId: string,
  { page = 1, limit = 10 }: { page?: number; limit?: number } = {},
  user: Actor,
): Promise<{ total: number; projects: MaterialUsageProject[] }> => {
  void payload
  const scope = usageCustomerScope(user)
  if (scope.kind === 'deny') return { total: 0, projects: [] }
  const client = await getDbPool().connect()
  try {
    const scopeFilter = usageScopeClause(scope, 'u.customer_id', 2)
    const scopeValues = scopeFilter.values
    const totalRows = await client.query<{ count: string }>(
      `SELECT count(*) AS count FROM (
         SELECT DISTINCT u.customer_id, u.project_name FROM material_usages u WHERE u.material_id = $1${scopeFilter.clause}
       ) groups`,
      [materialId, ...scopeValues],
    )
    const total = Number(totalRows.rows[0]?.count ?? 0)
    if (total === 0) return { total: 0, projects: [] }
    // 明细查询的条件与参数先拼好，LIMIT / OFFSET 的占位符按参数数组长度追加——
    // 范围条件占了 $2 时把分页写死成 $2 / $3 会与 ANY($2) 撞位，客户范围受限的账号必然查询失败
    const detailWhere = `u.material_id = $1${scopeFilter.clause}`
    const detailParams: unknown[] = [materialId, ...scopeValues]
    const rows = await client.query<{
      customer_id: string | null
      customer_name: string | null
      project_name: string
      bom_count: string
      first_used_at: Date
      last_used_at: Date
    }>(
      `SELECT u.customer_id, c.name AS customer_name, u.project_name,
              count(DISTINCT u.bom_file_id) AS bom_count,
              min(u.first_used_at) AS first_used_at, max(u.last_used_at) AS last_used_at
       FROM material_usages u
       LEFT JOIN customers c ON c.id = u.customer_id
       WHERE ${detailWhere}
       GROUP BY u.customer_id, c.name, u.project_name
       ORDER BY max(u.last_used_at) DESC
       LIMIT $${detailParams.length + 1} OFFSET $${detailParams.length + 2}`,
      [...detailParams, limit, (page - 1) * limit],
    )
    // 这几组项目里各取用到这只料的前 5 份 BOM（按最近使用倒序），详情页给通到 BOM 详情的链接
    const bomRows = await client.query<{ customer_id: string | null; project_name: string; bom_file_id: string; label: string | null }>(
      `SELECT t.customer_id, t.project_name, t.bom_file_id, bf.version_label AS label
       FROM (
         SELECT u.customer_id, COALESCE(u.project_name, '') AS project_name, u.bom_file_id,
                row_number() OVER (PARTITION BY u.customer_id, COALESCE(u.project_name, '') ORDER BY u.last_used_at DESC) AS rn
         FROM material_usages u
         WHERE u.material_id = $1${scopeFilter.clause}
       ) t
       JOIN bom_files bf ON bf.id = t.bom_file_id
       WHERE t.rn <= 5`,
      [materialId, ...scopeValues],
    )
    const keyOf = (customerId: string | null, projectName: string) => `${customerId ?? ''}|${projectName}`
    const bomsByProject = new Map<string, Array<{ id: string; label: string }>>()
    for (const row of bomRows.rows) {
      const key = keyOf(row.customer_id, row.project_name)
      bomsByProject.set(key, [...(bomsByProject.get(key) ?? []), { id: row.bom_file_id, label: row.label || row.bom_file_id }])
    }
    return {
      total,
      projects: rows.rows.map((row) => ({
        customerId: row.customer_id ?? '',
        customerName: row.customer_name || '',
        projectName: row.project_name,
        bomCount: Number(row.bom_count),
        firstUsedAt: iso(row.first_used_at) || '',
        lastUsedAt: iso(row.last_used_at) || '',
        boms: bomsByProject.get(keyOf(row.customer_id, row.project_name)) ?? [],
      })),
    }
  } finally {
    client.release()
  }
}

// ── 读侧：物料检索列表的「复用次数」列 ────────────────────────────────────────────────

// 一批物料的复用次数（用过它的 BOM 份数）：列表页在默认排序下给当前页的这些 id 各补一个数。
// 复用次数是从使用表聚合出来的使用数据，按调用人的客户范围收窄（与集合 read 策略同一个判定）；
// 范围判定为拒绝时不查（所有物料都显示 0——物料行本身仍是全局的，与列表的普通路径一致）
export const loadReuseCountsOfMaterials = async (payload: Payload, materialIds: string[], user: Actor): Promise<Map<string, number>> => {
  void payload
  const counts = new Map<string, number>()
  if (materialIds.length === 0) return counts
  const scope = usageCustomerScope(user)
  if (scope.kind === 'deny') return counts
  const client = await getDbPool().connect()
  try {
    const scopeFilter = usageScopeClause(scope, 'customer_id', 2)
    const rows = await client.query<{ material_id: string; reuse: string }>(
      `SELECT material_id, count(DISTINCT bom_file_id) AS reuse
       FROM material_usages
       WHERE material_id = ANY($1)${scopeFilter.clause}
       GROUP BY material_id`,
      [materialIds, ...scopeFilter.values],
    )
    for (const row of rows.rows) counts.set(row.material_id, Number(row.reuse))
    return counts
  } finally {
    client.release()
  }
}

export type MaterialReuseFilter = {
  q?: string
  category?: string
  manufacturer?: string
  pkg?: string
  lifecycle?: string
  // 物料库（清单第 205 节）：只列这个库里的物料；不给就是这个账号读得到的全部库
  libraryId?: string
}

// 按复用次数倒序列出物料（同次数按编码排）：与列表页的筛选条件一一对应（包含匹配与列表页一致）。
// 返回排序后的物料 ID 与总数，页面再按 ID 把行取回来（不带 overrideAccess，走集合自己的访问控制），保持列表页其余字段走 Payload。
// 物料行按物料库收窄（清单第 205 节）：这条 SQL 不经过集合的访问控制，范围在这里自己带上——数据范围是「全部」的账号
// 看所有库，其余只列系统库与自己私有库里的物料（与集合 read 策略同一个判定，libraryScopeOf）；查不到范围时按什么都读不到处理。
// 排序依据「复用次数」另按调用人的客户范围收窄（usageCustomerScope）：范围判定为拒绝时子查询为空，全部按编码排
export const listMaterialIdsByReuse = async (
  payload: Payload,
  { q, category, manufacturer, pkg, lifecycle, libraryId }: MaterialReuseFilter,
  { page = 1, limit = 20 }: { page?: number; limit?: number } = {},
  user: Actor,
): Promise<{ totalDocs: number; ids: string[] }> => {
  const libraryScope = await libraryScopeOf(payload, user).catch(() => null)
  const readableLibraries = libraryScope?.seesAll ? null : (libraryScope?.readableIds ?? [])
  const scope = usageCustomerScope(user)
  const client = await getDbPool().connect()
  try {
    const clauses: string[] = []
    const filterValues: unknown[] = []
    // 物料库的范围：null 是不受限；给了库就只列它（页面上的选单只给用得了的库，这里不再核对）
    if (readableLibraries) {
      filterValues.push(readableLibraries)
      clauses.push(`m.library_id = ANY($${filterValues.length})`)
    }
    if (libraryId) {
      filterValues.push(libraryId)
      clauses.push(`m.library_id = $${filterValues.length}`)
    }
    const like = (column: string, value: string) => {
      filterValues.push(`%${value}%`)
      clauses.push(`${column} ILIKE $${filterValues.length}`)
    }
    // 列名照数据库里的写法：字段 manufacturerPN 在表里是 manufacturer_p_n（Payload 按驼峰逐段转下划线）。
    // 这条查询只在列表页「按复用次数排序」时走到，单元用例用的是假数据库、核不出列名，集成用例在真实库上逐项核
    if (q) {
      filterValues.push(`%${q}%`)
      clauses.push(`(m.material_code ILIKE $${filterValues.length} OR m.normalized_name ILIKE $${filterValues.length} OR m.manufacturer_p_n ILIKE $${filterValues.length} OR m.manufacturer ILIKE $${filterValues.length})`)
    }
    if (category) like('m.category', category)
    if (manufacturer) like('m.manufacturer', manufacturer)
    if (pkg) like('m.default_package', pkg)
    if (lifecycle) {
      filterValues.push(lifecycle)
      clauses.push(`m.lifecycle_status = $${filterValues.length}`)
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    // 复用子查询里落同一个范围判定：客户范围受限只数自己客户名下的 BOM；拒绝时数不到任何使用
    const reuseValues = scope.kind === 'customers' ? [scope.customerIds] : []
    const scopeIndex = filterValues.length + 1
    const reuseFrom =
      scope.kind === 'all' ? 'FROM material_usages' : scope.kind === 'customers' ? `FROM material_usages WHERE customer_id = ANY($${scopeIndex})` : 'FROM material_usages WHERE FALSE'
    const reuseJoin = `LEFT JOIN (SELECT material_id, count(DISTINCT bom_file_id) AS reuse ${reuseFrom} GROUP BY material_id) u ON u.material_id = m.id`
    // 总数只与筛选条件有关，不用连复用子查询
    const total = await client.query<{ count: string }>(`SELECT count(*) AS count FROM materials m ${where}`, filterValues)
    const sortValues = [...filterValues, ...reuseValues, limit, (page - 1) * limit]
    const rows = await client.query<{ id: string }>(
      `SELECT m.id FROM materials m ${reuseJoin} ${where}
       ORDER BY COALESCE(u.reuse, 0) DESC, m.material_code
       LIMIT $${filterValues.length + reuseValues.length + 1} OFFSET $${filterValues.length + reuseValues.length + 2}`,
      sortValues,
    )
    return { totalDocs: Number(total.rows[0]?.count ?? 0), ids: rows.rows.map((row) => row.id) }
  } finally {
    client.release()
  }
}

// ── 读侧：使用日志（接口的分页列表）───────────────────────────────────────────────────

export type MaterialUsageEventItem = {
  id: string
  kind: UsageEventKind
  source: UsageSource
  projectName: string
  customerName: string
  bomFileId: string
  bomLabel: string
  quantity: number | null
  refdesCount: number | null
  occurredAt: string
}

export const listMaterialUsageEvents = async (
  payload: Payload,
  materialId: string,
  { page = 1, limit = 20 }: { page?: number; limit?: number } = {},
  user: Actor,
): Promise<{ totalDocs: number; items: MaterialUsageEventItem[] }> => {
  void payload
  const scope = usageCustomerScope(user)
  if (scope.kind === 'deny') return { totalDocs: 0, items: [] }
  const client = await getDbPool().connect()
  try {
    const scopeFilter = usageScopeClause(scope, 'e.customer_id', 2)
    const total = await client.query<{ count: string }>(
      `SELECT count(*) AS count FROM material_usage_events e WHERE e.material_id = $1${scopeFilter.clause}`,
      [materialId, ...scopeFilter.values],
    )
    // 条件与参数先拼好、分页占位符按数组长度追加，同 loadMaterialUsageProjects（那里的注释说明了撞位问题）
    const detailWhere = `e.material_id = $1${scopeFilter.clause}`
    const detailParams: unknown[] = [materialId, ...scopeFilter.values]
    const rows = await client.query<{
      id: string
      kind: string
      source: string
      project_name: string | null
      customer_name: string | null
      bom_file_id: string | null
      label: string | null
      quantity: number | string | null
      refdes_count: number | string | null
      occurred_at: Date
    }>(
      `SELECT e.id, e.kind::text AS kind, e.source::text AS source, COALESCE(e.project_name, '') AS project_name,
              c.name AS customer_name, e.bom_file_id, bf.version_label AS label, e.quantity, e.refdes_count, e.occurred_at
       FROM material_usage_events e
       LEFT JOIN customers c ON c.id = e.customer_id
       LEFT JOIN bom_files bf ON bf.id = e.bom_file_id
       WHERE ${detailWhere}
       ORDER BY e.occurred_at DESC, e.created_at DESC
       LIMIT $${detailParams.length + 1} OFFSET $${detailParams.length + 2}`,
      [...detailParams, limit, (page - 1) * limit],
    )
    return {
      totalDocs: Number(total.rows[0]?.count ?? 0),
      items: rows.rows.map((row) => ({
        id: row.id,
        kind: row.kind as UsageEventKind,
        source: row.source as UsageSource,
        projectName: row.project_name || '',
        customerName: row.customer_name || '',
        bomFileId: row.bom_file_id || '',
        bomLabel: row.label || row.bom_file_id || '',
        quantity: numberOf(row.quantity),
        refdesCount: numberOf(row.refdes_count),
        occurredAt: iso(row.occurred_at) || '',
      })),
    }
  } finally {
    client.release()
  }
}

// ── 读侧：复用统计（治理页的「复用率」页签 / usage-stats 接口）──────────────────────────

export type MaterialReuseStat = {
  materialId: string
  materialCode: string
  normalizedName: string
  // 复用次数 = 用过它的 BOM 份数
  reuseCount: number
  projectCount: number
  firstUsedAt: string | null
  lastUsedAt: string | null
}

export type CustomerReuseRate = {
  customerId: string
  customerName: string
  confirmedRows: number
  reusedRows: number
  // 百分数，一位小数
  reuseRate: number
}

export type MaterialUsageStats = {
  top: MaterialReuseStat[]
  // 只用过一次（只有一份 BOM 用到它）的物料只数
  singleUseCount: number
  customers: CustomerReuseRate[]
}

// 复用最多的一批（治理页默认前 20）：customerId 给了就只在这个客户（企业 / 团队）的范围里数；
// sort = code 时按物料编码排，默认按复用次数倒序。统计是使用数据的聚合，按调用人的客户范围收窄
// （与集合 read 策略同一个判定）；customerId 是显式的按客户筛，两个条件叠加——范围外的客户筛了也数不出东西
export const loadMaterialUsageStats = async (
  payload: Payload,
  { customerId, sort = 'reuse', limit = 20 }: { customerId?: string; sort?: 'reuse' | 'code'; limit?: number } = {},
  user: Actor,
): Promise<MaterialUsageStats> => {
  void payload
  const scope = usageCustomerScope(user)
  if (scope.kind === 'deny') return { top: [], singleUseCount: 0, customers: [] }
  // 不是 UUID 的客户 ID 查不出任何数据：与转化统计的接口一致，回零统计，不让数据库的报错变成 500
  if (customerId && !UUID.test(customerId)) return { top: [], singleUseCount: 0, customers: [] }
  const client = await getDbPool().connect()
  try {
    const topClauses: string[] = []
    const topParams: unknown[] = []
    if (customerId) {
      topClauses.push(`u.customer_id = $${topParams.length + 1}`)
      topParams.push(customerId)
    }
    if (scope.kind === 'customers') {
      topClauses.push(`u.customer_id = ANY($${topParams.length + 1})`)
      topParams.push(scope.customerIds)
    }
    const topWhere = topClauses.length > 0 ? `WHERE ${topClauses.join(' AND ')}` : ''
    const topRows = await client.query<{
      material_id: string
      material_code: string
      normalized_name: string
      reuse: string
      projects: string
      first_used_at: Date | null
      last_used_at: Date | null
    }>(
      `SELECT u.material_id, m.material_code, m.normalized_name,
              count(DISTINCT u.bom_file_id) AS reuse,
              count(DISTINCT (COALESCE(u.customer_id::text, ''), u.project_name)) AS projects,
              min(u.first_used_at) AS first_used_at, max(u.last_used_at) AS last_used_at
       FROM material_usages u
       JOIN materials m ON m.id = u.material_id
       ${topWhere}
       GROUP BY u.material_id, m.material_code, m.normalized_name
       ORDER BY ${sort === 'code' ? 'm.material_code' : 'reuse DESC, m.material_code'}
       LIMIT $${topParams.length + 1}`,
      [...topParams, limit],
    )
    const singleRows = await client.query<{ count: string }>(
      `SELECT count(*) AS count FROM (
         SELECT u.material_id
         FROM material_usages u
         ${topWhere}
         GROUP BY u.material_id
         HAVING count(DISTINCT u.bom_file_id) = 1
       ) once`,
      topParams,
    )
    // 按客户的复用率：这一客户全部 BOM 里「用到别的项目先用过的物料」的行数 ÷ 已确认物料的行数（行加权，口径见文件头）。
    // 「别的项目先用过」按使用日志的 add 事件判断：发生时间早于这份 BOM 的导入时刻，且 (客户, 项目名) 与这份 BOM 不同。
    // 调用人的客户范围在外层收窄（customerId 在 bomf 里收窄），范围外的客户不出现这一行
    const customerParams: unknown[] = []
    if (customerId) customerParams.push(customerId)
    if (scope.kind === 'customers') customerParams.push(scope.customerIds)
    const customerScopeClause = scope.kind === 'customers' ? `WHERE used_rows.customer_id = ANY($${customerParams.length})` : ''
    const customerRows = await client.query<{ customer_id: string | null; customer_name: string | null; confirmed: string; reused: string }>(
      `WITH bomf AS (
         SELECT bf.id, bf.customer_id, bf.created_at, COALESCE(bf.project_name, '') AS proj
         FROM bom_files bf ${customerId ? 'WHERE bf.customer_id = $1' : ''}
       ), used_rows AS (
         SELECT bomf.customer_id AS customer_id, u.material_id, bomf.created_at, bomf.proj, COALESCE(bomf.customer_id::text, '') AS cust
         FROM bom_rows r
         JOIN material_usages u ON u.bom_row_id = r.id
         JOIN bomf ON bomf.id = r.bom_file_id
       )
       SELECT used_rows.customer_id, c.name AS customer_name,
              count(*) AS confirmed,
              count(*) FILTER (
                WHERE EXISTS (
                  SELECT 1 FROM material_usage_events e
                  WHERE e.material_id = used_rows.material_id AND e.kind = 'add' AND e.occurred_at < used_rows.created_at
                    AND (COALESCE(e.customer_id::text, ''), COALESCE(e.project_name, '')) <> (used_rows.cust, used_rows.proj)
                )
              ) AS reused
       FROM used_rows
       LEFT JOIN customers c ON c.id = used_rows.customer_id
       ${customerScopeClause}
       GROUP BY used_rows.customer_id, c.name
       ORDER BY confirmed DESC`,
      customerParams,
    )
    return {
      top: topRows.rows.map((row) => ({
        materialId: row.material_id,
        materialCode: row.material_code,
        normalizedName: row.normalized_name,
        reuseCount: Number(row.reuse),
        projectCount: Number(row.projects),
        firstUsedAt: iso(row.first_used_at),
        lastUsedAt: iso(row.last_used_at),
      })),
      singleUseCount: Number(singleRows.rows[0]?.count ?? 0),
      customers: customerRows.rows.map((row) => {
        const confirmed = Number(row.confirmed)
        const reused = Number(row.reused)
        return {
          customerId: row.customer_id ?? '',
          customerName: row.customer_name || '',
          confirmedRows: confirmed,
          reusedRows: reused,
          reuseRate: computeReuseRate(confirmed, reused) ?? 0,
        }
      }),
    }
  } finally {
    client.release()
  }
}

// ── 读侧：一份 BOM 的复用率 ────────────────────────────────────────────────────────────

export type BomReuseSummary = {
  bomFileId: string
  // 已确认物料的行数（分母）
  confirmedRows: number
  // 其中用到「首次导入之前别的项目已经用过」的物料的行数（分子）
  reusedRows: number
  // 百分数，一位小数；没有已确认物料的行时是 null（界面与接口据此决定不显示）
  reuseRate: number | null
}

export const loadBomReuseSummary = async (payload: Payload, bomFileId: string): Promise<BomReuseSummary> => {
  void payload
  const client = await getDbPool().connect()
  try {
    const bom = await client.query<{ created_at: Date; customer_id: string | null; proj: string }>(
      `SELECT created_at, customer_id, COALESCE(project_name, '') AS proj FROM bom_files WHERE id = $1`,
      [bomFileId],
    )
    if (bom.rows.length === 0) throw new PublicError('BOM 不存在。', 404)
    const { created_at, customer_id, proj } = bom.rows[0]!
    const cust = customer_id ? String(customer_id) : ''
    const rows = await client.query<{ row_id: string; material_id: string }>(
      `SELECT u.bom_row_id AS row_id, u.material_id
       FROM material_usages u
       JOIN bom_rows r ON r.id = u.bom_row_id
       WHERE r.bom_file_id = $1`,
      [bomFileId],
    )
    const confirmedRows = rows.rows.length
    if (confirmedRows === 0) return { bomFileId, confirmedRows: 0, reusedRows: 0, reuseRate: null }
    const materialIds = [...new Set(rows.rows.map((row) => row.material_id))]
    // 「首次导入之前、别的项目里已经用过」：使用日志里的 add 事件（同步推导与演示数据都算——演示库靠 mock 让复用率看得见）
    const qualified = await client.query<{ material_id: string }>(
      `SELECT DISTINCT e.material_id
       FROM material_usage_events e
       WHERE e.kind = 'add' AND e.occurred_at < $1 AND e.material_id = ANY($2)
         AND (COALESCE(e.customer_id::text, ''), COALESCE(e.project_name, '')) <> ($3, $4)`,
      [created_at, materialIds, cust, proj],
    )
    const reusedMaterials = new Set(qualified.rows.map((row) => row.material_id))
    const reusedRows = rows.rows.filter((row) => reusedMaterials.has(row.material_id)).length
    return { bomFileId, confirmedRows, reusedRows, reuseRate: computeReuseRate(confirmedRows, reusedRows) }
  } finally {
    client.release()
  }
}
