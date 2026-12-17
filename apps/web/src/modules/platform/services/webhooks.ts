import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { APIError, type Payload, type PayloadRequest } from 'payload'
import type { PoolClient } from 'pg'

import { can, deniedMessage, type Actor } from '@/lib/access/policy'
import { getDbPool } from '@/lib/db/pool'
import { enqueueInPgTransaction, enqueueInTransaction, flushOutboxById } from '@/lib/queue/outbox'

import type { WebhookEventType } from '../collections/Webhooks'
import { recordAudit } from './audit/record'

// 出站 Webhook 投递、HMAC-SHA256 签名、重试与事务事件外箱服务（平台蓝图 3.7 / 4.9 / N8-02 / v0.38.0）

export const WEBHOOK_DELIVER_JOB = 'webhook-deliver'

export const webhookDeliveryJobId = (deliveryId: string) => `webhook-deliver-${deliveryId}`

export type WebhookDeliveryJobData = {
  deliveryId: string
  webhookId?: string
  event?: WebhookEventType
}

export type StagedWebhookEvent = {
  deliveryId: string
  webhookId: string
  outboxId: string
}

export type StagedWebhookEvents = {
  events: StagedWebhookEvent[]
}

export const emptyStagedWebhookEvents = (): StagedWebhookEvents => ({ events: [] })

export type WebhookFetch = (input: string, init?: RequestInit) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>

export const computeWebhookSignature = (secret: string, timestampSec: number, rawBody: string): string => {
  const sig = createHmac('sha256', secret).update(`${timestampSec}.${rawBody}`, 'utf8').digest('hex')
  return `t=${timestampSec},v1=${sig}`
}

export const verifyWebhookSignature = (
  secret: string,
  signatureHeader: string,
  rawBody: string,
  options: { nowSec?: number; toleranceSec?: number } = {},
): boolean => {
  const parts = Object.fromEntries(
    signatureHeader
      .split(',')
      .map((p) => p.trim().split('='))
      .filter((pair) => pair.length === 2),
  ) as { t?: string; v1?: string }

  const ts = Number(parts.t)
  const v1 = parts.v1
  if (!Number.isFinite(ts) || !v1) return false

  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000)
  const tolerance = options.toleranceSec ?? 300
  if (Math.abs(nowSec - ts) > tolerance) return false

  const expected = createHmac('sha256', secret).update(`${ts}.${rawBody}`, 'utf8').digest('hex')
  const a = Buffer.from(v1, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

const isPrivateHost = (hostname: string): boolean => {
  const lower = hostname.toLowerCase()
  if (lower === 'localhost' || lower === '::1' || lower === '0.0.0.0' || lower.endsWith('.local')) return true
  if (/^127\./.test(lower) || /^10\./.test(lower) || /^192\.168\./.test(lower) || /^169\.254\./.test(lower)) return true
  const m172 = /^172\.(\d+)\./.exec(lower)
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true
  return false
}

export const validateWebhookUrl = (rawUrl: string): URL => {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new APIError('Webhook 地址格式无效。', 400)
  }
  if (parsed.protocol === 'mock:') return parsed
  const allowHttp = process.env.WEBHOOK_ALLOW_HTTP === 'true'
  if (parsed.protocol !== 'https:' && !(allowHttp && parsed.protocol === 'http:')) {
    throw new APIError('Webhook 目标地址必须使用 https://（离线演练可使用 mock://）。', 400)
  }
  if (process.env.WEBHOOK_ALLOW_PRIVATE_URLS !== 'true' && isPrivateHost(parsed.hostname)) {
    throw new APIError('出于 SSRF 防护，禁止推送至内网或本机地址。', 400)
  }
  return parsed
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const deliverSingleAttempt = async (
  url: string,
  secret: string,
  event: string,
  deliveryKey: string,
  rawBody: string,
  timeoutMs: number,
  fetchImpl?: WebhookFetch,
): Promise<{ ok: boolean; status: number; snippet: string; error?: string }> => {
  // mock:// 协议：完全离线，不触发任何外网请求（mock://fail 可用于稳定测试重试与失败日志）
  if (url.startsWith('mock://')) {
    if (url.includes('fail')) {
      return { ok: false, status: 500, snippet: 'mock failure', error: 'mock endpoint simulated 500' }
    }
    return { ok: true, status: 200, snippet: 'mock ok' }
  }

  validateWebhookUrl(url)
  const ts = Math.floor(Date.now() / 1000)
  const signature = computeWebhookSignature(secret, ts, rawBody)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const fn: WebhookFetch =
      fetchImpl ||
      (async (u, init) => {
        const res = await fetch(u, init)
        return { ok: res.ok, status: res.status, text: () => res.text() }
      })
    const res = await fn(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'User-Agent': 'AutoBOM-Webhook/1.0',
        'X-AutoBOM-Event': event,
        'X-AutoBOM-Delivery': deliveryKey,
        'X-AutoBOM-Signature': signature,
      },
      body: rawBody,
      signal: controller.signal,
    })
    const text = (await res.text().catch(() => '')).slice(0, 500)
    return { ok: res.ok, status: res.status, snippet: text, ...(res.ok ? {} : { error: `HTTP ${res.status}` }) }
  } catch (err) {
    return {
      ok: false,
      status: 0,
      snippet: '',
      error: err instanceof Error ? err.message : String(err),
    }
  } finally {
    clearTimeout(timer)
  }
}

