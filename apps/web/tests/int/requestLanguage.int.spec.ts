// @vitest-environment node
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { POST as postSendCode } from '@/app/api/auth/send-code/route'
import { translate } from '@/i18n/dictionaries'
import { getDbPool } from '@/lib/db/pool'
import { listOutbox } from '@/lib/messaging'
import { getPayloadClient } from '@/lib/payload'
import { resetMemoryRateLimits } from '@/lib/security/rateLimit'

// 直接调用路由处理函数（不经过 Next 请求作用域）：
// 带着 cookie 头时，发的验证码邮件按请求里的界面语言写；不带 cookie 头时不因为 cookies() 抛错回 500，按中文发。
describe('路由从请求头读界面语言（直接调用处理函数）', () => {
  const marker = `reqlang-${randomBytes(4).toString('hex')}`
  const targets: string[] = []
  let seq = 200

  const nextEmail = (tag: string) => {
    const email = `${marker}-${tag}@autobom.test`
    targets.push(email)
    return email
  }

  const sendEmailCode = (email: string, cookie?: string) => {
    seq += 1
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-forwarded-for': `198.51.100.${seq}`,
    }
    if (cookie) headers.cookie = cookie
    return postSendCode(
      new Request('http://localhost/api/auth/send-code', {
        method: 'POST',
        headers,
        body: JSON.stringify({ channel: 'email', target: email, purpose: 'register' }),
      }),
    )
  }

  beforeAll(async () => {
    resetMemoryRateLimits()
    await getPayloadClient()
  }, 60_000)

  afterAll(async () => {
    if (targets.length === 0) return
    const pool = getDbPool()
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const rows = await client.query<{ id: string }>(
        'SELECT id FROM verification_tokens WHERE target = ANY($1::text[])',
        [targets],
      )
      const ids = rows.rows.map((row) => row.id)
      if (ids.length > 0) {
        await client.query('DELETE FROM verification_tokens WHERE id = ANY($1::uuid[])', [ids])
      }
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw error
    } finally {
      client.release()
    }
  })

  it('请求带 payload-lng=fr 时按法语写验证码邮件，优先于 autobom-locale', async () => {
    const email = nextEmail('fr')
    const response = await sendEmailCode(email, 'payload-lng=fr; autobom-locale=de')
    expect(response.status).toBe(200)
    const mail = listOutbox({ channel: 'email' }).find((entry) => entry.to === email)
    expect(mail?.subject).toBe(translate('fr', 'mail.verify.subject'))
  })

  it('请求不带 cookie 头时不回 500，按中文发验证码邮件', async () => {
    const email = nextEmail('zh')
    const response = await sendEmailCode(email)
    expect(response.status).toBe(200)
    const mail = listOutbox({ channel: 'email' }).find((entry) => entry.to === email)
    expect(mail?.subject).toBe(translate('zh', 'mail.verify.subject'))
  })
})
