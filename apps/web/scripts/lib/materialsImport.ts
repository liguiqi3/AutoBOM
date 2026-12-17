import { createHash } from 'crypto'
import { readFile } from 'fs/promises'
import path from 'path'

import { Client } from 'pg'

import { insertImportJobRow, insertMaterialStagingRows, markImportCompleted, markImportFailed, readMaterialSource, upsertMaterialsWithParams } from '../../src/modules/conversion'

// 物料库导入的命令行实现。核心逻辑在 lib/imports/materials.ts（与 Web 导入 Worker 共用）：
// 全部行进暂存，有效行在一个事务里按物料编码 upsert 并重建参数与别名，所以同一份文件重复导入不产生重复物料。
// pnpm import:materials 与 pnpm import:materials:fast 两个命令都走这里。
// 此前 import:materials 是另一份逐条新建的旧实现：重复导入时在第一条已存在的编码上因唯一约束报错，
// 任务停在「运行中」，失败前已写入的行也不会回滚
export const importMaterialsFromCli = async (file: string, mode: string) => {
  const sourceHash = createHash('sha256').update(await readFile(file)).digest('hex')
  const { records, staging } = await readMaterialSource(file)

  const client = new Client({ connectionString: process.env.DATABASE_URL })
  await client.connect()
  const importJobId = await insertImportJobRow(client, sourceHash)
  try {
    await client.query('begin')
    await insertMaterialStagingRows(client, staging, importJobId)
    const materialIds = await upsertMaterialsWithParams(client, records, importJobId)
    await client.query("update staging_material_records set validation_status = 'committed', updated_at = now() where import_job_id = $1 and validation_status = 'valid'", [importJobId])
    await client.query('commit')
    await client.end()

    await markImportCompleted(importJobId, {
      committed: materialIds.size,
      total: staging.length,
      invalid: staging.filter((record) => record.validationStatus === 'invalid').length,
      skipped: staging.filter((record) => record.validationStatus === 'skipped').length,
      source: path.basename(file),
      sha256: sourceHash,
      mode,
    })
    return { importJob: importJobId, committed: materialIds.size, total: staging.length }
  } catch (error) {
    await client.query('rollback').catch(() => undefined)
    await client.end().catch(() => undefined)
    await markImportFailed(importJobId, error)
    throw error
  }
}