const executeWithRetries = async (
  payload: Payload,
  params: {
    webhookId: string
    url: string
    secret: string
    event: string
    deliveryId: string
    deliveryKey: string
    bodyObject: Record<string, unknown>
    maxRetries: number
    timeoutMs: number
    fetchImpl?: WebhookFetch
  },
) => {
  const rawBody = JSON.stringify(params.bodyObject)
  const maxAttempts = Math.max(1, 1 + Math.min(5, Math.max(0, params.maxRetries)))
  const startMs = Date.now()
  let attempts = 0
  let lastResult: { ok: boolean; status: number; snippet: string; error?: string } = { ok: false, status: 0, snippet: '', error: '未执行' }

  for (let i = 0; i < maxAttempts; i += 1) {
    attempts += 1
    lastResult = await deliverSingleAttempt(
      params.url,
      params.secret,
      params.event,
      params.deliveryKey,
      rawBody,
      params.timeoutMs,
      params.fetchImpl,
    )
    if (lastResult.ok) break
    if (i < maxAttempts - 1 && process.env.VITEST !== 'true') {
      await sleep(Math.min(4000, 300 * 2 ** i))
    }
  }

  const durationMs = Date.now() - startMs
  const finalStatus = lastResult.ok ? 'delivered' : 'failed'
  const deliveredAt = new Date().toISOString()

  await payload.update({
    collection: 'webhook-deliveries',
    id: params.deliveryId,
    data: {
      status: finalStatus,
      httpStatus: lastResult.status || undefined,
      attempts,
      durationMs,
      responseSnippet: lastResult.snippet || undefined,
      errorMessage: lastResult.ok ? undefined : lastResult.error || '投递失败',
      deliveredAt,
    },
    overrideAccess: true,
    context: { skipAudit: true },
  })

  const pool = getDbPool()
  await pool
    .query('UPDATE webhooks SET last_delivered_at = $2, last_status = $3 WHERE id = $1', [
      params.webhookId,
      deliveredAt,
      lastResult.ok ? `200 OK` : `FAILED (${lastResult.status || 'ERR'})`,
    ])
    .catch(() => undefined)

  return {
    deliveryId: params.deliveryId,
    deliveryKey: params.deliveryKey,
    status: finalStatus,
    httpStatus: lastResult.status,
    attempts,
    durationMs,
    error: lastResult.error,
  }
}

