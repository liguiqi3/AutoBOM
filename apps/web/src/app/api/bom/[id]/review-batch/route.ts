import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'

import { BATCH_ACTIONS, decideRows, REVIEW_BATCH_LIMIT, undoBatch } from '@/modules/review'
import { can, canAccessCustomer } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'

export const runtime = 'nodejs'

// { rowIds, action, comment? }：给勾选的几行统一做一个结论；{ undo: 批次号 }：撤销之前的一批
const schema = z.union([
  z.object({
    rowIds: z.array(z.string().min(1)).min(1).max(REVIEW_BATCH_LIMIT),
    action: z.enum(BATCH_ACTIONS),
    comment: z.string().max(2000).optional(),
  }),
  z.object({ undo: z.string().min(1) }),
])

const relationId = (value: unknown) => {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object' && 'id' in value) return String(value.id)
  return ''
}

// 批量操作与撤销（平台蓝图 9.4 / 9.5、阶段 3-3）：勾选多行后统一做「确认首选候选 / 驳回 / 待处理 / 忽略 / 重新打开」，
// 执行后可以撤销——撤销是给同一批行追加「重新打开」，不删记录。写入都在 review 模块里，这里只做校验与拼响应
export const POST = async (request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再执行人工确认。', 401)
    if (!can(auth.user, 'bom.review')) return jsonError('当前账号不能执行人工确认。', 403)

    const parsed = schema.safeParse(await parseRequestJSON(request))
    if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten())

    const bomFile = await payload.findByID({ collection: 'bom-files', id, overrideAccess: true, depth: 0 }).catch(() => null)
    if (!bomFile) return jsonError('BOM 不存在。', 404)
    if (!canAccessCustomer(auth.user, relationId(bomFile.customer))) {
      return jsonError('当前账号无权确认该客户的 BOM 行。', 403)
    }

    if ('undo' in parsed.data) return jsonOk(await undoBatch(payload, { bomFileId: id, user: auth.user, batchId: parsed.data.undo }))
    return jsonOk(await decideRows(payload, { bomFileId: id, user: auth.user, action: parsed.data.action, rowIds: parsed.data.rowIds, comment: parsed.data.comment }))
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
