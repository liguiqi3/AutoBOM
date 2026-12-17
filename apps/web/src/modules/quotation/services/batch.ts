// 批量报价与导出走队列（Worker 在 quotation-queue 上处理）：发起时核对权限与数据范围、建任务记录并入队；
// 处理时逐份生成，进度写回任务记录。生成一份报价单的逻辑与单个发起是同一个函数（quotations.ts）
import type { Job } from 'bullmq'
import type { Payload } from 'payload'

import { can, canAccessCustomer, deniedMessage, type Actor } from '@/lib/access/policy'
import { localeOf } from '@/i18n/language'
import { runInTransaction } from '@/lib/payload/transaction'
import { enqueueInTransaction, flushOutboxById } from '@/lib/queue/outbox'
import { getQuotationQueue } from '@/lib/queue/queues'
import { putObject } from '@/lib/storage/objectStorage'
import { ensureStoredFileRecord } from '@/lib/storage/storedFiles'
import { PublicError } from '@/lib/utils/errors'
import { recordAudit } from '@/modules/platform'

import { loadCompare } from './compare'
import { createQuotationDiffWorkbook } from './exportDiff'
import { createQuotationWorkbook, type ExportItem, type QuotationExportInput } from './exportExcel'
import { dayOf } from './dates'
import { BATCH_LIMIT } from './pricing'
import { createQuotation, loadQuotationFor, loadQuotationRecord, QuotationError } from './quotations'

export const QUOTE_BATCH_JOB = 'quote-batch'
export const QUOTE_EXPORT_JOB = 'quote-export'

export type QuoteBatchJobData = { runId: string }
// 报价单导出的文件格式。PDF 是发给客户看的，只有客户版；内部版带着成本与毛利，只有 Excel
export type QuoteExportFormat = 'xlsx' | 'pdf'
export type QuoteExportJobData = {
  quotationId: string
  triggeredBy?: string
  audience: 'internal' | 'customer'
  // 导出语言（表名、表头与叫法按它写）：受理的接口记下界面语言；没有时是中文
  locale?: string
  // 文件格式；没有时是 Excel（加这个字段之前入队的任务）
  format?: QuoteExportFormat
  // 导出的是「第 from 次到第 to 次计价之间的差异」而不是整份报价单（清单第 163 节）；没有时是整份
  compare?: { from: number; to: number }
}

const relationId = (value: unknown) => {
  if (!value) return ''
  if (typeof value === 'object' && 'id' in (value as object)) return String((value as { id: unknown }).id)
  return String(value)
}

const requirePermission = (user: Actor, permission: 'quotes.create' | 'quotes.read') => {
  if (!can(user, permission)) throw new QuotationError(deniedMessage(permission), 403)
}

// 发起批量报价：对一批 BOM 各生成一份草稿报价单。同一份 BOM 已有草稿时跳过（不重复建）
export const createQuotationRun = async (payload: Payload, input: { bomFileIds: string[]; user: Actor }): Promise<{ id: string; total: number }> => {
  requirePermission(input.user, 'quotes.create')
  const ids = [...new Set((input.bomFileIds || []).map((id) => String(id).trim()).filter(Boolean))]
  if (ids.length === 0) throw new QuotationError('没有选择要报价的 BOM。')
  if (ids.length > BATCH_LIMIT) throw new QuotationError(`一次最多报价 ${BATCH_LIMIT} 份 BOM，请分批操作。`)

  const found = await payload.find({ collection: 'bom-files', where: { id: { in: ids } }, limit: BATCH_LIMIT, depth: 0, overrideAccess: true })
  const files = found.docs
  if (files.length !== ids.length) throw new QuotationError('有的 BOM 不存在。', 404)
  for (const file of files) {
    if (!canAccessCustomer(input.user, relationId(file.customer))) throw new QuotationError('有的 BOM 不在你的客户范围内。', 404)
  }
  const customerIds = new Set(files.map((file) => relationId(file.customer)))

  const { run, outboxId } = await runInTransaction(payload, async (req) => {
    const createdRun = await payload.create({
      collection: 'quotation-runs',
      data: {
        status: 'queued',
        customer: customerIds.size === 1 ? [...customerIds][0] : null,
        scope: { bomFileIds: ids },
        total: ids.length,
        done: 0,
        failed: 0,
        results: [],
        triggeredBy: String(input.user?.id ?? ''),
      },
      req,
      overrideAccess: true,
    })
    const queuedOutboxId = await enqueueInTransaction(payload, req, {
      queue: 'quotation-queue',
      jobName: QUOTE_BATCH_JOB,
      jobId: `${QUOTE_BATCH_JOB}-${createdRun.id}`,
      data: { runId: String(createdRun.id) } satisfies QuoteBatchJobData,
      options: { attempts: 1 },
    })
    await recordAudit(
      payload,
      {
        actor: String(input.user?.id ?? ''),
        module: 'quotation',
        action: 'quote_batch',
        targetType: 'quotation-runs',
        targetId: String(createdRun.id),
        afterData: { total: ids.length, bomFileIds: ids, customers: [...customerIds] },
        meta: { source: 'quotation-service' },
      },
      { req },
    )
    return { run: createdRun, outboxId: queuedOutboxId }
  })
  await flushOutboxById(outboxId)
  return { id: String(run.id), total: ids.length }
}

