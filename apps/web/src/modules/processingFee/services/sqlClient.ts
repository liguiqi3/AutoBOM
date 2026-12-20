// 只有一个数据库连接（pg 的 query）时的两个入口：命令行导入与 Worker 里没有 Payload 实例，
// 物料导入（A 路）经这里的两个函数取现行清单、登记见过的加工费代码（两路的接缝，签名由主流程约定，不要改）。
// 除此之外的读写一律走 services/library.ts 的 Payload 服务（那里带权限点与审计）。
// 这两个函数不做权限与审计：调用方（导入流程）自己兜错，登记是幂等的、重复登记不动已有的行。
import { normalizeFeeCode, type ProcessingFeeList } from '@autobom/core'

import { feeListOf } from './feeModel'

// 连接形状：pg 的 Client / Pool 都有 query（lib/errors/record.ts 里的 Client 同形）
export type SqlClient = { query: (text: string, values?: unknown[]) => Promise<unknown> }

// pg 的 query 回 QueryResult（.rows）；有的包装直接回数组——两种都认
const rowsOf = (result: unknown): Record<string, unknown>[] => {
  if (Array.isArray(result)) return result as Record<string, unknown>[]
  if (result !== null && typeof result === 'object' && Array.isArray((result as { rows?: unknown }).rows)) return (result as { rows: Record<string, unknown>[] }).rows
  return []
}

// 现行发布的那一份规则清单（含统一上调）。没有发布过任何版本时回 null；
// 读失败（迁移还没跑到、连接断了）也回 null——调用方按「没有加工费」处理，不让导入整体失败
export const loadPublishedProcessingFeeList = async (client: Pick<SqlClient, 'query'>): Promise<ProcessingFeeList | null> => {
  try {
    const rows = rowsOf(
      await client.query(`SELECT "version", "note", "source", "sources", "base_fees", "dfm_checks", "uplift"
        FROM "processing_fee_lists" WHERE "status" = 'active' LIMIT 1`),
    )
    const row = rows[0]
    if (!row) return null
    // 行是 snake_case，按 feeListOf 的宽松形状转成 camelCase 再解析
    const list = feeListOf({
      version: row.version,
      note: row.note,
      source: row.source,
      sources: row.sources,
      baseFees: row.base_fees,
      dfmChecks: row.dfm_checks,
      uplift: row.uplift,
    })
    return list
  } catch {
    return null
  }
}

// 登记导入时见过的加工费代码（归一键，normalizeFeeCode 的结果）。幂等：已经在库里的键不动（ON CONFLICT DO NOTHING，
// 不改它已有的映射）；新键建一行 rule_id 空、mapped_by 空——只是登记过，还没有人决定。
// 抛错由调用方兜住（登记失败不影响导入），这里不另外吞错
export const registerFeeCodes = async (client: Pick<SqlClient, 'query'>, keys: string[]): Promise<void> => {
  const normalized = [...new Set(keys.map(normalizeFeeCode).filter(Boolean))]
  if (normalized.length === 0) return
  // 一批一批插（参数最多 65535 个，一批 500 个键、每个 1 个参数，绰绰有余）
  for (let at = 0; at < normalized.length; at += 500) {
    const batch = normalized.slice(at, at + 500)
    const placeholders = batch.map((_, index) => `($${index + 1}, '', '')`).join(', ')
    await client.query(
      `INSERT INTO "processing_fee_code_maps" ("fee_code_key", "rule_id", "note") VALUES ${placeholders} ON CONFLICT ("fee_code_key") DO NOTHING`,
      batch,
    )
  }
}
