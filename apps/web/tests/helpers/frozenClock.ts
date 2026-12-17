import { vi } from 'vitest'

// 在冻住的时钟下跑一段代码。两次导出要逐字节相同，就得拿到同一个「现在」：at 由调用方取真实时钟的当前时刻（new Date()），
// 几次调用之间共用同一个值。
//
// at 只能取「现在附近」，不能写死一个日期。AWS SDK 给对象存储的请求签名用的是同一个时钟，而且每收到一个响应，就按存储回来的
// Date 头记下「本机与存储的时钟差」、留给后面的请求用。冻在离现在很远的时刻，记下的差值就是错的：时钟恢复之后第一个存储请求
// 仍按它签名，被存储以 RequestTimeTooSkewed 拒绝，再下一次请求才恢复。2026-12-05 全量本地模拟抓到过一次：当时冻在 10:00Z、
// 真实时间 05:16Z，登录后的上传返回 500；本地回退存储没有 S3 客户端，所以只在真实对象存储上出现。
//
// 冻在「现在」时，记下的差值就是这段代码已经跑掉的时间。存储实测：签名时间比它自己快 900 秒以内、慢不到 900 秒都接受
// （.local-infra/audit/skew-probe.cjs）；用例几秒到几十秒就跑完，离上限很远。这里拦的是写死的日期：离现在超过 5 分钟的直接报错，
// 免得拖到后面的某个存储请求上才以看不懂的方式失败
const MAX_AGE_MS = 300_000

export const withFrozenClock = async <T>(at: Date, run: () => Promise<T>): Promise<T> => {
  const age = Date.now() - at.getTime()
  if (age < 0 || age > MAX_AGE_MS) {
    throw new Error(
      `冻结时刻要取「现在」（new Date()），不能写死日期：这个时刻离现在 ${Math.round(age / 1000)} 秒。` +
        'AWS SDK 用同一个时钟给对象存储的请求签名，冻在别处会让它记下错误的时钟差，时钟恢复后第一个存储请求被拒（RequestTimeTooSkewed）',
    )
  }
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(at)
  try {
    return await run()
  } finally {
    vi.useRealTimers()
  }
}
