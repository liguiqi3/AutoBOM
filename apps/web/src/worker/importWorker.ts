import { mkdtemp, rm, writeFile } from 'fs/promises'
import os from 'os'
import path from 'path'

import { bomImporter, type JsonBomRowInput } from '@autobom/importers'
import type { Job } from 'bullmq'
import type { Payload as PayloadClient } from 'payload'

import { localeOf } from '@/i18n/language'
import { can, canAccessCustomer } from '@/lib/access/policy'
import { withBomJobLock } from '@/lib/db/bomMutex'
import { getPayloadClient } from '@/lib/payload'
import { deleteWhere, listDocumentIds } from '@/lib/payload/bulk'
import { runInTransaction } from '@/lib/payload/transaction'
import { enqueueInTransaction, flushOutboxById } from '@/lib/queue/outbox'
import { readSystemSettings } from '@/lib/settings'
import { getObjectBuffer } from '@/lib/storage/objectStorage'
import { mapInChunks, resolveConversionChain, JSON_BOM_SOURCE_MIME } from '@/modules/conversion'
import {
  applyProfileSpec,
  carryOverSubBomReferences,
  carryOverSubBomReferencesOnReparse,
  createBomConversionExport,
  deleteBomFile,
  listBomRowIds,
  resolveBomImportProfile,
  resolveExportTemplateForBom,
} from '@/modules/bom'
import { AUTO_SYNC_JOB, autoSyncJobId, planAutoSyncForCompletedBom, type AsyncConvertAutoSync } from '@/modules/integrations'
import {
  deleteMatchingDataOfBomFile,
  ensureDefaultRuleVersion,
  loadParameterPatterns,
  loadPersonalPatterns,
  resolveCustomerName,
  runMatchingForBomFile,
} from '@/modules/matching'
import { notifyRecipients } from '@/modules/notify'
import {
  addConvertedRows,
  flushStagedWebhookEvents,
  isApiKeyUsageTarget,
  stageWebhookEventInTransaction,
  type StagedWebhookEvents,
} from '@/modules/platform'
import { carryOverReviewsForImport, enterReviewQueue, type CarryOverResult, type ReviewSeed } from '@/modules/review'

export type BomImportJobData = {
  importJobId: string
  storedFileId: string
  customerId: string
  uploadedBy?: string
  importProfileId?: string
  arrangement?: '行' | '列' | '列，有合并'
  matchMode?: '性能优先' | 'MPN优先'
  needGearQuery?: boolean
  // 上传时填的复核信息（优先级、截止时间、项目），写到生成的 BOM 上；重试与重新解析时沿用
  review?: ReviewSeed
  // 归属项目（v0.23.0）：指向 projects 集合，创建 BOM 时由钩子同步 projectName
  projectId?: string | null
  // 换版自动沿用（v0.24.0）：匹配完成后自动沿用该基准 BOM 中未变化行的人工复核结论
  carryOverFromBomId?: string | null
  // 转化方案（v0.20.0）：整套方案的 ID，以及上传页显式改过的单项（优先于方案里的）
  conversionProfileId?: string | null
  matchingProfileId?: string | null
  exportTemplateId?: string | null
  // 导出语言：上传时记下的界面语言；导入完成后的自动导出按它写表名、表头与取值。没有时是中文
  locale?: string
  // 物料库（清单第 205 节）：上传时选的，上传接口已核对过调用人用得了它。记到生成的 BOM 上，匹配只在这个库里找；没有时是系统库
  materialLibraryId?: string | null
  // 结构化 JSON 来源（v0.34.0，Headless API 的异步转化）：BOM 的版本标识与来源标记（写进 bom-files.source）。
  // 行内容在来源文件里，按 MIME 分流后与 Excel 走同一条流水线；重试与重新解析时沿用
  versionLabel?: string
  bomSource?: string
  // 请求级自动回写（v0.36.0，Odoo 异步接口传 pushBack=true + connectionId）：转化完成后写入事务外箱自动推送
  autoSync?: AsyncConvertAutoSync | null
}

const readJsonBomRows = (buffer: Buffer): JsonBomRowInput[] => {
  let parsed: unknown
  try {
    parsed = JSON.parse(buffer.toString('utf8'))
  } catch {
    throw new Error('来源 JSON 不是合法的 JSON 文件，无法读取 BOM 行。')
  }
  const rows = parsed && typeof parsed === 'object' && Array.isArray((parsed as { rows?: unknown }).rows) ? (parsed as { rows: JsonBomRowInput[] }).rows : null
  if (!rows || rows.length === 0) throw new Error('来源 JSON 里没有 BOM 明细行（rows），无法转化。')
  return rows
}

