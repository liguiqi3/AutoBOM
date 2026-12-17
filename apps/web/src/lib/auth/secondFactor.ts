import type { FailurePlan } from '@/lib/utils/errors'
// 两步验证一步回给客户端的形状（2026-12-06 起）：密码登录与短信验证码登录共用。校验与计数在 identity 模块的

// verifyLoginSecondFactor 里，这里只管文案——两条路径回的都是带 requires2FA 的 401 / 429，登录页据此停在动态码这一步
export type SecondFactorRejection = { ok: false; status: 401 | 429; retryAfterSec: number }

export const SECOND_FACTOR_MESSAGES = {
  required: '该账号已开启双因素认证，请输入 6 位动态码或备用恢复码。',
  wrong: '双因素验证码无效，请重试。',
  tooMany: '动态码尝试次数过多，请在 {sec} 秒后重试。',
} as const

// 回「已经算好的失败」（带 requires2FA 的 401 / 429），路由用 jsonError 渲染它，文案那时才按请求的语言取词：
// 超限（429）带 Retry-After；其余响应头由调用方按需并入（例如密码登录按来源 IP 的那几个）。
// 这个文件不引 Next 与词典，所以不在这里拼响应——2026-12-11 之前这里自己拼响应，词典里收了这三句的译文，运行时却取不到
export const secondFactorRejection = (outcome: SecondFactorRejection, headers: Record<string, string> = {}): FailurePlan => {
  const limited = outcome.status === 429
  return {
    status: outcome.status,
    message: limited ? SECOND_FACTOR_MESSAGES.tooMany.replace('{sec}', String(outcome.retryAfterSec)) : SECOND_FACTOR_MESSAGES.wrong,
    headers: limited ? { ...headers, 'Retry-After': String(outcome.retryAfterSec) } : headers,
    extra: { requires2FA: true },
  }
}
