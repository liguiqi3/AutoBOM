// @vitest-environment node
import { randomBytes } from 'node:crypto'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { PATCH as patchNotificationLocale } from '@/app/api/auth/notification-locale/route'
import { getDbPool } from '@/lib/db/pool'
import { LOCALES } from '@/i18n/config'
import { setNotificationLocale } from '@/modules/identity'
import config from '@/payload.config'

import { appLogin } from '../helpers/appLogin'
import { roleId } from '../helpers/roles'
import { lockTeardown } from '../helpers/teardownLock'

// 账号上的通知语言（清单第 159 节）：账号安全页的下拉调这个接口改自己的通知语言。
// 没登录 401、不在六种语言里 422、空串与 null 都表示跟随系统默认；只能改自己的；改动不写审计。
// 自建两个账号，收尾按 ID 删

// 这个路由经 next/headers 读请求头；直接调处理函数时把当前这一次请求的头交进去（见 routeErrorContract.int.spec.ts）
const scope = vi.hoisted(() => ({ headers: new Headers() }))
vi.mock('next/headers', () => ({ headers: async () => scope.headers }))

const PASSWORD = 'NotifyLocale@123456'
const ORIGIN = 'http://localhost:3000'

describe('账号上的通知语言', () => {
  const marker = `nloc-${randomBytes(4).toString('hex')}`
  const userIds: string[] = []
  let payload: Payload
  let pool: ReturnType<typeof getDbPool>

  const signIn = async (slug: string) => {
    const email = `${marker}-${slug}@autobom.local`
    const user = await payload.create({
      collection: 'users',
      data: {
        email,
        username: `${marker}-${slug}`,
        password: PASSWORD,
        role: await roleId(payload, 'engineer'),
        status: 'active',
        _verified: true,
      } as never,
      overrideAccess: true,
    })
    userIds.push(String(user.id))
    const { token } = await appLogin(payload, { email, password: PASSWORD })
    return { id: String(user.id), cookie: `payload-token=${token}` }
  }

  const call = async (body: unknown, cookie?: string) => {
    const headers = new Headers({ 'Content-Type': 'application/json', 'sec-fetch-site': 'same-origin', ...(cookie ? { cookie } : {}) })
    scope.headers = headers
    const response = await patchNotificationLocale(new Request(`${ORIGIN}/api/auth/notification-locale`, { method: 'PATCH', headers, body: JSON.stringify(body) }))
    return { status: response.status, body: (await response.json()) as { success?: boolean; notificationLocale?: string | null; message?: string } }
  }

  const stored = async (id: string) => (await pool.query<{ notification_locale: string | null }>('SELECT notification_locale FROM users WHERE id = $1', [id])).rows[0]
    .notification_locale

  beforeAll(async () => {
    payload = await getPayload({ config })
    pool = getDbPool()
  })

  afterAll(async () => {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      await lockTeardown(client)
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

  it('新账号没有设置通知语言（跟随系统默认）', async () => {
    const account = await signIn('fresh')
    expect(await stored(account.id)).toBeNull()
    const doc = await payload.findByID({ collection: 'users', id: account.id, depth: 0, overrideAccess: true })
    expect(doc.notificationLocale).toBeNull()
  })

  it('没登录回 401，什么也不改', async () => {
    const account = await signIn('anon')
    const res = await call({ locale: 'en' })
    expect(res.status, 'NO_LOGIN_STATUS').toBe(401)
    expect(res.body.success).toBe(false)
    expect(await stored(account.id), 'NO_LOGIN_STORED').toBeNull()
  })

  it('不在六种语言里的取值回 422，原先的值不动', async () => {
    const account = await signIn('invalid')
    expect((await call({ locale: 'en' }, account.cookie)).status).toBe(200)
    for (const bad of ['xx', 'zh-CN', 'EN', 1, {}]) {
      const res = await call({ locale: bad }, account.cookie)
      expect(res.status, `INVALID_STATUS_${JSON.stringify(bad)}`).toBe(422)
      expect(await stored(account.id), `INVALID_STORED_${JSON.stringify(bad)}`).toBe('en')
    }
  })

  it('六种语言都能存，读出来与存进去的相同', async () => {
    const account = await signIn('six')
    for (const locale of LOCALES) {
      const res = await call({ locale }, account.cookie)
      expect(res.status, `SIX_STATUS_${locale}`).toBe(200)
      expect(res.body, `SIX_BODY_${locale}`).toEqual({ success: true, notificationLocale: locale })
      expect(await stored(account.id), `SIX_STORED_${locale}`).toBe(locale)
    }
  })

  it('空串、null 与不带请求体都改回「跟随系统默认」', async () => {
    const account = await signIn('clear')
    for (const body of [{ locale: '' }, { locale: null }, {}, { locale: 'fr' }]) await call(body, account.cookie)
    expect(await stored(account.id)).toBe('fr')
    for (const body of [{ locale: '' }, { locale: null }, {}]) {
      const res = await call(body, account.cookie)
      expect(res.status, 'CLEAR_STATUS').toBe(200)
      expect(res.body, 'CLEAR_BODY').toEqual({ success: true, notificationLocale: null })
      expect(await stored(account.id), 'CLEAR_STORED').toBeNull()
    }
  })

  it('只能改自己的：请求体里带了别人的账号也不动别人的', async () => {
    const mine = await signIn('mine')
    const other = await signIn('other')
    const res = await call({ locale: 'de', userId: other.id, targetUserId: other.id }, mine.cookie)
    expect(res.status).toBe(200)
    expect(res.body.notificationLocale).toBe('de')
    expect(await stored(mine.id), 'MINE_STORED').toBe('de')
    expect(await stored(other.id), 'OTHER_STORED').toBeNull()
  })

  it('改通知语言不写审计', async () => {
    const account = await signIn('quiet')
    const startedAt = new Date().toISOString()
    const res = await call({ locale: 'ko' }, account.cookie)
    expect(res.status).toBe(200)
    // 登录会异步补记一条「登录」审计（操作人与目标都是这个账号），所以只看登录以外的
    const audits = await payload.count({
      collection: 'audit-logs',
      where: { and: [{ actor: { equals: account.id } }, { action: { not_equals: 'login' } }, { createdAt: { greater_than: startedAt } }] },
      overrideAccess: true,
    })
    expect(audits.totalDocs, 'AUDIT_ROWS').toBe(0)
  })

  it('服务本身：没有登录账号时拒绝', async () => {
    await expect(setNotificationLocale({ actor: null, locale: 'en' })).rejects.toMatchObject({ status: 401 })
  })
})
