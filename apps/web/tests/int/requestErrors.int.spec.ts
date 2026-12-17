// @vitest-environment node
import { randomBytes } from 'node:crypto'
import { getPayload, type Payload } from 'payload'
import { ZodError } from 'zod'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { GET as getRequestErrors } from '@/app/api/admin/request-errors/route'
import type { User } from '@/payload-types'
import { readAppVersion } from '@/lib/appVersion'
import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { handleRouteError } from '@/lib/utils/http'
import { countRetentionCandidates, findRequestError, listRecentRequestErrors, loadMaintenanceDesk, requestErrorAccountLabels } from '@/modules/platform'
import { appLogin } from '../helpers/appLogin'
import { settle } from '../helpers/settle'
import { roleId } from '../helpers/roles'
import { lockTeardown } from '../helpers/teardownLock'

// 追踪号落库（清单第 141 节，真实数据库）：路由的意外错误落进 request_errors（哪个接口、哪个账号、什么原因，口令抹掉）；
// 集合只有「后台：进入」读得到、不能改；运维台的查询接口按权限回；最近几条与保留期清理都对得上。
// 本用例建的账号、接口错误记录与审计全部按 ID 清理。
// 这几个接口用 next/headers 读请求头：直接调处理函数时没有请求作用域，把这一次请求的头交进去（与 routeErrorContract 相同）

const scope = vi.hoisted(() => ({ headers: new Headers() }))
vi.mock('next/headers', () => {
  const jar = () => {
    const values = new Map<string, string>()
    for (const part of (scope.headers.get('cookie') ?? '').split(';')) {
      const at = part.indexOf('=')
      if (at > 0) values.set(part.slice(0, at).trim(), decodeURIComponent(part.slice(at + 1).trim()))
    }
    return {
      get: (name: string) => (values.has(name) ? { name, value: values.get(name) ?? '' } : undefined),
      has: (name: string) => values.has(name),
    }
  }
  return { headers: async () => scope.headers, cookies: async () => jar() }
})

const ORIGIN = 'http://localhost:3000'
const PASSWORD = 'RequestErrors@123456'
type Row = {
  id: string
  request_id: string
  method: string | null
  path: string | null
  status: number | null
  error_name: string | null
  error_message: string | null
  error_code: string | null
  stack: string | null
  user_id: string | null
  app_version: string | null
}

