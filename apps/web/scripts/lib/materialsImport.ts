import { createHash } from 'crypto'
import { readFile } from 'fs/promises'
import path from 'path'

import { Client } from 'pg'

import {
  assignMaterialCodes,
  insertImportJobRow,
  insertMaterialStagingRows,
  loadProcessingFeeListForImport,
  lockMaterialImport,
  markImportCompleted,
  markImportFailed,
  readMaterialSource,
  registerSeenFeeCodes,
  seenFeeKeysOf,
  splitMaterialCosts,
  unlockMaterialImport,
  upsertMaterialsWithParams,
} from '../../src/modules/conversion'

// 物料库导入的命令行实现。核心逻辑在 services/imports/materials.ts（与 Web 导入 Worker 共用）：
// 全部行进暂存，有效行在一个事务里按 AB 物料编码 upsert 并重建参数与别名，所以同一份文件重复导入不产生重复物料。
// pnpm import:materials 与 pnpm import:materials:fast 两个命令都走这里。
// 此前 import:materials 是另一份逐条新建的旧实现：重复导入时在第一条已存在的编码上因唯一约束报错，
// 任务停在「运行中」，失败前已写入的行也不会回滚
export const importMaterialsFromCli = async (file: string, mode: string) => {
  const sourceHash = createHash('sha256').update(await readFile(file)).digest('hex')
  const { records, staging } = await readMaterialSource(file)

  const client = new Client({ connectionString: process.env.DATABASE_URL })
  await client.connect()
  // 总成本拆分（第 197 节 A 路）：规则清单走 materialFees（两路的接缝，与 Worker 的同一个函数）。
  // 清单取不到、或取清单时查询抛错，都在接缝里兜成 null（记一条日志），导入照常按 no-rule 拆
  const feeList = await loadProcessingFeeListForImport(client)
  splitMaterialCosts(records, feeList)

  const importJobId = await insertImportJobRow(client, sourceHash)
  let materialIds = new Map<string, string>()
  let writable = records
  try {
    // 会话级咨询锁与 Web 导入 Worker 是同一把：顺序号分配与唯一性核对都要对「最新的库」做
    await lockMaterialImport(client)
    try {
      await client.query('begin')
      // 顺序号分配与唯一性核对在事务内、staging 写入之前：撞号的行带着原因进暂存，不参与 upsert
      writable = await assignMaterialCodes(client, records, staging)
      await insertMaterialStagingRows(client, staging, importJobId)
      materialIds = await upsertMaterialsWithParams(client, writable, importJobId)
      await client.query("update staging_material_records set validation_status = 'committed', updated_at = now() where import_job_id = $1 and validation_status = 'valid'", [importJobId])
      await client.query('commit')
    } finally {
      await unlockMaterialImport(client)
    }

    // 导入提交之后登记见过的加工费用代码：幂等，失败只在接缝里记日志，不影响导入结果
    await registerSeenFeeCodes(client, seenFeeKeysOf(writable))
    await client.end()

    await markImportCompleted(importJobId, {
      committed: materialIds.size,
      total: staging.length,
      invalid: staging.filter((record) => record.validationStatus === 'invalid').length,
      skipped: staging.filter((record) => record.validationStatus === 'skipped').length,
      source: path.basename(file),
      sha256: sourceHash,
      mode,
      // 拆分依据留痕（评审 P2-3）：这次导入用的是哪一版规则清单（null = 还没有发布过规则库，按 no-rule 拆）
      feeListVersion: feeList?.version ?? null,
    })
    return { importJob: importJobId, committed: materialIds.size, total: staging.length }
  } catch (error) {
    await client.query('rollback').catch(() => undefined)
    await client.end().catch(() => undefined)
    await markImportFailed(importJobId, error)
    throw error
  }
}
