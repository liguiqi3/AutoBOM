import { headers as getHeaders } from 'next/headers'
import { localeOfRequest } from '@/i18n/server'

import { JSON_BOM_SOURCE_MIME } from '@/modules/conversion'
import { assertBomNotLocked } from '@/modules/bom'
import { recordAudit } from '@/modules/platform'
import { parseReviewSeed } from '@/modules/review'
import { can, canAccessCustomer } from '@/lib/access/policy'
import { runInTransaction } from '@/lib/payload/transaction'
import { enqueueInTransaction, flushOutboxById } from '@/lib/queue/outbox'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'

export const runtime = 'nodejs'

const relationId = (value: unknown) => {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object' && 'id' in value) return String(value.id)
  return ''
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

// 重新解析（PRD §6.2.7）：基于既有 BOM 的原始文件重建导入任务
// 属“显式允许的新业务版本”路径（PRD §10.5.3）：同 hash 重复导入在用户明确要求时创建新版本记录
export const POST = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再重新解析。', 401)
    // 先判权限再查记录：否则「404 不存在」和「403」的区别会告诉没有权限的人某个 BOM 在不在
    if (!can(auth.user, 'bom.reparse')) return jsonError('当前账号不能重新解析 BOM。', 403)

    const bomFile = await payload.findByID({ collection: 'bom-files', id, overrideAccess: true }).catch(() => null)
    if (!bomFile) return jsonError('BOM 不存在。', 404)
    if (bomFile.derivationKind && bomFile.derivationKind !== 'upload') {
      return jsonError('合并或拆分生成的 BOM 不能重新解析原始文件。', 422)
    }
    assertBomNotLocked(bomFile)
    if (['parsing', 'matching'].includes(bomFile.parseStatus)) {
      return jsonError('该 BOM 正在解析或匹配中，请稍后再试。', 422)
    }

    // 数据范围：只能重新解析自己触达的客户名下的 BOM
    const customerId = relationId(bomFile.customer)
    if (!canAccessCustomer(auth.user, customerId)) {
      return jsonError('当前账号无权重析该客户的 BOM。', 403)
    }

    const storedFileId = relationId(bomFile.file)
    if (!storedFileId) return jsonError('该 BOM 缺少原始文件，无法重新解析。', 422)
    const storedFile = await payload.findByID({ collection: 'stored-files', id: storedFileId, overrideAccess: true })
    const previousJobId = relationId(bomFile.importJob)
    const previousJob = previousJobId
      ? await payload.findByID({ collection: 'import-jobs', id: previousJobId, overrideAccess: true }).catch(() => null)
      : null
    const previousStats = asRecord(previousJob?.stagingStats)
    const arrangement = (typeof previousStats.arrangement === 'string' ? previousStats.arrangement : '列') as
      | '行'
      | '列'
      | '列，有合并'
    const matchMode = (typeof previousStats.matchMode === 'string' ? previousStats.matchMode : '性能优先') as
      | '性能优先'
      | 'MPN优先'
    const importProfileId =
      typeof previousStats.importProfileId === 'string' && previousStats.importProfileId ? previousStats.importProfileId : undefined
    const needGearQuery = Boolean(previousStats.needGearQuery)
    // 转化方案跟着工作走（v0.20.0）：沿用产生这份 BOM 的任务用的方案
    const statId = (key: string) => (typeof previousStats[key] === 'string' && previousStats[key] ? String(previousStats[key]) : undefined)
    const conversionProfileId = statId('conversionProfileId')
    const matchingProfileId = statId('matchingProfileId')
    const exportTemplateId = statId('exportTemplateId')
    // 导出语言：重新解析时取此刻的界面语言（与上传一样随任务走）
    const locale = await localeOfRequest(request)
    const projectId = relationId(bomFile.project) || statId('projectId')
    // 重新解析会生成一份新的 BOM：复核安排（优先级、截止时间、项目）跟着工作走，沿用原 BOM 现在的设置
    const review = parseReviewSeed({
      priority: bomFile.reviewPriority,
      dueAt: bomFile.reviewDueAt,
      projectName: bomFile.projectName,
    })
    // JSON 来源的 BOM（Headless API 落库或异步转化）重新解析时沿用版本标识与来源：不带的话版本标识会变成文件名
    const isJsonSource = storedFile.mimeType === JSON_BOM_SOURCE_MIME
    const versionLabel = isJsonSource ? bomFile.versionLabel : undefined
    const bomSource = isJsonSource ? bomFile.source || 'api-json' : undefined

    const { importJob, outboxId } = await runInTransaction(payload, async (req) => {
      const createdJob = await payload.create({
        collection: 'import-jobs',
        data: {
          jobType: 'bom_import',
          sourceFile: storedFile.id,
          sourceHash: storedFile.sha256,
          status: 'queued',
          retryCount: 0,
          rollbackable: true,
          triggeredBy: auth.user!.id,
          stagingStats: {
            customerId,
            arrangement,
            matchMode,
            importProfileId: importProfileId ?? null,
            needGearQuery,
            conversionProfileId: conversionProfileId ?? null,
            matchingProfileId: matchingProfileId ?? null,
            exportTemplateId: exportTemplateId ?? null,
            locale,
            projectId: projectId ?? null,
            reparseOf: String(bomFile.id),
            review,
            versionLabel: versionLabel ?? null,
            bomSource: bomSource ?? null,
            // 物料库（清单第 205 节）：重新解析生成的新 BOM 沿用原 BOM 的
            materialLibraryId: relationId(bomFile.materialLibrary) || null,
          },
        },
        user: auth.user,
        req,
        overrideAccess: true,
      })

      const queuedOutboxId = await enqueueInTransaction(payload, req, {
        queue: 'import-queue',
        jobName: 'bom-import',
        jobId: `bom-import-reparse-${bomFile.id}-${Date.now()}`,
        data: {
          importJobId: createdJob.id,
          storedFileId: storedFile.id,
          customerId,
          uploadedBy: auth.user!.id,
          importProfileId,
          arrangement,
          matchMode,
          needGearQuery,
          review,
          projectId,
          conversionProfileId,
          matchingProfileId,
          exportTemplateId,
          locale,
          versionLabel,
          bomSource,
          materialLibraryId: relationId(bomFile.materialLibrary) || undefined,
        },
      })
      // 重新解析会重建行与候选，属敏感操作，显式落审计（PRD §6.2.13 敏感操作可回溯）
      await recordAudit(
        payload,
        {
          actor: auth.user!.id,
          module: 'import',
          action: 'reparse_bom',
          targetType: 'bom-files',
          targetId: String(bomFile.id),
          afterData: { importJobId: createdJob.id, arrangement, matchMode },
        },
        { req },
      )
      return { importJob: createdJob, outboxId: queuedOutboxId }
    })
    await flushOutboxById(outboxId)

    return jsonOk({ status: 'queued', importJobId: importJob.id, reparseOf: String(bomFile.id) })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
