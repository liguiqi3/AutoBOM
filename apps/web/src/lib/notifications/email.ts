// 邮件里的小片段与对外地址留在本文件；真正发送、以及「邮件配置好了没有」的判断在 lib/messaging
// （提供 mock 与 smtp 两种，按 config/messaging.json 选，默认 mock）。这里保留同名导出：
// 通知模块与它的用例里的替身（vi.mock 本模块）不受影响
export { isEmailConfigured, sendEmail as sendTransactionalEmail } from '@/lib/messaging'

// 应用的对外访问地址：邮件里的链接用。运行时读取 PAYLOAD_SERVER_URL（变量名不带 NEXT_PUBLIC_ 前缀——
// 带前缀的在构建期被内联进产物，镜像运行时再设置就不生效了）；没配置时按本机开发的地址
export const publicAppUrl = () => (process.env.PAYLOAD_SERVER_URL || 'http://localhost:3000').replace(/\/+$/, '')

// 应用内某个页面的完整地址（站内路径开头有没有斜杠都行）
export const appUrl = (path: string) => `${publicAppUrl()}/${path.replace(/^\/+/, '')}`

// 邮件正文里的小片段：文字一律转义，链接只允许指向本应用
export const emailText = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export const emailParagraph = (text: string) => `<p style="margin:0 0 8px">${emailText(text)}</p>`

export const emailLink = (url: string, label: string) =>
  url.startsWith(`${publicAppUrl()}/`) || url === publicAppUrl()
    ? `<p style="margin:8px 0 0"><a href="${emailText(url)}">${emailText(label)}</a></p>`
    : ''
