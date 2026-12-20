import type { Payload, PayloadRequest } from 'payload'

// 一次请求的事务所在的连接：数据库适配器登记的打开事务（sessions 里那一项的数据库对象所在的连接，Payload 自己的读写也在这个连接上）。
// 钩子里要写原生 SQL、又想让它跟着这次请求的事务一起提交或回滚时用它——另开一条连接写的话，请求回滚之后那些写入还留着。
// 请求没有事务、或适配器登记的结构里找不到这个连接时返回 undefined，由调用方自己决定怎么办（通常是自己开一个事务）
export type TransactionClient = { query: (text: string, values?: unknown[]) => Promise<{ rows: unknown[] }> }

export const transactionClientOf = async (payload: Payload, req: PayloadRequest): Promise<TransactionClient | undefined> => {
  if (!req.transactionID) return undefined
  const id = String(await req.transactionID)
  const adapter = payload.db as unknown as { sessions?: Record<string, { db?: unknown } | undefined> }
  const transaction = adapter.sessions?.[id]?.db as { session?: { client?: unknown } } | undefined
  const client = transaction?.session?.client as TransactionClient | undefined
  return client && typeof client.query === 'function' ? client : undefined
}