type FailureContext = {
  importJobId: string
  bomFileId?: string | null
  matchingRunId?: string | null
  error: unknown
  attempt?: number
}

// 异常时把 import-jobs / bom-files / matching-runs 回写为 failed 并记录错误详情；自身失败只告警，不掩盖原始异常。
// 传了 failedEvent 时（只有最后一次重试才传）：任务置失败与失败事件登记放进同一个事务（v0.39.0）——
// 任务一旦记为最终失败，事件就一定在外箱里；事务回滚则两者都不留下。返回登记结果，由调用方在提交后刷出
const markBomImportFailed = async (
  payload: PayloadClient,
  context: FailureContext,
  failedEvent?: { customerId: string | null; data: Record<string, unknown> },
): Promise<StagedWebhookEvents | null> => {
  const error = context.error instanceof Error ? context.error : new Error(String(context.error))
  const detail = {
    message: error.message,
    name: error.name,
    stack: error.stack ? error.stack.slice(0, 2000) : undefined,
    attempt: context.attempt,
    at: new Date().toISOString(),
  }

  const previous = await payload
    .findByID({ collection: 'import-jobs', id: context.importJobId, overrideAccess: true })
    .catch(() => null)
  const previousErrors = Array.isArray(previous?.errorDetails) ? previous.errorDetails : []

  let staged: StagedWebhookEvents | null = null
  const writes: Promise<unknown>[] = [
    (async () => {
      await runInTransaction(payload, async (req) => {
        await payload.update({
          collection: 'import-jobs',
          id: context.importJobId,
          data: { status: 'failed', errorDetails: [...previousErrors, detail] },
          overrideAccess: true,
          req,
        })
        if (!failedEvent) return
        staged = await stageWebhookEventInTransaction(payload, req, {
          event: 'bom.import.failed',
          customerId: failedEvent.customerId,
          data: failedEvent.data,
        })
      })
    })(),
  ]
  if (context.bomFileId) {
    writes.push(
      payload.update({
        collection: 'bom-files',
        id: context.bomFileId,
        data: { parseStatus: 'failed' },
        overrideAccess: true,
      }),
    )
  }
  if (context.matchingRunId) {
    writes.push(
      payload.update({
        collection: 'matching-runs',
        id: context.matchingRunId,
        data: {
          status: 'failed',
          finishedAt: new Date().toISOString(),
          errorMessage: error.message,
        },
        overrideAccess: true,
      }),
    )
  }

  const results = await Promise.allSettled(writes)
  for (const result of results) {
    if (result.status === 'rejected') {
      console.error(JSON.stringify({ level: 'error', message: 'failed to write back failure status', reason: String(result.reason) }))
    }
  }
  return staged
}

// 重试前清理上次失败尝试遗留的数据：暂存行、半成品 BOM 及其行、候选与匹配运行。
// BOM 连同匹配数据一起删（各归各的模块删）：只删行与候选的话，BOM 会被「仍有匹配运行引用」的守卫拦下，
// 半成品留在库里，重试又新建一份。失败的那次运行已经记在任务的失败原因里，不需要留作历史
const cleanupPreviousAttempt = async (payload: PayloadClient, importJobId: string) => {
  try {
    await deleteWhere(payload, 'staging-bom-rows', { importJob: { equals: importJobId } })
    const staleIds = await listDocumentIds(payload, 'bom-files', { importJob: { equals: importJobId } })
    for (const bomFileId of staleIds) {
      const rowIds = await listBomRowIds(payload, bomFileId)
      await deleteMatchingDataOfBomFile(payload, { bomFileId, rowIds })
      await deleteBomFile(payload, { bomFileId })
    }
  } catch (error) {
    console.warn(
      JSON.stringify({
        level: 'warn',
        message: 'cleanup before retry failed; continuing import',
        importJobId,
        reason: error instanceof Error ? error.message : String(error),
      }),
    )
  }
}