// 按事件选出该收的订阅并逐个投递。不给 webhookId 时是业务事件的口径：启用中、订阅了这个事件、
// 没限定客户或限定的是这次客户的订阅都收；给了 webhookId 时只投递给这一个订阅（后台「测试推送」）
export const dispatchWebhookEvent = async (
  payload: Payload,
  input: {
    event: WebhookEventType
    customerId?: string | null
    data: Record<string, unknown>
    fetchImpl?: WebhookFetch
    webhookId?: string | null
  },
) => {
  const pool = getDbPool()
  const onlyWebhookId = input.webhookId ? String(input.webhookId) : null
  const hooksRes = await pool.query<{
    id: string
    url: string
    signing_secret: string
    max_retries: number
    timeout_ms: number
    customer_id: string | null
  }>(
    `SELECT DISTINCT w.id, w.url, w.signing_secret, w.max_retries, w.timeout_ms, w.customer_id
       FROM webhooks w
       JOIN webhooks_events we ON we.parent_id = w.id
      WHERE w.is_active = true
        AND we.value::text = $1
        AND ($3::text IS NOT NULL OR w.customer_id IS NULL OR w.customer_id::text = $2)
        AND ($3::text IS NULL OR w.id::text = $3)`,
    [input.event, input.customerId || '', onlyWebhookId],
  )

  const results = []
  for (const hook of hooksRes.rows) {
    const deliveryKey = `whd_${Date.now()}_${randomBytes(4).toString('hex')}`
    const bodyObject = {
      id: deliveryKey,
      event: input.event,
      timestamp: new Date().toISOString(),
      customerId: input.customerId || null,
      data: input.data,
    }
    const created = await payload.create({
      collection: 'webhook-deliveries',
      data: {
        webhook: hook.id,
        event: input.event,
        deliveryKey,
        targetUrl: hook.url,
        status: 'pending',
        attempts: 0,
        requestBody: bodyObject,
      },
      overrideAccess: true,
      context: { skipAudit: true },
    })

    const res = await executeWithRetries(payload, {
      webhookId: hook.id,
      url: hook.url,
      secret: hook.signing_secret,
      event: input.event,
      deliveryId: String(created.id),
      deliveryKey,
      bodyObject,
      maxRetries: Number(hook.max_retries ?? 3),
      timeoutMs: Number(hook.timeout_ms ?? 8000),
      fetchImpl: input.fetchImpl,
    })
    results.push(res)
  }

  return results
}

// 后台的「测试推送」：只发给被测的这一个订阅，即时发送、不经过事件外箱（它是测试工具，不是业务事件）。
// 负载按它订阅的第一个事件发，data 里带 test 标记，接收方据此与真实事件区分。
// 不能直接按事件去选订阅：那样测试负载会发给所有订阅了同一事件的全局订阅，
// 而被测的订阅自己要是限定了客户，反而一条都收不到（v0.27.0 引入这个接口时就是这样，2026-12-05 写接口文档时发现）
export const sendWebhookTest = async (
  payload: Payload,
  input: { webhookId: string; actor: Actor | null; fetchImpl?: WebhookFetch },
) => {
  if (!input.actor) throw new APIError('请先登录后再测试推送。', 401)
  if (!can(input.actor, 'roles.manage')) throw new APIError(deniedMessage('roles.manage'), 403)

  const hook = await payload
    .findByID({ collection: 'webhooks', id: input.webhookId, depth: 0, overrideAccess: true })
    .catch(() => null)
  if (!hook) throw new APIError('Webhook 订阅不存在。', 404)
  // 停用的订阅不发任何东西（与业务事件的口径一致）。以前这里照常返回 200、实际一条都没发，按钮上却显示「已触发」
  if (hook.isActive !== true) throw new APIError('这个 Webhook 订阅已停用：先启用，再测试推送。', 422)

  const event = (Array.isArray(hook.events) ? hook.events[0] : undefined) ?? 'delivery.created'
  const customer = hook.customer as { id?: unknown } | string | null | undefined
  const customerId = customer && typeof customer === 'object' ? customer.id : customer

  return dispatchWebhookEvent(payload, {
    event,
    customerId: customerId ? String(customerId) : null,
    data: { test: true, webhookId: String(hook.id), triggeredBy: String(input.actor.id) },
    webhookId: String(hook.id),
    fetchImpl: input.fetchImpl,
  })
}

// 认领一条「超时待发」的投递记录（v0.38.0）：批量重放与单条重放在发 HTTP 之前先走这里，
// 与兜底任务、deliverWebhookById 是同一个约定——认领即置 attempts = 1 并推进 updated_at，
// 队列里的同一个任务随后到达时只会跳过。刚被认领的记录（updated_at 很新）认领不到，说明正有别的进程在投递
const claimStaleWebhookDelivery = async (id: string, staleAfterMs = 120_000): Promise<boolean> => {
  const claimed = await getDbPool().query<{ id: string }>(
    `UPDATE webhook_deliveries
        SET attempts = 1, updated_at = now()
      WHERE id = $1 AND status = 'pending'
        AND updated_at <= now() - ($2::double precision * interval '1 millisecond')
      RETURNING id`,
    [id, Math.max(100, staleAfterMs)],
  )
  return (claimed.rowCount ?? 0) > 0
}

