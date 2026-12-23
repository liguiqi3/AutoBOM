import { createHash } from 'node:crypto'
import type { JsonBomRowInput } from '@autobom/importers'
import { APIError, type Payload } from 'payload'

import { can, deniedMessage, type Actor } from '@/lib/access/policy'
import { withBomJobLock } from '@/lib/db/bomMutex'
import { getDbPool } from '@/lib/db/pool'
import { runInTransaction } from '@/lib/payload/transaction'
import { enqueueInTransaction, flushOutboxById } from '@/lib/queue/outbox'
import { readSystemSettings } from '@/lib/settings'
import { putObject } from '@/lib/storage/objectStorage'
import { ensureStoredFileRecord } from '@/lib/storage/storedFiles'
import { JSON_BOM_SOURCE_MIME } from '@/modules/conversion'
import { recordAudit } from '@/modules/platform'
import { resolveMaterialLibrary } from '@/modules/materials'

import { numberHeadlessRows, resolveHeadlessCustomer } from './headlessConvert'

// Headless API 的异步 JSON 转化（v0.34.0，POST /api/v1/convert/async）。
// 同步接口在请求里跑完匹配、单次最多 500 行；这里把行存成来源文件、建一条 BOM 转化任务
// （与 Excel 上传同一种 import-jobs 任务），经事务外箱入队后由 Worker 跑同一条流水线：
// 暂存 → 正式行 → 匹配 → 自动导出 → 复核队列 → 通知 → 出站 Webhook。
// 调用方轮询 GET /api/v1/jobs/{jobId}，或订阅 bom.import.completed / bom.import.failed。

export const ASYNC_CONVERT_MAX_ROWS = Number(process.env.ASYNC_CONVERT_MAX_ROWS || 10_000)
const asyncConvertMaxBytes = Number(process.env.BOM_UPLOAD_MAX_BYTES || 50 * 1024 * 1024)
// 查重与建任务按去重哈希串行化：等锁超过这个时间就不再等，退化为不加锁继续
const DEDUPE_LOCK_WAIT_MS = 5_000

export type AsyncConvertAutoSync = {
  pushBackConnectionId: string
  requestedBy: string | null
}

export type AsyncConvertInput = {
  customerId?: string
  customerCode?: string
  versionLabel?: string
  rows: JsonBomRowInput[]
  idempotencyKey?: string | null
  conversionProfileId?: string | null
  matchingProfileId?: string | null
  exportTemplateId?: string | null
  projectId?: string | null
  carryOverFromBomId?: string | null
  // 物料库（清单第 205 节）：对着哪个物料库匹配；不给时是系统库
  materialLibraryId?: string | null
  // 请求级自动回写（v0.36.0，Odoo 异步接口传 pushBack=true + connectionId）：转化完成后把结果推送到指定连接
  autoSync?: AsyncConvertAutoSync | null
  // 确认这次不是重复受理、马上要创建新数据之前调用一次（每日转化的名额在这里占，见 modules/platform/services/apiUsage.ts）
  beforeAccept?: () => Promise<void>
  actor: Actor | null
}

export type AsyncConvertResult =
  | { duplicate: false; jobId: string; storedFileId: string; sha256: string; rowCount: number; invalidRows: number[] }
  | { duplicate: true; jobId: string; jobStatus: string; bomFileId: string | null }

const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

const relationId = (value: unknown): string => {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object' && 'id' in (value as object)) return String((value as { id: unknown }).id)
  return ''
}

const optionalId = (value: string | null | undefined): string | null => {
  const trimmed = (value || '').trim()
  return trimmed || null
}

// 给了 ID 的方案 / 模板 / 项目必须真实存在：受理时就报出来，不让任务排队之后才在 Worker 里失败
const assertDocumentExists = async (payload: Payload, collection: 'conversion-profiles' | 'matching-profiles' | 'bom-export-templates', id: string, label: string) => {
  const found = await payload.findByID({ collection, id, depth: 0, overrideAccess: true }).catch(() => null)
  if (!found) throw new APIError(`${label}不存在（${id}）。`, 422)
}

