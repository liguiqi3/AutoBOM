import { randomBytes } from 'node:crypto'
import ExcelJS from 'exceljs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { getDbPool } from '@/lib/db/pool'
import { clearOutbox, listOutbox } from '@/lib/messaging'
import { getPayloadClient } from '@/lib/payload'
import { getObjectBuffer } from '@/lib/storage/objectStorage'
import { generateDeliveryPackage, listDeliveryLedger, loadAnalyticsReport, runScheduledReport } from '@/modules/conversion'
import { roleId } from '../helpers/roles'

// N7-03 & N7-04 交付包、交付台账、三类统计报表与定时报表集成测试
describe('N7-03 / N7-04：交付包台账与运营/质量/人员报表', () => {
  const marker = `dlvrpt-${randomBytes(4).toString('hex')}`
  const created = {
    users: [] as string[],
    customers: [] as string[],
    materials: [] as string[],
    storedFiles: [] as string[],
    bomFiles: [] as string[],
    bomRows: [] as string[],
    ruleVersions: [] as string[],
    matchingRuns: [] as string[],
    deliveries: [] as string[],
    schedules: [] as string[],
  }
  let payload: Awaited<ReturnType<typeof getPayloadClient>>
  let adminUser: Record<string, unknown>
  let engineerUser: Record<string, unknown>
  let scopedUser: Record<string, unknown>
  let customerAId = ''
  let customerApprovalId = ''
  let bomId = ''
  let approvalBomId = ''

  const loadActor = async (id: string) =>
    (await payload.findByID({ collection: 'users', id, depth: 1, overrideAccess: true })) as unknown as Record<string, unknown>

  beforeAll(async () => {
    payload = await getPayloadClient()

    const custA = await payload.create({
      collection: 'customers',
      data: { name: `${marker}-CustA`, code: `${marker}-CA`, status: 'active' },
      overrideAccess: true,
    })
    const custB = await payload.create({
      collection: 'customers',
      data: { name: `${marker}-CustApproval`, code: `${marker}-CB`, status: 'active', reviewApprovalRequired: true },
      overrideAccess: true,
    })
    customerAId = String(custA.id)
    customerApprovalId = String(custB.id)
    created.customers.push(customerAId, customerApprovalId)

    const makeUser = async (tag: string, roleCode: 'admin' | 'engineer' | 'user', customers?: string[]) => {
      const email = `${marker}-${tag}@autobom.test`
      const u = await payload.create({
        collection: 'users',
        data: {
          email,
          username: `${marker}_${tag}`,
          password: 'TestPassword123!',
          role: await roleId(payload, roleCode),
          status: 'active',
          _verified: true,
          ...(customers ? { accessibleCustomers: customers } : {}),
        },
        overrideAccess: true,
      })
      created.users.push(String(u.id))
      return loadActor(String(u.id))
    }
    adminUser = await makeUser('admin', 'admin')
    engineerUser = await makeUser('eng', 'engineer')
    scopedUser = await makeUser('scoped', 'user', [customerAId])

    const mat = await payload.create({
      collection: 'materials',
      data: {
        materialCode: `${marker}-M1`,
        normalizedName: `${marker} 100nF 0603`,
        category: '电容',
        manufacturer: 'MURATA',
        manufacturerPN: `${marker}-GRM188`,
        defaultPackage: '0603',
        lifecycleStatus: 'active',
        isActive: true,
      },
      overrideAccess: true,
    })
    created.materials.push(String(mat.id))

    const sf = await payload.create({
      collection: 'stored-files',
      data: {
        storageKey: `raw/bom/test/${marker}.xlsx`,
        filename: `${marker}.xlsx`,
        originalFilename: `${marker}.xlsx`,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        size: 100,
        sha256: marker.padEnd(64, '0'),
        bucket: 'local',
        sourceType: 'bom',
      },
      overrideAccess: true,
    })
    created.storedFiles.push(String(sf.id))

    const bom = await payload.create({
      collection: 'bom-files',
      data: {
        file: sf.id,
        customer: custA.id,
        versionLabel: `${marker}-PCBA-V1.xlsx`,
        hash: `${marker}-h1`,
        parseStatus: 'completed',
        rowCount: 2,
      },
      overrideAccess: true,
    })
    bomId = String(bom.id)
    created.bomFiles.push(bomId)

    const approvalBom = await payload.create({
      collection: 'bom-files',
      data: {
        file: sf.id,
        customer: custB.id,
        versionLabel: `${marker}-Approval-V1.xlsx`,
        hash: `${marker}-h2`,
        parseStatus: 'completed',
        rowCount: 1,
      },
      overrideAccess: true,
    })
    approvalBomId = String(approvalBom.id)
    created.bomFiles.push(approvalBomId)

    const rv = await payload.create({
      collection: 'rule-versions',
      data: { versionCode: `${marker}-rv1`, hash: `${marker}-rvh1`, status: 'draft' },
      overrideAccess: true,
    })
    created.ruleVersions.push(String(rv.id))

    const run = await payload.create({
      collection: 'matching-runs',
      data: {
        bomFile: bom.id,
        customer: custA.id,
        ruleVersion: rv.id,
        status: 'completed',
        stats: {
          confidenceCounts: { high: 1, medium: 0, low: 0 },
          unmatchedReasonCounts: { no_pn_in_library: 1 },
        },
      },
      overrideAccess: true,
    })
    created.matchingRuns.push(String(run.id))

    const row1 = await payload.create({
      collection: 'bom-rows',
      data: {
        bomFile: bom.id,
        customer: custA.id,
        rowNo: 1,
        refdes: 'C1',
        manufacturerPN: `${marker}-GRM188`,
        description: '100nF 0603',
        packageRaw: '0603',
        qty: 4,
        rawData: {},
        currentStatus: 'confirmed',
      },
      overrideAccess: true,
    })
    const row2 = await payload.create({
      collection: 'bom-rows',
      data: {
        bomFile: bom.id,
        customer: custA.id,
        rowNo: 2,
        refdes: 'U9',
        manufacturerPN: `${marker}-MISSING-IC`,
        description: '定制电源芯片',
        packageRaw: 'QFN-24',
        qty: 1,
        rawData: {},
        normalizedData: { matchingDiagnostics: { unmatchedReason: 'no_pn_in_library' } },
        currentStatus: 'needs_review',
      },
      overrideAccess: true,
    })
    created.bomRows.push(String(row1.id), String(row2.id))

    await payload.create({
      collection: 'matching-candidates',
      data: {
        matchingRun: run.id,
        bomRow: row1.id,
        customer: custA.id,
        material: mat.id,
        rank: 1,
        score: 98,
        matchSource: 'pn',
      },
      overrideAccess: true,
    })

    // 模拟一次复核后被另一位工程师改判（验证推翻率统计）
    const nowIso = new Date().toISOString()
    await payload.create({
      collection: 'bom-row-reviews',
      data: {
        bomRow: row1.id,
        matchingRun: run.id,
        customer: custA.id,
        action: 'confirm_candidate',
        selectedMaterial: mat.id,
        reviewedBy: String(engineerUser.id),
        reviewedAt: nowIso,
      },
      overrideAccess: true,
    })
    await payload.create({
      collection: 'bom-row-reviews',
      data: {
        bomRow: row1.id,
        matchingRun: run.id,
        customer: custA.id,
        action: 'manual_bind',
        selectedMaterial: mat.id,
        reviewedBy: String(adminUser.id),
        reviewedAt: nowIso,
        comment: '改手工绑定核验',
      },
      overrideAccess: true,
    })
  }, 60_000)

  afterAll(async () => {
    const pool = getDbPool()
    if (created.deliveries.length > 0) {
      const pkgFiles = await pool.query<{ package_file_id: string }>(
        'SELECT package_file_id FROM delivery_records WHERE id = ANY($1::uuid[])',
        [created.deliveries],
      )
      for (const r of pkgFiles.rows) if (r.package_file_id) created.storedFiles.push(r.package_file_id)
      await pool.query('DELETE FROM delivery_records WHERE id = ANY($1::uuid[])', [created.deliveries])
    }
    if (created.schedules.length > 0) {
      await pool.query('DELETE FROM scheduled_reports WHERE id = ANY($1::uuid[])', [created.schedules])
    }
    if (created.bomRows.length > 0) {
      await pool.query('DELETE FROM bom_row_reviews WHERE bom_row_id = ANY($1::uuid[])', [created.bomRows])
      await pool.query('DELETE FROM matching_candidates WHERE bom_row_id = ANY($1::uuid[])', [created.bomRows])
      await pool.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [created.bomRows])
    }
    if (created.matchingRuns.length > 0) {
      await pool.query('DELETE FROM matching_runs WHERE id = ANY($1::uuid[])', [created.matchingRuns])
    }
    if (created.bomFiles.length > 0) {
      await pool.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [created.bomFiles])
    }
    if (created.ruleVersions.length > 0) {
      await pool.query('DELETE FROM rule_versions WHERE id = ANY($1::uuid[])', [created.ruleVersions])
    }
    if (created.storedFiles.length > 0) {
      await pool.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [created.storedFiles])
    }
    if (created.materials.length > 0) {
      await pool.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [created.materials])
    }
    if (created.users.length > 0) {
      await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[])', [created.users])
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [created.users])
    }
    if (created.customers.length > 0) {
      await pool.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [created.customers])
    }
  })

  it('N7-03：生成三页交付包（交付结果+匹配质量报告+未匹配清单）、写入交付台账并受四眼审批门禁约束', async () => {
    // 需四眼审批的客户未通过前，生成交付包必须返回 403
    await expect(
      generateDeliveryPackage(payload, { bomFileId: approvalBomId, user: engineerUser as never }),
    ).rejects.toMatchObject({ status: 403 })

    // 正常 BOM 生成交付包。显式用系统默认模板：不指定时按「客户默认 → 全局默认」解析，并行跑着的导出模板用例
    // 会临时建一个全局默认模板，它收尾删掉之后这里的交付记录就插不进去（外键失效）
    const pkg = await generateDeliveryPackage(payload, {
      bomFileId: bomId,
      templateId: 'legacy',
      recipient: '客户采购部',
      notes: '首批试产交付',
      markDelivered: true,
      user: engineerUser as never,
    })
    created.deliveries.push(pkg.deliveryRecordId)
    expect(pkg.deliveryNo).toMatch(/^DLV-\d{8}-[0-9A-F]{6}$/)
    expect(pkg.summary).toMatchObject({
      totalRows: 2,
      matchedRows: 1,
      unmatchedRows: 1,
      reviewedRows: 1,
      matchRatePct: 50,
    })

    // 解析生成的 Excel 文件，核对三张工作表内容
    const sfDoc = await payload.findByID({ collection: 'stored-files', id: pkg.packageFileId, overrideAccess: true })
    const buf = await getObjectBuffer(sfDoc.bucket || 'local', sfDoc.storageKey)
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(buf as unknown as ArrayBuffer)
    expect(wb.worksheets.map((ws) => ws.name)).toEqual(['交付结果', '匹配质量报告', '未匹配与待补库清单'])
    expect(wb.getWorksheet('交付结果')?.rowCount).toBe(3) // 1 header + 2 rows
    expect(wb.getWorksheet('未匹配与待补库清单')?.rowCount).toBe(2) // 1 header + 1 unmatched row

    // 导出语言随请求传进来：英文交付包的三页是英文表名，文件名里的「交付包」也是英文
    const english = await generateDeliveryPackage(payload, { bomFileId: bomId, templateId: 'legacy', user: engineerUser as never, locale: 'en' })
    created.deliveries.push(english.deliveryRecordId)
    expect(english.filename).toMatch(/-delivery package\.xlsx$/)
    const englishDoc = await payload.findByID({ collection: 'stored-files', id: english.packageFileId, overrideAccess: true })
    const englishBook = new ExcelJS.Workbook()
    await englishBook.xlsx.load((await getObjectBuffer(englishDoc.bucket || 'local', englishDoc.storageKey)) as unknown as ArrayBuffer)
    expect(englishBook.worksheets.map((ws) => ws.name)).toEqual(['Delivery result', 'Matching quality report', 'Unmatched and to be added'])
    expect(String(englishBook.getWorksheet('Delivery result')?.getRow(1).getCell(1).value)).toBe('Row No.')

    // 交付台账查询按客户范围隔离
    const ledgerForScoped = await listDeliveryLedger(payload, { user: scopedUser as never, bomFileId: bomId })
    expect(ledgerForScoped.docs.map((d) => String(d.id))).toContain(pkg.deliveryRecordId)
    await expect(
      listDeliveryLedger(payload, { user: scopedUser as never, customerId: customerApprovalId }),
    ).rejects.toMatchObject({ status: 403 })
  })

  it('N7-04：聚合运营、质量与人员三类指标并运行定时报表发送邮件与留痕', async () => {
    const report = await loadAnalyticsReport(payload, { user: adminUser as never, windowDays: 30, customerId: customerAId })
    expect(report.operations.totalBoms).toBeGreaterThanOrEqual(1)
    expect(report.operations.averageMatchRatePct).toBe(50)
    expect(report.quality.confidenceBreakdown.high).toBeGreaterThanOrEqual(1)
    // 未匹配原因按当前待复核行的诊断统计，补料建议带着原因、涉及 BOM 数与最近出现时间
    expect(report.quality.unmatchedRows).toBeGreaterThanOrEqual(1)
    expect(report.quality.unmatchedReasons.some((r) => r.reason === 'no_pn_in_library' && r.count >= 1)).toBe(true)
    const suggestion = report.quality.topUnmatchedItems.find((i) => i.signature === `${marker}-MISSING-IC`)
    expect(suggestion).toMatchObject({ bomCount: 1, reason: 'no_pn_in_library', occurrences: 1 })
    expect(suggestion?.lastSeenAt).toEqual(expect.any(String))
    // v2.40.0：逐日匹配质量趋势（按 BOM 创建日 UTC 统计）至少含创建了 BOM 的那一天
    expect(report.quality.dailyTrend.length).toBeGreaterThanOrEqual(1)
    const trendDay = report.quality.dailyTrend.find((d) => d.boms >= 1)
    expect(trendDay).toMatchObject({ date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), boms: expect.any(Number), rows: expect.any(Number), matchedRows: expect.any(Number), needsReviewRows: expect.any(Number), manualOverrideCount: expect.any(Number), matchRatePct: expect.any(Number) })

    // 人员复核绩效：engineerUser 的 1 条 confirm_candidate 随后被 adminUser 改判为 manual_bind
    const engMetric = report.reviewers.find((r) => r.userId === String(engineerUser.id))
    expect(engMetric).toMatchObject({ reviewedRows: 1, confirmedCount: 1, overturnedCount: 1, overturnRatePct: 100 })

    // 范围外客户报表 403
    await expect(
      loadAnalyticsReport(payload, { user: scopedUser as never, customerId: customerApprovalId }),
    ).rejects.toMatchObject({ status: 403 })

    // 创建定时报表并立即执行（mock 邮件写入发件箱，不联网）
    clearOutbox()
    const sched = await payload.create({
      collection: 'scheduled-reports',
      data: {
        name: `${marker}-周报`,
        reportType: 'comprehensive',
        cronExpression: '0 9 * * 1',
        windowDays: 30,
        customer: customerAId,
        recipients: ['ops@autobom.test'],
        notifyIm: true,
        isActive: true,
      },
      overrideAccess: true,
    })
    created.schedules.push(String(sched.id))

    const runRes = await runScheduledReport(payload, { reportId: String(sched.id), user: adminUser as never })
    expect(runRes.runSummary.emailsSent).toBe(1)
    expect(runRes.runSummary.imSent).toBe(true)
    const outbox = listOutbox()
    expect(outbox.some((m) => m.channel === 'email' && m.to === 'ops@autobom.test')).toBe(true)
    expect(outbox.some((m) => m.channel === 'im')).toBe(true)
    // 本地调用没有带语言、也没有选：报表记的是默认的中文，邮件与即时通讯的标题都是中文
    expect(sched.locale).toBe('zh')
    expect(outbox.find((m) => m.channel === 'email')?.subject).toBe(`AutoBOM 定时报表：${marker}-周报`)
    expect(outbox.find((m) => m.channel === 'im')?.subject).toBe(`AutoBOM 定时报表：${marker}-周报`)

    // 报表上改了语言：邮件与即时通讯摘要跟着用那种语言写，数字不变
    clearOutbox()
    await payload.update({ collection: 'scheduled-reports', id: sched.id, data: { locale: 'fr' }, overrideAccess: true })
    await runScheduledReport(payload, { reportId: String(sched.id), user: adminUser as never })
    const french = listOutbox()
    expect(french.find((m) => m.channel === 'email')?.subject).toBe(`Rapport programmé AutoBOM : ${marker}-周报`)
    // 运营那一行在法文里写成「叫法在前、数量在后」，数字照旧都在
    expect(french.find((m) => m.channel === 'email')?.text).toContain(
      `BOM au total : ${runRes.report.operations.totalBoms} (${runRes.report.operations.completedBoms} terminés`,
    )
    expect(french.find((m) => m.channel === 'im')?.subject).toBe(`Rapport programmé AutoBOM : ${marker}-周报`)
  })
})
