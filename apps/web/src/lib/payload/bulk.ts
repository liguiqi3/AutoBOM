import type { CollectionSlug, Payload, PayloadRequest, Where } from 'payload'

// 分批取 ID 与分批删除：给「一次要删很多文档」的场合用（导入回滚、重试前清理）。
// Payload 的 delete({ where }) 会把命中的文档一次全部载入内存、同时发起删除；上万条候选同时删会挤爆连接池。
// 这里先按批取出 ID，再按批删除：每批删除本身是一个事务，批与批之间可以放进外层事务（传 req）

const PAGE = 1000
const DELETE_BATCH = 200

export const listDocumentIds = async (
  payload: Payload,
  collection: CollectionSlug,
  where: Where,
  req?: PayloadRequest,
): Promise<string[]> => {
  const ids: string[] = []
  for (let page = 1; ; page += 1) {
    // 只要 ID：行与候选的原始数据很大，成批取的时候不必带出来。
    // Payload 对「任意集合」的 select 类型是各集合的联合，里面没有 id，运行时是合法的，所以结果自己标一下类型
    const { docs } = (await payload.find({
      collection,
      where,
      depth: 0,
      limit: PAGE,
      page,
      select: { id: true } as never,
      overrideAccess: true,
      req,
    })) as { docs: Array<{ id: string | number }> }
    ids.push(...docs.map((doc) => String(doc.id)))
    if (docs.length < PAGE) return ids
  }
}

// 按条件删除，返回删掉的条数。删除前的钩子（依赖守卫等）照常执行
export const deleteWhere = async (
  payload: Payload,
  collection: CollectionSlug,
  where: Where,
  req?: PayloadRequest,
): Promise<number> => {
  const ids = await listDocumentIds(payload, collection, where, req)
  if (req?.transactionID) {
    // 事务里的全部查询走同一个连接：按条件批量删除时 Payload 会同时发起每个文档的删除，同一个连接上并发查询
    // 是 pg 已弃用的用法。所以事务里逐条按 ID 删，慢一点，但每条都排着队
    for (const id of ids) await payload.delete({ collection, id, overrideAccess: true, overrideLock: true, req })
    return ids.length
  }
  for (let offset = 0; offset < ids.length; offset += DELETE_BATCH) {
    await payload.delete({
      collection,
      where: { id: { in: ids.slice(offset, offset + DELETE_BATCH) } },
      overrideAccess: true,
      // 文档锁只约束后台里正在编辑的人；系统级的清理不受它限制
      overrideLock: true,
    })
  }
  return ids.length
}
