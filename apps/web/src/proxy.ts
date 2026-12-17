import { NextResponse, type NextRequest } from 'next/server'

import { ADMIN_ROUTES } from '@/lib/adminRoutes'
import { safeNextPath } from '@/lib/auth/nextPath'

// 后台（/admin/…）的统一入口：没有会话就转到工作台的登录页，并带上原本要去的地址（next），登录后直接回到那里。
// 全站只用工作台这一个登录页（密码或短信验证码）。Payload 自带的登录页、退出页也在这里转过去：
// 退出登录后 Payload 会跳到它的登录页，地址上的 redirect 就是要回去的地方，照常带到工作台登录页上。
// 只看有没有会话 cookie，不校验令牌：令牌过期时由 Payload 照常处理。
// 创建第一个账号、找回密码、重置密码这些页面本来就不需要登录，不拦。
// 旧的手写后台页面已经删除，后台页面都在 Payload 后台里（平台蓝图阶段 2-6）
const OPEN_PATHS = ['/admin/create-first-user', '/admin/forgot', '/admin/unauthorized']
// 重置密码 /admin/reset/:token，邮箱验证 /admin/:collection/verify/:token
const OPEN_PREFIXES = ['/admin/reset/', '/verify/']
const SESSION_COOKIE = 'payload-token'

export default function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl
  if (OPEN_PATHS.includes(pathname) || OPEN_PREFIXES.some((prefix) => pathname.includes(prefix))) return NextResponse.next()
  if (request.cookies.has(SESSION_COOKIE)) return NextResponse.next()

  const login = new URL('/login', request.nextUrl)
  login.searchParams.set('next', safeNextPath(request.nextUrl.searchParams.get('redirect')) ?? safeNextPath(`${pathname}${search}`) ?? ADMIN_ROUTES.panel)
  return NextResponse.redirect(login)
}

export const config = {
  matcher: ['/admin/:path*'],
}