export const retryWebhookDelivery = async (
  payload: Payload,
  input: { deliveryId: string; actor: Actor | null; fetchImpl?: WebhookFetch },
) => {
  if (!input.actor) throw new APIError('请先登录后再重放 Webhook。', 401)
  if (!can(input.actor, 'roles.manage')) throw new APIError(deniedMessage('roles.manage'), 403)

  const delivery = await payload
    .findByID({ collection: 'webhook-deliveries', id: input.deliveryId, depth: 0, overrideAccess: true })
    .catch(() => null)
  if (!delivery) throw new APIError('Webhook 投递记录不存在。', 404)

  // 排队中或刚被认领的记录不能由人工再发一遍：只有超过阈值仍没发出去的才可以接手（v0.38.0）
  if (delivery.status === 'pending' && !(await claimStaleWebhookDelivery(String(delivery.id)))) {
    throw new APIError('这条投递正在由队列处理，请稍后刷新查看结果。', 409)
  }

  const webhookId =
    typeof delivery.webhook === 'object' && delivery.webhook && 'id' in delivery.webhook
      ? String((delivery.webhook as { id: unknown }).id)
      : String(delivery.webhook)

  const pool = getDbPool()
  const hookRes = await pool.query<{ id: string; url: string; signing_secret: string; max_retries: number; timeout_ms: number }>(
    'SELECT id, url, signing_secret, max_retries, timeout_ms FROM webhooks WHERE id = $1',
    [webhookId],
  )
  const hook = hookRes.rows[0]
  if (!hook) throw new APIError('对应的 Webhook 订阅已被删除。', 404)

  const bodyObject =
    delivery.requestBody && typeof delivery.requestBody === 'object'
      ? (delivery.requestBody as Record<string, unknown>)
      : { id: delivery.deliveryKey, event: delivery.event, data: {} }

  const res = await executeWithRetries(payload, {
    webhookId: hook.id,
    url: hook.url,
    secret: hook.signing_secret,
    event: delivery.event,
    deliveryId: String(delivery.id),
    deliveryKey: delivery.deliveryKey,
    bodyObject,
    maxRetries: Number(hook.max_retries ?? 3),
    timeoutMs: Number(hook.timeout_ms ?? 8000),
    fetchImpl: input.fetchImpl,
  })

  await recordAudit(payload, {
    actor: String(input.actor.id),
    module: 'system',
    action: 'retry_webhook_delivery',
    targetType: 'webhook-deliveries',
    targetId: String(delivery.id),
    afterData: { status: res.status, httpStatus: res.httpStatus, attempts: res.attempts },
  })

  return res
}

type ClaimedDeliveryRow = {
  id: string
  webhook_id: string
  event: string
  delivery_key: string
  request_body: Record<string, unknown> | null
  url: string
  signing_secret: string
  max_retries: number | null
  timeout_ms: number | null
}

// 故障自愈（v0.37.0）：捞起进程崩溃/重启遗留的超时 pending 投递并补发。
// 使用 FOR UPDATE SKIP LOCKED 抢占并推进 updated_at，确保多 Worker 并发安全、不会重复投递同一条记录；
// 认领时同时置 attempts = 1（v0.38.0），队列里排队的那份任务到达时只会跳过
export const recoverStaleWebhookDeliveries = async (
  payload: Payload,
  options: { staleAfterMs?: number; limit?: number; fetchImpl?: WebhookFetch } = {},
): Promise<{ scanned: number; delivered: number; failed: number }> => {
  const staleAfterMs = Math.max(100, Number(options.staleAfterMs ?? 120_000))
  const limit = Math.min(50, Math.max(1, Number(options.limit ?? 20)))
  const pool = getDbPool()
  const client = await pool.connect()
  let claimed: ClaimedDeliveryRow[] = []
  try {
    await client.query('BEGIN')
    const res = await client.query<ClaimedDeliveryRow>(
      `SELECT wd.id, wd.webhook_id, wd.event, wd.delivery_key, wd.request_body,
              w.url, w.signing_secret, w.max_retries, w.timeout_ms
         FROM webhook_deliveries wd
         JOIN webhooks w ON w.id = wd.webhook_id
        WHERE wd.status = 'pending'
          AND w.is_active = true
          AND wd.updated_at <= now() - ($1::double precision * interval '1 millisecond')
        ORDER BY wd.created_at ASC
        LIMIT $2
          FOR UPDATE OF wd SKIP LOCKED`,
      [staleAfterMs, limit],
    )
    claimed = res.rows
    if (claimed.length > 0) {
      // 认领即置 attempts = 1（与 deliverWebhookById 同一个约定）：事件外箱的记录可能只是排队超过了阈值，
      // 队列里的同一个任务随后到达时凭这一条跳过，不会和这里各发一次
      await client.query('UPDATE webhook_deliveries SET attempts = 1, updated_at = now() WHERE id = ANY($1::uuid[])', [
        claimed.map((r) => r.id),
      ])
    }
    await client.query('COMMIT')
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw err
  } finally {
    client.release()
  }

  let delivered = 0
  let failed = 0
  for (const row of claimed) {
    const bodyObject =
      row.request_body && typeof row.request_body === 'object'
        ? row.request_body
        : { id: row.delivery_key, event: row.event, data: {} }
    const outcome = await executeWithRetries(payload, {
      webhookId: row.webhook_id,
      url: row.url,
      secret: row.signing_secret,
      event: row.event,
      deliveryId: row.id,
      deliveryKey: row.delivery_key,
      bodyObject,
      maxRetries: Number(row.max_retries ?? 3),
      timeoutMs: Number(row.timeout_ms ?? 8000),
      fetchImpl: options.fetchImpl,
    })
    if (outcome.status === 'delivered') delivered += 1
    else failed += 1
  }

  return { scanned: claimed.length, delivered, failed }
}

