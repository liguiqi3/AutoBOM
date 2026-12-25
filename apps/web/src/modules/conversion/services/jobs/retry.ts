import { APIError } from 'payload'
import type { Payload } from 'payload'

import { can, canAccessCustomer, deniedMessage, seesEverything } from '@/lib/access/policy'
import { runInTransaction } from '@/lib/payload/transaction'
import { enqueueInTransaction, flushOutboxById } from '@/lib/queue/outbox'
import type { User } from '@/payload-types'
import { recordAudit } from '@/modules/platform'
import { parseReviewSeed } from '@/modules/review'

import { dataImportPermission } from '../imports/dataImport'

// 导入任务的重试（PRD §6.2.12）：失败或已取消的任务按原来的来源文件与参数再跑一遍。
// 这里只做受理（核对、把任务放回队列、落审计）；重试前清理上一次留下的半成品数据由 Worker 做
//   规则 / 真值 / 物料 / 价格数据导入  只需要来源文件
//   BOM 转化               还要上次的上传参数（客户、导入配置、排列、匹配模式、复核安排），任务上有记录

const relationId = (value: unknown) => {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object' && 'id' in (value as object)) return String((value as { id: unknown }).id)
  return ''
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

const ADMIN_IMPORT_QUEUES = {
  rule_import: 'rule-import',
  truth_import: 'truth-import',
  material_import: 'material-import',
  price_import: 'price-import',
  customer_import: 'customer-import',
} as const

type UploadParams = {
  customerId?: string
  importProfileId?: string | null
  arrangement?: '行' | '列' | '列，有合并'
  matchMode?: '性能优先' | 'MPN优先'
  needGearQuery?: boolean
  review?: unknown
  projectId?: string | null
  carryOverFromBomId?: string | null
  conversionProfileId?: string | null
  matchingProfileId?: string | null
  exportTemplateId?: string | null
  // 导出语言：上传时记下的界面语言，重试沿用
  locale?: string
  // 结构化 JSON 来源（v0.34.0）：BOM 的版本标识与来源标记（来源标记在任务跑完过之后才有；没跑完就失败的由 Worker 按来源文件判断）
  versionLabel?: string
  bomSource?: string
  // 物料库（清单第 205 节）：上传时选的
  materialLibraryId?: string | null
}

export const requestRetry = async (payload: Payload, { id, user }: { id: string; user: User | null | undefined }) => {
  if (!user) throw new APIError('请先登录后再重试导入任务。', 401)
  if (!can(user, 'jobs.retry')) throw new APIError(deniedMessage('jobs.retry'), 403)

  const job = await payload.findByID({ collection: 'import-jobs', id, depth: 0, overrideAccess: true }).catch(() => null)
  if (!job) throw new APIError('导入任务不存在。', 404)

  // 数据范围：受限的角色只能重试自己触达的客户名下的任务
  const params = asRecord(job.stagingStats) as UploadParams
  if (job.jobType === 'bom_import' && !seesEverything(user) && !canAccessCustomer(user, params.customerId)) {
    throw new APIError('当前账号无权重试该客户的导入任务。', 403)
  }

  const sourceFileId = relationId(job.sourceFile)
  const triggeredBy = relationId(job.triggeredBy) || undefined
  const retryCount = Number(job.retryCount || 0) + 1

  // 非 BOM 导入：仅需要文件与任务即可重试
  if (job.jobType in ADMIN_IMPORT_QUEUES) {
    // 上传时多要的权限点（价格数据要 prices.manage）重试时一样要：不然只有重试权限的账号能把别人没导成的价格数据导进去
    const permission = dataImportPermission(job.jobType)
    if (permission && !can(user, permission)) throw new APIError(deniedMessage(permission), 403)
    // 客户列表导入还要能维护客户
    if (job.jobType === 'customer_import' && !can(user, 'customers.write')) throw new APIError(deniedMessage('customers.write'), 403)
    if (!job.sourceFile) throw new APIError('任务缺少来源文件，无法重试。', 422)
    if (!['failed', 'cancelled'].includes(job.status)) throw new APIError('仅失败或已取消的任务可以重试。', 422)

    const queueName = ADMIN_IMPORT_QUEUES[job.jobType as keyof typeof ADMIN_IMPORT_QUEUES]
    const outboxId = await runInTransaction(payload, async (req) => {
      await payload.update({ collection: 'import-jobs', id, data: { status: 'queued', retryCount }, user, req, overrideAccess: true })
      const queuedOutboxId = await enqueueInTransaction(payload, req, {
        queue: 'import-queue',
        jobName: queueName,
        jobId: `${queueName}-retry-${id}-${Date.now()}`,
        // 物料导入重试时写回原来的库（任务记录上记着）
        data: { importJobId: id, storedFileId: sourceFileId, triggeredBy, ...(relationId(job.library) ? { libraryId: relationId(job.library) } : {}) },
      })
      await recordAudit(
        payload,
        {
          actor: String(user.id),
          module: 'import',
          action: 'retry_import',
          targetType: 'import-jobs',
          targetId: id,
          afterData: { jobType: job.jobType, retryCount },
        },
        { req },
      )
      return queuedOutboxId
    })
    await flushOutboxById(outboxId)
    return { status: 'queued' as const }
  }

  if (job.jobType !== 'bom_import' || !job.sourceFile) throw new APIError('当前仅支持 BOM 转化任务重试。', 422)
  // completed/running 任务重试会产生重复业务数据，只允许失败或已取消任务重试
  if (!['failed', 'cancelled'].includes(job.status)) throw new APIError('仅失败或已取消的 BOM 转化任务可以重试。', 422)

  const sourceFile = await payload.findByID({ collection: 'stored-files', id: sourceFileId, overrideAccess: true })
  const outboxId = await runInTransaction(payload, async (req) => {
    await payload.update({ collection: 'import-jobs', id, data: { status: 'queued', retryCount }, user, req, overrideAccess: true })
    const queuedOutboxId = await enqueueInTransaction(payload, req, {
      queue: 'import-queue',
      jobName: 'bom-import',
      jobId: `bom-import-retry-${id}-${Date.now()}`,
      data: {
        importJobId: id,
        storedFileId: sourceFile.id,
        customerId: params.customerId || '',
        uploadedBy: triggeredBy,
        importProfileId: params.importProfileId || undefined,
        arrangement: params.arrangement || '列',
        matchMode: params.matchMode || '性能优先',
        needGearQuery: Boolean(params.needGearQuery),
        // 上传时填的复核信息原样带上（任务上记的就是上传接口校验过的形状）
        review: params.review ? parseReviewSeed(asRecord(params.review)) : undefined,
        projectId: params.projectId || undefined,
        carryOverFromBomId: params.carryOverFromBomId || undefined,
        // 转化方案（v0.20.0）原样带上：重试沿用原任务的方案
        conversionProfileId: params.conversionProfileId || undefined,
        matchingProfileId: params.matchingProfileId || undefined,
        exportTemplateId: params.exportTemplateId || undefined,
        locale: params.locale || undefined,
        // JSON 来源的 BOM 沿用原来的版本标识与来源（任务完成时 Worker 会把它们重新写回 stagingStats）
        versionLabel: params.versionLabel || undefined,
        bomSource: params.bomSource || undefined,
        // 物料库沿用原任务的
        materialLibraryId: typeof params.materialLibraryId === 'string' && params.materialLibraryId ? params.materialLibraryId : undefined,
      },
    })
    await recordAudit(
      payload,
      {
        actor: String(user.id),
        module: 'import',
        action: 'retry_import',
        targetType: 'import-jobs',
        targetId: id,
        afterData: { jobType: job.jobType, retryCount },
      },
      { req },
    )
    return queuedOutboxId
  })
  await flushOutboxById(outboxId)
  return { status: 'queued' as const }
}
