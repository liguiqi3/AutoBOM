import { randomUUID } from 'node:crypto'
import type { Payload, PayloadRequest } from 'payload'
import type { ConfidenceLevel, CoreMatchSource, RowDiffKind, RowMatchSnapshot, UnmatchedReason } from '@autobom/core'

import { getDbPool } from '@/lib/db/pool'

// 发布前仿真的逐行差异（rule-simulation-rows）的整批写入与清理。
// 一份仿真可能有两千行差异，逐条经 Payload 新建要几十秒（每条都要过字段校验、读回文档）；这里整批写入，一个事务里几条语句。
// 表名与列名是 Payload 的 postgres 适配器建出来的那一套（字段名的蛇形写法），与迁移 20261210_100000_rule_simulations
// 及 20261210_110000_rule_simulation_truth_rows 保持一致

// 一条插入语句带多少行：每行十二个参数，五百行离 PostgreSQL 单条语句的参数上限（65535）还远
const ROWS_PER_STATEMENT = 500
const TABLE = 'rule_simulation_rows'
const KIND_ENUM = 'enum_rule_simulation_rows_kind'
const COLUMNS = ['id', 'simulation_id', 'bom_file_id', 'bom_row_id', 'row_no', 'refdes', 'description', 'kind', 'score_delta', 'baseline', 'candidate', 'truth']
const CASTS = ['uuid', 'uuid', 'uuid', 'varchar', 'numeric', 'varchar', 'varchar', KIND_ENUM, 'numeric', 'jsonb', 'jsonb', 'jsonb']

// 存下来的那一行的首选：给人看的字段，不带依据明细。
// truthKind / truthUncertain 只有「与真值表对不上」的行才有：这一份结果在哪一点上对不上（核对不了的那一种记在 truthUncertain）
export type StoredSide = {
  topMaterialId: string | null
  topMaterialCode?: string
  topMaterialName?: string
  topScore: number | null
  topSource: CoreMatchSource | null
  topConfidence: ConfidenceLevel | null
  unmatchedReason: UnmatchedReason | null
  candidateCount: number
  truthKind?: string | null
  truthUncertain?: boolean
}

// 与真值表对不上的行命中的真值记录说了什么：给了类别，或者绑了期望物料（两者都可能有）
export type StoredTruth = {
  category: string | null
  expectedMaterial: { id: string; code: string; name: string } | null
}

export type StoredSimulationRow = {
  bomFileId: string | null
  bomRowId: string
  rowNo: number
  refdes: string
  description: string
  // 差异表里只有结果不一样的行，不会出现 unchanged；拿真值表核对、对不上的行记成 truth_mismatch（它同时也可以是一条差异）
  kind: RowDiffKind | 'truth_mismatch'
  scoreDelta: number | null
  baseline: StoredSide
  candidate: StoredSide
  // 只有 truth_mismatch 的行有；差异行上是空的
  truth?: StoredTruth | null
}

export const storedSideOf = (snapshot: RowMatchSnapshot): StoredSide => ({
  topMaterialId: snapshot.topMaterialId ?? null,
  topMaterialCode: snapshot.topMaterialCode,
  topMaterialName: snapshot.topMaterialName,
  topScore: snapshot.topScore ?? null,
  topSource: snapshot.topSource ?? null,
  topConfidence: snapshot.topConfidence ?? null,
  unmatchedReason: snapshot.unmatchedReason ?? null,
  candidateCount: snapshot.candidateCount,
})

const cut = (value: unknown, length: number) => String(value ?? '').slice(0, length)

type SqlClient = { query: (sql: string, values?: unknown[]) => Promise<unknown> }

const writeRows = async (client: SqlClient, simulationId: string, rows: StoredSimulationRow[]) => {
  for (let offset = 0; offset < rows.length; offset += ROWS_PER_STATEMENT) {
    const values: unknown[] = []
    const tuples = rows.slice(offset, offset + ROWS_PER_STATEMENT).map((row) => {
      const base = values.length
      values.push(
        randomUUID(),
        simulationId,
        row.bomFileId,
        cut(row.bomRowId, 64),
        row.rowNo,
        cut(row.refdes, 200),
        cut(row.description, 2000),
        row.kind,
        row.scoreDelta,
        JSON.stringify(row.baseline),
        JSON.stringify(row.candidate),
        // 差异行没有真值信息：写 jsonb 的 null（不是 SQL 的 NULL），读回来是 null
        JSON.stringify(row.truth ?? null),
      )
      return `(${CASTS.map((cast, column) => `$${base + column + 1}::${cast}`).join(', ')})`
    })
    await client.query(`insert into ${TABLE} (${COLUMNS.join(', ')}) values ${tuples.join(', ')}`, values)
  }
}

// 删掉某些仿真的逐行差异。传 req 时并入调用方的事务（集合的删除前钩子）；按仿真 ID 删，一次最多两百份
export const clearSimulationRows = async (payload: Payload, simulationIds: string[], req?: PayloadRequest): Promise<void> => {
  for (let offset = 0; offset < simulationIds.length; offset += 200) {
    await payload.db.deleteMany({
      collection: 'rule-simulation-rows',
      where: { simulation: { in: simulationIds.slice(offset, offset + 200) } },
      req,
    })
  }
}

// 整批写入一份仿真的逐行差异，返回写入的行数。先清掉这份仿真已有的差异再写：同一份记录重复执行也不会留两份。
// 这几条语句自成一个小事务；记录本身的状态由调用方在之后经 Payload 更新（那一步会写审计）。
// 两步之间进程挂掉时，差异行留着而记录停在「运行中」——记录不会再被处理，删掉它时差异行一并清掉
export const insertSimulationRows = async (simulationId: string, rows: StoredSimulationRow[]): Promise<number> => {
  const client = await getDbPool().connect()
  try {
    await client.query('begin')
    await client.query(`delete from ${TABLE} where simulation_id = $1::uuid`, [simulationId])
    await writeRows(client, simulationId, rows)
    await client.query('commit')
  } catch (error) {
    await client.query('rollback').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
  return rows.length
}

export const countSimulationRows = async (simulationId: string): Promise<number> => {
  const result = await getDbPool().query<{ n: number }>(`select count(*)::int as n from ${TABLE} where simulation_id = $1::uuid`, [simulationId])
  return Number(result.rows[0]?.n ?? 0)
}