// 批量重放失败（及可选超时 pending）的 Webhook 投递（v0.37.0，下游系统恢复后由管理员一键补偿）
export const replayFailedWebhookDeliveries = async (
  payload: Payload,
  input: {
    actor: Actor | null
    webhookId?: string | null
    sinceHours?: number
    limit?: number
    includeStalePending?: boolean
    fetchImpl?: WebhookFetch
  },
) => {
  if (!input.actor) throw new APIError('请先登录后再重放 Webhook。', 401)
  if (!can(input.actor, 'roles.manage')) throw new APIError(deniedMessage('roles.manage'), 403)

  const sinceHours = Math.min(720, Math.max(1, Number(input.sinceHours ?? 24)))
  const limit = Math.min(50, Math.max(1, Number(input.limit ?? 20)))
  const webhookId = (input.webhookId || '').trim() || null
  const includeStalePending = input.includeStalePending !== false

  const pool = getDbPool()
  const { rows } = await pool.query<ClaimedDeliveryRow & { status: string }>(
    `SELECT wd.id, wd.webhook_id, wd.event, wd.delivery_key, wd.request_body, wd.status::text AS status,
            w.url, w.signing_secret, w.max_retries, w.timeout_ms
       FROM webhook_deliveries wd
       JOIN webhooks w ON w.id = wd.webhook_id
      WHERE w.is_active = true
        AND wd.created_at >= now() - ($1::int * interval '1 hour')
        AND ($2::uuid IS NULL OR wd.webhook_id = $2::uuid)
        AND (
          wd.status = 'failed'
          OR ($3::boolean = true AND wd.status = 'pending' AND wd.updated_at <= now() - interval '2 minutes')
        )
      ORDER BY wd.created_at DESC
      LIMIT $4`,
    [sinceHours, webhookId, includeStalePending, limit],
  )

  const results: Array<{ deliveryId: string; status: string; httpStatus: number; error?: string }> = []
  let succeeded = 0
  let failed = 0
  let skipped = 0
  for (const row of rows) {
    // 超时待发的记录在发 HTTP 之前先认领（v0.38.0）：认领不到的是正被队列或兜底任务投递的，跳过不重发
    if (row.status === 'pending' && !(await claimStaleWebhookDelivery(row.id))) {
      skipped += 1
      results.push({ deliveryId: row.id, status: 'skipped', httpStatus: 0 })
      continue
    }
    const bodyObject =
      row.request_body && typeof row.request_body === 'object'
        ? row.request_body
        : { id: row.delivery_key, event: row.event, data: {} }
    const outcome = await executeWithRetries(payload, {
      webhookId: row.webhook_id,
      url: row.url,
      secret: row.signing_secret,
      event: row.event,
      deliveryId: row.id,
      deliveryKey: row.delivery_key,
      bodyObject,
      maxRetries: Number(row.max_retries ?? 3),
      timeoutMs: Number(row.timeout_ms ?? 8000),
      fetchImpl: input.fetchImpl,
    })
    if (outcome.status === 'delivered') succeeded += 1
    else failed += 1
    results.push({
      deliveryId: outcome.deliveryId,
      status: outcome.status,
      httpStatus: outcome.httpStatus,
      error: outcome.error,
    })
  }

  await recordAudit(payload, {
    actor: input.actor.id ? String(input.actor.id) : undefined,
    module: 'system',
    action: 'replay_failed_webhook_deliveries',
    targetType: 'webhooks',
    targetId: webhookId || 'all',
    afterData: { total: rows.length, succeeded, failed, skipped, sinceHours, webhookId },
  })

  return { total: rows.length, succeeded, failed, skipped, results }
}

