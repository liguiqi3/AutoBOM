import { headers as getHeaders } from 'next/headers'
import { localeOfRequest } from '@/i18n/server'

import { assertBomNotLocked } from '@/modules/bom'
import { recordAudit } from '@/modules/platform'
import { isBomJobLocked } from '@/lib/db/bomMutex'
import { accessibleCustomerIds, can, canAccessCustomer, seesEverything } from '@/lib/access/policy'
import { runInTransaction } from '@/lib/payload/transaction'
import { enqueueInTransaction, flushOutboxById } from '@/lib/queue/outbox'
import { resolveMatchingProfileForBom } from '@/modules/matching'
import { resolveMaterialLibrary } from '@/modules/materials'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'

export const runtime = 'nodejs'

const relationId = (value: unknown) => {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object' && 'id' in value) return String(value.id)
  return ''
}

// 重跑匹配（PRD §13.3）：基于同一 BOM 文件追加新的 matching-run，历史运行与候选保持可回放。
// 请求体可选 { matchingProfileId, materialLibraryId }：matchingProfileId 指定匹配方案，'default' 强制用系统默认策略，省略时按客户首选方案 → 客户默认 → 全局默认 → 系统默认；
// materialLibraryId 指定对着哪个物料库匹配（清单第 205 节），省略时沿用这份 BOM 上传时选的库
export const POST = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再重跑匹配。', 401)
    if (!can(auth.user, 'runs.rerun')) return jsonError('当前账号不能重跑匹配。', 403)
    if (!seesEverything(auth.user) && accessibleCustomerIds(auth.user).length === 0) {
      return jsonError('当前账号无客户访问范围，不能触发匹配。', 403)
    }

    const run = await payload.findByID({ collection: 'matching-runs', id, overrideAccess: true }).catch(() => null)
    if (!run) return jsonError('匹配运行不存在。', 404)

    const bomFileId = relationId(run.bomFile)
    const customerId = relationId(run.customer)
    if (!bomFileId || !customerId) return jsonError('匹配运行缺少 BOM 或客户关联，无法重跑。', 422)

    // 普通用户仅能重跑自己客户范围内的 BOM
    if (!canAccessCustomer(auth.user, customerId)) {
      return jsonError('当前账号无权重跑该客户的匹配。', 403)
    }

    const bomFile = await payload.findByID({ collection: 'bom-files', id: bomFileId, overrideAccess: true })
    assertBomNotLocked(bomFile)
    if (['parsing', 'matching'].includes(bomFile.parseStatus)) {
      return jsonError('该 BOM 正在解析或匹配中，请稍后再试。', 422)
    }
    if (await isBomJobLocked(bomFileId)) {
      return jsonError('这份 BOM 正在执行另一个后台任务，请稍后再试。', 409)
    }

    // 方案在入队前就校验（存在、启用、属于该客户或全局），不合法直接 4xx，不让 Worker 去失败
    const body = (await request.json().catch(() => ({}))) as { matchingProfileId?: unknown; materialLibraryId?: unknown }
    const requestedProfileId = typeof body?.matchingProfileId === 'string' && body.matchingProfileId.trim() ? body.matchingProfileId.trim() : undefined
    const resolvedProfile = await resolveMatchingProfileForBom(payload, { customerId, profileId: requestedProfileId })
    // 物料库同理：请求里给了就核对用得了（系统库或自己的私有库），没给沿用这份 BOM 上传时（或上次重跑时）用的库
    const requestedLibraryId = typeof body?.materialLibraryId === 'string' && body.materialLibraryId.trim() ? body.materialLibraryId.trim() : relationId(bomFile.materialLibrary) || undefined
    const materialLibrary = await resolveMaterialLibrary(payload, { user: auth.user, libraryId: requestedLibraryId })

    // 事务内登记重跑外箱任务并落审计（N6-01），提交后立即尽力投递到 BullMQ
    const outboxId = await runInTransaction(payload, async (req) => {
      const queuedOutboxId = await enqueueInTransaction(payload, req, {
        queue: 'matching-queue',
        jobName: 'rerun-matching',
        jobId: `rerun-matching-${bomFileId}-${Date.now()}`,
        data: {
          bomFileId,
          customerId,
          triggeredBy: auth.user!.id,
          matchMode: '性能优先',
          matchingProfileId: resolvedProfile?.id ?? null,
          materialLibraryId: String(materialLibrary.id),
          // 重跑完成后自动刷新转化结果文件：按重跑的人此刻的界面语言导出
          locale: await localeOfRequest(request),
        },
      })
      // 重跑会回写行状态并生成新一轮候选，显式落审计（PRD §6.2.13 敏感操作可回溯）
      await recordAudit(
        payload,
        {
          actor: auth.user!.id,
          module: 'matching',
          action: 'rerun_matching',
          targetType: 'bom-files',
          targetId: bomFileId,
          afterData: { previousRunId: id, customerId, matchingProfileId: resolvedProfile?.id ?? null, matchingProfileName: resolvedProfile?.name ?? null, materialLibraryId: String(materialLibrary.id) },
        },
        { req },
      )
      return queuedOutboxId
    })
    await flushOutboxById(outboxId)

    return jsonOk({ status: 'queued', bomFileId, matchingProfileId: resolvedProfile?.id ?? null, matchingProfileName: resolvedProfile?.name ?? null, materialLibraryId: String(materialLibrary.id) })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
