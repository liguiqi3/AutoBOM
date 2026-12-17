import { afterEach, describe, expect, it, vi } from 'vitest'

import { MIN_METRICS_TOKEN_LENGTH, metricsTokenConfigured, readBearerToken, verifyMetricsToken } from './token'

const TOKEN = 'ci-only-metrics-token-3f9a1c7e5b2d4f68'

afterEach(() => vi.unstubAllEnvs())

describe('metricsTokenConfigured', () => {
  it('没配、空的、太短的都算没启用；够长的才算（首尾空白不算长度）', () => {
    vi.stubEnv('METRICS_TOKEN', '')
    expect(metricsTokenConfigured()).toBe(false)
    vi.stubEnv('METRICS_TOKEN', 'x'.repeat(MIN_METRICS_TOKEN_LENGTH - 1))
    expect(metricsTokenConfigured()).toBe(false)
    vi.stubEnv('METRICS_TOKEN', TOKEN)
    expect(metricsTokenConfigured()).toBe(true)
    expect(metricsTokenConfigured(`  ${'y'.repeat(MIN_METRICS_TOKEN_LENGTH)}  `)).toBe(true)
    expect(metricsTokenConfigured(`  ${'y'.repeat(MIN_METRICS_TOKEN_LENGTH - 1)}  `)).toBe(false)
  })
})

describe('readBearerToken', () => {
  it('只认 Authorization: Bearer <令牌>，大小写不敏感；别的方式当没带', () => {
    expect(readBearerToken(`Bearer ${TOKEN}`)).toBe(TOKEN)
    expect(readBearerToken(`bearer   ${TOKEN}`)).toBe(TOKEN)
    expect(readBearerToken(`  Bearer ${TOKEN}  `)).toBe(TOKEN)
    expect(readBearerToken(`JWT ${TOKEN}`)).toBeNull()
    expect(readBearerToken('Bearer')).toBeNull()
    expect(readBearerToken(`Basic ${TOKEN}`)).toBeNull()
    expect(readBearerToken(null)).toBeNull()
    expect(readBearerToken(undefined)).toBeNull()
  })
})

describe('verifyMetricsToken', () => {
  it('完全一致才通过；配置里的首尾空白不影响比较，送来的令牌不替它修剪空白', () => {
    expect(verifyMetricsToken(TOKEN, TOKEN)).toBe(true)
    expect(verifyMetricsToken(`  ${TOKEN}  `, TOKEN)).toBe(false)
    expect(verifyMetricsToken(TOKEN, `  ${TOKEN}\n`)).toBe(true)
    expect(verifyMetricsToken(`${TOKEN}x`, TOKEN)).toBe(false)
    expect(verifyMetricsToken(TOKEN.slice(0, -1), TOKEN)).toBe(false)
    expect(verifyMetricsToken('', TOKEN)).toBe(false)
    expect(verifyMetricsToken(null, TOKEN)).toBe(false)
  })

  it('配置的令牌不足 16 位时这条路径整个关闭：即使送来的和配置的一致也不通过', () => {
    expect(verifyMetricsToken('short-token', 'short-token')).toBe(false)
  })

  it('默认读环境变量里的令牌；没配时任何令牌都不通过', () => {
    vi.stubEnv('METRICS_TOKEN', '')
    expect(verifyMetricsToken('')).toBe(false)
    expect(verifyMetricsToken('anything-at-all-at-least-16')).toBe(false)
    vi.stubEnv('METRICS_TOKEN', TOKEN)
    expect(verifyMetricsToken(TOKEN)).toBe(true)
    expect(verifyMetricsToken('anything-at-all-at-least-16')).toBe(false)
  })
})