const buildWebhookEnvelope = (event: WebhookEventType, customerId: string | null | undefined, data: Record<string, unknown>) => {
  const deliveryKey = `whd_${Date.now()}_${randomBytes(4).toString('hex')}`
  const bodyObject = {
    id: deliveryKey,
    event,
    timestamp: new Date().toISOString(),
    customerId: customerId || null,
    data,
  }
  return { deliveryKey, bodyObject }
}

// 事务级事件外箱（Payload 事务版，v0.38.0）：
// 在调用方的 runInTransaction 内把 webhook-deliveries（pending / attempts=0）与 job-outbox（notification-queue / webhook-deliver）
// 一起落库；业务事务回滚时事件一并撤销，提交后由 flushStagedWebhookEvents 与 Worker 定时中继可靠投递
export const stageWebhookEventInTransaction = async (
  payload: Payload,
  req: PayloadRequest,
  input: {
    event: WebhookEventType
    customerId?: string | null
    data: Record<string, unknown>
  },
): Promise<StagedWebhookEvents> => {
  const hooks = await payload.find({
    collection: 'webhooks',
    where: { isActive: { equals: true } },
    limit: 100,
    depth: 0,
    req,
    overrideAccess: true,
  })
  const customerId = input.customerId ? String(input.customerId) : ''
  const matched = hooks.docs.filter((hook) => {
    const events = Array.isArray(hook.events) ? (hook.events as string[]) : []
    if (!events.includes(input.event)) return false
    const hookCustomer =
      hook.customer && typeof hook.customer === 'object' && 'id' in hook.customer
        ? String((hook.customer as { id: unknown }).id)
        : hook.customer
          ? String(hook.customer)
          : ''
    return !hookCustomer || hookCustomer === customerId
  })

  const events: StagedWebhookEvent[] = []

  for (const hook of matched) {
    const { deliveryKey, bodyObject } = buildWebhookEnvelope(input.event, input.customerId, input.data)
    const created = await payload.create({
      collection: 'webhook-deliveries',
      data: {
        webhook: String(hook.id),
        event: input.event,
        deliveryKey,
        targetUrl: hook.url,
        status: 'pending',
        attempts: 0,
        requestBody: bodyObject,
      },
      req,
      overrideAccess: true,
      context: { skipAudit: true },
    })
    const deliveryId = String(created.id)
    const outboxId = await enqueueInTransaction(payload, req, {
      queue: 'notification-queue',
      jobName: WEBHOOK_DELIVER_JOB,
      jobId: webhookDeliveryJobId(deliveryId),
      data: { deliveryId, webhookId: String(hook.id), event: input.event },
      options: { attempts: 3 },
    })
    events.push({ deliveryId, webhookId: String(hook.id), outboxId })
  }

  return { events }
}

