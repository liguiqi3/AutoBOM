import type { Payload, PayloadRequest } from 'payload'

// 在一个数据库事务里执行一组 Local API 写入：中途任何一步抛错，整体回滚，不会留下删了一半的状态。
// 回调拿到的是带 transactionID 的请求对象，把它作为 req 传给每一次 payload 调用就加入了这个事务；
// 钩子里收到的 req 也带着同一个 transactionID。
//
// 不传 req 的调用不受影响：Payload 会给每次调用各开一个事务
export const runInTransaction = async <T>(payload: Payload, work: (req: PayloadRequest) => Promise<T>): Promise<T> => {
  const transactionID = await payload.db.beginTransaction()
  if (transactionID === null) throw new Error('数据库适配器不支持事务，无法把这组写入作为一个整体执行')
  const req = { transactionID } as PayloadRequest
  try {
    const result = await work(req)
    await payload.db.commitTransaction(transactionID)
    return result
  } catch (error) {
    // 回滚本身失败时不去掩盖原始错误
    await payload.db.rollbackTransaction(transactionID).catch(() => undefined)
    throw error
  }
}
