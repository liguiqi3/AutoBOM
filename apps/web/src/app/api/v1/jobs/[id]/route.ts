import { NextResponse } from 'next/server'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError, jsonError } from '@/lib/utils/http'
import { authenticateV1Request } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'boms:read')
    const { id } = await context.params
    const job = await payload
      .findByID({ collection: 'import-jobs', id, depth: 0, user: auth.actor, overrideAccess: false })
      .catch(() => null)
    if (!job) {
      return jsonError('任务不存在或无权查看。', 404, undefined, undefined, { headers: rateLimitHeaders(auth.rateLimit) })
    }

    // 任务产出的 BOM 给一个稳定的顶级字段，调用方轮询到完成后拿它去导出（finalStats 是内部统计，不作为对外契约）。
    // 关联的 BOM 按当前调用方的客户范围读取：任务是自己触发的，不代表该客户现在仍在自己的范围内
    const finalStats = job.finalStats && typeof job.finalStats === 'object' ? (job.finalStats as Record<string, unknown>) : {}
    const stagingStats = job.stagingStats && typeof job.stagingStats === 'object' ? (job.stagingStats as Record<string, unknown>) : {}
    const statsBomFileId = typeof finalStats.bomFile === 'string' ? finalStats.bomFile : ''
    const bomFile = statsBomFileId
      ? await payload
          .findByID({ collection: 'bom-files', id: statsBomFileId, depth: 0, user: auth.actor, overrideAccess: false })
          .catch(() => null)
      : null

    // 转化结果摘要（v0.34.0）：完成后的行数、匹配情况与导出文件，同样作为对外契约；没完成时为 null
    const result =
      job.status === 'completed' && bomFile
        ? {
            bomFileId: String(bomFile.id),
            rowCount: Number(finalStats.rowCount || 0),
            matchedRows: Number(finalStats.matchedRows || 0),
            pendingRows: Number(finalStats.pendingRows || 0),
            conversionFileId: typeof finalStats.conversionFile === 'string' ? finalStats.conversionFile : null,
            conversionFilename: typeof finalStats.conversionFilename === 'string' ? finalStats.conversionFilename : null,
          }
        : null

    // 自动联动摘要（v0.36.0）：任务完成后如触发了连接级自动同步或请求级 pushBack，这里返回排队/完成/失败结果；未触发时为 null
    const autoSync =
      finalStats.autoSync && typeof finalStats.autoSync === 'object' ? (finalStats.autoSync as Record<string, unknown>) : null

    return NextResponse.json(
      {
        success: true,
        data: {
          id: String(job.id),
          jobType: job.jobType,
          status: job.status,
          bomFileId: bomFile ? String(bomFile.id) : null,
          bomStatus: bomFile ? bomFile.parseStatus : null,
          // 来源格式与版本标识：区分 Excel 上传与 Headless API 的 JSON 行
          inputFormat: typeof stagingStats.inputFormat === 'string' ? stagingStats.inputFormat : null,
          versionLabel: typeof stagingStats.versionLabel === 'string' ? stagingStats.versionLabel : null,
          result,
          autoSync,
          stagingStats: job.stagingStats || null,
          finalStats: job.finalStats || null,
          errorDetails: job.errorDetails || null,
          updatedAt: job.updatedAt,
          createdAt: job.createdAt,
        },
      },
      { headers: rateLimitHeaders(auth.rateLimit) },
    )
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
