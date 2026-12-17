import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const poolState = vi.hoisted(() => ({ connect: vi.fn() }))
const userState = vi.hoisted(() => ({ getCurrentUser: vi.fn() }))
vi.mock('@/lib/db/pool', () => ({ getDbPool: () => ({ connect: poolState.connect }) }))
vi.mock('@/lib/auth/currentUser', () => ({ getCurrentUser: userState.getCurrentUser }))
vi.mock('@/lib/appVersion', () => ({ readAppVersion: () => '9.9.9' }))

// 意外错误落库（清单第 141 节）：写什么、什么时候不去写、写不进去时不抛也不拖垮响应。
// 每条用例重新加载模块（额度是每个进程一份的模块级状态），连接池与认账号都是替身，时间用假时钟

type FakeClient = {
  query: ReturnType<typeof vi.fn>
  release: ReturnType<typeof vi.fn>
}

const makeClient = (): FakeClient => {
  const query = vi.fn(async (_text: string, _values?: unknown[]) => ({ rows: [] }))
  const release = vi.fn()
  return { query, release }
}
const statementsOf = (client: FakeClient) => client.query.mock.calls.map((call) => String(call[0]).split(' ')[0])
// 最后一次写入语句与它的取值（一条用例里可能落库好几条）
const insertOf = (client: FakeClient) => {
  const calls = client.query.mock.calls.filter((call) => String(call[0]).startsWith('INSERT'))
  return (calls[calls.length - 1] ?? []) as [string, unknown[]]
}
const insertCount = (client: FakeClient) => client.query.mock.calls.filter((call) => String(call[0]).startsWith('INSERT')).length

const USER_ID = '11111111-1111-4111-8111-111111111111'
const load = async () => {
  vi.resetModules()
  return (await import('./record')).recordRequestError
}

