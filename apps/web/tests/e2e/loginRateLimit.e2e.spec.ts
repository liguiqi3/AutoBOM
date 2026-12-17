import { expect, test } from '@playwright/test'
import { getPayload } from 'payload'

import config from '../../src/payload.config.js'
import { roleId } from '../helpers/roles'

const serverURL = 'http://localhost:3000'
const PASSWORD = 'TestPassword123!'

// 登录接口按来源地址限流（每个自然分钟 60 次，AUTH_RATE_LIMITS.login）。整套端到端都从本机发出去、共用一个计数，
// 机器快的时候一分钟里的登录会超过 60 次，随机某条用例的登录被限流——全量模拟里出现过一次（第一次失败、重试通过）。
// 这一条用自己的来源地址（文档保留给测试用的网段 203.0.113.0/24 里靠后的一段），不与别的用例共用计数；
// 别的用例的每个浏览器上下文各有自己的地址（tests/helpers/clientHeaders.ts），就是为了让这件事不再发生
test('登录接口按来源地址限流：同一地址一分钟里超过 60 次登录回 429，换一个地址照常', async ({ browser }) => {
  test.setTimeout(120_000)
  const marker = Date.now().toString(36)
  const payload = await getPayload({ config })
  const user = await payload.create({
    collection: 'users',
    data: { email: `e2e-login-limit-${marker}@autobom.test`, username: `e2e-login-limit-${marker}`, password: PASSWORD, role: await roleId(payload, 'user'), status: 'active', _verified: true },
    overrideAccess: true,
  })
  const email = String(user.email)
  const signIn = (address: string) => browser.newContext({ extraHTTPHeaders: { origin: serverURL, 'x-forwarded-for': address } })
  const first = await signIn('203.0.113.240')
  try {
    const statuses: number[] = []
    let headers: Record<string, string> = {}
    // 一轮 61 次，连续发、不等。跨过分钟边界时这一轮被分到两个窗口里、触发不了限流，这时再来一轮（最多三轮）
    for (let round = 0; round < 3 && statuses.at(-1) !== 429; round += 1) {
      statuses.length = 0
      for (let attempt = 0; attempt < 61; attempt += 1) {
        const response = await first.request.post(`${serverURL}/api/auth/login`, { data: { identifier: email, password: PASSWORD } })
        statuses.push(response.status())
        headers = response.headers()
      }
    }
    // 触发的这一轮：先是 200，从这个窗口的第 61 次起每一次都是 429（上一轮的尾巴可能已经占掉这个窗口里的一部分）
    const firstLimited = statuses.indexOf(429)
    expect(firstLimited, 'LOGIN_LIMIT_TRIGGERED').toBeGreaterThanOrEqual(0)
    expect(firstLimited, 'LOGIN_LIMIT_SUCCESSES_BEFORE').toBeLessThanOrEqual(60)
    expect(statuses.slice(0, firstLimited).every((status) => status === 200), 'LOGIN_LIMIT_ONLY_200_BEFORE').toBe(true)
    expect(statuses.slice(firstLimited).every((status) => status === 429), 'LOGIN_LIMIT_ONLY_429_AFTER').toBe(true)
    expect(headers['x-ratelimit-limit'], 'LOGIN_LIMIT_LIMIT').toBe('60')
    expect(headers['x-ratelimit-remaining'], 'LOGIN_LIMIT_REMAINING').toBe('0')

    // 限流认的是来源地址：换一个地址，同一个账号照常能登录
    const second = await signIn('203.0.113.241')
    try {
      const response = await second.request.post(`${serverURL}/api/auth/login`, { data: { identifier: email, password: PASSWORD } })
      expect(response.status(), 'LOGIN_OTHER_ADDRESS').toBe(200)
    } finally {
      await second.close()
    }
  } finally {
    await first.close()
    // 只清理这一条用例建的账号（会话随账号级联删除）
    await payload.delete({ collection: 'users', id: user.id, overrideAccess: true })
  }
})
