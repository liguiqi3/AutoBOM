// 把一次调用的结果接住：正常返回还是抛错都变成一个对象，再用带说明的 expect 判断。
// vitest 的 rejects 断言在「本该被拒绝、结果正常返回」时的失败信息里不带断言上的说明，
// 反向验证（把守护有意改坏、按判定串认失败）靠 rejects 断言会认不出来
export const settle = async <T>(promise: Promise<T>) =>
  promise.then(
    (value) => ({ settled: 'resolved' as const, value, error: null }),
    (error: unknown) => ({ settled: 'rejected' as const, value: null, error }),
  )

export type Settled<T> = Awaited<ReturnType<typeof settle<T>>>
