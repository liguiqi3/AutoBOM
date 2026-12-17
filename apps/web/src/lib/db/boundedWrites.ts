import { PAYLOAD_POOL_MAX } from './pool'

// 平台层的限并发写入：导入类任务（BOM、价格数据）共用。2026-12-05 从 conversion/services/imports/shared.ts 挪到这里，
// 报价模块的价格数据导入也要用，而模块之间不能深入引用对方的内部文件

// 批量写入同时在途的条数上限（P2-04）。一条 Local API 写入握着一个连接做事务，读回文档时补查关联记录还可能再占一个；
// 连接池是 20 个、取连接等 5 秒就超时（lib/db/pool.ts）。按「每条两个连接」留出余量，再给同一进程里的其它任务留几个。
// 2026-11-30 导入 300 多行的 BOM 时抓到：原来的写法是「每块 Promise.all」，块大小 200 / 100 并没有限制并发——
// 一次放出去的写入比连接池还多，握着连接的等第二个连接，排队的等第一个连接，5 秒后一起超时，任务失败
// （tests/int/importScale.int.spec.ts）。所以块大小只是上限，真正的并发由这里定
export const MAX_PARALLEL_WRITES = Math.max(2, PAYLOAD_POOL_MAX / 2 - 2)

// 按顺序处理一批条目，结果与输入一一对应；同时在途的条数不超过 min(chunkSize, MAX_PARALLEL_WRITES)。
// 一条失败就不再取新的条目，等已经在途的都结束再把第一个错误抛给调用方：
// 调用方（导入任务的失败回写、重试前的清理）接手时，这一批不会再有迟到的写入落库
export const mapInChunks = async <T, R>(
  items: T[],
  chunkSize: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> => {
  const limit = Math.max(1, Math.min(chunkSize, MAX_PARALLEL_WRITES))
  const results = new Array<R>(items.length)
  const state = { next: 0, failure: null as { error: unknown } | null }
  const drain = async () => {
    while (!state.failure && state.next < items.length) {
      const index = state.next
      state.next += 1
      try {
        results[index] = await fn(items[index])
      } catch (error) {
        state.failure ??= { error }
      }
    }
  }
  await Promise.allSettled(Array.from({ length: Math.min(limit, items.length) }, () => drain()))
  if (state.failure) throw state.failure.error
  return results
}
