import type { Payload, PayloadRequest } from 'payload'

import { deleteWhere, listDocumentIds } from '@/lib/payload/bulk'

// 删除一份 BOM：先删它的全部行，再删 BOM 本身。删除前的守卫照常执行——行上的候选与人工确认、
// BOM 上的匹配运行必须先由各自的模块清掉（匹配数据见 matching 模块）。由导入回滚在同一个事务里调用
export const listBomRowIds = async (payload: Payload, bomFileId: string, req?: PayloadRequest): Promise<string[]> =>
  listDocumentIds(payload, 'bom-rows', { bomFile: { equals: bomFileId } }, req)

export const deleteBomFile = async (
  payload: Payload,
  { bomFileId, req }: { bomFileId: string; req?: PayloadRequest },
): Promise<{ rows: number }> => {
  const rows = await deleteWhere(payload, 'bom-rows', { bomFile: { equals: bomFileId } }, req)
  await payload.delete({ collection: 'bom-files', id: bomFileId, overrideAccess: true, overrideLock: true, req })
  return { rows }
}
