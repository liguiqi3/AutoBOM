import { NextResponse } from 'next/server'
import { isSupportedWorkbookExtension, workbookExtensionLabel } from '@autobom/importers/shared/workbook-support'

import { canAccessCustomer, seesEverything } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { runInTransaction } from '@/lib/payload/transaction'
import { enqueueInTransaction, flushOutboxById } from '@/lib/queue/outbox'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { putObject } from '@/lib/storage/objectStorage'
import { dayKeyInTimeZone } from '@/lib/utils/datetime'
import { handleRouteError, jsonError } from '@/lib/utils/http'
import { ensureStoredFileRecord } from '@/lib/storage/storedFiles'
import { authenticateV1Request, recordAudit, usageTimeZone, withConversionQuota, type ApiKeyUsageTarget } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const maxUploadBytes = Number(process.env.BOM_UPLOAD_MAX_BYTES || 50 * 1024 * 1024)

// Headless 大文件异步 BOM 导入（POST /api/v1/boms/import）：
// 支持外部 ERP/PLM/CI 凭 API Key 上传原始 Excel BOM，通过 PostgreSQL 事务外箱原子入队，
// 返回 202 Accepted 与轮询地址 GET /api/v1/jobs/{jobId}。
export async function POST(request: Request) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'boms:write')
    const headers = rateLimitHeaders(auth.rateLimit)

    // 请求体不是 multipart/form-data（例如直接发了 JSON）时读不出表单：按缺少 file 字段回 422，不让它变成 500
    let formData: FormData
    try {
      formData = await request.formData()
    } catch {
      return jsonError('缺少 file 字段（请使用 multipart/form-data 上传 Excel BOM）。', 422, undefined, undefined, { headers })
    }
    const file = formData.get('file')
    const rawCustomerId = String(formData.get('customerId') || '').trim()
    const rawCustomerCode = String(formData.get('customerCode') || '').trim()
    const formOpt = (key: string) => {
      const val = String(formData.get(key) || '').trim()
      return val || undefined
    }

    if (!(file instanceof File)) {
      return jsonError('缺少 file 字段（请使用 multipart/form-data 上传 Excel BOM）。', 422, undefined, undefined, { headers })
    }
    if (!rawCustomerId && !rawCustomerCode) {
      return jsonError('请提供 customerId 或 customerCode。', 422, undefined, undefined, { headers })
    }
    if (!isSupportedWorkbookExtension(file.name)) {
      return jsonError(`仅支持 ${workbookExtensionLabel} 格式文件。`, 422, undefined, undefined, { headers })
    }
    if (file.size <= 0) {
      return jsonError('上传文件为空。', 422, undefined, undefined, { headers })
    }
    if (file.size > maxUploadBytes) {
      return jsonError(`文件超过限制（${Math.round(maxUploadBytes / 1024 / 1024)} MB）。`, 413, undefined, undefined, { headers })
    }

    let customerId = rawCustomerId
    if (!customerId && rawCustomerCode) {
      const found = await payload.find({
        collection: 'customers',
        where: { code: { equals: rawCustomerCode } },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      })
      customerId = found.docs[0]?.id ? String(found.docs[0].id) : ''
    }
    if (!customerId) {
      return jsonError('指定的客户不存在。', 404, undefined, undefined, { headers })
    }
    if (!seesEverything(auth.actor) && !canAccessCustomer(auth.actor, customerId)) {
      return jsonError('当前账号或 API 密钥无权访问该客户。', 403, undefined, undefined, { headers })
    }

    const conversionProfileId = formOpt('conversionProfileId')
    const importProfileId = formOpt('importProfileId')
    const matchingProfileId = formOpt('matchingProfileId')
    const exportTemplateId = formOpt('exportTemplateId')
    const projectId = formOpt('projectId')
    const arrangement = String(formData.get('arrangement') || '列')
    const matchMode = String(formData.get('matchMode') || '性能优先')
    const needGearQuery = formData.get('needGearQuery') === 'true' || formData.get('needGearQuery') === 'on'
    // 版本标识（可选）：两套官方 SDK 的 Excel 导入都会带 versionLabel。给了就随任务走下去——受理时记在任务上，
    // Worker 建的 BOM 用它当版本标识，之后重试也从任务上取；不给时 Worker 用原始文件名。
    // 在此之前这个字段没人读，调用方传了会被悄悄丢掉（补写 API 文档、对照 SDK 与路由时发现）
    const versionLabel = formOpt('versionLabel')
    if (versionLabel && versionLabel.length > 200) {
      return jsonError('versionLabel 不能超过 200 个字符。', 422, undefined, undefined, { headers })
    }

    const actorId = auth.actor.id ? String(auth.actor.id) : undefined

    // 每日转化额度：受理一次记一次，内容相同的重放不占（modules/platform/services/apiUsage.ts）。
    // 名额在查重通过之后、建任务之前占。行数要等 Worker 解析完才知道，这里按 0 计，把受理那一天的用量归属记在任务上
    // （stagingStats.apiKeyUsage），Worker 跑完之后按它把实际的行数补上去。文件已经存进对象存储之后的步骤都在包装里面：
    // 存储或入队失败时名额会还回去
    const acceptedAt = new Date()
    const apiKeyUsage: ApiKeyUsageTarget | null =
      auth.authType === 'api_key' && auth.apiKeyId
        ? { apiKeyId: auth.apiKeyId, keyPrefix: auth.keyPrefix ?? '', day: dayKeyInTimeZone(acceptedAt, usageTimeZone()) }
        : null
    const outcome = await withConversionQuota({
      auth,
      now: acceptedAt,
      run: async (reserve) => {
        const buffer = Buffer.from(await file.arrayBuffer())
        const stored = await putObject({
          type: 'bom',
          originalFilename: file.name,
          buffer,
          contentType: file.type || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        })

        const existing = await payload.find({
          collection: 'bom-files',
          where: { and: [{ hash: { equals: stored.sha256 } }, { customer: { equals: customerId } }] },
          limit: 1,
          depth: 0,
          overrideAccess: true,
        })
        if (existing.docs[0]) {
          return { duplicate: true as const, bomFileId: String(existing.docs[0].id), sha256: stored.sha256 }
        }

        // 内容相同的重放已经在上面返回了：从这里开始是一次新的导入，名额在这里占
        await reserve()

        const storedFile = await ensureStoredFileRecord(payload, {
          storageKey: stored.storageKey,
          filename: stored.filename,
          originalFilename: file.name,
          mimeType: file.type || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          size: stored.size,
          sha256: stored.sha256,
          bucket: stored.bucket,
          uploadedBy: actorId,
          sourceType: 'bom',
        })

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
                customerId,
                importProfileId: importProfileId || null,
                arrangement,
                matchMode,
                needGearQuery,
                versionLabel: versionLabel ?? null,
                projectId: projectId ?? null,
                conversionProfileId: conversionProfileId ?? null,
                matchingProfileId: matchingProfileId ?? null,
                exportTemplateId: exportTemplateId ?? null,
                source: 'api-v1',
                ...(apiKeyUsage ? { apiKeyUsage } : {}),
              },
            },
            user: auth.actor,
            req,
            overrideAccess: true,
          })

          await recordAudit(
            payload,
            {
              actor: actorId,
              module: 'import',
              action: 'api_v1_upload_bom',
              targetType: 'import-jobs',
              targetId: String(createdJob.id),
              afterData: {
                filename: file.name,
                customerId,
                sha256: stored.sha256,
                size: stored.size,
                authType: auth.authType,
              },
            },
            { req },
          )

          // 队列任务的编号跟着导入任务走（理由见上传接口 api/bom/import/route.ts）：按「文件哈希 + 客户」写死的话，
          // 同一份内容重发时会被上一次那个已结束的队列任务挡住，新任务一直停在排队，调用方轮询状态永远等不到结果
          const queuedOutboxId = await enqueueInTransaction(payload, req, {
            queue: 'import-queue',
            jobName: 'bom-import',
            jobId: `bom-import-${createdJob.id}`,
            data: {
              importJobId: createdJob.id,
              storedFileId: storedFile.id,
              customerId,
              uploadedBy: actorId,
              importProfileId,
              arrangement,
              matchMode,
              needGearQuery,
              versionLabel,
              projectId,
              conversionProfileId,
              matchingProfileId,
              exportTemplateId,
            },
          })

          return { importJob: createdJob, outboxId: queuedOutboxId }
        })

        await flushOutboxById(outboxId)
        return {
          duplicate: false as const,
          jobId: String(importJob.id),
          storedFileId: String(storedFile.id),
          sha256: stored.sha256,
        }
      },
      isReplay: (result) => result.duplicate,
      rowsOf: () => 0,
    })

    if (outcome.duplicate) {
      return NextResponse.json(
        {
          success: true,
          duplicate: true,
          data: {
            bomFileId: outcome.bomFileId,
            sha256: outcome.sha256,
            exportUrl: `/api/v1/boms/${outcome.bomFileId}/export?format=json`,
            odooExportUrl: `/api/v1/boms/${outcome.bomFileId}/export?format=odoo_json`,
          },
        },
        { status: 200, headers },
      )
    }

    return NextResponse.json(
      {
        success: true,
        data: {
          jobId: outcome.jobId,
          storedFileId: outcome.storedFileId,
          sha256: outcome.sha256,
          status: 'queued',
          statusUrl: `/api/v1/jobs/${outcome.jobId}`,
          exportUrlTemplate: '/api/v1/boms/{bomFileId}/export?format=odoo_json',
        },
      },
      { status: 202, headers },
    )
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