// 同一客户下内容相同（或幂等键相同）的任务：还在排队、运行中，或者已完成且结果 BOM 仍在
const findExistingJob = async (input: { customerId: string; contentHash: string; keyedHash: string | null }) => {
  const { rows } = await getDbPool().query<{ id: string; status: string; bom_file_id: string | null }>(
    `SELECT j.id, j.status::text AS status, coalesce(j.final_stats->>'bomFile', bf.id::text) AS bom_file_id
       FROM import_jobs j
       LEFT JOIN bom_files bf ON bf.import_job_id = j.id
      WHERE j.job_type = 'bom_import'
        AND j.status IN ('queued', 'running', 'completed')
        AND j.staging_stats->>'customerId' = $1
        AND (j.source_hash = $2 OR ($3::text IS NOT NULL AND j.staging_stats->>'dedupeHash' = $3))
      ORDER BY j.created_at DESC
      LIMIT 1`,
    [input.customerId, input.contentHash, input.keyedHash],
  )
  const row = rows[0]
  if (!row) return null
  // 已完成的任务但结果 BOM 已经不在了（被回滚或删除）：不算重复，重新受理
  if (row.status === 'completed' && !row.bom_file_id) return null
  return row
}

const acceptOnce = async (
  payload: Payload,
  input: AsyncConvertInput & {
    customerId: string
    customerCode: string
    versionLabel: string
    rows: JsonBomRowInput[]
    invalidRows: number[]
    rawJson: Buffer
    contentHash: string
    dedupeHash: string
    keyedHash: string | null
  },
): Promise<AsyncConvertResult> => {
  const existing = await findExistingJob({ customerId: input.customerId, contentHash: input.contentHash, keyedHash: input.keyedHash })
  if (existing) {
    return { duplicate: true, jobId: existing.id, jobStatus: existing.status, bomFileId: existing.bom_file_id }
  }

  // 查重通过之后才占每日转化的名额：额度用完时，重复提交照样拿得到既有任务
  await input.beforeAccept?.()

  const originalFilename = `${input.versionLabel}.json`
  const stored = await putObject({
    type: 'bom',
    originalFilename,
    buffer: input.rawJson,
    contentType: JSON_BOM_SOURCE_MIME,
  })
  const actorId = input.actor?.id ? String(input.actor.id) : undefined
  const storedFile = await ensureStoredFileRecord(payload, {
    storageKey: stored.storageKey,
    filename: stored.filename,
    originalFilename,
    mimeType: JSON_BOM_SOURCE_MIME,
    size: stored.size,
    sha256: stored.sha256,
    bucket: stored.bucket,
    uploadedBy: actorId,
    sourceType: 'bom',
  })

  const conversionProfileId = optionalId(input.conversionProfileId)
  const matchingProfileId = optionalId(input.matchingProfileId)
  const exportTemplateId = optionalId(input.exportTemplateId)
  const projectId = optionalId(input.projectId)
  const carryOverFromBomId = optionalId(input.carryOverFromBomId)

  // 事务内建任务、写审计、登记外箱任务：任意一步失败整体回滚，提交后立即尽力派发至 BullMQ
  const { importJob, outboxId } = await runInTransaction(payload, async (req) => {
    const createdJob = await payload.create({
      collection: 'import-jobs',
      data: {
        jobType: 'bom_import',
        sourceFile: storedFile.id,
        sourceHash: stored.sha256,
        status: 'queued',
        retryCount: 0,
        rollbackable: true,
        triggeredBy: actorId,
        stagingStats: {
          customerId: input.customerId,
          // 受理渠道（与 Excel 的异步导入一致）；BOM 上的来源标记是另一个键 bomSource，由 Worker 完成时写入
          source: 'api-v1',
          inputFormat: 'json',
          versionLabel: input.versionLabel,
          // 重试与并发去重都按它找任务：带幂等键时是键的哈希，没带时就是内容哈希
          dedupeHash: input.dedupeHash,
          rowCount: input.rows.length,
          invalidRows: input.invalidRows.length,
          conversionProfileId,
          matchingProfileId,
          exportTemplateId,
          projectId,
          carryOverFromBomId,
          // 物料库：受理时核对过调用方用得了，重试时沿用
          materialLibraryId: input.materialLibraryId || null,
          ...(input.autoSync ? { autoSync: input.autoSync } : {}),
        },
      },
      user: input.actor,
      req,
      overrideAccess: true,
    })

    await recordAudit(
      payload,
      {
        actor: actorId,
        module: 'import',
        action: 'api_v1_convert_async',
        targetType: 'import-jobs',
        targetId: String(createdJob.id),
        afterData: {
          customerId: input.customerId,
          versionLabel: input.versionLabel,
          rowCount: input.rows.length,
          invalidRows: input.invalidRows.length,
          sha256: stored.sha256,
          idempotent: Boolean(input.keyedHash),
          ...(input.autoSync ? { pushBackConnectionId: input.autoSync.pushBackConnectionId } : {}),
        },
      },
      { req },
    )

    const queuedOutboxId = await enqueueInTransaction(payload, req, {
      queue: 'import-queue',
      jobName: 'bom-import',
      jobId: `bom-import-convert-${createdJob.id}`,
      data: {
        importJobId: createdJob.id,
        storedFileId: storedFile.id,
        customerId: input.customerId,
        uploadedBy: actorId,
        // Worker 按来源文件的 MIME 走 JSON 分支；版本标识与来源标记写进生成的 BOM
        versionLabel: input.versionLabel,
        bomSource: 'api-json',
        conversionProfileId: conversionProfileId || undefined,
        matchingProfileId: matchingProfileId || undefined,
        exportTemplateId: exportTemplateId || undefined,
        projectId: projectId || undefined,
        carryOverFromBomId: carryOverFromBomId || undefined,
        materialLibraryId: input.materialLibraryId || undefined,
        autoSync: input.autoSync || undefined,
      },
    })

    return { importJob: createdJob, outboxId: queuedOutboxId }
  })

  await flushOutboxById(outboxId)

  return {
    duplicate: false,
    jobId: String(importJob.id),
    storedFileId: String(storedFile.id),
    sha256: stored.sha256,
    rowCount: input.rows.length,
    invalidRows: input.invalidRows,
  }
}

