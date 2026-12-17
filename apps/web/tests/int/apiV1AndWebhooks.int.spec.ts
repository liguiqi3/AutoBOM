import { randomBytes, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { GET as getV1Boms } from '@/app/api/v1/boms/route'
import { GET as getV1Materials } from '@/app/api/v1/materials/route'
import { GET as getV1OpenApi } from '@/app/api/v1/openapi.json/route'
import { getDbPool } from '@/lib/db/pool'
import { getPayloadClient } from '@/lib/payload'
import { resetMemoryRateLimits } from '@/lib/security/rateLimit'
import {
  computeWebhookSignature,
  createApiKey,
  dispatchWebhookEvent,
  retryWebhookDelivery,
  revokeApiKey,
  sendWebhookTest,
  validateWebhookUrl,
  verifyWebhookSignature,
} from '@/modules/platform'
import { roleId } from '../helpers/roles'

// 阶段 8 第一轮（N8-01 + N8-02）：公共 API v1、OpenAPI 3.1、API Key 鉴权/范围/吊销与出站 Webhook 签名/重试集成测试
describe('N8-01 / N8-02：公共 API v1、API Key 与出站 Webhook', () => {
  const marker = `s8-${randomBytes(4).toString('hex')}`
  const created = {
    users: [] as string[],
    customers: [] as string[],
    materials: [] as string[],
    storedFiles: [] as string[],
    bomFiles: [] as string[],
    apiKeys: [] as string[],
    webhooks: [] as string[],
    deliveries: [] as string[],
  }
  let payload: Awaited<ReturnType<typeof getPayloadClient>>
  let adminUser: Record<string, unknown>
  let customerAId = ''
  let customerBId = ''

  const loadActor = async (id: string) =>
    (await payload.findByID({ collection: 'users', id, depth: 1, overrideAccess: true })) as unknown as Record<string, unknown>

  beforeAll(async () => {
    resetMemoryRateLimits()
    payload = await getPayloadClient()

    const cA = await payload.create({
      collection: 'customers',
      data: { name: `${marker}-CustA`, code: `${marker}-CA`, status: 'active' },
      overrideAccess: true,
    })
    const cB = await payload.create({
      collection: 'customers',
      data: { name: `${marker}-CustB`, code: `${marker}-CB`, status: 'active' },
      overrideAccess: true,
    })
    customerAId = String(cA.id)
    customerBId = String(cB.id)
    created.customers.push(customerAId, customerBId)

    const uAdmin = await payload.create({
      collection: 'users',
      data: {
        email: `${marker}-admin@autobom.test`,
        username: `${marker}_admin`,
        password: 'TestPassword123!',
        role: await roleId(payload, 'admin'),
        status: 'active',
        _verified: true,
      },
      overrideAccess: true,
    })
    created.users.push(String(uAdmin.id))
    adminUser = await loadActor(String(uAdmin.id))

    const sf = await payload.create({
      collection: 'stored-files',
      data: {
        storageKey: `raw/bom/test/${marker}.xlsx`,
        filename: `${marker}.xlsx`,
        originalFilename: `${marker}.xlsx`,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        size: 128,
        sha256: marker.padEnd(64, '0'),
        bucket: 'local',
        sourceType: 'bom',
      },
      overrideAccess: true,
    })
    created.storedFiles.push(String(sf.id))

    const bomA = await payload.create({
      collection: 'bom-files',
      data: { file: sf.id, customer: cA.id, versionLabel: `${marker}-A-V1.xlsx`, hash: `${marker}-ha`, parseStatus: 'completed', rowCount: 1 },
      overrideAccess: true,
    })
    const bomB = await payload.create({
      collection: 'bom-files',
      data: { file: sf.id, customer: cB.id, versionLabel: `${marker}-B-V1.xlsx`, hash: `${marker}-hb`, parseStatus: 'completed', rowCount: 1 },
      overrideAccess: true,
    })
    created.bomFiles.push(String(bomA.id), String(bomB.id))

    const mat = await payload.create({
      collection: 'materials',
      data: {
        materialCode: `${marker}-M01`,
        normalizedName: `${marker} 10k 0603`,
        category: '电阻',
        manufacturer: 'YAGEO',
        manufacturerPN: `${marker}-RC0603`,
        defaultPackage: '0603',
        lifecycleStatus: 'active',
        isActive: true,
      },
      overrideAccess: true,
    })
    created.materials.push(String(mat.id))
  }, 60_000)

  afterAll(async () => {
    const pool = getDbPool()
    if (created.webhooks.length > 0) {
      await pool.query('DELETE FROM webhook_deliveries WHERE webhook_id = ANY($1::uuid[])', [created.webhooks])
      await pool.query('DELETE FROM webhooks WHERE id = ANY($1::uuid[])', [created.webhooks])
    }
    if (created.apiKeys.length > 0) {
      await pool.query('DELETE FROM api_usage_daily WHERE key_id = ANY($1::uuid[])', [created.apiKeys])
      await pool.query('DELETE FROM api_keys WHERE id = ANY($1::uuid[])', [created.apiKeys])
    }
    if (created.bomFiles.length > 0) {
      await pool.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [created.bomFiles])
    }
    if (created.storedFiles.length > 0) {
      await pool.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [created.storedFiles])
    }
    if (created.materials.length > 0) {
      await pool.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [created.materials])
    }
    if (created.users.length > 0) {
      await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[])', [created.users])
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [created.users])
    }
    if (created.customers.length > 0) {
      await pool.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [created.customers])
    }
  })

  it('N8-01：OpenAPI 3.1 端点可用；API Key 签发、Bearer/X-API-Key 认证、客户范围收窄、作用域校验与吊销生效', async () => {
    // 路由为了走统一错误出口接了请求对象（清单第 145 节）
    const specRes = await getV1OpenApi(new Request('http://localhost/api/v1/openapi.json'))
    expect(specRes.status).toBe(200)
    const specBody = (await specRes.json()) as { openapi: string; paths: Record<string, unknown> }
    expect(specBody.openapi).toBe('3.1.0')
    expect(specBody.paths['/boms']).toBeDefined()

    // 签发仅限定 customerAId 且仅含 boms:read 作用域的 API Key
    const issued = await createApiKey(payload, {
      name: `${marker}-ERP`,
      scopes: ['boms:read'],
      ownerId: String(adminUser.id),
      allowedCustomers: [customerAId],
      rateLimitPerMinute: 60,
      actor: adminUser as never,
    })
    created.apiKeys.push(issued.id)
    expect(issued.plainTextKey).toMatch(/^abk_live_[0-9a-f]{48}$/)

    // 列表读取不暴露 keyHash
    const listed = await payload.find({
      collection: 'api-keys',
      where: { id: { equals: issued.id } },
      user: adminUser as never,
      overrideAccess: false,
    })
    expect((listed.docs[0] as unknown as Record<string, unknown>).keyHash).toBeUndefined()

    // 使用 Bearer 调用 /api/v1/boms：仅返回 customerA 的 BOM，不泄漏 customerB
    const resBoms = await getV1Boms(
      new Request(`http://localhost/api/v1/boms?limit=50`, {
        headers: { Authorization: `Bearer ${issued.plainTextKey}` },
      }),
    )
    expect(resBoms.status).toBe(200)
    expect(resBoms.headers.get('X-RateLimit-Limit')).toBe('60')
    const bomJson = (await resBoms.json()) as { success: boolean; data: Array<{ versionLabel: string; customerId: string }> }
    expect(bomJson.success).toBe(true)
    expect(bomJson.data.some((b) => b.versionLabel === `${marker}-A-V1.xlsx`)).toBe(true)
    expect(bomJson.data.some((b) => b.versionLabel === `${marker}-B-V1.xlsx`)).toBe(false)

    // 缺少 materials:read 作用域调用 /api/v1/materials 返回 403
    const resNoScope = await getV1Materials(
      new Request(`http://localhost/api/v1/materials?q=${marker}`, {
        headers: { 'X-API-Key': issued.plainTextKey },
      }),
    )
    expect(resNoScope.status).toBe(403)

    // 吊销后返回 401
    await revokeApiKey(payload, { id: issued.id, actor: adminUser as never })
    const resRevoked = await getV1Boms(
      new Request(`http://localhost/api/v1/boms`, {
        headers: { Authorization: `Bearer ${issued.plainTextKey}` },
      }),
    )
    expect(resRevoked.status).toBe(401)
  })

  it('N8-02：出站 Webhook 支持 HMAC-SHA256 签名验签、SSRF 拦截、失败重试、投递日志与手动重放', async () => {
    // SSRF 防护拦截本机/内网地址
    expect(() => validateWebhookUrl('https://127.0.0.1/hook')).toThrow()
    expect(() => validateWebhookUrl('https://169.254.169.254/latest/meta-data')).toThrow()
    expect(() => validateWebhookUrl('http://example.com/hook')).toThrow()

    // HMAC-SHA256 签名与防重放时间窗校验
    const secret = `whsec_${marker}`
    const raw = JSON.stringify({ event: 'delivery.created', ok: true })
    const nowSec = Math.floor(Date.now() / 1000)
    const sig = computeWebhookSignature(secret, nowSec, raw)
    expect(verifyWebhookSignature(secret, sig, raw, { nowSec })).toBe(true)
    expect(verifyWebhookSignature(secret, sig, `${raw}tampered`, { nowSec })).toBe(false)
    expect(verifyWebhookSignature(secret, sig, raw, { nowSec: nowSec + 600, toleranceSec: 300 })).toBe(false)

    // 1. 创建订阅并注入 fetchImpl：首次 500 失败、第二次 200 成功，核验签名头与重试次数
    const hookRetry = await payload.create({
      collection: 'webhooks',
      data: {
        name: `${marker}-ERP-Hook`,
        url: 'https://hooks.example.com/autobom',
        signingSecret: secret,
        events: ['delivery.created'],
        customer: customerAId,
        isActive: true,
        maxRetries: 2,
        timeoutMs: 5000,
      },
      overrideAccess: true,
    })
    created.webhooks.push(String(hookRetry.id))

    let callCount = 0
    let lastSignature = ''
    let lastBody = ''
    const results = await dispatchWebhookEvent(payload, {
      event: 'delivery.created',
      customerId: customerAId,
      data: { deliveryNo: `DLV-${marker}` },
      fetchImpl: async (_url, init) => {
        callCount += 1
        const headers = (init?.headers || {}) as Record<string, string>
        lastSignature = headers['X-AutoBOM-Signature'] || ''
        lastBody = String(init?.body || '')
        if (callCount === 1) {
          return { ok: false, status: 500, text: async () => 'temporary error' }
        }
        return { ok: true, status: 200, text: async () => 'accepted' }
      },
    })

    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({ status: 'delivered', httpStatus: 200, attempts: 2 })
    expect(verifyWebhookSignature(secret, lastSignature, lastBody)).toBe(true)

    // 2. mock://fail 穷尽重试记为 failed，随后通过 retryWebhookDelivery 手动重放成功
    const hookFail = await payload.create({
      collection: 'webhooks',
      data: {
        name: `${marker}-Fail-Hook`,
        url: 'mock://fail-endpoint',
        signingSecret: secret,
        events: ['bom.delivered'],
        customer: customerAId,
        isActive: true,
        maxRetries: 1,
        timeoutMs: 5000,
      },
      overrideAccess: true,
    })
    created.webhooks.push(String(hookFail.id))

    const failRes = await dispatchWebhookEvent(payload, {
      event: 'bom.delivered',
      customerId: customerAId,
      data: { bomFileId: created.bomFiles[0] },
    })
    expect(failRes[0]).toMatchObject({ status: 'failed', httpStatus: 500, attempts: 2 })

    // 修正目标地址为 mock://ok 并手动重放
    await payload.update({
      collection: 'webhooks',
      id: hookFail.id,
      data: { url: 'mock://ok-endpoint' },
      overrideAccess: true,
    })
    const replayed = await retryWebhookDelivery(payload, {
      deliveryId: failRes[0]!.deliveryId,
      actor: adminUser as never,
    })
    expect(replayed).toMatchObject({ status: 'delivered', httpStatus: 200, attempts: 1 })
  })

  it('N8-03：后台「测试推送」只发给被测的那一个订阅；停用的订阅不发、回 422', async () => {
    // 两个全局订阅（A、B）和一个限定客户的订阅（C），都订阅 delivery.created。
    // 修好之前（v0.27.0 引入这个接口时起）：测 A 时 B 也收到测试负载；测 C 时负载发给了 A、B 两个全局订阅，C 自己一条都没有。
    // 只数「测试负载」（data.test 为真）：全局订阅存在期间，别的用例真实的 delivery.created 事件也会投递给它们
    const makeHook = async (suffix: string, customer?: string) => {
      const hook = await payload.create({
        collection: 'webhooks',
        data: {
          name: `${marker}-Test-${suffix}`,
          url: `mock://test-${suffix.toLowerCase()}-ok`,
          signingSecret: `whsec_${marker}`,
          events: ['delivery.created'],
          ...(customer ? { customer } : {}),
          isActive: true,
          maxRetries: 0,
          timeoutMs: 5000,
        },
        overrideAccess: true,
      })
      created.webhooks.push(String(hook.id))
      return hook
    }
    const testsSentTo = async (webhookId: string) => {
      const res = await getDbPool().query<{ n: number }>(
        "SELECT count(*)::int AS n FROM webhook_deliveries WHERE webhook_id = $1::uuid AND request_body->'data'->>'test' = 'true'",
        [webhookId],
      )
      return Number(res.rows[0]?.n ?? 0)
    }
    const setInactive = (hook: { id: unknown }, isActive: boolean) =>
      payload.update({ collection: 'webhooks', id: String(hook.id), data: { isActive }, overrideAccess: true })

    const hookA = await makeHook('A')
    const hookB = await makeHook('B')
    const hookC = await makeHook('C', customerAId)
    try {
      // 1. 测 A：只有 A 收到
      const sent = await sendWebhookTest(payload, { webhookId: String(hookA.id), actor: adminUser as never })
      expect(sent).toMatchObject([{ status: 'delivered', httpStatus: 200 }])
      expect(await testsSentTo(String(hookA.id))).toBe(1)
      expect(await testsSentTo(String(hookB.id))).toBe(0)
      expect(await testsSentTo(String(hookC.id))).toBe(0)

      // 2. 测限定客户的 C：发到它自己，A、B 不增加
      await sendWebhookTest(payload, { webhookId: String(hookC.id), actor: adminUser as never })
      expect(await testsSentTo(String(hookC.id))).toBe(1)
      expect(await testsSentTo(String(hookA.id))).toBe(1)
      expect(await testsSentTo(String(hookB.id))).toBe(0)

      // 3. 负载：test 标记、订阅 ID、触发人；限定客户的订阅信封里带它的客户
      const cDeliveries = await payload.find({
        collection: 'webhook-deliveries',
        where: { webhook: { equals: String(hookC.id) } },
        depth: 0,
        overrideAccess: true,
      })
      const cBody = cDeliveries.docs[0]?.requestBody as Record<string, unknown> | undefined
      expect(cBody).toMatchObject({
        event: 'delivery.created',
        customerId: customerAId,
        data: { test: true, webhookId: String(hookC.id), triggeredBy: String(adminUser.id) },
      })

      // 4. 停用的订阅：不发、回 422（以前照常回 200，一条都没发，按钮上却显示「已触发」）
      await setInactive(hookC, false)
      await expect(sendWebhookTest(payload, { webhookId: String(hookC.id), actor: adminUser as never })).rejects.toMatchObject({
        status: 422,
      })
      expect(await testsSentTo(String(hookC.id))).toBe(1)
    } finally {
      // 全局订阅用完立刻停用，缩短它们还会收到别的用例真实事件的时间
      await setInactive(hookA, false)
      await setInactive(hookB, false)
    }

    // 5. 订阅不存在 404；没登录 401；没有「角色：管理」403
    await expect(sendWebhookTest(payload, { webhookId: randomUUID(), actor: adminUser as never })).rejects.toMatchObject({
      status: 404,
    })
    await expect(sendWebhookTest(payload, { webhookId: String(hookA.id), actor: null })).rejects.toMatchObject({ status: 401 })

    const uPlain = await payload.create({
      collection: 'users',
      data: {
        email: `${marker}-plain@autobom.test`,
        username: `${marker}_plain`,
        password: 'TestPassword123!',
        role: await roleId(payload, 'user'),
        status: 'active',
        _verified: true,
      },
      overrideAccess: true,
    })
    created.users.push(String(uPlain.id))
    await expect(
      sendWebhookTest(payload, { webhookId: String(hookA.id), actor: (await loadActor(String(uPlain.id))) as never }),
    ).rejects.toMatchObject({ status: 403 })
  })
})
