import { afterEach, describe, expect, it } from 'vitest'

import { DEMO_EMAIL_ENV, DEMO_PASSWORD_ENV, DEMO_PUBLIC_ENV, DEFAULT_DEMO_EMAIL, DEFAULT_DEMO_PASSWORD, demoCredentials, isPublicDemoAccount, publicDemoAccount } from './account'
import { DEMO_PAGE, sitePages } from '../site'

// 在线演示的试用账号：账号与口令取自环境变量（没设时是默认值）；只有部署方明确选择公开（AUTOBOM_DEMO_PUBLIC=true）才对外公开
const names = [DEMO_EMAIL_ENV, DEMO_PASSWORD_ENV, DEMO_PUBLIC_ENV]
const saved = names.map((name) => process.env[name])

afterEach(() => {
  names.forEach((name, index) => {
    const value = saved[index]
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  })
})

const clear = () => names.forEach((name) => delete process.env[name])

describe('在线演示的试用账号', () => {
  it('没设环境变量时用默认的邮箱与口令', () => {
    clear()
    expect(demoCredentials({})).toEqual({ email: DEFAULT_DEMO_EMAIL, password: DEFAULT_DEMO_PASSWORD })
    // 默认口令满足注册接口的最短长度（8 位）
    expect(DEFAULT_DEMO_PASSWORD.length).toBeGreaterThanOrEqual(8)
    expect(DEFAULT_DEMO_EMAIL).toContain('@')
  })

  it('环境变量给的账号与口令优先；邮箱两头的空白不算', () => {
    expect(demoCredentials({ [DEMO_EMAIL_ENV]: '  trial@example.com ', [DEMO_PASSWORD_ENV]: 'Tr0ub4dor&3' })).toEqual({
      email: 'trial@example.com',
      password: 'Tr0ub4dor&3',
    })
    // 空串等于没设
    expect(demoCredentials({ [DEMO_EMAIL_ENV]: '   ', [DEMO_PASSWORD_ENV]: '' })).toEqual({ email: DEFAULT_DEMO_EMAIL, password: DEFAULT_DEMO_PASSWORD })
  })

  it('只有 AUTOBOM_DEMO_PUBLIC 恰好是 true 时才公开；别的写法一律不公开', () => {
    const account = { email: 'trial@example.com', password: 'Tr0ub4dor&3' }
    expect(publicDemoAccount({ [DEMO_PUBLIC_ENV]: 'true', [DEMO_EMAIL_ENV]: account.email, [DEMO_PASSWORD_ENV]: account.password })).toEqual(account)
    for (const value of [undefined, '', 'TRUE', 'True', '1', 'yes']) {
      expect(publicDemoAccount({ [DEMO_PUBLIC_ENV]: value, [DEMO_EMAIL_ENV]: account.email, [DEMO_PASSWORD_ENV]: account.password }), String(value)).toBeNull()
    }
  })

  it('isPublicDemoAccount：只在公开时认这一个邮箱，大小写与两头的空白不算；别的邮箱、没公开时都不是', () => {
    const env = { [DEMO_PUBLIC_ENV]: 'true', [DEMO_EMAIL_ENV]: 'trial@example.com', [DEMO_PASSWORD_ENV]: 'Tr0ub4dor&3' }
    expect(isPublicDemoAccount('trial@example.com', env)).toBe(true)
    expect(isPublicDemoAccount(' Trial@Example.com ', env)).toBe(true)
    expect(isPublicDemoAccount('someone-else@example.com', env)).toBe(false)
    expect(isPublicDemoAccount('trial@example.com', { ...env, [DEMO_PUBLIC_ENV]: undefined })).toBe(false)
    // 没设试用账号的邮箱时是默认那一个
    expect(isPublicDemoAccount(DEFAULT_DEMO_EMAIL, { [DEMO_PUBLIC_ENV]: 'true' })).toBe(true)
  })

  it('官网的子页面清单：公开了试用账号才多出「在线演示」', () => {
    clear()
    delete process.env[DEMO_PUBLIC_ENV]
    const plain = sitePages().map((page) => page.href)
    expect(plain).toEqual(['/product', '/solutions', '/deploy', '/devplan'])
    process.env[DEMO_PUBLIC_ENV] = 'true'
    expect(sitePages().map((page) => page.href)).toEqual(['/product', '/solutions', '/deploy', '/devplan', DEMO_PAGE.href])
    expect(DEMO_PAGE.labelKey).toBe('site.nav.demo')
  })
})
