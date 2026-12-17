import { randomBytes } from 'node:crypto'
import ExcelJS from 'exceljs'
import { APIError, type Payload, type Where } from 'payload'

import { can, canAccessCustomer, deniedMessage, seesEverything, type Actor } from '@/lib/access/policy'
import { getDbPool } from '@/lib/db/pool'
import type { Locale } from '@/i18n/config'
import { translatorFor } from '@/i18n/language'
import { runInTransaction } from '@/lib/payload/transaction'
import { putObject } from '@/lib/storage/objectStorage'
import {
  exportReviewActionText,
  exportRowStatusText,
  exportText,
  exportUnmatchedReasonText,
  resolveExportTemplateForBom,
} from '@/modules/bom'
import { flushStagedWebhookEvents, recordAudit, stageWebhookEventInTransaction } from '@/modules/platform'
import { assertExportAllowed } from '@/modules/review'

import { ensureStoredFileRecord } from '@/lib/storage/storedFiles'

// 交付包生成与交付台账服务（平台蓝图 4.7 / N7-03）。三页里的表名、表头、指标与状态叫法按导出语言取（词典 dp.*，不传时是中文）：
//   生成包含「交付结果 + 匹配质量报告 + 未匹配与待补库清单」三页的交付包 Excel，
//   强制经过四眼审批门禁（assertExportAllowed）与客户范围校验，存入对象存储并追加至只读交付台账（delivery-records）。

const relationId = (value: unknown): string => {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object' && 'id' in (value as object)) return String((value as { id: unknown }).id)
  return ''
}

