// 限流的窗口按墙上时钟对齐（lib/security/rateLimit.ts）：每 60 秒、300 秒、600 秒一个桶，跨过窗口的边界就重新计数。
// 要把一个窗口刷满、再断言超限的用例，跨过边界时计数清零，断言落空——整套用例在整分钟、整 5 分钟、整 10 分钟前几秒开跑时就会这样。
// 这类用例开始之前先调用：离窗口的边界不足 marginSec 秒时，等到边界过去再开始。
// 整套用例负载高时，连着打满一个窗口的几十次请求也要不了一两秒，10 秒的余量够用；最多等 marginSec 秒多一点
export const waitForFreshRateLimitWindow = async (windowSec: number, marginSec = 10): Promise<void> => {
  const windowMs = windowSec * 1000
  const left = windowMs - (Date.now() % windowMs)
  if (left >= marginSec * 1000) return
  await new Promise((resolve) => setTimeout(resolve, left + 300))
}
