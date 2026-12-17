import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { LOCALES } from '@/i18n/config'
import { localeOfRequest } from '@/i18n/server'
import { requestQuotationExport } from '@/modules/quotation'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'

export const runtime = 'nodejs'

// audience：内部版带成本与降本建议，客户版只有卖价。format：xlsx 或 pdf，不带时是 Excel（PDF 只有客户版）。
// locale：导出语言，不带时取界面语言。compare：导出「第 from 次到第 to 次计价之间的差异」而不是整份报价单
// （带着成本，只有内部版的 Excel；不足两次计价时任务失败）
const schema = z.object({
  audience: z.enum(['internal', 'customer']).default('internal'),
  format: z.enum(['xlsx', 'pdf']).default('xlsx'),
  locale: z.enum(LOCALES).optional(),
  compare: z.object({ from: z.number().int().positive(), to: z.number().int().positive() }).optional(),
})

// 异步导出报价单（内部版带成本与降本建议，客户版只有卖价；客户版另可要 PDF；另可导出两次计价之间的差异）。
// 入队后由 Worker 生成文件并写回报价单
export const POST = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const parsed = schema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten())
    if (parsed.data.format === 'pdf' && parsed.data.audience !== 'customer') return jsonError('PDF 只能导出客户版。', 422)

    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    const queued = await requestQuotationExport(payload, {
      id,
      user: auth.user,
      audience: parsed.data.audience,
      format: parsed.data.format,
      compare: parsed.data.compare,
      locale: parsed.data.locale ?? (await localeOfRequest(request)),
    })
    return jsonOk({ status: 'queued', exportJobId: queued.jobId })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