const makeDeliveryNo = (): string => {
  const now = new Date()
  const ymd = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`
  const rand = randomBytes(3).toString('hex').toUpperCase()
  return `DLV-${ymd}-${rand}`
}

export type DeliverySummary = {
  totalRows: number
  matchedRows: number
  unmatchedRows: number
  reviewedRows: number
  matchRatePct: number
  templateName: string
  ruleVersionCode: string
  confidenceCounts: Record<string, number>
  unmatchedReasons: Record<string, number>
}

export type GenerateDeliveryPackageResult = {
  deliveryRecordId: string
  deliveryNo: string
  packageFileId: string
  filename: string
  summary: DeliverySummary
}

export const generateDeliveryPackage = async (
  payload: Payload,
  input: {
    bomFileId: string
    templateId?: string | null
    recipient?: string
    notes?: string
    markDelivered?: boolean
    // 导出语言：受理的接口记下界面语言；没有时是中文
    locale?: Locale
    user: Actor | null
  },
): Promise<GenerateDeliveryPackageResult> => {
  const locale = input.locale ?? 'zh'
  if (!input.user) throw new APIError('请先登录后再生成交付包。', 401)
  if (!can(input.user, 'bom.export')) throw new APIError(deniedMessage('bom.export'), 403)

  const bomFile = await payload
    .findByID({ collection: 'bom-files', id: input.bomFileId, depth: 1, overrideAccess: true })
    .catch(() => null)
  if (!bomFile) throw new APIError('BOM 不存在。', 404)

  const customerId = relationId(bomFile.customer)
  if (!canAccessCustomer(input.user, customerId)) {
    throw new APIError('当前账号无权导出该客户的交付包。', 403)
  }

  // 与标准导出共用同一条四眼审批门禁，不能借交付包绕过审批
  await assertExportAllowed(payload, String(bomFile.id))

  const customerName =
    bomFile.customer && typeof bomFile.customer === 'object' && 'name' in bomFile.customer
      ? String((bomFile.customer as { name?: string }).name || '')
      : ''
  const projectId = relationId(bomFile.project) || null

  const template = await resolveExportTemplateForBom(payload, {
    customerId,
    templateId: input.templateId ?? undefined,
  })

  // 读取 BOM 行、最新匹配运行、首选候选与最新人工复核结论
  const pool = getDbPool()
  const [rowsRes, runRes] = await Promise.all([
    pool.query<{
      id: string
      row_no: number
      refdes: string | null
      customer_part_number: string | null
      manufacturer_p_n: string | null
      description: string | null
      package_raw: string | null
      qty: number | null
      current_status: string
      normalized_data: Record<string, unknown> | null
    }>(
      `SELECT id, row_no, refdes, customer_part_number, manufacturer_p_n, description,
              package_raw, qty::float8 AS qty, current_status::text AS current_status, normalized_data
         FROM bom_rows
        WHERE bom_file_id = $1
        ORDER BY row_no ASC`,
      [bomFile.id],
    ),
    pool.query<{ id: string; rule_version_code: string | null }>(
      `SELECT mr.id, rv.version_code AS rule_version_code
         FROM matching_runs mr
         LEFT JOIN rule_versions rv ON rv.id = mr.rule_version_id
        WHERE mr.bom_file_id = $1
        ORDER BY mr.created_at DESC
        LIMIT 1`,
      [bomFile.id],
    ),
  ])

  const latestRunId = runRes.rows[0]?.id ?? null
  const ruleVersionCode = runRes.rows[0]?.rule_version_code || '—'
  const rowIds = rowsRes.rows.map((r) => r.id)

  type ResolvedCandidate = {
    materialCode: string
    normalizedName: string
    manufacturer: string
    manufacturerPN: string
    score: number
    confidence: string
  }
  const topCandidateByRow = new Map<string, ResolvedCandidate>()
  const latestReviewByRow = new Map<
    string,
    { decisionType: string; materialCode: string; normalizedName: string; manufacturer: string; manufacturerPN: string; note: string }
  >()

  if (rowIds.length > 0 && latestRunId) {
    const [candRes, revRes] = await Promise.all([
      pool.query<{
        bom_row_id: string
        score: number
        material_code: string | null
        normalized_name: string | null
        manufacturer: string | null
        manufacturer_p_n: string | null
      }>(
        `SELECT DISTINCT ON (mc.bom_row_id)
                mc.bom_row_id, mc.score::float8 AS score,
                m.material_code, m.normalized_name, m.manufacturer, m.manufacturer_p_n
           FROM matching_candidates mc
           LEFT JOIN materials m ON m.id = mc.material_id
          WHERE mc.matching_run_id = $1 AND mc.bom_row_id = ANY($2::uuid[])
          ORDER BY mc.bom_row_id, mc.rank ASC`,
        [latestRunId, rowIds],
      ),
      pool.query<{
        bom_row_id: string
        action: string
        comment: string | null
        material_code: string | null
        normalized_name: string | null
        manufacturer: string | null
        manufacturer_p_n: string | null
      }>(
        `SELECT DISTINCT ON (br.bom_row_id)
                br.bom_row_id, br.action::text AS action, br.comment,
                m.material_code, m.normalized_name, m.manufacturer, m.manufacturer_p_n
           FROM bom_row_reviews br
           LEFT JOIN materials m ON m.id = br.selected_material_id
          WHERE br.bom_row_id = ANY($1::uuid[])
          ORDER BY br.bom_row_id, br.created_at DESC`,
        [rowIds],
      ),
    ])

    for (const c of candRes.rows) {
      const score = Number(c.score || 0)
      topCandidateByRow.set(c.bom_row_id, {
        materialCode: c.material_code || '',
        normalizedName: c.normalized_name || '',
        manufacturer: c.manufacturer || '',
        manufacturerPN: c.manufacturer_p_n || '',
        score,
        confidence: score >= 90 ? 'high' : score >= 75 ? 'medium' : 'low',
      })
    }
    for (const r of revRes.rows) {
      latestReviewByRow.set(r.bom_row_id, {
        decisionType: r.action,
        materialCode: r.material_code || '',
        normalizedName: r.normalized_name || '',
        manufacturer: r.manufacturer || '',
        manufacturerPN: r.manufacturer_p_n || '',
        note: r.comment || '',
      })
    }
  }

  const deliveryNo = makeDeliveryNo()
  // 三页的内容只看数据：单独成一个函数，不碰数据库（可以用例直接验三页的内容）
  const { buffer, stats } = await buildDeliveryWorkbook({
    deliveryNo,
    bomLabel: bomFile.versionLabel,
    customerName: customerName || customerId,
    ruleVersionCode,
    templateName: template?.name ?? null,
    locale,
    rows: rowsRes.rows,
    topCandidateByRow,
    latestReviewByRow,
  })
  const { totalRows, matchedRows, unmatchedRows, reviewedRows, matchRatePct, confidenceCounts, unmatchedReasons } = stats
  const safeBase = bomFile.versionLabel.replace(/\.(xlsx|xlsm|xls|csv)$/i, '')
  const filename = `${deliveryNo}-${safeBase}-${exportText(locale, 'dp.fileSuffix')}.xlsx`

  const stored = await putObject({
    type: 'export',
    originalFilename: filename,
    buffer,
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })

  const summary: DeliverySummary = {
    totalRows,
    matchedRows,
    unmatchedRows,
    reviewedRows,
    matchRatePct,
    templateName: template?.name || '默认',
    ruleVersionCode,
    confidenceCounts,
    unmatchedReasons,
  }

  const actorId = String(input.user.id)
  const { recordId, packageFileId, stagedEvent } = await runInTransaction(payload, async (req) => {
    const storedDoc = await ensureStoredFileRecord(payload, {
      storageKey: stored.storageKey,
      filename: stored.filename,
      originalFilename: filename,
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      size: stored.size,
      sha256: stored.sha256,
      bucket: stored.bucket,
      uploadedBy: actorId,
      sourceType: 'export',
    })

    const created = await payload.create({
      collection: 'delivery-records',
      data: {
        deliveryNo,
        bomFile: bomFile.id,
        customer: customerId,
        project: projectId || undefined,
        exportTemplate: template?.id || undefined,
        packageFile: storedDoc.id,
        status: input.markDelivered ? 'delivered' : 'generated',
        summary,
        deliveredBy: actorId,
        recipient: input.recipient?.trim() || undefined,
        notes: input.notes?.trim() || undefined,
        deliveredAt: new Date().toISOString(),
      },
      req,
      overrideAccess: true,
    })

    await recordAudit(
      payload,
      {
        actor: actorId,
        module: 'export',
        action: 'create_delivery_package',
        targetType: 'delivery-records',
        targetId: String(created.id),
        afterData: {
          deliveryNo,
          bomFileId: String(bomFile.id),
          customerId,
          packageFileId: String(storedDoc.id),
          summary,
        },
      },
      { req },
    )

    // 交付包事件与交付记录同一事务落库（v0.38.0）：事务回滚时事件一并撤销，提交后由外箱可靠投递
    const stagedEvent = await stageWebhookEventInTransaction(payload, req, {
      event: 'delivery.created',
      customerId,
      data: {
        deliveryRecordId: String(created.id),
        deliveryNo,
        bomFileId: String(bomFile.id),
        packageFileId: String(storedDoc.id),
        filename,
        summary,
      },
    })

    return { recordId: String(created.id), packageFileId: String(storedDoc.id), stagedEvent }
  })

  await flushStagedWebhookEvents(payload, stagedEvent)

  return { deliveryRecordId: recordId, deliveryNo, packageFileId, filename, summary }
}

// buildDeliveryWorkbook 的输入：行、首选候选与最近一次复核结论，由 generateDeliveryPackage 查好后交进来
export type DeliveryRowInput = {
  id: string
  row_no: number
  refdes: string | null
  customer_part_number: string | null
  manufacturer_p_n: string | null
  description: string | null
  package_raw: string | null
  qty: number | null
  current_status: string
  normalized_data: Record<string, unknown> | null
}
export type DeliveryCandidate = {
  materialCode: string
  normalizedName: string
  manufacturer: string
  manufacturerPN: string
  score: number
  confidence: string
}
export type DeliveryReview = {
  decisionType: string
  materialCode: string
  normalizedName: string
  manufacturer: string
  manufacturerPN: string
  note: string
}
export type DeliveryWorkbookInput = {
  deliveryNo: string
  bomLabel: string | null
  customerName: string
  ruleVersionCode: string
  // 导出模板的名称；没有模板（传统 30 列）时为空
  templateName: string | null
  // 导出语言：不传时是中文
  locale?: Locale
  rows: DeliveryRowInput[]
  topCandidateByRow: Map<string, DeliveryCandidate>
  latestReviewByRow: Map<string, DeliveryReview>
}

// 拼交付包的三页（交付结果、匹配质量报告、未匹配与待补库清单）。只看交进来的数据，不碰数据库；
// 表名、表头、指标与状态叫法按导出语言取（词典 dp.*）
export const buildDeliveryWorkbook = async (input: DeliveryWorkbookInput): Promise<{
  buffer: Buffer
  stats: {
    totalRows: number
    matchedRows: number
    unmatchedRows: number
    reviewedRows: number
    matchRatePct: number
    confidenceCounts: Record<string, number>
    unmatchedReasons: Record<string, number>
  }
}> => {
  const { deliveryNo, bomLabel, customerName, ruleVersionCode, templateName, rows, topCandidateByRow, latestReviewByRow } = input
  const locale = input.locale ?? 'zh'
  const say = translatorFor(locale)
  const confidenceCounts: Record<string, number> = { high: 0, medium: 0, low: 0 }
  const unmatchedReasons: Record<string, number> = {}
  let matchedRows = 0
  let reviewedRows = 0

  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'AutoBOM'
  workbook.created = new Date()

  // 工作表 1：交付结果
  const resultSheet = workbook.addWorksheet(exportText(locale, 'dp.sheet.result'))
  resultSheet.columns = [
    { header: say('et.field.row.rowNo'), key: 'rowNo', width: 8 },
    { header: say('field.refdes'), key: 'refdes', width: 16 },
    { header: say('exp.col.customerPn'), key: 'customerPN', width: 18 },
    { header: say('dp.col.mpn'), key: 'mpn', width: 20 },
    { header: say('field.description'), key: 'desc', width: 32 },
    { header: say('field.package'), key: 'pkg', width: 12 },
    { header: say('field.qty'), key: 'qty', width: 8 },
    { header: say('exp.col.rowStatus'), key: 'status', width: 14 },
    { header: say('dp.col.resolvedCode'), key: 'resolvedCode', width: 18 },
    { header: say('dp.col.resolvedName'), key: 'resolvedName', width: 28 },
    { header: say('dp.col.resolvedMfr'), key: 'resolvedMfr', width: 16 },
    { header: say('dp.col.resolvedPn'), key: 'resolvedPn', width: 20 },
    { header: say('dp.col.score'), key: 'score', width: 10 },
    { header: say('dp.col.decision'), key: 'decision', width: 16 },
    { header: say('dp.col.note'), key: 'note', width: 24 },
  ]
  resultSheet.getRow(1).font = { bold: true }

  // 工作表 3：未匹配与待补库清单（先建数据结构，循环里顺便收集）
  const unmatchedList: Array<{
    rowNo: number
    refdes: string
    customerPN: string
    mpn: string
    desc: string
    pkg: string
    qty: number | string
    reason: string
  }> = []

  for (const row of rows) {
    const review = latestReviewByRow.get(row.id)
    const cand = topCandidateByRow.get(row.id)
    const isResolvedByReview = review && (review.decisionType === 'confirm_candidate' || review.decisionType === 'manual_bind')
    const isRejectedOrIgnored = review && (review.decisionType === 'reject_all' || review.decisionType === 'ignore_row')
    if (review && review.decisionType !== 'reopen') reviewedRows += 1

    const resolvedCode = isResolvedByReview ? review.materialCode : isRejectedOrIgnored ? '' : cand?.materialCode || ''
    const resolvedName = isResolvedByReview ? review.normalizedName : isRejectedOrIgnored ? '' : cand?.normalizedName || ''
    const resolvedMfr = isResolvedByReview ? review.manufacturer : isRejectedOrIgnored ? '' : cand?.manufacturer || ''
    const resolvedPn = isResolvedByReview ? review.manufacturerPN : isRejectedOrIgnored ? '' : cand?.manufacturerPN || ''

    if (resolvedCode) {
      matchedRows += 1
      const conf = cand?.confidence || 'high'
      confidenceCounts[conf] = (confidenceCounts[conf] || 0) + 1
    } else if (!isRejectedOrIgnored) {
      const diag =
        row.normalized_data && typeof row.normalized_data.matchingDiagnostics === 'object'
          ? (row.normalized_data.matchingDiagnostics as { unmatchedReason?: string })
          : null
      const reason = diag?.unmatchedReason || 'no_candidate'
      unmatchedReasons[reason] = (unmatchedReasons[reason] || 0) + 1
      unmatchedList.push({
        rowNo: row.row_no,
        refdes: row.refdes || '',
        customerPN: row.customer_part_number || '',
        mpn: row.manufacturer_p_n || '',
        desc: row.description || '',
        pkg: row.package_raw || '',
        qty: row.qty ?? '',
        reason: exportUnmatchedReasonText(reason, locale),
      })
    }

    resultSheet.addRow({
      rowNo: row.row_no,
      refdes: row.refdes || '',
      customerPN: row.customer_part_number || '',
      mpn: row.manufacturer_p_n || '',
      desc: row.description || '',
      pkg: row.package_raw || '',
      qty: row.qty ?? '',
      // 行状态、人工结论写叫法，不写代码（与工作台的状态标记、复核按钮同一个说法）
      status: exportRowStatusText(row.current_status, locale),
      resolvedCode,
      resolvedName,
      resolvedMfr,
      resolvedPn,
      score: cand ? cand.score : '',
      decision: exportReviewActionText(review?.decisionType, locale),
      note: review?.note || '',
    })
  }

  const totalRows = rows.length
  const unmatchedRows = unmatchedList.length
  const matchRatePct = totalRows > 0 ? Math.round((matchedRows / totalRows) * 1000) / 10 : 0

  // 工作表 2：匹配质量报告
  const reportSheet = workbook.addWorksheet(exportText(locale, 'dp.sheet.report'))
  reportSheet.columns = [
    { header: say('dp.col.metric'), key: 'metric', width: 26 },
    { header: say('dp.col.metricValue'), key: 'value', width: 42 },
  ]
  reportSheet.getRow(1).font = { bold: true }
  reportSheet.addRows([
    { metric: say('dp.metric.deliveryNo'), value: deliveryNo },
    { metric: say('dp.metric.bom'), value: bomLabel },
    { metric: say('field.customer'), value: customerName },
    { metric: say('dp.metric.ruleVersion'), value: ruleVersionCode },
    { metric: say('dp.metric.template'), value: templateName || say('dp.metric.templateDefault') },
    { metric: say('dp.metric.generatedAt'), value: new Date().toISOString() },
    { metric: say('dp.metric.totalRows'), value: totalRows },
    { metric: say('dp.metric.matchedRows'), value: matchedRows },
    { metric: say('dp.metric.unmatchedRows'), value: unmatchedRows },
    { metric: say('dp.metric.reviewedRows'), value: reviewedRows },
    { metric: say('dp.metric.matchRate'), value: matchRatePct },
    { metric: say('dp.metric.highRows'), value: confidenceCounts.high || 0 },
    { metric: say('dp.metric.mediumRows'), value: confidenceCounts.medium || 0 },
    { metric: say('dp.metric.lowRows'), value: confidenceCounts.low || 0 },
    ...Object.entries(unmatchedReasons).map(([k, v]) => ({ metric: say('dp.metric.unmatchedReason', { reason: exportUnmatchedReasonText(k, locale) }), value: v })),
  ])

  // 工作表 3：未匹配与待补库清单
  const unmatchedSheet = workbook.addWorksheet(exportText(locale, 'dp.sheet.unmatched'))
  unmatchedSheet.columns = [
    { header: say('et.field.row.rowNo'), key: 'rowNo', width: 8 },
    { header: say('field.refdes'), key: 'refdes', width: 16 },
    { header: say('exp.col.customerPn'), key: 'customerPN', width: 18 },
    { header: say('dp.col.mpn'), key: 'mpn', width: 20 },
    { header: say('field.description'), key: 'desc', width: 34 },
    { header: say('field.package'), key: 'pkg', width: 12 },
    { header: say('field.qty'), key: 'qty', width: 8 },
    { header: say('dp.col.reason'), key: 'reason', width: 22 },
  ]
  unmatchedSheet.getRow(1).font = { bold: true }
  for (const item of unmatchedList) unmatchedSheet.addRow(item)

  const buffer = Buffer.from(await workbook.xlsx.writeBuffer())

  return {
    buffer,
    stats: { totalRows, matchedRows, unmatchedRows, reviewedRows, matchRatePct, confidenceCounts, unmatchedReasons },
  }
}

export const listDeliveryLedger = async (
  payload: Payload,
  input: { user: Actor | null; customerId?: string; bomFileId?: string; limit?: number },
) => {
  if (!input.user) throw new APIError('请先登录后再查看交付台账。', 401)
  if (!can(input.user, 'bom.read')) throw new APIError(deniedMessage('bom.read'), 403)
  if (input.customerId && !seesEverything(input.user) && !canAccessCustomer(input.user, input.customerId)) {
    throw new APIError('当前账号无权查看该客户的交付台账。', 403)
  }

  const clauses: Where[] = []
  if (input.customerId) clauses.push({ customer: { equals: input.customerId } })
  if (input.bomFileId) clauses.push({ bomFile: { equals: input.bomFileId } })

  return payload.find({
    collection: 'delivery-records',
    where: clauses.length > 0 ? { and: clauses } : undefined,
    sort: '-deliveredAt',
    limit: Math.max(1, Math.min(200, Number(input.limit || 50))),
    depth: 1,
    user: input.user,
    overrideAccess: false,
  })
}
