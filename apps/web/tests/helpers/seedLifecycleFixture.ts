import type { Payload } from 'payload'

import { getDbPool } from '@/lib/db/pool'
import { ensureDefaultRuleVersion } from '@/modules/matching'

export type LifecycleE2EFixture = {
  marker: string
  customerId: string
  customerName: string
  storedFileId: string
  bomReadyId: string
  bomReadyLabel: string
  bomMergeAId: string
  bomMergeALabel: string
  bomMergeBId: string
  bomMergeBLabel: string
  createdBomIds: string[]
}

export const seedLifecycleE2E = async (payload: Payload): Promise<LifecycleE2EFixture> => {
  const marker = `e2elc-${Date.now().toString(36)}`
  const ruleVersion = await ensureDefaultRuleVersion(payload)

  const customer = await payload.create({
    collection: 'customers',
    data: { name: `E2E生命周期客户-${marker}`, code: `${marker.toUpperCase()}`, status: 'active', reviewApprovalRequired: false } as never,
    overrideAccess: true,
  })
  const storedFile = await payload.create({
    collection: 'stored-files',
    data: {
      filename: `${marker}.xlsx`,
      originalFilename: `${marker}.xlsx`,
      size: 128,
      sha256: `${marker}-sha`,
      storageKey: `e2e/${marker}.xlsx`,
      bucket: 'autobom',
      sourceType: 'bom',
    } as never,
    overrideAccess: true,
  })

  const createBomWithRows = async (
    label: string,
    lines: Array<{ refdes: string; mpn: string; desc: string; status: 'confirmed' | 'matched' }>,
    completedReview: boolean,
  ) => {
    const bom = await payload.create({
      collection: 'bom-files',
      data: {
        file: storedFile.id,
        customer: customer.id,
        versionLabel: label,
        hash: `${marker}-${label}`,
        parseStatus: 'completed',
        rowCount: lines.length,
        reviewCompletedAt: completedReview ? new Date().toISOString() : undefined,
      } as never,
      overrideAccess: true,
    })
    await payload.create({
      collection: 'matching-runs',
      data: { bomFile: bom.id, customer: customer.id, ruleVersion: ruleVersion.id, status: 'completed', stats: { rowCount: lines.length } } as never,
      overrideAccess: true,
    })
    for (let i = 0; i < lines.length; i += 1) {
      await payload.create({
        collection: 'bom-rows',
        data: {
          bomFile: bom.id,
          customer: customer.id,
          rowNo: i + 1,
          rawData: { Refdes: lines[i].refdes, MPN: lines[i].mpn, Desc: lines[i].desc },
          refdes: lines[i].refdes,
          manufacturerPN: lines[i].mpn,
          description: lines[i].desc,
          qty: 1,
          normalizedData: { mpn: lines[i].mpn },
          currentStatus: lines[i].status,
        } as never,
        overrideAccess: true,
      })
    }
    return String(bom.id)
  }

  const bomReadyLabel = `${marker}-ready.xlsx`
  const bomReadyId = await createBomWithRows(
    bomReadyLabel,
    [
      { refdes: 'R1', mpn: 'RES-1K-0402', desc: '1K 0402', status: 'confirmed' },
      { refdes: 'R2', mpn: 'RES-2K-0402', desc: '2K 0402', status: 'confirmed' },
      { refdes: 'C1', mpn: 'CAP-100N-0402', desc: '100nF 0402', status: 'confirmed' },
    ],
    true,
  )
  const bomMergeALabel = `${marker}-boardA.xlsx`
  const bomMergeAId = await createBomWithRows(
    bomMergeALabel,
    [
      { refdes: 'U1', mpn: 'MCU-A1', desc: 'MCU Board A', status: 'matched' },
      { refdes: 'C10', mpn: 'CAP-1U-A', desc: '1uF Board A', status: 'matched' },
    ],
    false,
  )
  const bomMergeBLabel = `${marker}-boardB.xlsx`
  const bomMergeBId = await createBomWithRows(
    bomMergeBLabel,
    [{ refdes: 'J1', mpn: 'CONN-B1', desc: 'Connector Board B', status: 'matched' }],
    false,
  )

  return {
    marker,
    customerId: String(customer.id),
    customerName: customer.name,
    storedFileId: String(storedFile.id),
    bomReadyId,
    bomReadyLabel,
    bomMergeAId,
    bomMergeALabel,
    bomMergeBId,
    bomMergeBLabel,
    createdBomIds: [bomReadyId, bomMergeAId, bomMergeBId],
  }
}

export const cleanupLifecycleE2E = async (fixture: LifecycleE2EFixture) => {
  const pool = getDbPool()
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    // 收集该客户下全部 BOM（包括测试期间拆分/合并生成的新 BOM）
    const { rows } = await client.query<{ id: string }>('SELECT id FROM bom_files WHERE customer_id = $1', [fixture.customerId])
    const allBomIds = [...new Set([...fixture.createdBomIds, ...rows.map((r) => r.id)])]
    await client.query('DELETE FROM audit_logs WHERE target_id = ANY($1::text[])', [[...allBomIds, fixture.customerId]])
    await client.query('DELETE FROM bom_status_transitions WHERE bom_file_id = ANY($1::uuid[])', [allBomIds])
    await client.query('DELETE FROM bom_row_comments WHERE bom_file_id = ANY($1::uuid[])', [allBomIds])
    await client.query('DELETE FROM bom_row_reviews WHERE bom_row_id IN (SELECT id FROM bom_rows WHERE bom_file_id = ANY($1::uuid[]))', [allBomIds])
    await client.query('DELETE FROM matching_candidates WHERE bom_row_id IN (SELECT id FROM bom_rows WHERE bom_file_id = ANY($1::uuid[]))', [allBomIds])
    await client.query('DELETE FROM matching_runs WHERE bom_file_id = ANY($1::uuid[])', [allBomIds])
    await client.query('DELETE FROM bom_rows WHERE bom_file_id = ANY($1::uuid[])', [allBomIds])
    await client.query('DELETE FROM bom_files_rels WHERE parent_id = ANY($1::uuid[]) OR bom_files_id = ANY($1::uuid[])', [allBomIds])
    await client.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [allBomIds])
    await client.query('DELETE FROM stored_files WHERE id = $1', [fixture.storedFileId])
    await client.query('DELETE FROM customers WHERE id = $1', [fixture.customerId])
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}
