import { describe, expect, it } from 'vitest'

import { DEFAULT_PAYLOAD_POOL_MAX, DEFAULT_SHARED_POOL_MAX, parsePoolSize, poolSizeWarnings } from './pool'

describe('数据库连接池配置（清单第 209 节）', () => {
  it('没配或配了非整数 / 超范围时用默认值；合法值原样采用', () => {
    expect(parsePoolSize(undefined, 20)).toBe(20)
    expect(parsePoolSize('', 20)).toBe(20)
    expect(parsePoolSize('30', 20)).toBe(30)
    expect(parsePoolSize(' 8 ', 20)).toBe(8)
    expect(parsePoolSize('2', 20)).toBe(2)
    expect(parsePoolSize('100', 20)).toBe(100)
    expect(parsePoolSize('1', 20)).toBe(20)
    expect(parsePoolSize('101', 20)).toBe(20)
    expect(parsePoolSize('abc', 20)).toBe(20)
    expect(parsePoolSize('12.5', 20)).toBe(20)
    expect(parsePoolSize('-5', 20)).toBe(20)
  })

  it('环境变量写错时给出可读的告警，且只报写错的那些', () => {
    expect(poolSizeWarnings({})).toEqual([])
    expect(poolSizeWarnings({ PAYLOAD_DB_POOL_MAX: '25', APP_DB_POOL_MAX: '10' })).toEqual([])
    const warnings = poolSizeWarnings({ PAYLOAD_DB_POOL_MAX: 'many', APP_DB_POOL_MAX: '500' })
    expect(warnings).toHaveLength(2)
    expect(warnings[0]).toContain('PAYLOAD_DB_POOL_MAX=many')
    expect(warnings[0]).toContain(String(DEFAULT_PAYLOAD_POOL_MAX))
    expect(warnings[1]).toContain(`APP_DB_POOL_MAX=500`)
    expect(warnings[1]).toContain(String(DEFAULT_SHARED_POOL_MAX))
  })
})
