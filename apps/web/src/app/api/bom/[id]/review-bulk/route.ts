import { headers as getHeaders } from 'next/headers'

import { decideRows } from '@/modules/review'
import { can, canAccessCustomer } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'

export const runtime = 'nodejs'

const relationId = (value: unknown) => {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object' && 'id' in value) return String(value.id)
  return ''
}

// 单次批量确认处理的行数上限（按 rowNo 升序取前面的行；更大的 BOM 分多次执行）
const bulkLimit = 2000

// 批量确认首选候选（PRD §6.2.7 / P1-07 必要批量操作）：
// 把「已匹配但尚未确认」的行一律确认为各自最近一次匹配运行的第 1 候选。
// 追加式写入确认记录（与逐行确认同一数据结构、备注标明批量来源），可事后逐行修改。
// 对外的路径、入参与返回保持不变；写入在 review 模块的 decideRows 里（阶段 3-3 起与勾选几行的批量操作同一个服务）。
// 勾选指定几行、驳回 / 待处理 / 忽略 / 重新打开与撤销走 POST /api/bom/{id}/review-batch
export const POST = async (_request: Request, context: { params: Promise<{ id: string }> }) => {
  try {
    const { id } = await context.params
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再执行人工确认。', 401)
    if (!can(auth.user, 'bom.review')) return jsonError('当前账号不能执行人工确认。', 403)

    const bomFile = await payload.findByID({ collection: 'bom-files', id, overrideAccess: true, depth: 0 }).catch(() => null)
    if (!bomFile) return jsonError('BOM 不存在。', 404)
    const customerId = relationId(bomFile.customer)
    if (!canAccessCustomer(auth.user, customerId)) {
      return jsonError('当前账号无权确认该客户的 BOM 行。', 403)
    }

    // 待确认对象：已匹配且尚无确认结论的行
    const rows = await payload.find({
      collection: 'bom-rows',
      where: { and: [{ bomFile: { equals: id } }, { currentStatus: { equals: 'matched' } }] },
      sort: 'rowNo',
      limit: bulkLimit,
      depth: 0,
      overrideAccess: true,
    })
    if (rows.docs.length === 0) {
      // 没有可确认的行时照旧返回 0：没有匹配运行记录仍然报错
      const latestRun = await payload.find({ collection: 'matching-runs', where: { bomFile: { equals: id } }, sort: '-createdAt', limit: 1, depth: 0, overrideAccess: true })
      if (!latestRun.docs[0]) return jsonError('该 BOM 尚无匹配运行记录，无法执行人工确认。', 422)
      return jsonOk({ confirmed: 0, matchingRunId: latestRun.docs[0].id, needsReason: 0, needsChoice: 0 })
    }

    const result = await decideRows(payload, { bomFileId: id, user: auth.user, action: 'confirm_top', rowIds: rows.docs.map((row) => String(row.id)) })
    // 两类行不会被一键确认，各回一个数：客户要求替代料重点复核时首选是替代料的行（needsReason，要逐行写依据）；
    // 首选并列的行（needsChoice，同分的候选规格不同，要人对照候选挑一只）
    return jsonOk({ confirmed: result.changed.length, matchingRunId: result.matchingRunId, needsReason: result.needsReason.length, needsChoice: result.needsChoice.length })
  } catch (error) {
    return handleRouteError(error, undefined, _request)
  }
}