// Worker：逐份生成。一份失败不影响其余的，原因记在结果里；触发人的权限在处理时再核对一次
export const processQuotationRun = async (payload: Payload, job: Job<QuoteBatchJobData>) => {
  const runId = job.data.runId
  const run = await payload.findByID({ collection: 'quotation-runs', id: runId, depth: 0, overrideAccess: true }).catch(() => null)
  if (!run) return { runId, skipped: true }
  const scope = (run.scope && typeof run.scope === 'object' ? run.scope : {}) as { bomFileIds?: string[] }
  const ids = Array.isArray(scope.bomFileIds) ? scope.bomFileIds : []
  await payload.update({ collection: 'quotation-runs', id: runId, data: { status: 'running', startedAt: new Date().toISOString() }, overrideAccess: true })

  const actorId = relationId(run.triggeredBy)
  const actor = actorId ? await payload.findByID({ collection: 'users', id: actorId, depth: 0, overrideAccess: true }).catch(() => null) : null
  const results: Array<Record<string, unknown>> = []
  let failed = 0
  for (const bomFileId of ids) {
    try {
      const result = await createQuotation(payload, { bomFileId, user: actor })
      results.push({ bomFileId, quotationId: result.id, created: result.created })
    } catch (error) {
      failed += 1
      results.push({ bomFileId, error: error instanceof Error ? error.message : String(error) })
    }
    await payload.update({ collection: 'quotation-runs', id: runId, data: { done: results.length, failed, results }, overrideAccess: true })
    await job.updateProgress(Math.round((results.length / Math.max(ids.length, 1)) * 100)).catch(() => undefined)
  }
  await payload.update({
    collection: 'quotation-runs',
    id: runId,
    data: { status: failed === ids.length && ids.length > 0 ? 'failed' : 'completed', finishedAt: new Date().toISOString() },
    overrideAccess: true,
  })
  return { runId, done: results.length, failed }
}

// 把一次导出放进队列。队列不可用（Redis 没起、连接被拒）时抛有意为之的 503：原因留在服务端日志里，
// 回给调用方的是一句看得懂的说明与 code（经路由回，见 lib/utils/http.ts）
export const enqueueQuotationExport = async (input: QuoteExportJobData): Promise<{ jobId: string }> => {
  try {
    const queued = await getQuotationQueue().add(
      QUOTE_EXPORT_JOB,
      input satisfies QuoteExportJobData,
      { jobId: `${QUOTE_EXPORT_JOB}-${input.quotationId}-${Date.now()}`, attempts: 2 },
    )
    return { jobId: String(queued.id) }
  } catch (cause) {
    console.error('[quotation] 导出入队失败', cause)
    throw new PublicError('队列不可用，导出没有发起。请确认 Worker 与 Redis 在运行。', 503, { code: 'queue_unavailable' })
  }
}

// 发起导出：核对权限与可见性后入队；入队后由 Worker 生成文件并写回报价单。内部版带成本，客户版只有卖价；
// 客户版可以要 PDF（format），内部版只有 Excel；compare 是两次计价之间的差异，带着成本，只有内部版的 Excel
export const requestQuotationExport = async (
  payload: Payload,
  input: {
    id: string
    user: Actor
    audience: 'internal' | 'customer'
    locale?: string
    format?: QuoteExportFormat
    compare?: { from: number; to: number }
  },
): Promise<{ jobId: string }> => {
  requirePermission(input.user, 'quotes.read')
  await loadQuotationFor(payload, input.id, input.user)
  const format: QuoteExportFormat = input.format === 'pdf' ? 'pdf' : 'xlsx'
  if (format === 'pdf' && input.audience !== 'customer') throw new QuotationError('PDF 只能导出客户版。', 422)
  if (input.compare) {
    if (input.audience !== 'internal' || format !== 'xlsx') throw new QuotationError('计价差异带着成本，只能导出内部版的 Excel。', 422)
    if (input.compare.from === input.compare.to) throw new QuotationError('要对比的两次计价不能是同一次。', 422)
  }
  return enqueueQuotationExport({
    quotationId: input.id,
    triggeredBy: String(input.user?.id ?? ''),
    audience: input.audience,
    locale: input.locale,
    format,
    compare: input.compare,
  })
}

// 导出差异要的那两份快照：不足两次计价时这份文件导不出来，原因记在任务里
const loadDiffForExport = async (payload: Payload, quotationId: string, compare: { from: number; to: number }) => {
  const compareResult = await loadCompare(payload, quotationId, compare)
  if (!compareResult.diff) throw new QuotationError('这一次计价之前没有更早的计价，不能对比。', 422)
  return compareResult.diff
}

