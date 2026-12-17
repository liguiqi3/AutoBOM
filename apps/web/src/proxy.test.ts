import { NextRequest } from 'next/server'
import { describe, expect, it } from 'vitest'

import proxy, { config } from '@/proxy'

// 后台的统一入口：没有会话就转去工作台登录页，并带上原本要去的地址（平台蓝图阶段 2-6）
const visit = (url: string, options: { cookie?: boolean; redirect?: string } = {}) =>
  proxy(
    new NextRequest(new URL(url, 'http://localhost'), {
      headers: options.cookie ? { cookie: 'payload-token=abc' } : undefined,
    }),
  )

const locationOf = (response: Response) => new URL(response.headers.get('location') || '', 'http://localhost')

describe('后台入口', () => {
  it('只管 /admin/ 下的地址', () => {
    expect(config.matcher).toEqual(['/admin/:path*'])
  })

  it('有会话 cookie 时原样放行，不校验令牌', () => {
    for (const path of ['/admin', '/admin/collections/users', '/admin/login', '/admin/logout', '/admin/create-first-user']) {
      const response = visit(path, { cookie: true })
      expect(response.status, path).toBe(200)
      expect(response.headers.get('location'), path).toBeNull()
    }
  })

  it('没登录访问后台页面：转到工作台登录页，next 是原本要去的地址（含查询参数）', () => {
    for (const path of [
      '/admin',
      '/admin/collections/users',
      '/admin/collections/import-jobs?where%5Bstatus%5D%5Bequals%5D=failed',
      '/admin/collections/import-jobs/42',
    ]) {
      const response = visit(path)
      expect(response.status, path).toBe(307)
      const location = locationOf(response)
      expect(location.pathname, path).toBe('/login')
      expect(location.searchParams.get('next'), path).toBe(path)
    }
  })

  it('Payload 自己的登录、退出页也转到工作台登录页，只把它带的 redirect 当作要回去的地址', () => {
    const nextOf = (path: string) => locationOf(visit(path)).searchParams.get('next')
    expect(nextOf('/admin/login')).toBe('/admin')
    expect(nextOf('/admin/logout')).toBe('/admin')
    expect(nextOf('/admin/logout-inactivity')).toBe('/admin')
    expect(nextOf('/admin/login?redirect=%2Fadmin%2Fcollections%2Fusers')).toBe('/admin/collections/users')
    // redirect 是外部地址时不收：写全的、// 开头的、反斜杠的都一样
    expect(nextOf('/admin/login?redirect=https%3A%2F%2Fevil.example')).toBe('/admin')
    expect(nextOf('/admin/login?redirect=%2F%2Fevil.example')).toBe('/admin')
    expect(nextOf('/admin/login?redirect=%2F%5Cevil.example')).toBe('/admin')
  })

  it('创建第一个账号、找回与重置密码、邮箱验证、未授权提示这些页面本来就不需要登录', () => {
    for (const path of [
      '/admin/create-first-user',
      '/admin/forgot',
      '/admin/unauthorized',
      '/admin/reset/some-token',
      '/admin/users/verify/some-token',
    ]) {
      const response = visit(path)
      expect(response.status, path).toBe(200)
      expect(response.headers.get('location'), path).toBeNull()
    }
  })
})
