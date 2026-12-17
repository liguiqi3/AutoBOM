import type { Job } from 'bullmq'
import type { Payload as PayloadClient } from 'payload'

import { localeOf } from '@/i18n/language'
import type { BomRowReview } from '@/payload-types'
import { withBomJobLock } from '@/lib/db/bomMutex'
import { getPayloadClient } from '@/lib/payload'
import { runInTransaction } from '@/lib/payload/transaction'
import { createBomConversionExport, resolveExportTemplateForBom, type ConversionCandidate, type ConversionReview } from '@/modules/bom'
import { runAutoSyncForBom, type AutoSyncJobData } from '@/modules/integrations'
import { notifyRecipients } from '@/modules/notify'
import { flushStagedWebhookEvents, stageWebhookEventInTransaction } from '@/modules/platform'

export type ExportJobData = {
  bomFileId: string
  matchingRunId?: string
  customerId: string
  triggeredBy?: string
  // 可选导出模板 ID；'legacy' 强制走传统 30 列；省略时按客户偏好的模板 → 客户默认 → 全局默认 → 传统 30 列回退
  exportTemplateId?: string
  // 导出语言（表名、表头与取值按它写）：受理的接口记下界面语言；没有时是中文
  locale?: string
}

const relationId = (value: unknown) => {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object' && 'id' in value) return String(value.id)
  return ''
}

