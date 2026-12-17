import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { createQuotation, createQuotationRun } from '@/modules/quotation'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'

export const runtime = 'nodejs'

const schema = z.object({
  // 单份：给一份 BOM 生成草稿报价单（已有草稿时返回它）
  bomFileId: z.string().min(1).optional(),
  // 批量：对一批 BOM 各生成一份，入队后由 Worker 处理，返回任务号
  bomFileIds: z.array(z.string().min(1)).min(1).optional(),
  // 汇率日期（YYYY-MM-DD），不传按今天
  rateDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  notes: z.string().max(2000).optional(),
})

// 生成报价单（平台蓝图 4.11、阶段 9）。权限点、数据范围、状态判断与审计都在 quotation 模块的服务里；这里只解析请求
export const POST = async (request: Request) => {
  try {
    const parsed = schema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten())
    const { bomFileId, bomFileIds, rateDate, notes } = parsed.data
    if (!bomFileId && !bomFileIds) return jsonError('请指定要报价的 BOM。', 422)
    if (bomFileId && bomFileIds) return jsonError('bomFileId 与 bomFileIds 只能指定一个。', 422)

    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)

    if (bomFileIds) {
      const run = await createQuotationRun(payload, { bomFileIds, user: auth.user })
      return jsonOk({ runId: run.id, total: run.total, status: 'queued' })
    }
    const result = await createQuotation(payload, { bomFileId: bomFileId as string, user: auth.user, rateDate, notes })
    return jsonOk({ quotationId: result.id, created: result.created })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