const requestFor = (path: string, init: { method: 'GET' | 'POST'; cookie?: string }) => {
  const headers = new Headers({ 'sec-fetch-site': 'same-origin', ...(init.cookie ? { cookie: init.cookie } : {}) })
  scope.headers = headers
  return new Request(`${ORIGIN}${path}`, { method: init.method, headers })
}
// 落库在响应之前等至多 0.8 秒，等不及时会在后台接着写：读之前轮询几秒，不让用例依赖机器快慢
// 等不到时把服务端记的日志一起报出来（「没有落库」的原因只记在日志里）
const eventually = async <T>(read: () => Promise<T>, done: (value: T) => boolean, label: string, serverLog: () => string[]): Promise<T> => {
  const deadline = Date.now() + 5_000
  for (;;) {
    const value = await read()
    if (done(value)) return value
    if (Date.now() > deadline) throw new Error(`等不到：${label}；服务端日志：${JSON.stringify(serverLog())}`)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

describe('追踪号落库', () => {
  const marker = `reqerr-${randomBytes(5).toString('hex')}`
  let payload: Payload
  let admin: User
  let plain: User
  let adminCookie = ''
  let plainCookie = ''
  const userIds: string[] = []
  const recordedIds: string[] = []
  // 出错时服务端会按追踪号记日志（console.error）：用例里不刷屏，但把记下来的几行留着自己核对
  let logged: string[] = []
  const silent = () => {
    logged = []
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      logged.push(args.map((item) => (item instanceof Error ? `${item.name}: ${item.message}` : String(item))).join(' '))
    })
  }
  // 状态码在库里是 numeric，pg 读出来是字符串：转成整数再比
  const rowOf = async (requestId: string): Promise<Row | undefined> => {
    const { rows } = await getDbPool().query<Row>(
      'SELECT id, request_id, method, path, status::int AS status, error_name, error_message, error_code, stack, user_id, app_version FROM request_errors WHERE request_id = $1',
      [requestId],
    )
    return rows[0]
  }

  beforeAll(async () => {
    payload = await getPayload({ config })
    const makeUser = async (tag: string, role: 'admin' | 'user') => {
      const email = `${marker}-${tag}@autobom.local`
      const user = await payload.create({
        collection: 'users',
        data: { email, username: `${marker}-${tag}`, password: PASSWORD, role: await roleId(payload, role), status: 'active', _verified: true } as never,
        overrideAccess: true,
      })
      userIds.push(String(user.id))
      const { token } = await appLogin(payload, { email, password: PASSWORD })
      // 判断权限要用的字段（permissions 等）由读取钩子按关联的角色补出来：按访问控制读写时用读出来的这一份
      const doc = await payload.findByID({ collection: 'users', id: user.id, depth: 1, overrideAccess: true })
      return { user: doc, cookie: `payload-token=${token}` }
    }
    const made = await makeUser('admin', 'admin')
    admin = made.user
    adminCookie = made.cookie
    const plainMade = await makeUser('plain', 'user')
    plain = plainMade.user
    plainCookie = plainMade.cookie
    // 先走一遍认账号的路（第一次调用最慢）：落库器认账号只等 0.4 秒，不让用例撞在冷启动上
    const warmUp = await getRequestErrors(requestFor('/api/admin/request-errors?requestId=000000000000', { method: 'GET', cookie: adminCookie }))
    expect(warmUp.status).toBe(200)
  })

  afterAll(async () => {
    vi.restoreAllMocks()
    const client = await getDbPool().connect()
    try {
      await client.query('BEGIN')
      await lockTeardown(client)
      if (recordedIds.length > 0) await client.query('DELETE FROM request_errors WHERE request_id = ANY($1::text[])', [recordedIds])
      await client.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [userIds, userIds])
      await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  })

  it('路由的意外错误落库：方法、不带查询串的路径、状态码、脱敏后的原因、登录会话的账号、应用版本；响应里不回原文', async () => {
    silent()
    const secret = 'connect postgres://autobom:s3cret@db/autobom failed (password=hunter2)'
    const response = await handleRouteError(Object.assign(new Error(secret), { code: 'ECONNREFUSED' }), undefined, requestFor('/api/projects?token=abc', { method: 'POST', cookie: adminCookie }))
    const body = (await response.json()) as { requestId: string }
    recordedIds.push(body.requestId)
    expect(response.status).toBe(500)
    expect(JSON.stringify(body)).not.toContain('s3cret')

    const row = await eventually(() => rowOf(body.requestId), (found) => found !== undefined, '这一条意外错误落库', () => logged)
    expect(row).toMatchObject({
      method: 'POST',
      path: '/api/projects',
      status: 500,
      error_name: 'Error',
      error_message: 'connect postgres://autobom:***@db/autobom failed (password=***)',
      error_code: 'ECONNREFUSED',
      user_id: String(admin.id),
      app_version: readAppVersion(),
    })
    // 调用栈第一行是脱敏之后的原因，后面是调用位置；口令在哪一段都不出现
    expect(row?.stack).toContain('Error: connect postgres://autobom:***@db/autobom failed (password=***)')
    expect(row?.stack).toMatch(/\n\s+at /)
    expect(row?.stack).not.toContain('s3cret')
    expect(row?.stack).not.toContain('hunter2')
    // 这一条真的落了库，不是只记在日志里
    expect(logged.filter((line) => line.includes('not recorded'))).toEqual([])
  })

  it('没有登录会话、或者调用时没给请求对象：账号、方法、路径留空，照样落库', async () => {
    silent()
    const anonymous = (await (await handleRouteError(new Error('anonymous boom'), undefined, requestFor('/api/anonymous', { method: 'GET' }))).json()) as { requestId: string }
    recordedIds.push(anonymous.requestId)
    const anonymousRow = await eventually(() => rowOf(anonymous.requestId), (found) => found !== undefined, '匿名那一条落库', () => logged)
    expect(anonymousRow).toMatchObject({ method: 'GET', path: '/api/anonymous', user_id: null })

    const noRequest = (await (await handleRouteError(new Error('no request object'))).json()) as { requestId: string }
    recordedIds.push(noRequest.requestId)
    const noRequestRow = await eventually(() => rowOf(noRequest.requestId), (found) => found !== undefined, '没有请求对象那一条落库', () => logged)
    expect(noRequestRow).toMatchObject({ method: null, path: null, user_id: null, status: 500 })
  })

  it('4xx、公开错误（含给了 code 的 5xx）与 ZodError 都不落库', async () => {
    const countOf = async () =>
      Number((await getDbPool().query<{ n: string }>("SELECT count(*)::text AS n FROM request_errors WHERE path LIKE $1", [`/api/not-recorded-${marker}%`])).rows[0]?.n)
    const request = requestFor(`/api/not-recorded-${marker}`, { method: 'POST', cookie: adminCookie })
    const before = await countOf()
    const thrown: unknown[] = [
      Object.assign(new Error(`not-recorded-${marker}-4xx`), { status: 409 }),
      Object.assign(new Error(`not-recorded-${marker}-public`), { status: 429, code: 'quota_exceeded', expose: true }),
      Object.assign(new Error(`not-recorded-${marker}-public-5xx`), { status: 502, code: 'upstream_error', expose: true }),
      new ZodError([]),
    ]
    expect((await handleRouteError(thrown[0], undefined, request)).status).toBe(409)
    expect((await handleRouteError(thrown[1], undefined, request)).status).toBe(429)
    expect((await handleRouteError(thrown[2], undefined, request)).status).toBe(502)
    expect((await handleRouteError(thrown[3], undefined, request)).status).toBe(422)
    // 落库在响应之前最多等 0.8 秒，再给一点时间看有没有迟到的
    await new Promise((resolve) => setTimeout(resolve, 1_000))
    expect(await countOf()).toBe(before)
  })

  it('集合只有「后台：进入」读得到，谁都不能新建、修改、删除', async () => {
    const recorded = recordedIds[0]
    if (!recorded) throw new Error('前一条用例没有落库')
    const adminRead = await payload.find({ collection: 'request-errors', where: { requestId: { equals: recorded } }, depth: 0, user: admin, overrideAccess: false })
    expect(adminRead.docs.map((doc) => doc.requestId)).toEqual([recorded])
    const row = await rowOf(recorded)

    // 没有这个权限点的账号：集合的读取控制直接拒绝（Forbidden），查询服务按查不到处理
    await expect(payload.find({ collection: 'request-errors', depth: 0, user: plain, overrideAccess: false })).rejects.toMatchObject({ name: 'Forbidden', status: 403 })
    await expect(payload.findByID({ collection: 'request-errors', id: String(row?.id ?? ''), depth: 0, user: plain, overrideAccess: false })).rejects.toMatchObject({ name: 'Forbidden', status: 403 })
    expect(await findRequestError(payload, recorded, plain)).toBeNull()
    expect(await listRecentRequestErrors(payload, plain)).toEqual([])

    const created = await settle(payload.create({ collection: 'request-errors', data: { requestId: 'ZZZZZZZZZZZZ', status: 500 }, user: admin, overrideAccess: false }))
    expect(created.settled, '管理员也不能新建').toBe('rejected')
    const updated = await settle(payload.update({ collection: 'request-errors', id: String(row?.id ?? ''), data: { errorMessage: 'changed' }, user: admin, overrideAccess: false }))
    expect(updated.settled, '管理员也不能修改').toBe('rejected')
    const removed = await settle(payload.delete({ collection: 'request-errors', id: String(row?.id ?? ''), user: admin, overrideAccess: false }))
    expect(removed.settled, '管理员也不能删除').toBe('rejected')
    expect((await rowOf(recorded))?.error_message).toBe(row?.error_message)
  })

  it('运维台的查询接口：没登录 401；没有「后台：进入」403；查得到（不分大小写、去首尾空白）；查不到与格式不对都回空', async () => {
    const recorded = recordedIds[0]
    if (!recorded) throw new Error('前一条用例没有落库')
    const call = (query: string, cookie?: string) => getRequestErrors(requestFor(`/api/admin/request-errors?requestId=${query}`, { method: 'GET', cookie }))
    const json = async (response: Response) => ({ status: response.status, body: (await response.json()) as Record<string, unknown> })

    expect((await json(await call(recorded))).status).toBe(401)
    expect((await json(await call(recorded, plainCookie))).status).toBe(403)

    const found = await json(await call(`  ${recorded.toLowerCase()} `, adminCookie))
    expect(found.status).toBe(200)
    expect(found.body.record).toMatchObject({
      requestId: recorded,
      method: 'POST',
      path: '/api/projects',
      status: 500,
      errorCode: 'ECONNREFUSED',
      userId: String(admin.id),
      appVersion: readAppVersion(),
    })
    expect(found.body.accountLabel).toBe(`${marker}-admin@autobom.local`)
    // 调用栈照给（管理员看的原因），不含口令
    expect(JSON.stringify(found.body)).not.toContain('s3cret')

    for (const query of ['ZZZZZZZZZZZZ', 'not-a-tracking-id', '']) {
      const missing = await json(await call(query, adminCookie))
      expect(missing.status).toBe(200)
      expect(missing.body).toEqual({ success: true, record: null, accountLabel: null })
    }
  })

  it('最近几条按时间倒序；账号的叫法按 ID 取邮箱，没有账号的不用查', async () => {
    // 并行的用例也会落几条：多取一些（本地查询的条数上限是 100），本用例的那几条都在里面
    const recent = await listRecentRequestErrors(payload, admin, 100)
    for (let i = 1; i < recent.length; i += 1) expect(Date.parse(recent[i - 1].createdAt)).toBeGreaterThanOrEqual(Date.parse(recent[i].createdAt))
    const mine = recent.filter((record) => recordedIds.includes(record.requestId))
    expect(mine.length).toBe(recordedIds.length)
    const labels = await requestErrorAccountLabels(payload, mine)
    expect(labels[String(admin.id)]).toBe(`${marker}-admin@autobom.local`)
    expect(await requestErrorAccountLabels(payload, mine.filter((record) => record.userId === null))).toEqual({})
    expect((await findRequestError(payload, 'not-a-tracking-id', admin))?.requestId ?? null).toBeNull()
  })

  it('数据维护台带着这一类：现在可清理的条数是个整数、不是负数（清理本身在 dataMaintenance 用例里连同其余三类一起核对，这里不再清一遍）', async () => {
    const candidates = await countRetentionCandidates({ jobOutboxRetentionDays: 0, webhookDeliveryRetentionDays: 0 })
    expect(Number.isInteger(candidates.requestErrors)).toBe(true)
    expect(candidates.requestErrors).toBeGreaterThanOrEqual(0)
    const desk = await loadMaintenanceDesk(payload)
    expect(Number.isInteger(desk.retentionCandidates.requestErrors)).toBe(true)
    expect(desk.retentionCandidates.requestErrors).toBeGreaterThanOrEqual(0)
  })
})