// 异步导出（PRD §13.5 / P1-05）：按匹配运行生成 BOM 转化结果文件，
// 写回对象存储与 stored-files，并把导出信息记录到 matching-runs.stats
export const processExportJob = async (job: Job<ExportJobData>) => {
  const payload: PayloadClient = await getPayloadClient()
  const { bomFileId, customerId, triggeredBy } = job.data

  return withBomJobLock(bomFileId, { waitMs: 15_000 }, async () => {
  const bomFile = await payload.findByID({ collection: 'bom-files', id: bomFileId, overrideAccess: true })

  // 指定运行则使用指定值，否则取该 BOM 最近一次运行
  let matchingRunId = job.data.matchingRunId || ''
  if (!matchingRunId) {
    const latest = await payload.find({
      collection: 'matching-runs',
      where: { bomFile: { equals: bomFileId } },
      sort: '-createdAt',
      limit: 1,
      overrideAccess: true,
    })
    matchingRunId = latest.docs[0]?.id || ''
  }
  if (!matchingRunId) throw new Error('该 BOM 尚无匹配运行记录，无法导出。')

  const customer = await payload
    .findByID({ collection: 'customers', id: customerId, overrideAccess: true })
    .catch(() => null)
  const customerName = customer?.name || customerId

  const [rowsResult, candidatesResult] = await Promise.all([
    payload.find({
      collection: 'bom-rows',
      where: { bomFile: { equals: bomFileId } },
      sort: 'rowNo',
      limit: 2000,
      overrideAccess: true,
    }),
    payload.find({
      collection: 'matching-candidates',
      where: { matchingRun: { equals: matchingRunId } },
      sort: 'rank',
      limit: 2000,
      depth: 0,
      overrideAccess: true,
    }),
  ])

  const candidatesByRow = new Map<string, ConversionCandidate[]>()
  for (const candidate of candidatesResult.docs) {
    const rowId = relationId(candidate.bomRow)
    const materialId = relationId(candidate.material)
    if (!materialId) continue
    candidatesByRow.set(rowId, [
      ...(candidatesByRow.get(rowId) || []),
      {
        material: materialId,
        rank: candidate.rank,
        score: candidate.score,
        matchSource: candidate.matchSource || 'rule',
        reasonSummary: candidate.reasonSummary || '',
        scoreBreakdown: (candidate.scoreBreakdown ?? {}) as Record<string, unknown>,
      },
    ])
  }

  // 每一行最近一次的人工结论（导出所按的那次运行里）：「人工确认结果」页用
  const reviews: BomRowReview[] = []
  for (let page = 1; ; page += 1) {
    const result = await payload.find({ collection: 'bom-row-reviews', where: { matchingRun: { equals: matchingRunId } }, sort: 'createdAt', limit: 500, page, depth: 0, overrideAccess: true })
    reviews.push(...(result.docs as BomRowReview[]))
    if (!result.hasNextPage) break
  }
  const latestByRow = new Map<string, BomRowReview>()
  for (const review of reviews) latestByRow.set(relationId(review.bomRow), review)
  const reviewerNames = new Map<string, string>()
  const reviewerName = async (id: string) => {
    if (!reviewerNames.has(id)) {
      const account = await payload.findByID({ collection: 'users', id, depth: 0, overrideAccess: true }).catch(() => null)
      reviewerNames.set(id, account?.username || account?.email || id)
    }
    return reviewerNames.get(id) || id
  }
  const reviewsByRow = new Map<string, ConversionReview>()
  for (const [rowId, review] of latestByRow) {
    const materialId = relationId(review.selectedMaterial)
    const material = materialId ? await payload.findByID({ collection: 'materials', id: materialId, depth: 0, overrideAccess: true }).catch(() => null) : null
    reviewsByRow.set(rowId, {
      action: review.action,
      comment: review.comment || '',
      reviewedAt: review.reviewedAt,
      material: material
        ? {
            materialCode: material.materialCode,
            normalizedName: material.normalizedName,
            manufacturerPN: material.manufacturerPN,
            manufacturer: material.manufacturer,
            lifecycleStatus: material.lifecycleStatus,
            category: material.category,
          }
        : null,
      reviewer: await reviewerName(relationId(review.reviewedBy)),
    })
  }
  // 导出时还有多少行待处理（已匹配 / 待确认）：大于 0 时这是一份草稿结果
  const openRows = (
    await payload.count({
      collection: 'bom-rows',
      where: { and: [{ bomFile: { equals: bomFileId } }, { currentStatus: { in: ['matched', 'needs_review'] } }] },
      overrideAccess: true,
    })
  ).totalDocs

  const exportTemplate = await resolveExportTemplateForBom(payload, { customerId, templateId: job.data.exportTemplateId })

  const conversionFile = await createBomConversionExport(payload, {
    bomFile,
    rows: rowsResult.docs.map((row) => ({
      id: row.id,
      rowNo: row.rowNo,
      rawData: row.rawData,
      customerPartNumber: row.customerPartNumber,
      manufacturerPN: row.manufacturerPN,
      description: row.description,
      refdes: row.refdes,
      qty: row.qty,
      packageRaw: row.packageRaw,
      layer: row.layer,
      normalizedData: row.normalizedData,
      currentStatus: row.currentStatus,
    })),
    candidatesByRow,
    customerName,
    uploadedBy: triggeredBy,
    reviewsByRow,
    openRows,
    template: exportTemplate,
    locale: localeOf(job.data.locale),
  })

  // 导出信息写回运行统计，供详情页下载入口读取
  const run = await payload.findByID({ collection: 'matching-runs', id: matchingRunId, overrideAccess: true })
  const stats = (run.stats && typeof run.stats === 'object' ? run.stats : {}) as Record<string, unknown>
  await payload.update({
    collection: 'matching-runs',
    id: matchingRunId,
    data: {
      stats: {
        ...stats,
        conversionFile: conversionFile.id,
        conversionFilename: conversionFile.originalFilename,
        exportedAt: new Date().toISOString(),
        exportOpenRows: openRows,
        exportTemplateId: exportTemplate?.id ?? null,
        exportTemplateName: exportTemplate?.name ?? null,
        // 这次导出用的语言
        exportLocale: localeOf(job.data.locale),
      },
    },
    overrideAccess: true,
  })

  // 导出动作审计（PRD §9.4）
  await payload
    .create({
      collection: 'audit-logs',
      data: {
        actor: triggeredBy,
        module: 'export',
        action: 'export_bom_result',
        targetType: 'bom-files',
        targetId: bomFileId,
        afterData: {
          storedFile: conversionFile.id,
          filename: conversionFile.originalFilename,
          matchingRun: matchingRunId,
          rows: rowsResult.docs.length,
          openRows,
          exportTemplateId: exportTemplate?.id ?? null,
          exportTemplateName: exportTemplate?.name ?? null,
          exportLocale: localeOf(job.data.locale),
          queueJobId: job.id,
        },
        meta: { source: 'export-worker' },
      },
      overrideAccess: true,
    })
    .catch(() => undefined)

  // 任务完成进站内通知（阶段 5 N5-04）：发不出去不影响导出结果
  if (triggeredBy) {
    await notifyRecipients(payload, {
      recipients: [{ id: triggeredBy }],
      kind: 'bom_export_completed',
      data: {
        bomFileId,
        label: bomFile.versionLabel || bomFileId,
        customer: customerName,
        file: conversionFile.originalFilename,
        openRows,
      },
      targetId: bomFileId,
    }).catch(() => undefined)
  }

  // 出站 Webhook（v0.34.0 / v0.38.0）：导出完成即通知下游取文件。还有待处理行时这是一份草稿结果，data.draft 为 true。
  // 事件先经事件外箱落库再投递：Worker 在落库后被杀，事件仍由 Worker 定时中继补发，不会丢
  const stagedExportEvent = await runInTransaction(payload, (req) =>
    stageWebhookEventInTransaction(payload, req, {
      event: 'bom.export.completed',
      customerId,
      data: {
        bomFileId,
        matchingRunId,
        storedFileId: String(conversionFile.id),
        filename: conversionFile.originalFilename,
        rows: rowsResult.docs.length,
        openRows,
        draft: openRows > 0,
        exportTemplateId: exportTemplate?.id ?? null,
        exportTemplateName: exportTemplate?.name ?? null,
        exportLocale: localeOf(job.data.locale),
      },
    }),
  ).catch(() => null)
  await flushStagedWebhookEvents(payload, stagedExportEvent)

  return { storedFileId: conversionFile.id, matchingRunId }
  })
}

// 转化完成后的外部系统自动联动（v0.36.0）：在 export-queue 上异步执行，按 BOM 加锁防止并发覆盖
export const processAutoSyncJob = async (job: Job<AutoSyncJobData>) => {
  const payload: PayloadClient = await getPayloadClient()
  return withBomJobLock(`auto-sync:${job.data.bomFileId}`, { waitMs: 15_000 }, async () => {
    return runAutoSyncForBom(payload, job.data)
  })
}