export const enqueueAsyncConvert = async (payload: Payload, input: AsyncConvertInput): Promise<AsyncConvertResult> => {
  if (!input.actor) throw new APIError('请先认证后再调用转化接口。', 401)
  if (!can(input.actor, 'bom.import')) throw new APIError(deniedMessage('bom.import'), 403)
  if (!Array.isArray(input.rows) || input.rows.length === 0) {
    throw new APIError('rows 不能为空，请至少提供 1 行 BOM 明细。', 400)
  }
  if (input.rows.length > ASYNC_CONVERT_MAX_ROWS) {
    throw new APIError(`异步转化单次最多 ${ASYNC_CONVERT_MAX_ROWS} 行，请拆分后分批提交。`, 413)
  }

  const customer = await resolveHeadlessCustomer(payload, input.actor, {
    customerId: input.customerId,
    customerCode: input.customerCode,
  })

  // 行号缺省按顺序补齐、重复的拒绝；三个可匹配字段都没有的行进不了正式表（暂存为无效行），受理时就把行号告诉调用方
  const rows = numberHeadlessRows(input.rows)
  const invalidRows = rows
    .filter((row) => !textOf(row.manufacturerPN) && !textOf(row.customerPartNumber) && !textOf(row.description))
    .map((row) => row.rowNo)
  if (invalidRows.length === rows.length) {
    throw new APIError('rows 里的每一行都缺少可匹配字段（manufacturerPN、customerPartNumber、description 至少给一个）。', 422)
  }

  const versionLabel = (input.versionLabel || `API-BOM-${new Date().toISOString().slice(0, 10)}`).trim()
  const idempotencyKey = (input.idempotencyKey || '').trim()
  if (idempotencyKey.length > 200) throw new APIError('Idempotency-Key 不能超过 200 个字符。', 422)

  const conversionProfileId = optionalId(input.conversionProfileId)
  const matchingProfileId = optionalId(input.matchingProfileId)
  const exportTemplateId = optionalId(input.exportTemplateId)
  const projectId = optionalId(input.projectId)
  const carryOverFromBomId = optionalId(input.carryOverFromBomId)
  // 物料库：给了就核对调用方用得了（系统库或自己的私有库），不给是系统库
  const materialLibrary = await resolveMaterialLibrary(payload, { user: input.actor, libraryId: input.materialLibraryId })
  if (conversionProfileId) await assertDocumentExists(payload, 'conversion-profiles', conversionProfileId, '转化方案')
  if (matchingProfileId) await assertDocumentExists(payload, 'matching-profiles', matchingProfileId, '匹配方案')
  if (exportTemplateId) await assertDocumentExists(payload, 'bom-export-templates', exportTemplateId, '导出模板')

  // 项目与换版沿用：与网页上传同口径——项目必须属于这个客户；沿用要有人工确认权限、系统设置没有关掉、基准 BOM 属于这个客户
  if (projectId) {
    const project = await payload
      .findByID({ collection: 'projects', id: projectId, depth: 0, overrideAccess: true })
      .catch(() => null)
    if (!project) throw new APIError('所选项目不存在。', 422)
    if (relationId(project.customer) !== customer.id) throw new APIError('所选项目不属于当前客户。', 422)
  }
  if (carryOverFromBomId) {
    if (!can(input.actor, 'bom.review')) throw new APIError('当前账号没有「人工确认」权限，不能在转化时自动沿用旧版结论。', 403)
    if (!(await readSystemSettings(payload)).enableAutoCarryOver) {
      throw new APIError('系统设置里已关闭「上传 BOM 时自动沿用旧版结论」，无法自动沿用。', 422)
    }
    const baseBom = await payload
      .findByID({ collection: 'bom-files', id: carryOverFromBomId, depth: 0, overrideAccess: true })
      .catch(() => null)
    if (!baseBom) throw new APIError('所选基准 BOM 不存在。', 422)
    if (relationId(baseBom.customer) !== customer.id) throw new APIError('所选基准 BOM 不属于当前客户。', 422)
  }

  const rawJson = Buffer.from(JSON.stringify({ customerCode: customer.code, versionLabel, rows }, null, 2), 'utf8')
  if (rawJson.length > asyncConvertMaxBytes) {
    throw new APIError(`请求体超过限制（${Math.round(asyncConvertMaxBytes / 1024 / 1024)} MB）。`, 413)
  }
  const contentHash = createHash('sha256').update(rawJson).digest('hex')
  // 幂等键的哈希与同步接口各自命名空间：同一个键分别走同步与异步，互不影响
  const keyedHash = idempotencyKey ? createHash('sha256').update(`api-v1-async:${customer.id}:${idempotencyKey}`, 'utf8').digest('hex') : null
  const dedupeHash = keyedHash || contentHash

  const accept = () =>
    acceptOnce(payload, {
      ...input,
      customerId: customer.id,
      customerCode: customer.code,
      versionLabel,
      rows,
      invalidRows,
      rawJson,
      contentHash,
      dedupeHash,
      keyedHash,
      materialLibraryId: String(materialLibrary.id),
    })

  // 并发去重：同一份内容（或同一个幂等键）同时到达两次时只受理一次。「查重 + 建任务」按去重哈希串行化，
  // 后来的一方等前者提交后再查，就能查到它建的任务；等锁超时（极少）就退化为不加锁继续——功能照常，只是这一次可能重复受理
  return withBomJobLock(`convert:${customer.id}:${dedupeHash}`, { waitMs: DEDUPE_LOCK_WAIT_MS }, accept).catch((error: unknown) => {
    if ((error as { status?: number } | null)?.status === 409) return accept()
    throw error
  })
}

