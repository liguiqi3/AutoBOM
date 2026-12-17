import type { Pool } from 'pg'
import { getPayload, type Payload } from 'payload'

import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { ensureDefaultRuleVersion } from '@/modules/matching/services/simpleMatcher'

// 换版对比用例的夹具：同一客户的新旧两版 BOM——不跑真实导入与匹配，按匹配完成后的样子直接造记录。
// 旧版 3 行都有人工结论：R1 未变化、R2 变更（换了料号）、R3 在新版被删除；新版另有新增行 L1
export type CompareSeed = {
  customerId: string
  baseBomId: string
  targetBomId: string
  materialA: string
}

export const seedComparePair = async (marker: string, reviewerId: string): Promise<{ seed: CompareSeed; cleanup: () => Promise<void> }> => {
  const payload: Payload = await getPayload({ config })
  // 匹配运行必须挂一个已发布的规则版本（空库上由它自建默认版本）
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
      // 审计日志的 target_id 是文本列：这次夹具造出来的记录（客户、BOM、运行）的审计一并清掉，只按记下来的 ID
      const everything = [...created.customers, ...created.bomFiles, ...created.runs]
      await client.query('DELETE FROM audit_logs WHERE target_id = ANY($1::text[])', [everything])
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
  const material = async (suffix: string) => {
    const mat = await payload.create({
      collection: 'materials',
      data: { materialCode: `${marker}-${suffix}`, normalizedName: `贴片电阻 ${suffix} ${marker}`, category: '电阻', manufacturer: 'Yageo', manufacturerPN: `${marker}-PN-${suffix}`, defaultPackage: '0603', isActive: true },
      overrideAccess: true,
    })
    created.materials.push(String(mat.id))
    return String(mat.id)
  }
  const materialA = await material('A')
  const materialB = await material('B')

  const makeBom = async (label: string, lines: Array<{ refdes: string; mpn: string; desc: string }>) => {
    const bom = await payload.create({
      collection: 'bom-files',
      data: { file: stored.id, customer: customerId, versionLabel: label, hash: `${marker}-${label}`, parseStatus: 'completed', rowCount: lines.length },
      overrideAccess: true,
    })
    created.bomFiles.push(String(bom.id))
    const run = await payload.create({
      collection: 'matching-runs',
      data: { bomFile: bom.id, customer: customerId, ruleVersion: ruleVersionId, status: 'completed', stats: { rowCount: lines.length } },
      overrideAccess: true,
    })
    created.runs.push(String(run.id))
    const rows: Record<string, string> = {}
    for (const [index, line] of lines.entries()) {
      const row = await payload.create({
        collection: 'bom-rows',
        data: { bomFile: bom.id, customer: customerId, rowNo: index + 1, refdes: line.refdes, manufacturerPN: line.mpn, description: line.desc, qty: 1, rawData: { refdes: line.refdes }, currentStatus: 'matched' },
        overrideAccess: true,
      })
      rows[line.refdes] = String(row.id)
      const materialId = line.mpn.endsWith('B') ? materialB : materialA
      await payload.create({
        collection: 'matching-candidates',
        data: { bomRow: row.id, matchingRun: run.id, customer: customerId, material: materialId, rank: 1, score: 90, matchSource: 'pn', reviewStatus: 'pending', isSelected: false },
        overrideAccess: true,
      })
    }
    return { id: String(bom.id), runId: String(run.id), rows }
  }

  const base = await makeBom(`${marker}-old.xlsx`, [
    { refdes: 'R1', mpn: `${marker}-PN-A`, desc: '电阻 A' },
    { refdes: 'R2', mpn: `${marker}-PN-A`, desc: '电阻 A' },
    { refdes: 'R3', mpn: `${marker}-PN-A`, desc: '电阻 A' },
  ])
  const target = await makeBom(`${marker}-new.xlsx`, [
    { refdes: 'R1', mpn: `${marker}-PN-A`, desc: '电阻 A' },
    { refdes: 'R2', mpn: `${marker}-PN-B`, desc: '电阻 B' },
    { refdes: 'L1', mpn: `${marker}-PN-A`, desc: '电感' },
  ])

  // 旧版三行的人工结论：R1 确认候选、R2 手工绑定、R3 全部驳回
  const decide = async (rowId: string, action: 'confirm_candidate' | 'manual_bind' | 'reject_all') => {
    const cand = await payload.find({ collection: 'matching-candidates', where: { bomRow: { equals: rowId } }, limit: 1, depth: 0, overrideAccess: true })
    await payload.create({
      collection: 'bom-row-reviews',
      data: {
        bomRow: rowId,
        matchingRun: base.runId,
        customer: customerId,
        selectedCandidate: action === 'confirm_candidate' ? cand.docs[0]?.id : undefined,
        selectedMaterial: action === 'manual_bind' ? materialB : materialA,
        action,
        reviewedBy: reviewerId,
        reviewedAt: new Date().toISOString(),
      },
      overrideAccess: true,
    })
    const status = action === 'confirm_candidate' || action === 'manual_bind' ? 'confirmed' : 'rejected'
    await payload.update({ collection: 'bom-rows', id: rowId, data: { currentStatus: status }, overrideAccess: true })
  }
  await decide(base.rows.R1, 'confirm_candidate')
  await decide(base.rows.R2, 'manual_bind')
  await decide(base.rows.R3, 'reject_all')

  return { seed: { customerId, baseBomId: base.id, targetBomId: target.id, materialA }, cleanup }
}