describe('意外错误落库', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-11T06:00:00.000Z'))
    poolState.connect.mockReset()
    userState.getCurrentUser.mockReset()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('写进 request_errors：方法、不带查询串的路径、状态码、脱敏后的摘要、账号、应用版本；一个事务，连接还回去', async () => {
    const client = makeClient()
    poolState.connect.mockResolvedValue(client)
    userState.getCurrentUser.mockResolvedValue({ id: USER_ID })
    const recordRequestError = await load()
    const request = new Request('https://autobom.example/api/bom/42/export?token=abc', {
      method: 'post',
      headers: { cookie: `payload-token=abc; theme=dark` },
    })
    const outcome = await recordRequestError({
      requestId: 'ABC123DEF456',
      error: Object.assign(new Error('password=hunter2'), { code: '23505' }),
      request,
    })
    expect(outcome).toBe('recorded')
    const [text, values] = insertOf(client)
    expect(text).toContain('INSERT INTO request_errors')
    expect(values).toEqual([
      'ABC123DEF456',
      'POST',
      '/api/bom/42/export',
      500,
      'Error',
      'password=***',
      '23505',
      expect.stringContaining('Error: password=***'),
      USER_ID,
      '9.9.9',
    ])
    // 调用栈的第一行就是错误本身，口令照样抹掉
    expect(String(values[7])).not.toContain('hunter2')
    expect(statementsOf(client)).toEqual(['BEGIN', 'SET', 'INSERT', 'COMMIT'])
    expect(client.release).toHaveBeenCalledTimes(1)
    expect(console.error).not.toHaveBeenCalled()
  })

  it('没有请求对象时方法与路径留空，不去认账号', async () => {
    const client = makeClient()
    poolState.connect.mockResolvedValue(client)
    const recordRequestError = await load()
    expect(await recordRequestError({ requestId: 'A1B2C3D4E5F6', error: 'plain string' })).toBe('recorded')
    const [, values] = insertOf(client)
    expect(values.slice(0, 3)).toEqual(['A1B2C3D4E5F6', null, null])
    expect(values[4]).toBe('string')
    expect(values[5]).toBe('plain string')
    expect(values[8]).toBeNull()
    expect(userState.getCurrentUser).not.toHaveBeenCalled()
  })

  it('带着登录会话的 cookie 才去认账号；别的 cookie 不去', async () => {
    const client = makeClient()
    poolState.connect.mockResolvedValue(client)
    userState.getCurrentUser.mockResolvedValue({ id: USER_ID })
    const recordRequestError = await load()

    const anonymous = new Request('https://autobom.example/api/projects', { headers: { cookie: 'theme=dark' } })
    expect(await recordRequestError({ requestId: 'A1B2C3D4E5F6', error: new Error('x'), request: anonymous })).toBe('recorded')
    expect(userState.getCurrentUser).not.toHaveBeenCalled()
    expect(insertOf(client)[1][8]).toBeNull()

    const signedIn = new Request('https://autobom.example/api/projects', { headers: { cookie: 'payload-token=abc' } })
    await recordRequestError({ requestId: 'A1B2C3D4E5F7', error: new Error('y'), request: signedIn })
    expect(userState.getCurrentUser).toHaveBeenCalledTimes(1)
    expect(insertOf(client)[1][8]).toBe(USER_ID)
  })

  it('认账号出错（不在请求作用域里、数据库不好用了）或认不出来：照常落库，账号留空', async () => {
    const client = makeClient()
    poolState.connect.mockResolvedValue(client)
    userState.getCurrentUser.mockRejectedValue(new Error('headers() outside request scope'))
    const recordRequestError = await load()
    const request = new Request('https://autobom.example/api/projects', { headers: { cookie: 'payload-token=abc' } })
    expect(await recordRequestError({ requestId: 'A1B2C3D4E5F6', error: new Error('x'), request })).toBe('recorded')
    expect(insertOf(client)[1][8]).toBeNull()
  })

  it('认账号太慢：等不到就按没有账号落库，不让响应干等', async () => {
    const client = makeClient()
    poolState.connect.mockResolvedValue(client)
    userState.getCurrentUser.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve({ id: USER_ID }), 5_000)))
    const recordRequestError = await load()
    const request = new Request('https://autobom.example/api/projects', { headers: { cookie: 'payload-token=abc' } })
    const outcome = recordRequestError({ requestId: 'A1B2C3D4E5F6', error: new Error('x'), request })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await outcome).toBe('recorded')
    expect(insertOf(client)[1][8]).toBeNull()
  })

  it('写不进去：回滚、还回连接、记一行日志，回 failed，不抛', async () => {
    const client = makeClient()
    poolState.connect.mockResolvedValue(client)
    client.query.mockImplementation(async (text: string) => {
      if (String(text).startsWith('INSERT')) throw new Error('relation "request_errors" does not exist')
      return { rows: [] }
    })
    const recordRequestError = await load()
    const outcome = await recordRequestError({ requestId: 'A1B2C3D4E5F6', error: new Error('x') })
    expect(outcome).toBe('failed')
    expect(statementsOf(client)).toEqual(['BEGIN', 'SET', 'INSERT', 'ROLLBACK'])
    expect(client.release).toHaveBeenCalledTimes(1)
    expect(console.error).toHaveBeenCalledTimes(1)
    expect(vi.mocked(console.error).mock.calls[0][0]).toBe('[api] request error A1B2C3D4E5F6 not recorded (relation "request_errors" does not exist)')
  })

  it('连不上数据库：只记日志，回 failed', async () => {
    poolState.connect.mockRejectedValue(new Error('ECONNREFUSED'))
    const recordRequestError = await load()
    expect(await recordRequestError({ requestId: 'A1B2C3D4E5F6', error: new Error('x') })).toBe('failed')
    expect(vi.mocked(console.error).mock.calls[0][0]).toBe('[api] request error A1B2C3D4E5F6 not recorded (ECONNREFUSED)')
  })

  it('等不到连接（池子满了）：回 failed 不再等；迟到的连接还回池子', async () => {
    const late = makeClient()
    poolState.connect.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(late), 5_000)))
    const recordRequestError = await load()
    const outcome = recordRequestError({ requestId: 'A1B2C3D4E5F6', error: new Error('x') })
    await vi.advanceTimersByTimeAsync(700)
    expect(await outcome).toBe('failed')
    expect(vi.mocked(console.error).mock.calls[0][0]).toBe('[api] request error A1B2C3D4E5F6 not recorded (等不到数据库连接)')
    expect(late.release).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(late.release).toHaveBeenCalledTimes(1)
    expect(late.query).not.toHaveBeenCalled()
  })

  it('写入太慢：先回 pending，后台接着写完，不再多记日志', async () => {
    const client = makeClient()
    poolState.connect.mockResolvedValue(client)
    client.query.mockImplementation(async (text: string) => {
      if (String(text).startsWith('INSERT')) await new Promise((resolve) => setTimeout(resolve, 3_000))
      return { rows: [] }
    })
    const recordRequestError = await load()
    const outcome = recordRequestError({ requestId: 'A1B2C3D4E5F6', error: new Error('x') })
    await vi.advanceTimersByTimeAsync(900)
    expect(await outcome).toBe('pending')
    expect(statementsOf(client)).toEqual(['BEGIN', 'SET', 'INSERT'])
    await vi.advanceTimersByTimeAsync(3_000)
    expect(statementsOf(client)).toEqual(['BEGIN', 'SET', 'INSERT', 'COMMIT'])
    expect(client.release).toHaveBeenCalledTimes(1)
    expect(console.error).not.toHaveBeenCalled()
  })

  it('写入太慢、后来写失败了：先回 pending，失败时再记一行日志', async () => {
    const client = makeClient()
    poolState.connect.mockResolvedValue(client)
    client.query.mockImplementation(async (text: string) => {
      if (String(text).startsWith('INSERT')) {
        await new Promise((resolve) => setTimeout(resolve, 3_000))
        throw new Error('canceling statement due to statement timeout')
      }
      return { rows: [] }
    })
    const recordRequestError = await load()
    const outcome = recordRequestError({ requestId: 'A1B2C3D4E5F6', error: new Error('x') })
    await vi.advanceTimersByTimeAsync(900)
    expect(await outcome).toBe('pending')
    expect(console.error).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(statementsOf(client)).toEqual(['BEGIN', 'SET', 'INSERT', 'ROLLBACK'])
    expect(client.release).toHaveBeenCalledTimes(1)
    expect(vi.mocked(console.error).mock.calls.map((call) => call[0])).toEqual([
      '[api] request error A1B2C3D4E5F6 not recorded (canceling statement due to statement timeout)',
    ])
  })

  it('额度：头 20 条都落库，第 21 条只记日志；隔 5 秒补了一个令牌又能落库', async () => {
    const client = makeClient()
    poolState.connect.mockResolvedValue(client)
    const recordRequestError = await load()
    for (let i = 0; i < 20; i += 1) {
      expect(await recordRequestError({ requestId: `ID${i}`, error: new Error('x') })).toBe('recorded')
      await vi.advanceTimersByTimeAsync(100)
    }
    expect(await recordRequestError({ requestId: 'ID20', error: new Error('x') })).toBe('too_dense')
    expect(insertCount(client)).toBe(20)
    expect(vi.mocked(console.error).mock.calls.map((call) => call[0])).toEqual(['[api] request error ID20 not recorded (too dense in this process)'])
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await recordRequestError({ requestId: 'ID21', error: new Error('x') })).toBe('recorded')
  })
})
