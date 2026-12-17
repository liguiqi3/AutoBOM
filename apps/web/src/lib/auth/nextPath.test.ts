import { describe, expect, it } from 'vitest'

import { safeNextPath } from './nextPath'

// 登录后要回去的地址：登录页 ?next= 与后台入口（src/proxy.ts）都靠它把关
describe('登录后要回去的站内地址', () => {
  it('站内路径原样放行', () => {
    expect(safeNextPath('/dashboard')).toBe('/dashboard')
    expect(safeNextPath('/admin')).toBe('/admin')
    expect(safeNextPath('/admin/collections/users')).toBe('/admin/collections/users')
    expect(safeNextPath('/import-jobs/42?page=2')).toBe('/import-jobs/42?page=2')
    expect(safeNextPath('/admin/collections/import-jobs?where%5Bstatus%5D%5Bequals%5D=failed')).toBe(
      '/admin/collections/import-jobs?where%5Bstatus%5D%5Bequals%5D=failed',
    )
    // 前后的空白不算地址的一部分
    expect(safeNextPath('  /dashboard \n')).toBe('/dashboard')
  })

  it('外部地址与可能被浏览器解析到别处的写法一律不收', () => {
    const rejected = [
      undefined,
      null,
      42,
      '',
      '   ',
      'dashboard',
      'https://evil.example/',
      'http:evil.example',
      '//evil.example/',
      '///evil.example',
      '/\\evil.example',
      '/\\\\evil.example',
      '/\tevil.example',
      '/ad\nmin',
      '/admin\u007f',
      `/${'a'.repeat(300)}`,
      'javascript:alert(1)',
    ]
    for (const value of rejected) expect(safeNextPath(value), String(value)).toBeNull()
  })

  it('Payload 后台自己的登录、退出地址不是能回去的页面：取它带的 redirect，没有就回后台首页', () => {
    expect(safeNextPath('/admin/login')).toBe('/admin')
    expect(safeNextPath('/admin/logout')).toBe('/admin')
    expect(safeNextPath('/admin/logout-inactivity')).toBe('/admin')
    expect(safeNextPath('/admin/logout?redirect=%2Fdashboard')).toBe('/dashboard')
    expect(safeNextPath('/admin/login?redirect=%2Fadmin%2Fcollections%2Fusers')).toBe('/admin/collections/users')
    // redirect 本身不安全，或还是登录、退出地址：回后台首页
    expect(safeNextPath('/admin/login?redirect=https%3A%2F%2Fevil.example')).toBe('/admin')
    expect(safeNextPath('/admin/login?redirect=%2F%2Fevil.example')).toBe('/admin')
    expect(safeNextPath('/admin/login?redirect=%2Fadmin%2Flogout')).toBe('/admin')
    // 同样开头的别的地址不受影响
    expect(safeNextPath('/admin/collections/logins')).toBe('/admin/collections/logins')
    expect(safeNextPath('/admin/login2')).toBe('/admin/login2')
  })
})