export const processBomImport = async (job: Job<BomImportJobData>) => {
  const payload = await getPayloadClient()
  const { importJobId, storedFileId, customerId, uploadedBy } = job.data

  let bomFileId: string | null = null
  let matchingRunId: string | null = null

  try {
    const running = await payload.update({
      collection: 'import-jobs',
      id: importJobId,
      data: { status: 'running' },
      overrideAccess: true,
    })
    // 受理时写进 stagingStats 的参数（渠道、去重哈希、项目、换版沿用的基准、重新解析的来源等）在完成时要原样带上：
    // 完成时写入的汇总会覆盖整个字段。完成后的任务上也要看得到这些——逐项列举会漏（重新解析的 reparseOf 此前完成后就没了），
    // 所以下面写入时先整体保留原字段，再逐项写本次的参数与汇总
    const previousStats =
      running.stagingStats && typeof running.stagingStats === 'object' && !Array.isArray(running.stagingStats)
        ? (running.stagingStats as Record<string, unknown>)
        : {}

    // 同一任务的重复执行（BullMQ 重试或人工重试）先清理遗留，保证幂等
    await cleanupPreviousAttempt(payload, importJobId)

    const storedFile = await payload.findByID({
      collection: 'stored-files',
      id: storedFileId,
      overrideAccess: true,
    })

    // 同一份文件、同一个客户只留一份由上传产生的 BOM。受理时（上传接口、开放接口）查过一次，这里在解析前再查一次：
    // 队列任务的编号跟着导入任务走之后，两边同时受理的两次上传会各跑各的，只靠受理时那一次查不出来。
    // 重新解析本来就是在原 BOM 之外再生成一份同哈希的 BOM（stagingStats.reparseOf 记着来源），不在检查之内
    if (!previousStats.reparseOf) {
      const twin = await payload.find({
        collection: 'bom-files',
        where: { and: [{ hash: { equals: storedFile.sha256 } }, { customer: { equals: customerId } }] },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      })
      if (twin.docs[0]) {
        throw new Error(`相同 Hash 的 BOM 已存在（${twin.docs[0].versionLabel || String(twin.docs[0].id)}），本次导入不重复创建。`)
      }
    }

    const buffer = await getObjectBuffer(storedFile.bucket, storedFile.storageKey)
    // 结构化 JSON 来源（Headless API 的异步转化）：行已经在文件里，不解析表格，也不套导入配置的行过滤与列映射，
    // 直接进入与 Excel 相同的 normalize → 暂存 → 正式表 → 匹配流水线
    const isJsonSource = storedFile.mimeType === JSON_BOM_SOURCE_MIME
    const inputFormat = isJsonSource ? 'json' : 'excel'
    const versionLabel = job.data.versionLabel || storedFile.originalFilename
    const bomSource = job.data.bomSource || (isJsonSource ? 'api-json' : 'web-upload')
    const tempDir = isJsonSource ? '' : await mkdtemp(path.join(os.tmpdir(), 'autobom-bom-'))
    const tempFile = tempDir ? path.join(tempDir, storedFile.originalFilename) : ''
    if (tempDir) await writeFile(tempFile, buffer)

    try {
    // P1-03 导入配置：显式指定时校验归属，否则取客户默认配置；配置驱动 sheet/表头行/列头别名。
    // v0.20.0：转化方案里引用的导入配置也算「显式指定」，优先级：上传页显式给的 > 转化方案里的 > 客户默认
    const chain = await resolveConversionChain(payload, {
      customerId,
      conversionProfileId: job.data.conversionProfileId ?? null,
      overrides: {
        importProfileId: job.data.importProfileId || undefined,
        matchingProfileId: job.data.matchingProfileId || undefined,
        exportTemplateId: job.data.exportTemplateId || undefined,
      },
    })
    const profile = await resolveBomImportProfile(payload, {
      customerId,
      importProfileId: chain.importProfileId || undefined,
    })
    // 导入与后续匹配锁定同一个已发布版本，避免解析期间规则发布造成跨版本读取。
    const ruleVersion = await ensureDefaultRuleVersion(payload, uploadedBy)
    const sharedPatterns = await loadParameterPatterns(payload, ruleVersion.id)
    // 上传人的个人规则排在共享算子之前：同一类参数内置提取未命中时，先试他自己为该客户写的规则
    const personalPatterns = uploadedBy ? await loadPersonalPatterns(payload, { ownerId: uploadedBy, customerId }) : []
    const parameterPatterns = [...personalPatterns, ...sharedPatterns]

    let normalized: ReturnType<typeof bomImporter.validate>
    let skippedByProfile = 0
    if (isJsonSource) {
      normalized = bomImporter.validate(
        bomImporter.normalize(bomImporter.fromJsonRows(readJsonBomRows(buffer)), { parameterPatterns }),
        { requiredFields: profile?.requiredFields },
      )
    } else {
      const parsed = await bomImporter.parse(tempFile, {
        arrangement: job.data.arrangement || '列',
        sheetName: profile?.parse.sheetName,
        headerRow: profile?.parse.headerRow,
      })
      // 导入配置的结构化规格（v0.18.0）：行过滤 → 列映射 → 推导字段。没有规格时原样通过，与之前的行为一致。
      // 旧的列头别名与预处理规则已经翻译进规格（resolveBomImportProfile），这里不再单独套一遍，避免重复应用
      const specApplied = applyProfileSpec(parsed, profile?.spec)
      for (const warning of specApplied.warnings) {
        console.warn(JSON.stringify({ level: 'warn', message: 'import profile spec warning', importJobId, warning }))
      }
      normalized = bomImporter.validate(
        bomImporter.normalize(specApplied.records, { parameterPatterns }),
        { requiredFields: profile?.requiredFields },
      )
      skippedByProfile = specApplied.skipped.length
    }
    const summary = bomImporter.summarize(normalized)

    // 异常 BOM 可读性：解析成功但识别不到任何数据行时给出明确错误（如 Larkspur 待开发格式）
    if (summary.total === 0) {
      throw new Error(
        skippedByProfile > 0
          ? `文件里的 ${skippedByProfile} 行全部被导入配置的行过滤规则跳过，没有可导入的 BOM 数据行：请检查行过滤规则是否过宽。`
          : isJsonSource
            ? '来源 JSON 里没有 BOM 明细行（rows），无法转化。'
            : '未从文件中识别到任何 BOM 数据行：请检查表头是否可识别（客户/位号/PN/描述列），或确认该客户格式是否已支持。',
      )
    }

    // 分块并发写 staging，避免大批量 create 打满连接池（P2-04）
    await mapInChunks(normalized, 200, (record) =>
      payload.create({
        collection: 'staging-bom-rows',
        data: {
          importJob: importJobId,
          sourceFile: storedFileId,
          rowNo: record.rowNo,
          rawPayload: record.raw,
          normalizedPayload: record.normalized,
          validationStatus: record.validationErrors.length > 0 ? 'invalid' : 'valid',
          validationErrors: record.validationErrors,
          dedupeKey: record.dedupeKey,
        },
        overrideAccess: true,
      }),
    )

    const bomFile = await payload.create({
      collection: 'bom-files',
      data: {
        file: storedFileId,
        customer: customerId,
        versionLabel,
        source: bomSource,
        hash: storedFile.sha256,
        parseStatus: 'parsed',
        rowCount: summary.valid,
        uploadedBy,
        importJob: importJobId,
        // 物料库记到 BOM 上：之后重跑匹配默认沿用它（重新解析时任务是带着原 BOM 的库来的）
        ...(job.data.materialLibraryId ? { materialLibrary: job.data.materialLibraryId } : {}),
        project: job.data.projectId || undefined,
        projectName: job.data.review?.projectName,
        reviewPriority: job.data.review?.priority || 'normal',
        reviewDueAt: job.data.review?.dueAt,
      },
      overrideAccess: true,
    })
    bomFileId = bomFile.id
    // 重新解析的来源：这一次生成的新 BOM 要带上原 BOM 行上的子 BOM 引用（清单第 170 节）
    const reparseOf = typeof previousStats.reparseOf === 'string' ? previousStats.reparseOf : ''
    let subBomCarryOver: Awaited<ReturnType<typeof carryOverSubBomReferencesOnReparse>> | null = null
    let subBomCarryError: string | null = null
    // 引用是从哪一份 BOM 带过来的：重新解析时是原 BOM，上传时沿用结论是被沿用的那一版。空串表示这一次没有带引用（完成统计里就没有这一项）
    let subBomCarryBaseId = ''

    // 同一份 BOM 在写入行、匹配、自动导出与自动沿用期间持有数据库级互斥锁（N6-01），
    // 防止并发的重新匹配、导出或回滚任务交错修改同一 BOM
    const { rows, customerName, matching, matchedRows, pendingRows, exportTemplate, conversionFile } = await withBomJobLock(
      bomFile.id,
      { waitMs: 5_000 },
      async () => {
      const rows = await mapInChunks(
        normalized.filter((item) => item.validationErrors.length === 0),
        100,
        (record) =>
          payload.create({
            collection: 'bom-rows',
            data: {
              bomFile: bomFile.id,
              customer: customerId,
              rowNo: record.rowNo,
              rawData: record.raw,
              customerPartNumber: record.normalized.customerPartNumber,
              manufacturerPN: record.normalized.manufacturerPN,
              description: record.normalized.description,
              refdes: record.normalized.refdes,
              qty: record.normalized.qty,
              packageRaw: record.normalized.packageRaw,
              layer: record.normalized.layer,
              normalizedData: record.normalized.normalizedData,
              parseErrors: [],
              currentStatus: 'parsed',
            },
            overrideAccess: true,
          }),
      )

      // 匹配与统计由共享入口完成，与“重新匹配”队列行为保持一致
      const customerName = await resolveCustomerName(payload, customerId)
      const matching = await runMatchingForBomFile(payload, {
        bomFileId: bomFile.id,
        customerId,
        ruleVersionId: ruleVersion.id,
        triggeredBy: uploadedBy,
        matchMode: job.data.matchMode || '性能优先',
        customerName,
        needGearQuery: Boolean(job.data.needGearQuery),
        // v0.20.0：转化方案里的匹配方案随任务传入；没指定时按客户首选方案 → 客户默认 → 全局默认 → 系统默认策略解析
        matchingProfileId: chain.matchingProfileId || null,
        // 物料库：上传时选的；没有时沿用 BOM 上记的或系统库
        materialLibraryId: job.data.materialLibraryId || null,
      })
      matchingRunId = matching.matchingRunId
      const { matchedRows: mRows, pendingRows: pRows, candidatesByRow } = matching

      // 导入完成后的自动导出：按转化方案里的导出模板（没指定时按客户偏好的模板 → 客户默认 → 全局默认 → 传统 30 列）
      const exportTemplate = await resolveExportTemplateForBom(payload, { customerId, templateId: chain.exportTemplateId || null })
      const cFile = await createBomConversionExport(payload, {
        bomFile,
        rows: rows.map((row) => ({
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
        uploadedBy,
        reviewsByRow: new Map(),
        template: exportTemplate,
        locale: localeOf(job.data.locale),
      })

      await payload.update({
        collection: 'bom-files',
        id: bomFile.id,
        data: { parseStatus: 'completed' },
        overrideAccess: true,
      })

      // 换版自动沿用（N5-02）：上传时勾选了沿用旧版结论且提供了基准 BOM 时，自动把未变化行的人工结论沿用到新版，
      // 让客户新发一版 BOM 后未变化行无需重新复核；沿用失败只记日志，不阻塞已成功的转化任务
      // 系统设置里关闭了自动沿用时不沿用（入队之后才关掉的，重试时也不再沿用），记一行日志说明原因
      const carryOverEnabled = job.data.carryOverFromBomId ? (await readSystemSettings(payload)).enableAutoCarryOver : true
      if (job.data.carryOverFromBomId && uploadedBy && !carryOverEnabled) {
        console.log(
          JSON.stringify({
            level: 'info',
            message: 'carry-over skipped: disabled in system settings',
            importJobId,
            bomFileId: bomFile.id,
            baseBomId: job.data.carryOverFromBomId,
          }),
        )
      }
      let carriedOver: CarryOverResult | null = null
      if (job.data.carryOverFromBomId && uploadedBy && carryOverEnabled) {
        carriedOver = await carryOverReviewsForImport(payload, {
          baseBomId: job.data.carryOverFromBomId,
          targetBomId: bomFile.id,
          actorId: uploadedBy,
        }).catch((error: unknown) => {
          console.error(
            JSON.stringify({
              level: 'error',
              message: 'failed to carry over reviews on import',
              importJobId,
              bomFileId: bomFile.id,
              baseBomId: job.data.carryOverFromBomId,
              reason: error instanceof Error ? error.message : String(error),
            }),
          )
          return null
        })
      }

      // 重新解析会生成一份新的 BOM：原 BOM 行上的子 BOM 引用按「工作表 + 行号」带到新 BOM 的行上，带之前逐行重新核对。
      // 沿用失败只记日志，不阻塞已经转化成功的任务；带过去的行与没带过去的行记在任务的完成统计里，任务详情照它列出来
      if (reparseOf) {
        subBomCarryBaseId = reparseOf
        subBomCarryOver = await carryOverSubBomReferencesOnReparse(payload, {
          baseBomId: reparseOf,
          targetBomId: bomFile.id,
          actorId: uploadedBy || '',
        }).catch((error: unknown) => {
          subBomCarryError = error instanceof Error ? error.message : String(error)
          console.error(
            JSON.stringify({
              level: 'error',
              message: 'failed to carry over sub-BOM references on re-parse',
              importJobId,
              bomFileId: bomFile.id,
              baseBomId: reparseOf,
              reason: subBomCarryError,
            }),
          )
          return null
        })
      }

      // 上一段沿用了旧版的结论时：被沿用那一行在旧版上引用的子 BOM 一起带到新版的同一行（清单第 192 节），
      // 与重新解析带引用同一个做法。同样只记日志、不阻塞任务；结果与重新解析那一段记在同一处统计里，任务详情页同一个面板列出来
      const carried = carriedOver
      if (carried && carried.carriedPairs.length > 0) {
        subBomCarryBaseId = carried.baseBomId
        const fromCompare = await carryOverSubBomReferences(payload, {
          baseBomId: carried.baseBomId,
          targetBomId: carried.targetBomId,
          pairs: carried.carriedPairs,
          actorId: uploadedBy || '',
          source: 'compare',
        }).catch((error: unknown) => {
          subBomCarryError = error instanceof Error ? error.message : String(error)
          console.error(
            JSON.stringify({
              level: 'error',
              message: 'failed to carry over sub-BOM references after the review carry-over on import',
              importJobId,
              bomFileId: bomFile.id,
              baseBomId: carried.baseBomId,
              reason: subBomCarryError,
            }),
          )
          return null
        })
        if (fromCompare) {
          subBomCarryOver = subBomCarryOver
            ? { carried: [...subBomCarryOver.carried, ...fromCompare.carried], notCarried: [...subBomCarryOver.notCarried, ...fromCompare.notCarried] }
            : fromCompare
        }
      }

      // 匹配完成，BOM 进入复核队列：按客户的复核时限补默认截止时间，并按待处理行数记下复核是否已经完成。
      // 这一步只是队列上的登记，失败不该把已经转化成功的任务标成失败——记下错误继续往下走，
      // 有待处理行的 BOM 照样会出现在队列里，只是截止时间要人手工分诊
      await enterReviewQueue(payload, { bomFileId: bomFile.id, customerId }).catch((error: unknown) => {
        console.error(
          JSON.stringify({
            level: 'error',
            message: 'failed to enter the review queue',
            importJobId,
            bomFileId: bomFile.id,
            reason: error instanceof Error ? error.message : String(error),
          }),
        )
      })

      return { rows, customerName, matching, matchedRows: mRows, pendingRows: pRows, exportTemplate, conversionFile: cFile }
    })

    // 规划转化完成后的自动联动（v0.36.0）：规划阶段异常不阻断导入本身
    const requestAutoSync =
      job.data.autoSync ??
      (previousStats.autoSync && typeof previousStats.autoSync === 'object'
        ? (previousStats.autoSync as AsyncConvertAutoSync)
        : null)
    const autoSyncTargets = await planAutoSyncForCompletedBom(payload, {
      customerId,
      pushBack: requestAutoSync,
    }).catch((error: unknown) => {
      console.error(
        JSON.stringify({
          level: 'warn',
          message: 'failed to plan auto-sync targets after BOM conversion',
          importJobId,
          bomFileId: bomFile.id,
          reason: error instanceof Error ? error.message : String(error),
        }),
      )
      return []
    })

    const queuedAt = autoSyncTargets.length > 0 ? new Date().toISOString() : null
    const openRowsCountForEvent = matchedRows + pendingRows
    // 把「导入任务置为 completed」「自动联动任务写入事务外箱」与「完成事件写入事件外箱」放进同一个事务：
    // 任务一旦完成，自动联动与出站事件都不会因为进程崩溃或 Redis 瞬断而丢失
    let stagedCompletedEvent: StagedWebhookEvents | null = null
    const autoSyncOutboxId = await runInTransaction(payload, async (req) => {
      await payload.update({
        collection: 'import-jobs',
        id: importJobId,
        data: {
          status: 'completed',
          // 上传参数（客户、导入配置、排列等）与暂存汇总共用 stagingStats 一个字段：
          // 重试、下载鉴权、总览统计都从这里取客户，写汇总时必须把参数带上，不能整体覆盖。
          // 先整体保留受理时写下的参数（渠道、去重哈希、项目、换版沿用的基准、重新解析的来源等），再写本次的参数与汇总
          stagingStats: {
            ...previousStats,
            customerId,
            importProfileId: job.data.importProfileId ?? null,
            arrangement: job.data.arrangement || '列',
            matchMode: job.data.matchMode || '性能优先',
            needGearQuery: Boolean(job.data.needGearQuery),
            review: job.data.review ?? null,
            // 转化方案（v0.20.0）：重试 / 重新解析沿用同一套
            conversionProfileId: job.data.conversionProfileId ?? null,
            matchingProfileId: job.data.matchingProfileId ?? null,
            exportTemplateId: job.data.exportTemplateId ?? null,
            locale: job.data.locale ?? null,
            // 来源与版本标识（v0.34.0）：重试、重新解析沿用；任务详情据此区分 Excel 上传与 Headless API 的 JSON。
            // source 是受理渠道（api-v1 / 网页上传时没有），bomSource 是写进 BOM 的来源标记
            inputFormat,
            versionLabel,
            bomSource,
            ...summary,
          },
          finalStats: {
            bomFile: bomFile.id,
            rowCount: rows.length,
            matchingRun: matching.matchingRunId,
            matchedRows,
            pendingRows,
            importProfile: profile ? { id: profile.profileId, name: profile.profileName, source: chain.importProfileId ? 'explicit' : 'customer-default' } : null,
            // 导入规格按行过滤跳过的行数（v0.18.0）：让任务详情能说明行数对不上的原因
            skippedByProfile,
            // 这次转化实际用的方案链（v0.20.0）：任务详情按它显示「用了哪套方案」
            conversionChain: {
              conversionProfileId: chain.conversionProfileId || null,
              conversionProfileName: chain.conversionProfileName || null,
              importProfileId: profile?.profileId ?? null,
              matchingProfileId: matching.matchingProfile?.id ?? null,
              matchingProfileName: matching.matchingProfile?.name ?? null,
              exportTemplateId: exportTemplate?.id ?? null,
              exportTemplateName: exportTemplate?.name ?? null,
            },
            conversionFile: conversionFile.id,
            conversionFilename: conversionFile.originalFilename,
            conversionRows: rows.length,
            conversionMode: {
              arrangement: job.data.arrangement || '列',
              matchMode: job.data.matchMode || '性能优先',
              needGearQuery: Boolean(job.data.needGearQuery),
            },
            // 参数提取用了哪些规则：共享算子按版本可追溯，个人规则记下具体条目（个人规则随时可改，不留记录就无法复现）
            parameterPatterns: {
              ruleVersionId: ruleVersion.id,
              sharedCount: sharedPatterns.length,
              personal: personalPatterns.map((item) => ({ id: item.id, name: item.name })),
            },
            ...(autoSyncTargets.length > 0
              ? {
                  autoSync: {
                    status: 'queued',
                    total: autoSyncTargets.length,
                    succeeded: 0,
                    failed: 0,
                    results: [],
                    queuedAt,
                  },
                }
              : {}),
            // 重新解析时原 BOM 行上的子 BOM 引用带到了哪些行、哪些没有带过来及原因（清单第 170 节）；
            // 上传时沿用旧版结论、被沿用那一行的引用带了过去的，也记在这一项里（清单第 192 节）。
            // 没有带引用的任务（既不是重新解析，也没有沿用结论或沿用的行上没有引用）没有这一项。
            // 出错时只记 failed（原因在服务器日志里，不把原文放进任务统计）
            ...(subBomCarryBaseId
              ? {
                  subBomCarryOver: {
                    baseBomId: subBomCarryBaseId,
                    carried: subBomCarryOver?.carried ?? [],
                    notCarried: subBomCarryOver?.notCarried ?? [],
                    failed: subBomCarryError !== null,
                  },
                }
              : {}),
          },
        },
        req,
        overrideAccess: true,
      })

      // 完成事件与任务状态同一事务落库（v0.38.0）：事务回滚时事件一并撤销，提交后由外箱可靠投递
      stagedCompletedEvent = await stageWebhookEventInTransaction(payload, req, {
        event: 'bom.import.completed',
        customerId,
        data: {
          jobId: importJobId,
          bomFileId: bomFile.id,
          versionLabel,
          source: bomSource,
          inputFormat,
          rowCount: rows.length,
          matchedRows,
          pendingRows,
          openRows: openRowsCountForEvent,
          conversionFileId: String(conversionFile.id),
          conversionFilename: conversionFile.originalFilename,
        },
      })

      if (autoSyncTargets.length === 0) return null
      return enqueueInTransaction(payload, req, {
        queue: 'export-queue',
        jobName: AUTO_SYNC_JOB,
        jobId: autoSyncJobId(bomFile.id),
        data: {
          bomFileId: bomFile.id,
          importJobId,
          customerId,
          targets: autoSyncTargets,
          triggeredBy: uploadedBy,
        },
        options: { attempts: 3 },
      })
    })
    if (autoSyncOutboxId) {
      await flushOutboxById(autoSyncOutboxId).catch(() => undefined)
    }
    await flushStagedWebhookEvents(payload, stagedCompletedEvent)

    // 经 API 密钥上传的 Excel（v0.42.0）：受理时行数按 0 记的，这里把实际转化的行数补到受理那一天的用量上。
    // 人工重试只对失败与已取消的任务开放（那时还没走到这里）。队列的重试是任务抛错之后才会发生：提交之后抛错的那种
    // 会让同一个任务再跑一遍——running 上带着上一轮的完成汇总，说明行数已经补过，不再补第二次。
    // 写失败只告警，导入已经完成，不能因为一行统计让任务失败
    const apiKeyUsage = running.finalStats ? null : previousStats.apiKeyUsage
    if (isApiKeyUsageTarget(apiKeyUsage)) {
      await addConvertedRows(apiKeyUsage, rows.length).catch((error: unknown) =>
        payload.logger?.warn({ err: error }, `回填 API 用量的转化行数失败（任务 ${importJobId}，密钥 ${apiKeyUsage.keyPrefix}）`),
      )
    }

    // 任务完成与待复核通知（阶段 5 N5-04）：发不出去只记日志，不影响导入结果
    const openRowsCount = matchedRows + pendingRows
    if (uploadedBy) {
      await notifyRecipients(payload, {
        recipients: [{ id: uploadedBy }],
        kind: 'bom_import_completed',
        data: {
          bomFileId: bomFile.id,
          label: bomFile.versionLabel || storedFile.originalFilename,
          customer: customerName,
          totalRows: rows.length,
          openRows: openRowsCount,
        },
        targetId: bomFile.id,
        im: true,
      }).catch(() => undefined)
    }
    if (openRowsCount > 0) {
      const reviewers = await payload
        .find({ collection: 'users', where: { status: { equals: 'active' } }, limit: 200, depth: 1, overrideAccess: true })
        .catch(() => ({ docs: [] }))
      const queueRecipients = reviewers.docs
        .filter((account) => {
          const id = String(account.id)
          if (uploadedBy && id === uploadedBy) return false
          return (can(account, 'review.claim') || can(account, 'review.triage')) && canAccessCustomer(account, customerId)
        })
        .map((account) => ({ id: String(account.id), email: account.email ?? null }))
      if (queueRecipients.length > 0) {
        await notifyRecipients(payload, {
          recipients: queueRecipients,
          kind: 'bom_ready_for_review',
          data: {
            bomFileId: bomFile.id,
            label: bomFile.versionLabel || storedFile.originalFilename,
            customer: customerName,
            openRows: openRowsCount,
          },
          targetId: bomFile.id,
          im: !uploadedBy,
        }).catch(() => undefined)
      }
    }

    return { bomFileId: bomFile.id, matchingRunId: matching.matchingRunId, summary }
    } finally {
      if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
    }
  } catch (error) {
    const attempt = job.attemptsMade + 1
    const reason = error instanceof Error ? error.message : String(error)
    // 失败事件只在重试用尽后才发：中间几次失败队列会自动重试，紧接着又可能成功，
    // 每次都发的话调用方会先收到「失败」再收到「完成」
    const maxAttempts = Number(job.opts?.attempts ?? 1)
    const finalAttempt = attempt >= maxAttempts
    // 最终失败：任务置失败与事件登记同一个事务，提交后刷出事件外箱（v0.39.0）
    const stagedFailedEvent = await markBomImportFailed(
      payload,
      { importJobId, bomFileId, matchingRunId, error, attempt },
      finalAttempt ? { customerId, data: { jobId: importJobId, bomFileId: bomFileId || null, reason: reason.slice(0, 300), attempt } } : undefined,
    )
    if (uploadedBy) {
      await notifyRecipients(payload, {
        recipients: [{ id: uploadedBy }],
        kind: 'bom_import_failed',
        data: {
          importJobId,
          label: importJobId,
          customer: customerId,
          note: reason.slice(0, 300),
        },
        targetId: importJobId,
        im: true,
      }).catch(() => undefined)
    }
    await flushStagedWebhookEvents(payload, stagedFailedEvent)
    throw error
  }
}
