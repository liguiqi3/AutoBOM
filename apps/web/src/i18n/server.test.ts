import { beforeEach, describe, expect, it, vi } from 'vitest'

const { cookiesMock } = vi.hoisted(() => ({
  cookiesMock: vi.fn(),
}))

vi.mock('next/headers', () => ({
  cookies: cookiesMock,
}))

import { localeOfRequest } from './server'

const reqWith = (cookie?: string) =>
  new Request('http://localhost/api/test', cookie === undefined ? {} : { headers: { cookie } })

describe('localeOfRequest：路由处理函数从请求上读界面语言', () => {
  beforeEach(() => {
    cookiesMock.mockReset()
  })

  it('同时带着两份 cookie 时优先按后台语言（payload-lng），并且不去碰 next/headers', async () => {
    expect(await localeOfRequest(reqWith('payload-lng=fr; autobom-locale=de'))).toBe('fr')
    expect(cookiesMock).not.toHaveBeenCalled()
  })

  it('只带着工作台语言（autobom-locale）时按它取', async () => {
    expect(await localeOfRequest(reqWith('autobom-locale=de'))).toBe('de')
    expect(cookiesMock).not.toHaveBeenCalled()
  })

  it('后台语言不是六种语言之一时回退到工作台语言', async () => {
    expect(await localeOfRequest(reqWith('payload-lng=es; autobom-locale=ko'))).toBe('ko')
    expect(cookiesMock).not.toHaveBeenCalled()
  })

  it('只带着无关 cookie 时按默认中文', async () => {
    expect(await localeOfRequest(reqWith('session=abc; theme=light'))).toBe('zh')
    expect(cookiesMock).not.toHaveBeenCalled()
  })

  it('请求没有带 cookie 头时退回 getLocale', async () => {
    cookiesMock.mockResolvedValueOnce({
      get: (name: string) => (name === 'payload-lng' ? { value: 'ja' } : undefined),
    })
    expect(await localeOfRequest(reqWith())).toBe('ja')
    expect(cookiesMock).toHaveBeenCalledTimes(1)
  })

  it('请求没有带 cookie 头且不在 Next 请求作用域（cookies() 抛错）时不抛错，按中文', async () => {
    cookiesMock.mockRejectedValueOnce(new Error('`cookies` was called outside a request scope.'))
    expect(await localeOfRequest(reqWith())).toBe('zh')
  })
})
