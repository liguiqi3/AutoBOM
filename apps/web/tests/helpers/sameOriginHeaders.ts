// Playwright 的接口客户端（page.request）发出的请求不带浏览器一定会发的 Origin 头。
// 应用配置了对外地址（PAYLOAD_SERVER_URL）之后，Payload 只信任来自可信来源的带 cookie 请求（跨站请求防护），
// 没有这个头的请求会被当成未登录。真实浏览器发 POST 时总会带 Origin，这里按同样的行为补上
export const sameOriginHeaders = (serverURL: string) => ({ origin: serverURL })
