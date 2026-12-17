import type { Pool } from 'pg'
import { getPayload, type Payload } from 'payload'

import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import type { RowStatus } from '@/modules/review'
import { ensureDefaultRuleVersion } from '@/modules/matching/services/simpleMatcher'

// 转换对比用例的夹具：一份匹配已经完成的 BOM，六行各是一种状态。不跑真实导入与匹配，按匹配完成后的样子直接造记录。
//   R1 待定，建议采用的物料就是原始的那只料；R2 待定，建议采用另一只料；R3 未匹配；
//   R4 已替代（人工确认了另一只料）；R5 保留原厂（人工驳回了全部候选）；R6 已忽略
export type ConversionSeed = {
  customerId: string
  bomId: string
  // 位号 → 行 ID
  rows: Record<string, string>
}

export const seedConversionDiff = async (marker: string, reviewerId: string): Promise<{ seed: ConversionSeed; cleanup: () => Promise<void> }> => {
  const payload: Payload = await getPayload({ config })
  const ruleVersionId = String((await ensureDefaultRuleVersion(payload)).id)
  const created = { customers: [] as string[], stored: [] as string[], materials: [] as string[], bomFiles: [] as string[], runs: [] as string[] }
  const cleanup = async () => {
    // 只按记下来的 ID 删：行、候选、确认记录按所属 BOM / 运行删，放进一个事务
    const pool: Pool = getDbPool()
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      if (created.runs.length > 0) {
        await client.query('DELETE FROM matching_candidates WHERE matching_run_id = ANY($1::uuid[])', [created.runs])
        await client.query('DELETE FROM bom_row_reviews WHERE matching_run_id = ANY($1::uuid[])', [created.runs])
        await client.query('DELETE FROM matching_runs WHERE id = ANY($1::uuid[])', [created.runs])
      }
      if (created.bomFiles.length > 0) {
        await client.query('DELETE FROM bom_rows WHERE bom_file_id = ANY($1::uuid[])', [created.bomFiles])
        await client.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [created.bomFiles])
      }
      if (created.materials.length > 0) await client.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [created.materials])
      if (created.stored.length > 0) await client.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [created.stored])
      // 审计日志的 target_id 是文本列：这次夹具造出来的记录的审计一并清掉，只按记下来的 ID
      await client.query('DELETE FROM audit_logs WHERE target_id = ANY($1::text[])', [[...created.customers, ...created.bomFiles, ...created.runs]])
      if (created.customers.length > 0) await client.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [created.customers])
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  const customer = await payload.create({ collection: 'customers', data: { name: `${marker}-Cust`, code: `${marker}-C`, status: 'active' }, overrideAccess: true })
  created.customers.push(String(customer.id))
  const customerId = String(customer.id)
  const stored = await payload.create({
    collection: 'stored-files',
    data: { filename: `${marker}.xlsx`, originalFilename: `${marker}.xlsx`, size: 128, sha256: marker, storageKey: `int/${marker}.xlsx`, bucket: 'autobom', sourceType: 'bom' },
    overrideAccess: true,
  })
  created.stored.push(String(stored.id))
  const material = async (suffix: string, pkg: string) => {
    const mat = await payload.create({
      collection: 'materials',
      data: { materialCode: `${marker}-${suffix}`, normalizedName: `贴片电阻 ${suffix} ${marker}`, category: '电阻', manufacturer: 'Yageo', manufacturerPN: `${marker}-PN-${suffix}`, defaultPackage: pkg, isActive: true },
      overrideAccess: true,
    })
    created.materials.push(String(mat.id))
    return String(mat.id)
  }
  const materialA = await material('A', '0603')
  const materialB = await material('B', '0805')

  const bom = await payload.create({
    collection: 'bom-files',
    data: { file: stored.id, customer: customerId, versionLabel: `${marker}-raw.xlsx`, hash: `${marker}-bom`, parseStatus: 'completed', rowCount: 6 },
    overrideAccess: true,
  })
  created.bomFiles.push(String(bom.id))
  const run = await payload.create({
    collection: 'matching-runs',
    data: { bomFile: bom.id, customer: customerId, ruleVersion: ruleVersionId, status: 'completed', stats: { rowCount: 6 } },
    overrideAccess: true,
  })
  created.runs.push(String(run.id))

  const rows: Record<string, string> = {}
  // 一行的候选；不给物料就是不建候选（未匹配）
  const makeRow = async (refdes: string, status: RowStatus, candidateMaterial: string | null) => {
    const row = await payload.create({
      collection: 'bom-rows',
      data: { bomFile: bom.id, customer: customerId, rowNo: Object.keys(rows).length + 1, refdes, manufacturerPN: `${marker}-PN-A`, description: `电阻 ${refdes}`, packageRaw: '0603', qty: 1, rawData: { refdes }, currentStatus: status },
      overrideAccess: true,
    })
    rows[refdes] = String(row.id)
    if (!candidateMaterial) return null
    const candidate = await payload.create({
      collection: 'matching-candidates',
      data: { bomRow: row.id, matchingRun: run.id, customer: customerId, material: candidateMaterial, rank: 1, score: 90, matchSource: 'pn', reviewStatus: 'pending', isSelected: true },
      overrideAccess: true,
    })
    return String(candidate.id)
  }
  const decide = async (refdes: string, action: 'confirm_candidate' | 'reject_all', selectedCandidate?: string | null) => {
    await payload.create({
      collection: 'bom-row-reviews',
      data: { bomRow: rows[refdes], matchingRun: run.id, customer: customerId, selectedCandidate: selectedCandidate ?? undefined, selectedMaterial: action === 'confirm_candidate' ? materialB : undefined, action, reviewedBy: reviewerId, reviewedAt: new Date().toISOString() },
      overrideAccess: true,
    })
  }

  await makeRow('R1', 'matched', materialA)
  await makeRow('R2', 'matched', materialB)
  await makeRow('R3', 'needs_review', null)
  await decide('R4', 'confirm_candidate', await makeRow('R4', 'confirmed', materialB))
  await decide('R5', 'reject_all', await makeRow('R5', 'rejected', materialB))
  await makeRow('R6', 'ignored', null)

  return { seed: { customerId, bomId: String(bom.id), rows }, cleanup }
}