export const processQuotationExport = async (payload: Payload, job: Job<QuoteExportJobData>) => {
  const { quotationId, triggeredBy, audience } = job.data
  const format: QuoteExportFormat = job.data.format === 'pdf' ? 'pdf' : 'xlsx'
  const compare = job.data.compare
  const locale = localeOf(job.data.locale)
  const quotation = await loadQuotationRecord(payload, quotationId)
  const customer = await payload.findByID({ collection: 'customers', id: relationId(quotation.customer), depth: 0, overrideAccess: true }).catch(() => null)
  const bomFile = await payload.findByID({ collection: 'bom-files', id: relationId(quotation.bomFile), depth: 0, overrideAccess: true }).catch(() => null)
  const currency = quotation.currency || 'CNY'
  const summary = (quotation.summary && typeof quotation.summary === 'object' ? quotation.summary : {}) as Record<string, unknown>
  const rates = (quotation.exchangeRates && typeof quotation.exchangeRates === 'object' ? quotation.exchangeRates : {}) as Record<string, { rate?: number | null; effectiveOn?: string | null }>
  // 引用子 BOM 的那一行在内部版的备注里写着是哪一份（多级 BOM，清单第 164 节）：按编号取名字
  const subBomIds = [...new Set((quotation.items || []).map((item) => relationId(item.subBom)).filter(Boolean))]
  const bomLabels: Record<string, string> = {}
  if (subBomIds.length > 0) {
    const found = await payload
      .find({ collection: 'bom-files', where: { id: { in: subBomIds } }, limit: 500, depth: 0, overrideAccess: true })
      .catch(() => ({ docs: [] as Array<{ id: unknown; versionLabel?: string | null }> }))
    for (const doc of found.docs) bomLabels[String(doc.id)] = doc.versionLabel || String(doc.id)
  }

  const input: QuotationExportInput = {
    quoteNo: quotation.quoteNo,
    customerName: customer?.name || relationId(quotation.customer),
    project: quotation.project || '',
    bomLabel: bomFile?.versionLabel || relationId(quotation.bomFile),
    status: quotation.status,
    currency,
    markupPct: quotation.markupPct ?? 0,
    taxRatePct: quotation.taxRatePct ?? 0,
    rateDate: dayOf(quotation.rateDate) || '',
    // 纯日期在表头里只写年月日
    validUntil: dayOf(quotation.validUntil),
    incoterm: quotation.incoterm,
    paymentTerms: quotation.paymentTerms,
    notes: quotation.notes,
    exchangeRates: rates,
    items: (quotation.items || []) as unknown as ExportItem[],
    bomLabels,
    summary: { ...summary, currency },
    audience,
    locale,
  }
  // 计价差异只有 Excel；其余两种：PDF 延后到用的时候再加载——生成文件只在 Worker 里做，而 pdfkit 与 fontkit 在初始化时
  // 按 import.meta.url 读数据文件，被应用的构建打包之后读不到（收集页面数据时报错）。本文件也被受理导出的接口引着，不能在顶层把它们带进应用
  const { buffer, filename } = compare
    ? await createQuotationDiffWorkbook({
        quoteNo: input.quoteNo,
        customerName: input.customerName,
        project: input.project,
        bomLabel: input.bomLabel,
        diff: await loadDiffForExport(payload, quotationId, compare),
        locale,
      })
    : format === 'pdf'
      ? await (await import('./exportPdf')).createQuotationPdf(input)
      : await createQuotationWorkbook(input)
  const mimeType = format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  const stored = await putObject({ type: 'export', originalFilename: filename, buffer, contentType: mimeType })
  // 同一秒内导出的两份内容相同的报价单字节完全相同（工作簿里的创建时间精确到秒），存储键因此相同：按 key 复用文件库里的记录
  const file = await ensureStoredFileRecord(payload, {
    storageKey: stored.storageKey,
    filename: stored.filename,
    originalFilename: filename,
    mimeType,
    size: stored.size,
    sha256: stored.sha256,
    bucket: stored.bucket,
    uploadedBy: triggeredBy || undefined,
    sourceType: 'export',
  })
  const exportedAt = new Date().toISOString()
  // 历次导出都留着（哪一份文件、哪个版本、什么时候、谁导的），最近的一份另记在 exportFile 上。
  // 更新之前重新读一次：任务开始时读到的旧快照可能已经落后于并发的另一次导出
  const latest = await loadQuotationRecord(payload, quotationId)
  const history = Array.isArray(latest.exportHistory) ? latest.exportHistory : []
  // 导出的是哪两次计价之间的差异：只有差异的导出有这两个数
  const compared = compare ? { compareFrom: compare.from, compareTo: compare.to } : {}
  await payload.update({
    collection: 'quotations',
    id: quotationId,
    data: {
      exportFile: String(file.id),
      exportedAt,
      exportHistory: [...history, { file: String(file.id), audience, exportedAt, exportedBy: triggeredBy || null, exportLocale: locale, format, ...compared }],
    },
    overrideAccess: true,
  })
  await recordAudit(payload, {
    actor: triggeredBy || null,
    module: 'quotation',
    action: 'quote_export',
    targetType: 'quotations',
    targetId: quotationId,
    afterData: { storedFile: String(file.id), filename, audience, exportLocale: locale, format, items: (quotation.items || []).length, ...compared },
    meta: { source: 'quotation-worker' },
  })
  return { storedFileId: String(file.id), filename }
}
