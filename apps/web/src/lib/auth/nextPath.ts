import { ADMIN_ROUTES } from '@/lib/adminRoutes'

// 登录后要回去的站内地址（登录页的 ?next=）。
// 只接受本站路径：以单个 / 开头。//other-site、/\other-site 会被浏览器当成另一个站点，不能放行——否则登录页就成了跳转到外站的入口。
// 这里不依赖别的模块：src/proxy.ts 在网络边缘运行，也要用它（lib/adminRoutes 只是一组常量）
const MAX_LENGTH = 300

// Payload 后台自己的登录、退出地址不是能「回去」的页面：退出登录后 Payload 会跳到它的登录页，
// 登录页地址上带着的 redirect 才是要回去的地方。这里取出 redirect，没有就回后台首页
const PAYLOAD_AUTH_PAGE = /^\/admin\/(login|logout(-inactivity)?)(\?|$)/

// 空白、控制字符与反斜杠都可能让浏览器把地址解析到别处
const isLocalPath = (value: string): boolean =>
  value.startsWith('/') &&
  !value.startsWith('//') &&
  value.length <= MAX_LENGTH &&
  [...value].every((char) => char.charCodeAt(0) > 32 && char.charCodeAt(0) !== 127 && char !== '\\')

export const safeNextPath = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const path = value.trim()
  if (!PAYLOAD_AUTH_PAGE.test(path)) return isLocalPath(path) ? path : null
  const redirect = new URL(path, 'http://local').searchParams.get('redirect')
  return safeNextPath(redirect) ?? ADMIN_ROUTES.panel
}