// 受理结果的对外形状（JSON 行与 Odoo 清单两条异步接口共用，免得两边各写一份之后走样）：
// 受理 202、重复 200；exportFormat 是任务完成后取结果时导出的格式
export const buildAsyncConvertResponse = (
  result: AsyncConvertResult,
  options: { exportFormat: 'json' | 'odoo_json'; maxRows: number },
): { status: number; body: Record<string, unknown> } => {
  const statusUrl = `/api/v1/jobs/${result.jobId}`
  if (result.duplicate) {
    return {
      status: 200,
      body: {
        success: true,
        duplicate: true,
        data: {
          jobId: result.jobId,
          jobStatus: result.jobStatus,
          bomFileId: result.bomFileId,
          statusUrl,
          exportUrl: result.bomFileId ? `/api/v1/boms/${result.bomFileId}/export?format=${options.exportFormat}` : null,
        },
      },
    }
  }
  return {
    status: 202,
    body: {
      success: true,
      data: {
        jobId: result.jobId,
        storedFileId: result.storedFileId,
        sha256: result.sha256,
        rowCount: result.rowCount,
        // 这些行号缺少可匹配字段：会进暂存但不会进入正式表与匹配
        invalidRows: result.invalidRows,
        maxRows: options.maxRows,
        status: 'queued',
        statusUrl,
      },
    },
  }
}
