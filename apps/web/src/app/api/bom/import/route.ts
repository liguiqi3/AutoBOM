import { headers as getHeaders } from 'next/headers'
import { localeOfRequest } from '@/i18n/server'
import { isSupportedWorkbookExtension, workbookExtensionLabel } from '@autobom/importers/shared/workbook-support'

import { recordAudit } from '@/modules/platform'
import { parseReviewSeed } from '@/modules/review'
import { can, canAccessCustomer } from '@/lib/access/policy'
import { runInTransaction } from '@/lib/payload/transaction'
import { enqueueInTransaction, flushOutboxById } from '@/lib/queue/outbox'
import { ensureStoredFileRecord } from '@/lib/storage/storedFiles'
import { getPayloadClient } from '@/lib/payload'
import { readSystemSettings } from '@/lib/settings'
import { putObject } from '@/lib/storage/objectStorage'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'
import { resolveMaterialLibrary } from '@/modules/materials'

export const runtime = 'nodejs'

const supportedTypes = new Set([
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel.sheet.macroEnabled.12',
  'application/vnd.ms-excel',
  'application/octet-stream',
  '',
])
const maxUploadBytes = Number(process.env.BOM_UPLOAD_MAX_BYTES || 50 * 1024 * 1024)

export const POST = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再转化 BOM。', 401)
    // 权限矩阵（PRD §5.2/§5.3）：没有「上传转化」权限点的账号一律 403，不看请求内容。
    // 先解析表单再判权限的话，被拒的原因会随参数不同而不同，等于把接口的校验细节告诉了没有权限的人
    if (!can(auth.user, 'bom.import')) return jsonError('当前账号不能上传 BOM。', 403)

    const formData = await request.formData()
    const file = formData.get('file')
    const customerId = String(formData.get('customerId') || '')
    const importProfileId = String(formData.get('importProfileId') || '')
    const arrangement = String(formData.get('arrangement') || '列')
    const matchMode = String(formData.get('matchMode') || '性能优先')
    const needGearQuery = formData.get('needGearQuery') === 'on'
    // 转化方案（v0.20.0）：整套方案的 ID 与上传页显式改过的单项（空串 = 没给）；以及归属项目 ID（v0.23.0）
    const formId = (key: string) => { const value = String(formData.get(key) || '').trim(); return value || undefined }
    const conversionProfileId = formId('conversionProfileId')
    const matchingProfileId = formId('matchingProfileId')
    const exportTemplateId = formId('exportTemplateId')
    const projectId = formId('projectId')
    // 物料库（清单第 205 节）：对着哪个物料库匹配。没给时是系统库
    const materialLibraryId = formId('materialLibraryId')
    // 导出语言：上传时取界面语言，随任务传给 Worker（导入完成后的自动导出按它写表名、表头与取值；重试时沿用）
    const locale = await localeOfRequest(request)
    const autoCarryOver = formData.get('autoCarryOver') === 'on'
    let carryOverFromBomId = formId('carryOverFromBomId')

    if (!(file instanceof File)) return jsonError('请选择 BOM 文件。', 422)
    if (!customerId) return jsonError('请选择客户。', 422)
    // 数据范围：只能为自己触达的客户转化
    if (!canAccessCustomer(auth.user, customerId)) {
      return jsonError('当前账号无权为该客户转化 BOM。', 403)
    }
    if (!supportedTypes.has(file.type)) return jsonError(`不支持的文件类型：${file.type || 'unknown'}`, 422)
    if (!isSupportedWorkbookExtension(file.name)) return jsonError(`仅支持 ${workbookExtensionLabel} BOM 文件。`, 422)
    if (file.size <= 0) return jsonError('上传文件为空。', 422)
    if (file.size > maxUploadBytes) return jsonError(`文件超过大小限制：${Math.round(maxUploadBytes / 1024 / 1024)} MB。`, 413)

    // 复核安排可以随上传一起填（平台蓝图 9.3）：有「上传 BOM」权限点的人就能带，不需要「复核：分诊」。
    // 在存文件之前校验，填错时不会留下没人引用的文件
    const review = parseReviewSeed({
      priority: formData.get('reviewPriority'),
      dueAt: formData.get('reviewDueAt'),
      projectName: formData.get('projectName'),
    })
    // 物料库只能选自己用得了的（系统库或自己的私有库），在存文件之前核对：选错了不会留下没人引用的文件
    const materialLibrary = await resolveMaterialLibrary(payload, { user: auth.user, libraryId: materialLibraryId })
    if (projectId) {
      const project = (await payload.findByID({ collection: 'projects', id: projectId, depth: 0, overrideAccess: true }).catch(() => null)) as
        | { id?: string; name?: string; customer?: unknown }
        | null
      if (!project) return jsonError('所选项目不存在。', 422)
      const owner = typeof project.customer === 'object' && project.customer !== null ? String((project.customer as { id?: unknown }).id ?? '') : String(project.customer ?? '')
      if (owner !== customerId) return jsonError('所选项目不属于当前客户。', 422)
      if (project.name) review.projectName = String(project.name)
    }
    if (carryOverFromBomId || autoCarryOver) {
      if (!can(auth.user, 'bom.review')) return jsonError('当前账号没有「人工确认」权限，不能在上传时自动沿用旧版结论。', 403)
      // 系统设置里关闭了「上传时自动沿用」：带沿用参数的上传直接拒绝，复核台里手工沿用不受影响
      if (!(await readSystemSettings(payload)).enableAutoCarryOver) return jsonError('系统设置里已关闭「上传 BOM 时自动沿用旧版结论」，请在复核台里手工沿用。', 422)
      if (carryOverFromBomId) {
        const baseBom = await payload.findByID({ collection: 'bom-files', id: carryOverFromBomId, depth: 0, overrideAccess: true }).catch(() => null)
        if (!baseBom) return jsonError('所选基准 BOM 不存在。', 422)
        const baseCust = typeof baseBom.customer === 'object' && baseBom.customer !== null ? String((baseBom.customer as { id?: unknown }).id ?? '') : String(baseBom.customer ?? '')
        if (baseCust !== customerId) return jsonError('所选基准 BOM 不属于当前客户。', 422)
      } else if (projectId) {
        const latest = await payload.find({
          collection: 'bom-files',
          where: { and: [{ project: { equals: projectId } }, { parseStatus: { equals: 'completed' } }] },
          sort: '-createdAt',
          limit: 1,
          depth: 0,
          overrideAccess: true,
        })
        if (latest.docs[0]?.id) carryOverFromBomId = String(latest.docs[0].id)
      }
    }

    const buffer = Buffer.from(await file.arrayBuffer())
    const stored = await putObject({
      type: 'bom',
      originalFilename: file.name,
      buffer,
      contentType: file.type,
    })

    const existing = await payload.find({
      collection: 'bom-files',
      where: {
        and: [{ hash: { equals: stored.sha256 } }, { customer: { equals: customerId } }],
      },
      limit: 1,
      overrideAccess: true,
    })

    if (existing.docs[0]) {
      return jsonOk({
        duplicate: true,
        bomFileId: existing.docs[0].id,
        message: '相同 hash 的 BOM 已存在，默认跳过重复业务数据创建。',
      })
    }

    // 同日重传同文件复用既有 stored-files 记录（storageKey 唯一）
    const storedFile = await ensureStoredFileRecord(payload, {
      storageKey: stored.storageKey,
      filename: stored.filename,
      originalFilename: file.name,
      mimeType: file.type,
      size: stored.size,
      sha256: stored.sha256,
      bucket: stored.bucket,
      uploadedBy: auth.user.id,
      sourceType: 'bom',
    })

    // 事务内建导入任务、写审计、登记外箱任务（N6-01）：任意一步失败整体回滚，提交后立即尽力派发至 BullMQ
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
          triggeredBy: auth.user!.id,
          stagingStats: {
            customerId,
            importProfileId: importProfileId || null,
            arrangement,
            matchMode,
            needGearQuery,
            review,
            projectId: projectId ?? null,
            carryOverFromBomId: carryOverFromBomId ?? null,
            conversionProfileId: conversionProfileId ?? null,
            matchingProfileId: matchingProfileId ?? null,
            exportTemplateId: exportTemplateId ?? null,
            locale,
            // 物料库：重试时沿用
            materialLibraryId: String(materialLibrary.id),
          },
        },
        // user 透传：让导入任务的审计钩子记录操作人
        user: auth.user,
        req,
        overrideAccess: true,
      })

      // 上传是用户触发但不经过 bom-files 钩子的动作，显式落审计（PRD §9.4 / P1-09）
      await recordAudit(
        payload,
        {
          actor: auth.user!.id,
          module: 'import',
          action: 'upload_bom',
          targetType: 'import-jobs',
          targetId: createdJob.id,
          afterData: { filename: file.name, customerId, sha256: stored.sha256, size: stored.size, conversionProfileId: conversionProfileId ?? null, materialLibraryId: String(materialLibrary.id), ...(Object.keys(review).length > 0 ? { review } : {}) },
        },
        { req },
      )

      // 队列任务的编号跟着导入任务走。不按「文件哈希 + 客户」写死：那个编号会被上一次的任务一直占着（队列要留最近 500 个
      // 完成的、1000 个失败的任务），同一个文件给同一个客户再传一次时（上次导入失败、或导入被回滚之后），
      // 队列把新任务当成重复直接丢掉，数据库里的新任务就一直停在排队。按任务编号来，外箱重复派发仍然只进队一次
      const queuedOutboxId = await enqueueInTransaction(payload, req, {
        queue: 'import-queue',
        jobName: 'bom-import',
        jobId: `bom-import-${createdJob.id}`,
        data: {
          importJobId: createdJob.id,
          storedFileId: storedFile.id,
          customerId,
          uploadedBy: auth.user!.id,
          importProfileId: importProfileId || undefined,
          arrangement,
          matchMode,
          needGearQuery,
          review,
          projectId,
          carryOverFromBomId,
          conversionProfileId,
          matchingProfileId,
          exportTemplateId,
          locale,
          materialLibraryId: String(materialLibrary.id),
        },
      })

      return { importJob: createdJob, outboxId: queuedOutboxId }
    })

    // 事务已提交：立即尽力投递到 BullMQ；即使 Redis 瞬断，Worker 定时中继也会按确定性 jobId 补发
    await flushOutboxById(outboxId)

    return jsonOk({
      importJobId: importJob.id,
      storedFileId: storedFile.id,
      sha256: stored.sha256,
      status: 'queued',
    })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
