import type { Payload, PayloadRequest } from 'payload'

// 人工确认记录只追加、不可改删（见集合的访问控制）。它是回滚导入前的守门条件：
// 有确认记录，就说明有人在这次导入的结果上做过判断，不能连同导入一起删掉

const CHUNK = 500

// 一批 BOM 行上的人工确认记录数
export const countReviewsOfRows = async (payload: Payload, rowIds: string[], req?: PayloadRequest): Promise<number> => {
  let total = 0
  for (let offset = 0; offset < rowIds.length; offset += CHUNK) {
    const { totalDocs } = await payload.count({
      collection: 'bom-row-reviews',
      where: { bomRow: { in: rowIds.slice(offset, offset + CHUNK) } },
      overrideAccess: true,
      req,
    })
    total += totalDocs
  }
  return total
}
