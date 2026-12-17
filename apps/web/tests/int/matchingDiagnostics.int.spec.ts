// @vitest-environment node
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { roleId } from '../helpers/roles'
import { lockTeardown } from '../helpers/teardownLock'
import type { User } from '@/payload-types'
import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { loadBomDetail } from '@/modules/bom'
import { loadMatchingRunDetail, runMatchingForBomFile } from '@/modules/matching'
import { loadReviewWorkbench } from '@/modules/review'

type Account = User & { collection: 'users' }

// N4-01 / N4-02 端到端链路集成测试（空库自给自足）：
// 真实跑一次 runMatchingForBomFile（1 条精确 PN 高置信命中 + 1 条未知 PN 未匹配 + 1 条空白行），
// 校验 matching-runs.stats、matching-candidates.scoreBreakdown、bom_rows.normalized_data.matchingDiagnostics、
// 以及 loadMatchingRunDetail / loadReviewWorkbench / loadBomDetail 三个读取入口的一致性。
describe('匹配置信分级、结构化依据与未匹配原因（N4-02）', () => {
  let payload: Payload
  const marker = `int-diag-${Date.now().toString(36)}`
  const ids = {
    customer: '',
    engineer: '',
    material: '',
    stored: '',
    bom: '',
    rowHit: '',
    rowMissPn: '',
    rowBlank: '',
    runId: '',
  }
  let engineer: Account

  beforeAll(async () => {
    payload = await getPayload({ config })
    ids.customer = String(
      (await payload.create({ collection: 'customers', data: { name: `${marker}-cust`, code: `${marker}-C`, status: 'active' }, overrideAccess: true })).id,
    )
    const engId = String(
      (
        await payload.create({
          collection: 'users',
          data: {
            email: `${marker}-eng@autobom.test`,
            username: `${marker}-eng`,
            password: 'TestPassword123!',
            role: await roleId(payload, 'engineer'),
            status: 'active',
            _verified: true,
          },
          overrideAccess: true,
        })
      ).id,
    )
    ids.engineer = engId
    engineer = { ...(await payload.findByID({ collection: 'users', id: engId, depth: 0, overrideAccess: true })), collection: 'users' } as Account

    const pn = `DIAG-PN-${marker}`
    ids.material = String(
      (
        await payload.create({
          collection: 'materials',
          data: {
            materialCode: `DIAG-M-${marker}`,
            normalizedName: '贴片电容 100nF 50V 0603',
            manufacturer: 'MURATA',
            manufacturerPN: pn,
            category: '电容',
            defaultPackage: '0603',
            lifecycleStatus: 'active',
            isActive: true,
          },
          overrideAccess: true,
        })
      ).id,
    )
    ids.stored = String(
      (
        await payload.create({
          collection: 'stored-files',
          data: {
            filename: `${marker}.xlsx`,
            originalFilename: `${marker}.xlsx`,
            size: 64,
            sha256: `sha-${marker}`,
            storageKey: `int/${marker}.xlsx`,
            bucket: 'autobom',
            sourceType: 'bom',
          },
          overrideAccess: true,
        })
      ).id,
    )
    ids.bom = String(
      (
        await payload.create({
          collection: 'bom-files',
          data: {
            file: ids.stored,
            customer: ids.customer,
            versionLabel: `${marker}.xlsx`,
            hash: `hash-${marker}`,
            parseStatus: 'completed',
            rowCount: 3,
          },
          overrideAccess: true,
        })
      ).id,
    )
    ids.rowHit = String(
      (
        await payload.create({
          collection: 'bom-rows',
          data: {
            bomFile: ids.bom,
            customer: ids.customer,
            rowNo: 1,
            refdes: 'C1',
            manufacturerPN: pn,
            packageRaw: '0603',
            description: '贴片电容 100nF 0603',
            qty: 4,
            currentStatus: 'unprocessed',
            rawData: {},
            normalizedData: { parameterHints: { category: '电容', package: '0603' } },
          },
          overrideAccess: true,
        })
      ).id,
    )
    ids.rowMissPn = String(
      (
        await payload.create({
          collection: 'bom-rows',
          data: {
            bomFile: ids.bom,
            customer: ids.customer,
            rowNo: 2,
            refdes: 'U99',
            manufacturerPN: `UNKNOWN-PN-${marker}`,
            description: '未知专用芯片',
            qty: 1,
            currentStatus: 'unprocessed',
            rawData: {},
            normalizedData: { parameterHints: {} },
          },
          overrideAccess: true,
        })
      ).id,
    )
    ids.rowBlank = String(
      (
        await payload.create({
          collection: 'bom-rows',
          data: {
            bomFile: ids.bom,
            customer: ids.customer,
            rowNo: 3,
            refdes: 'M1',
            manufacturerPN: '',
            description: '',
            qty: 1,
            currentStatus: 'unprocessed',
            rawData: {},
            normalizedData: { parameterHints: {} },
          },
          overrideAccess: true,
        })
      ).id,
    )
  })

  afterAll(async () => {
    const pool = getDbPool()
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      // 与其它并行用例文件的收尾事务排队执行，不让两边互相等对方锁住的通知行（成因见 helpers/teardownLock.ts）
      await lockTeardown(client)
      if (ids.runId) {
        await client.query('DELETE FROM matching_candidates WHERE matching_run_id = $1', [ids.runId])
        await client.query('DELETE FROM matching_runs WHERE id = $1', [ids.runId])
      }
      const rowIds = [ids.rowHit, ids.rowMissPn, ids.rowBlank].filter(Boolean)
      if (rowIds.length > 0) await client.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [rowIds])
      if (ids.bom) await client.query('DELETE FROM bom_files WHERE id = $1', [ids.bom])
      if (ids.stored) await client.query('DELETE FROM stored_files WHERE id = $1', [ids.stored])
      if (ids.material) await client.query('DELETE FROM materials WHERE id = $1', [ids.material])
      if (ids.engineer) await client.query('DELETE FROM users WHERE id = $1', [ids.engineer])
      if (ids.customer) await client.query('DELETE FROM customers WHERE id = $1', [ids.customer])
      await client.query('COMMIT')
    } catch {
      await client.query('ROLLBACK')
    } finally {
      client.release()
    }
  })

  it('runMatchingForBomFile 落库 confidenceCounts / unmatchedReasonCounts / 行级 matchingDiagnostics，并贯通三大查询服务', async () => {
    const outcome = await runMatchingForBomFile(payload, {
      bomFileId: ids.bom,
      customerId: ids.customer,
      triggeredBy: ids.engineer,
    })
    ids.runId = outcome.matchingRunId

    // 1. 运行统计落库
    const runDoc = await payload.findByID({ collection: 'matching-runs', id: ids.runId, depth: 0, overrideAccess: true })
    const stats = (runDoc.stats || {}) as Record<string, unknown>
    expect(stats.confidenceCounts).toEqual({ high: 1, medium: 0, low: 0 })
    const reasons = (stats.unmatchedReasonCounts || {}) as Record<string, number>
    expect(reasons.pn_not_in_library).toBe(1)
    expect(reasons.no_identifiable_fields).toBe(1)

    // 2. 行级 normalizedData.matchingDiagnostics 落库
    const [hitRow, missRow, blankRow] = await Promise.all([
      payload.findByID({ collection: 'bom-rows', id: ids.rowHit, depth: 0, overrideAccess: true }),
      payload.findByID({ collection: 'bom-rows', id: ids.rowMissPn, depth: 0, overrideAccess: true }),
      payload.findByID({ collection: 'bom-rows', id: ids.rowBlank, depth: 0, overrideAccess: true }),
    ])
    // 首选是料号精确命中：不是替代料、不是并列；没有候选的两行同样为空
    expect((hitRow.normalizedData as Record<string, unknown>)?.matchingDiagnostics).toEqual({
      topConfidence: 'high',
      topTied: false,
      unmatchedReason: null,
      substituteSource: null,
    })
    expect((missRow.normalizedData as Record<string, unknown>)?.matchingDiagnostics).toEqual({
      topConfidence: null,
      topTied: false,
      unmatchedReason: 'pn_not_in_library',
      substituteSource: null,
    })
    expect((blankRow.normalizedData as Record<string, unknown>)?.matchingDiagnostics).toEqual({
      topConfidence: null,
      topTied: false,
      unmatchedReason: 'no_identifiable_fields',
      substituteSource: null,
    })
    // 这一份数据里没有首选并列的行
    expect(stats.tiedRows).toBe(0)

    // 3. loadMatchingRunDetail
    const runDetail = await loadMatchingRunDetail(ids.runId, engineer)
    expect(runDetail).not.toBeNull()
    expect(runDetail!.stats.confidenceCounts.high).toBe(1)
    expect(runDetail!.stats.unmatchedReasonCounts.pn_not_in_library).toBe(1)
    expect(runDetail!.stats.unmatchedReasonCounts.no_identifiable_fields).toBe(1)
    expect(runDetail!.top1).toHaveLength(1)
    expect(runDetail!.top1[0].confidence).toBe('high')
    expect(runDetail!.top1[0].evidence.some((e) => e.kind === 'pn_exact')).toBe(true)

    // 4. loadReviewWorkbench
    const workbench = await loadReviewWorkbench(ids.bom, engineer, { view: 'all' })
    expect(workbench).not.toBeNull()
    const wbHit = workbench!.rows.find((r) => r.id === ids.rowHit)
    const wbMiss = workbench!.rows.find((r) => r.id === ids.rowMissPn)
    const wbBlank = workbench!.rows.find((r) => r.id === ids.rowBlank)
    expect(wbHit?.candidates[0]?.confidence).toBe('high')
    expect(wbHit?.candidates[0]?.evidence.some((e) => e.kind === 'pn_exact')).toBe(true)
    expect(wbMiss?.unmatchedReason).toBe('pn_not_in_library')
    expect(wbBlank?.unmatchedReason).toBe('no_identifiable_fields')

    // 5. loadBomDetail
    const bomDetail = await loadBomDetail(ids.bom, engineer)
    expect(bomDetail).not.toBeNull()
    expect(bomDetail!.candidates).toHaveLength(1)
    expect(bomDetail!.candidates[0].confidence).toBe('high')
    expect(bomDetail!.candidates[0].evidence.some((e) => e.kind === 'pn_exact')).toBe(true)
  })
})
