// 端到端里创建浏览器上下文（或单独的接口客户端）时带的请求头：同站标记 + 这个上下文自己的来源地址。
//
// 同站标记：带 cookie 的接口请求要带 Origin，否则应用的跨站请求防护会把它当成未登录（与 sameOriginHeaders 同一个道理）。
//
// 来源地址：登录接口按来源地址限流——每个自然分钟 60 次（AUTH_RATE_LIMITS.login），超出的回 429。整套端到端都从本机
// 发出去，共用一个计数（应用在 next start 下给每个请求补 X-Forwarded-For，本机是 ::1）；机器快的时候某些一分钟窗口里的
// 登录会有四五十次，分钟边界落得不好就超过 60，随机某条用例开头的登录被限流（2026-12-07 全量模拟里出现过两次：
// 第一次失败、重试通过）。发验证码、注册、找回密码这些接口也按来源地址限流，上限更小。
//
// 应用从 X-Forwarded-For 取来源地址（对外部署时由反向代理写这一个头，已有的值不会被改）。这里给每个上下文一个
// 文档保留给测试用的地址（203.0.113.0/24 的前 200 个），轮着用；203.0.113.240 起留给专门测限流的用例
// （loginRateLimit.e2e.spec.ts）。
//
// 专门验证限流、锁定、「按来源地址」这些规则的用例不要用它——那些用例要自己控制来源地址。
let nextAddress = 0

export const clientHeaders = (serverURL: string) => {
  nextAddress = (nextAddress + 1) % 200
  return { origin: serverURL, 'x-forwarded-for': `203.0.113.${nextAddress + 1}` }
}
