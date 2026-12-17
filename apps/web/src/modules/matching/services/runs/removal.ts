import type { Payload, PayloadRequest } from 'payload'

import { deleteWhere, listDocumentIds } from '@/lib/payload/bulk'

// 删除一份 BOM 的匹配数据：候选与匹配运行。由导入回滚在同一个事务里调用（req 带着事务）。
// 候选既挂在行上也挂在运行上，两边各清一遍：一份 BOM 的全部候选要么属于它的行，要么属于它的运行
export const deleteMatchingDataOfBomFile = async (
  payload: Payload,
  { bomFileId, rowIds, req }: { bomFileId: string; rowIds: string[]; req?: PayloadRequest },
): Promise<{ candidates: number; runs: number }> => {
  let candidates = 0
  for (let offset = 0; offset < rowIds.length; offset += 1000) {
    candidates += await deleteWhere(payload, 'matching-candidates', { bomRow: { in: rowIds.slice(offset, offset + 1000) } }, req)
  }
  const runIds = await listDocumentIds(payload, 'matching-runs', { bomFile: { equals: bomFileId } }, req)
  for (let offset = 0; offset < runIds.length; offset += 1000) {
    candidates += await deleteWhere(
      payload,
      'matching-candidates',
      { matchingRun: { in: runIds.slice(offset, offset + 1000) } },
      req,
    )
  }
  const runs = await deleteWhere(payload, 'matching-runs', { bomFile: { equals: bomFileId } }, req)
  return { candidates, runs }
}
