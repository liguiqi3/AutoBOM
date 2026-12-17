import { describe, expect, it } from 'vitest'

import { ALLOW_DEFAULT_PASSWORD_ENV, DEFAULT_ADMIN_PASSWORD, defaultAdminPasswordAllowed, isDefaultAdminPassword } from './defaultAdmin'

// 初始管理员的默认口令写在文档里，是公开的：只在自己的电脑上用；对外的部署要显式放行才认
describe('初始管理员的默认口令', () => {
  it('本地、测试与没设 NODE_ENV 的环境都允许', () => {
    expect(defaultAdminPasswordAllowed({ NODE_ENV: 'development' })).toBe(true)
    expect(defaultAdminPasswordAllowed({ NODE_ENV: 'test' })).toBe(true)
    expect(defaultAdminPasswordAllowed({})).toBe(true)
  })

  it('生产环境默认不允许；显式放行才允许，且只认小写的 true', () => {
    expect(defaultAdminPasswordAllowed({ NODE_ENV: 'production' })).toBe(false)
    expect(defaultAdminPasswordAllowed({ NODE_ENV: 'production', [ALLOW_DEFAULT_PASSWORD_ENV]: 'true' })).toBe(true)
    for (const value of ['TRUE', 'True', '1', 'yes', '']) {
      expect(defaultAdminPasswordAllowed({ NODE_ENV: 'production', [ALLOW_DEFAULT_PASSWORD_ENV]: value })).toBe(false)
    }
  })

  it('只认文档里的那一个口令，两头多一个空格都不算', () => {
    expect(isDefaultAdminPassword(DEFAULT_ADMIN_PASSWORD)).toBe(true)
    expect(isDefaultAdminPassword(`${DEFAULT_ADMIN_PASSWORD} `)).toBe(false)
    expect(isDefaultAdminPassword(DEFAULT_ADMIN_PASSWORD.toLowerCase())).toBe(false)
    expect(isDefaultAdminPassword('')).toBe(false)
    expect(isDefaultAdminPassword(undefined)).toBe(false)
    expect(isDefaultAdminPassword(null)).toBe(false)
  })
})