// 事务级事件外箱（原生 pg 事务版，v0.38.0）：供 withLockedReview / lifecycle 等原生 pg 事务使用
export const stageWebhookEventInPgTransaction = async (
  client: PoolClient,
  input: {
    event: WebhookEventType
    customerId?: string | null
    data: Record<string, unknown>
  },
): Promise<StagedWebhookEvents> => {
  const hooksRes = await client.query<{ id: string; url: string }>(
    `SELECT DISTINCT w.id, w.url
       FROM webhooks w
       JOIN webhooks_events we ON we.parent_id = w.id
      WHERE w.is_active = true
        AND we.value::text = $1
        AND (w.customer_id IS NULL OR w.customer_id::text = $2)`,
    [input.event, input.customerId || ''],
  )

  const events: StagedWebhookEvent[] = []

  for (const hook of hooksRes.rows) {
    const { deliveryKey, bodyObject } = buildWebhookEnvelope(input.event, input.customerId, input.data)
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO webhook_deliveries
         (webhook_id, event, delivery_key, target_url, status, attempts, request_body)
       VALUES ($1, $2, $3, $4, 'pending', 0, $5::jsonb)
       RETURNING id`,
      [hook.id, input.event, deliveryKey, hook.url, JSON.stringify(bodyObject)],
    )
    const deliveryId = String(inserted.rows[0]?.id || '')
    if (!deliveryId) continue
    const outboxId = await enqueueInPgTransaction(client, {
      queue: 'notification-queue',
      jobName: WEBHOOK_DELIVER_JOB,
      jobId: webhookDeliveryJobId(deliveryId),
      data: { deliveryId, webhookId: hook.id, event: input.event },
      options: { attempts: 3 },
    })
    events.push({ deliveryId, webhookId: hook.id, outboxId })
  }

  return { events }
}

// 原子认领并投递单条待发 Webhook（v0.38.0，由 notificationWorker 消费调用）：
// 短事务内仅认领 status='pending' 且 attempts=0 的记录并立刻置 attempts=1 提交，之后在事务外发 HTTP——
// 不在网络请求期间占住数据库连接，也确保 Worker 与并发/重放调用不会重复投递同一条记录；
// 若认领后进程崩溃，2 分钟后由 recoverStaleWebhookDeliveries 兜底自愈
export const deliverWebhookById = async (
  payload: Payload,
  deliveryId: string,
  options: { fetchImpl?: WebhookFetch } = {},
) => {
  const pool = getDbPool()
  const client = await pool.connect()
  let claimed: (ClaimedDeliveryRow & { is_active: boolean }) | null = null
  try {
    await client.query('BEGIN')
    const res = await client.query<ClaimedDeliveryRow & { is_active: boolean }>(
      `SELECT wd.id, wd.webhook_id, wd.event, wd.delivery_key, wd.request_body,
              w.url, w.signing_secret, w.max_retries, w.timeout_ms, w.is_active
         FROM webhook_deliveries wd
         JOIN webhooks w ON w.id = wd.webhook_id
        WHERE wd.id = $1
          AND wd.status = 'pending'
          AND wd.attempts = 0
          FOR UPDATE OF wd SKIP LOCKED`,
      [deliveryId],
    )
    const row = res.rows[0]
    if (row) {
      await client.query('UPDATE webhook_deliveries SET attempts = 1, updated_at = now() WHERE id = $1', [row.id])
      claimed = row
    }
    await client.query('COMMIT')
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw err
  } finally {
    client.release()
  }

  if (!claimed) {
    return { skipped: true as const, reason: 'already_claimed_or_settled', deliveryId }
  }
  if (!claimed.is_active) {
    await payload
      .update({
        collection: 'webhook-deliveries',
        id: claimed.id,
        data: { status: 'failed', errorMessage: '订阅在投递前已停用。', deliveredAt: new Date().toISOString() },
        overrideAccess: true,
        context: { skipAudit: true },
      })
      .catch(() => undefined)
    return { skipped: true as const, reason: 'webhook_inactive', deliveryId }
  }

  const bodyObject =
    claimed.request_body && typeof claimed.request_body === 'object'
      ? claimed.request_body
      : { id: claimed.delivery_key, event: claimed.event, data: {} }

  const outcome = await executeWithRetries(payload, {
    webhookId: claimed.webhook_id,
    url: claimed.url,
    secret: claimed.signing_secret,
    event: claimed.event,
    deliveryId: claimed.id,
    deliveryKey: claimed.delivery_key,
    bodyObject,
    maxRetries: Number(claimed.max_retries ?? 3),
    timeoutMs: Number(claimed.timeout_ms ?? 8000),
    fetchImpl: options.fetchImpl,
  })
  return { skipped: false as const, ...outcome }
}

// 事务提交后立刻派发外箱记录至 BullMQ；在无 Worker 进程的单测/集成测试（VITEST=true）或显式 inline 时同步完成原子投递
export const flushStagedWebhookEvents = async (
  payload: Payload,
  staged: StagedWebhookEvents | null | undefined,
  options: { inline?: boolean; fetchImpl?: WebhookFetch } = {},
) => {
  if (!staged || staged.events.length === 0) return
  for (const event of staged.events) {
    await flushOutboxById(event.outboxId).catch(() => undefined)
  }
  if (options.inline || process.env.VITEST === 'true') {
    for (const event of staged.events) {
      await deliverWebhookById(payload, event.deliveryId, { fetchImpl: options.fetchImpl }).catch(() => undefined)
    }
  }
}
