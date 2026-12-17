import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Job } from 'bullmq'
import type { Payload } from 'payload'

import { getDbPool } from '@/lib/db/pool'
import { getPayloadClient } from '@/lib/payload'
import { runInTransaction } from '@/lib/payload/transaction'
import { deleteObject } from '@/lib/storage/objectStorage'
import { generateDeliveryPackage } from '@/modules/conversion'
import {
  deliverWebhookById,
  recoverStaleWebhookDeliveries,
  replayFailedWebhookDeliveries,
  retryWebhookDelivery,
  stageWebhookEventInPgTransaction,
  stageWebhookEventInTransaction,
  WEBHOOK_DELIVER_JOB,
  type WebhookEventType,
  type WebhookDeliveryJobData,
  type WebhookFetch,
} from '@/modules/platform'
import { processWebhookDeliveryJob } from '@/worker/notificationWorker'
import { lockTeardown } from '../helpers/teardownLock'
import { createJsonBomFixture } from '../helpers/webhookOutboxFixture'
import { roleId } from '../helpers/roles'

// v0.38.0 事务级出站事件外箱：
// 1. 回滚零幽灵事件：事务里暂存的事件随业务事务回滚一并撤销，投递记录与外箱任务都不留下
// 2. 并发原子抢占：同一条待发记录被多次派发（Worker 重试、重复入队、手动调用）只真正投递一次
// 3. 认领后崩溃自愈：认领后进程被杀的记录（attempts = 1、仍是 pending）由定时兜底重新投递
// 4. 限定客户的订阅只收到自己客户的事件；全局订阅对任何客户都生效
// 5. 业务路径：交付包生成与审批决定的事件与业务写入同事务落库，外箱里有对应的 webhook-deliver 任务
// 6. Worker 消费路径：外箱任务里的 deliveryId 经 processWebhookDeliveryJob 认领投递，重复消费自动跳过
// 7. 补发路径与队列撞车：排队超过阈值的记录被兜底任务、批量重放接手时，队列里的同一个任务到达只跳过；
//    排队中或刚被认领的记录不能人工单条重发
describe('v0.38.0：事务级出站事件外箱', () => {
  let payload: Payload
  const marker = `wo-${randomUUID().slice(0, 8)}`
  const created = {
    userIds: [] as string[],
    roleIds: [] as string[],
    customerIds: [] as string[],
    bomFileIds: [] as string[],
    storedFileIds: [] as string[],
    materialIds: [] as string[],
    webhookIds: [] as string[],
    deliveryIds: [] as string[],
  }

  // 某个订阅名下的全部投递记录 ID（只用来登记，收尾时按 ID 清理）
  const trackDeliveryIdsOf = async (hookName: string) => {
    const { rows } = await getDbPool().query<{ id: string }>(
      'SELECT wd.id FROM webhook_deliveries wd JOIN webhooks w ON w.id = wd.webhook_id WHERE w.name = $1',
      [hookName],
    )
    for (const row of rows) if (!created.deliveryIds.includes(row.id)) created.deliveryIds.push(row.id)
    return rows.map((r) => r.id)
  }

  const makeHook = async (suffix: string, events: WebhookEventType[], extra: Record<string, unknown> = {}) => {
    const data: Record<string, unknown> = {
      name: `${marker}-${suffix}`,
      url: `mock://local/${suffix.replace(/[^a-z0-9]+/gi, '-')}`,
      signingSecret: `wh-secret-${suffix}`,
      events,
      isActive: true,
      ...extra,
    }
    const hook = await payload.create({ collection: 'webhooks', data: data as never, overrideAccess: true })
    created.webhookIds.push(String(hook.id))
    return { id: String(hook.id), name: String(hook.name) }
  }

  beforeAll(async () => {
    payload = await getPayloadClient()
  })

  afterAll(async () => {
    // 并行的用例也在发同类事件（本用例的订阅里有全局订阅）：先把订阅停用，之后不再有新的投递记录挂上来
    if (created.webhookIds.length > 0) {
      await getDbPool().query('UPDATE webhooks SET is_active = false WHERE id = ANY($1::uuid[])', [created.webhookIds])
    }
    const client = await getDbPool().connect()
    // 停用之前已经匹配上的事件，仍可能在本事务「删投递记录」与「删订阅」两条之间插进来一条投递记录，
    // 删订阅时撞上非空外键：整段事务重来（重来时按当时的 ID 重新查）
    let objects: Array<{ bucket: string; storage_key: string }> = []
    const purge = async (): Promise<boolean> => {
      await client.query('BEGIN')
      // 与其它并行用例文件的收尾事务排队执行，不让两边互相等对方锁住的通知行（成因见 helpers/teardownLock.ts）
      await lockTeardown(client)
      try {
        // 只清理本用例创建的数据：先查出具体 ID，再按 ID 删，放进一个事务
        const ids = async (sql: string, values: unknown[]) => (await client.query(sql, values)).rows.map((row: { id: string }) => row.id)
        const boms = created.bomFileIds
        const deliveryRecords = await ids('SELECT id FROM delivery_records WHERE bom_file_id = ANY($1::uuid[])', [boms])
        const rowIds = await ids('SELECT id FROM bom_rows WHERE bom_file_id = ANY($1::uuid[])', [boms])
        const reviews = await ids('SELECT id FROM bom_row_reviews WHERE bom_row_id = ANY($1::uuid[])', [rowIds])
        const candidates = await ids('SELECT id FROM matching_candidates WHERE bom_row_id = ANY($1::uuid[])', [rowIds])
        const runs = await ids('SELECT id FROM matching_runs WHERE bom_file_id = ANY($1::uuid[])', [boms])
        const deliveries = await ids('SELECT id FROM webhook_deliveries WHERE webhook_id = ANY($1::uuid[])', [created.webhookIds])
        const outbox = await ids("SELECT id FROM job_outbox WHERE job_name = $1 AND payload_data->>'deliveryId' = ANY($2::text[])", [WEBHOOK_DELIVER_JOB, deliveries])
        const bomStored = await client.query<{ file_id: string }>('SELECT file_id FROM bom_files WHERE id = ANY($1::uuid[])', [boms])
        const recordStored = await client.query<{ f: string | null }>('SELECT package_file_id::text AS f FROM delivery_records WHERE id = ANY($1::uuid[])', [deliveryRecords])
        const allStored = [
          ...new Set([...created.storedFileIds, ...bomStored.rows.map((r) => r.file_id), ...recordStored.rows.map((r) => r.f).filter((f): f is string => Boolean(f))]),
        ]
        objects = (await client.query('SELECT bucket, storage_key FROM stored_files WHERE id = ANY($1::uuid[])', [allStored])).rows
        const targets = [...boms, ...deliveryRecords]

        await client.query('DELETE FROM webhook_deliveries WHERE id = ANY($1::uuid[])', [deliveries])
        await client.query('DELETE FROM job_outbox WHERE id = ANY($1::uuid[])', [outbox])
        // 重放与单条重发的审计挂在订阅上，订阅 ID 也算清理目标
        await client.query('DELETE FROM audit_logs WHERE target_id = ANY($1::text[]) OR actor_id = ANY($2::uuid[])', [[...targets, ...created.webhookIds], created.userIds])
        await client.query('DELETE FROM notifications WHERE target_id::text = ANY($1::text[])', [targets])
        await client.query('DELETE FROM delivery_records WHERE id = ANY($1::uuid[])', [deliveryRecords])
        await client.query('DELETE FROM bom_row_reviews WHERE id = ANY($1::uuid[])', [reviews])
        await client.query('DELETE FROM matching_candidates WHERE id = ANY($1::uuid[])', [candidates])
        await client.query('DELETE FROM matching_runs WHERE id = ANY($1::uuid[])', [runs])
        await client.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [rowIds])
        await client.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [boms])
        await client.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [allStored])
        await client.query('DELETE FROM webhooks WHERE id = ANY($1::uuid[])', [created.webhookIds])
        await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [created.userIds])
        await client.query('DELETE FROM roles WHERE id = ANY($1::uuid[])', [created.roleIds])
        await client.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [created.materialIds])
        await client.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [created.customerIds])
        await client.query('COMMIT')
        return true
      } catch (error) {
        await client.query('ROLLBACK')
        if (!/webhook_deliveries|webhooks/.test(String(error))) throw error
        console.warn(`清理撞上并发的投递记录，重来一次：${String(error).slice(0, 160)}`)
        return false
      }
    }
    try {
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        if (await purge()) break
        if (attempt === 5) throw new Error('清理重试 5 次仍然失败')
      }
      for (const object of objects) {
        await deleteObject(object.bucket, object.storage_key).catch(() => undefined)
      }
    } finally {
      client.release()
    }
  })

  it('事务回滚时事件一并撤销：不留下投递记录，也不留下外箱任务', async () => {
    const hook = await makeHook('rollback-hook', ['delivery.created'])

    // 数的是这一条事件在各个订阅名下留下的投递记录（信封里的 data.probe 是本用例独有的标记），不是全表的行数：
    // 并行的用例也在往这张表里写，前后各数一次全表会被别人的记录打断
    const probeCount = () =>
      getDbPool().query<{ n: string }>("SELECT count(*)::text AS n FROM webhook_deliveries WHERE request_body->'data'->>'probe' = $1", [marker])
    expect((await probeCount()).rows[0].n).toBe('0')

    await expect(
      runInTransaction(payload, async (req) => {
        await stageWebhookEventInTransaction(payload, req, { event: 'delivery.created', customerId: null, data: { probe: marker } })
        // 事务里已经能看到这条投递记录
        const inFlight = await payload.find({ collection: 'webhook-deliveries', where: { webhook: { equals: hook.id } }, depth: 0, limit: 5, req, overrideAccess: true })
        expect(inFlight.totalDocs).toBe(1)
        // 信封里的 data.probe 就是本用例的标记：回滚之后按它在各个订阅名下找这一条事件留下的记录
        expect((inFlight.docs[0].requestBody as { data: { probe?: string } }).data.probe).toBe(marker)
        throw new Error('模拟业务写入失败，事务回滚')
      }),
    ).rejects.toThrow('模拟业务写入失败')

    // 回滚之后，这条事件在任何订阅名下都不留下投递记录
    expect((await probeCount()).rows[0].n).toBe('0')

    // 订阅本身还在；它名下的投递记录与外箱任务都必须是 0（LEFT JOIN 从订阅出发恒有一行，所以数条数而不是看有没有行）
    const leftovers = await getDbPool().query<{ deliveries: string; outbox: string }>(
      `SELECT
         (SELECT count(*)::text FROM webhook_deliveries wd WHERE wd.webhook_id = w.id) AS deliveries,
         (SELECT count(*)::text FROM webhook_deliveries wd
           JOIN job_outbox jo ON jo.payload_data->>'deliveryId' = wd.id::text
          WHERE wd.webhook_id = w.id) AS outbox
       FROM webhooks w WHERE w.name = $1`,
      [hook.name],
    )
    expect(leftovers.rows[0]).toMatchObject({ deliveries: '0', outbox: '0' })
  })

  it('同一条待发记录被并发派发多次，只真正投递一次', async () => {
    // mock:// 协议在投递函数里直接返回、不会调用 fetchImpl；要数到真正的外发次数，得用 HTTPS 地址 + 注入的替身
    const onceHook = await makeHook('once-hook', ['delivery.created'], { url: 'https://autobom.test/once' })

    let stagedDeliveryId = ''
    await runInTransaction(payload, async (req) => {
      const staged = await stageWebhookEventInTransaction(payload, req, { event: 'delivery.created', customerId: null, data: { probe: `${marker}-once` } })
      created.deliveryIds.push(...staged.events.map((event) => event.deliveryId))
      const mine = staged.events.find((event) => event.webhookId === onceHook.id)
      stagedDeliveryId = mine?.deliveryId || ''
    })
    expect(stagedDeliveryId).not.toBe('')

    let outboundCalls = 0
    const countingFetch = async () => {
      outboundCalls += 1
      return { ok: true, status: 200, text: async () => 'ok' }
    }

    // 模拟 Worker 重试、重复入队与手动调用同时到达
    const results = await Promise.all([
      deliverWebhookById(payload, stagedDeliveryId, { fetchImpl: countingFetch }),
      deliverWebhookById(payload, stagedDeliveryId, { fetchImpl: countingFetch }),
      deliverWebhookById(payload, stagedDeliveryId, { fetchImpl: countingFetch }),
      deliverWebhookById(payload, stagedDeliveryId, { fetchImpl: countingFetch }),
    ])
    expect(results.filter((r) => !r.skipped)).toHaveLength(1)
    expect(results.filter((r) => r.skipped)).toHaveLength(3)
    // 一次成功即返回：恰好一次外发
    expect(outboundCalls).toBe(1)

    // attempts 是 numeric 列，pg 驱动会返回字符串：在 SQL 里转成整数再比
    const row = await getDbPool().query<{ status: string; attempts: number }>(
      'SELECT status::text AS status, attempts::int AS attempts FROM webhook_deliveries WHERE id = $1',
      [stagedDeliveryId],
    )
    expect(row.rows[0]).toMatchObject({ status: 'delivered', attempts: 1 })
  })

  it('认领后进程被杀的记录由定时兜底重新投递', async () => {
    const crashHook = await makeHook('crash-hook', ['delivery.created'])

    let stagedDeliveryId = ''
    await runInTransaction(payload, async (req) => {
      const staged = await stageWebhookEventInTransaction(payload, req, { event: 'delivery.created', customerId: null, data: { probe: `${marker}-crash` } })
      const mine = staged.events.find((event) => event.webhookId === crashHook.id)
      stagedDeliveryId = mine?.deliveryId || ''
      created.deliveryIds.push(...staged.events.map((event) => event.deliveryId))
    })

    // 模拟「已认领、HTTP 还没发出去就崩溃」：attempts 已被置 1、状态仍是 pending
    await getDbPool().query(`UPDATE webhook_deliveries SET attempts = 1, updated_at = now() - interval '5 minutes' WHERE id = $1`, [stagedDeliveryId])

    // 崩溃残留的记录不能再被正常认领（attempts 不为 0），只能由兜底接手
    const claimed = await deliverWebhookById(payload, stagedDeliveryId)
    expect(claimed.skipped).toBe(true)

    await recoverStaleWebhookDeliveries(payload, { staleAfterMs: 120_000, limit: 20 })

    const row = await getDbPool().query<{ status: string }>('SELECT status::text AS status FROM webhook_deliveries WHERE id = $1', [stagedDeliveryId])
    expect(row.rows[0]?.status).toBe('delivered')
  })

  it('限定客户的订阅只收到自己客户的事件；每条暂存的投递都带一条 notification-queue 外箱任务', async () => {
    const scopedCustomer = await payload.create({
      collection: 'customers',
      data: { name: `${marker} 限定客户`, code: `${marker.toUpperCase()}-SCOPED`, status: 'active' },
      overrideAccess: true,
    })
    created.customerIds.push(String(scopedCustomer.id))
    const scopedCustomerId = String(scopedCustomer.id)

    const scopedName = `${marker}-scoped-hook`
    const globalName = `${marker}-global-hook`
    const scopedHook = await makeHook('scoped-hook', ['delivery.created'], { customer: scopedCustomerId })
    const globalHook = await makeHook('global-hook', ['delivery.created'])
    const hookIdByName: Record<string, string> = { [scopedName]: scopedHook.id, [globalName]: globalHook.id }

    // 本用例的两个订阅在这次事件里各得一条（库里别的订阅也会收到，不在断言范围内）。
    // 客户记在投递信封的 customerId 里
    const countFor = async (hookName: string, customerId: string) =>
      Number(
        (
          await getDbPool().query<{ n: string }>(
            `SELECT count(*)::text AS n
               FROM webhook_deliveries wd JOIN webhooks w ON w.id = wd.webhook_id
              WHERE w.name = $1 AND wd.request_body->>'customerId' = $2`,
            [hookName, customerId],
          )
        ).rows[0]?.n || 0,
      )
    // 某个订阅名下、事件类型不在订阅范围内 / 客户对不上的投递总数（筛选的两个维度都要为 0）
    const leakedFor = async (hookName: string, event: string, allowedCustomerId: string) =>
      Number(
        (
          await getDbPool().query<{ n: string }>(
            `SELECT count(*)::text AS n
               FROM webhook_deliveries wd JOIN webhooks w ON w.id = wd.webhook_id
              WHERE w.name = $1
                AND (wd.event <> $2 OR coalesce(wd.request_body->>'customerId', '') <> $3)`,
            [hookName, event, allowedCustomerId],
          )
        ).rows[0]?.n || 0,
      )

    const otherCustomerId = randomUUID()

    // Payload 事务版：本客户事件两个订阅各一条；别的客户事件只有全局订阅收到；没订阅的事件类型谁都不收
    await runInTransaction(payload, async (req) => {
      const hit = await stageWebhookEventInTransaction(payload, req, { event: 'delivery.created', customerId: scopedCustomerId, data: { probe: 'hit-tx' } })
      created.deliveryIds.push(...hit.events.map((event) => event.deliveryId))
      // 只看本用例的两个订阅在不在返回值里：库里别的订阅也会收到这次事件，不断言总数
      const hitIds = hit.events.map((event) => event.webhookId)
      expect(hitIds).toContain(hookIdByName[scopedName])
      expect(hitIds).toContain(hookIdByName[globalName])

      const miss = await stageWebhookEventInTransaction(payload, req, { event: 'delivery.created', customerId: otherCustomerId, data: { probe: 'miss-tx' } })
      created.deliveryIds.push(...miss.events.map((event) => event.deliveryId))
      const missIds = miss.events.map((event) => event.webhookId)
      expect(missIds).toContain(hookIdByName[globalName])
      expect(missIds).not.toContain(hookIdByName[scopedName])

      const wrongEvent = await stageWebhookEventInTransaction(payload, req, { event: 'bom.delivered', customerId: scopedCustomerId, data: { probe: 'wrong-event-tx' } })
      created.deliveryIds.push(...wrongEvent.events.map((event) => event.deliveryId))
      expect(wrongEvent.events.map((event) => event.webhookId)).not.toContain(hookIdByName[scopedName])
      expect(wrongEvent.events.map((event) => event.webhookId)).not.toContain(hookIdByName[globalName])
    })

    const client = await getDbPool().connect()
    try {
      await client.query('BEGIN')
      // 原生 pg 事务版：同样三个角度
      const hitPg = await stageWebhookEventInPgTransaction(client, { event: 'delivery.created', customerId: scopedCustomerId, data: { probe: 'hit-pg' } })
      created.deliveryIds.push(...hitPg.events.map((event) => event.deliveryId))
      const hitPgIds = hitPg.events.map((event) => event.webhookId)
      expect(hitPgIds).toContain(hookIdByName[scopedName])
      expect(hitPgIds).toContain(hookIdByName[globalName])

      const missPg = await stageWebhookEventInPgTransaction(client, { event: 'delivery.created', customerId: otherCustomerId, data: { probe: 'miss-pg' } })
      created.deliveryIds.push(...missPg.events.map((event) => event.deliveryId))
      const missPgIds = missPg.events.map((event) => event.webhookId)
      expect(missPgIds).toContain(hookIdByName[globalName])
      expect(missPgIds).not.toContain(hookIdByName[scopedName])

      const wrongEventPg = await stageWebhookEventInPgTransaction(client, { event: 'bom.delivered', customerId: scopedCustomerId, data: { probe: 'wrong-event-pg' } })
      created.deliveryIds.push(...wrongEventPg.events.map((event) => event.deliveryId))
      expect(wrongEventPg.events.map((event) => event.webhookId)).not.toContain(hookIdByName[scopedName])
      expect(wrongEventPg.events.map((event) => event.webhookId)).not.toContain(hookIdByName[globalName])
      await client.query('COMMIT')

      // 落库后的结果与返回值一致：两个订阅各 2 条本客户事件，限定客户的订阅没有一条漏进来
      expect({
        scoped: await countFor(scopedName, scopedCustomerId),
        global: await countFor(globalName, scopedCustomerId),
      }).toEqual({ scoped: 2, global: 2 })
      expect({ scoped: await countFor(scopedName, otherCustomerId), global: await countFor(globalName, otherCustomerId) }).toEqual({ scoped: 0, global: 2 })
      expect(await leakedFor(scopedName, 'delivery.created', scopedCustomerId)).toBe(0)
      expect(await leakedFor(globalName, 'delivery.created', scopedCustomerId)).toBeGreaterThan(0)
      expect(
        Number(
          (
            await getDbPool().query<{ n: string }>(
              "SELECT count(*)::text AS n FROM webhook_deliveries wd JOIN webhooks w ON w.id = wd.webhook_id WHERE w.name = $1 AND wd.event <> 'delivery.created'",
              [globalName],
            )
          ).rows[0]?.n || 0,
        ),
      ).toBe(0)
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }

    const outbox = await getDbPool().query<{ queue_name: string; job_name: string; job_id: string; delivery_id: string }>(
      `SELECT queue_name::text AS queue_name, job_name, job_id, payload_data->>'deliveryId' AS delivery_id
         FROM job_outbox
        WHERE job_name = $1 AND payload_data->>'deliveryId' = ANY($2::text[])`,
      [WEBHOOK_DELIVER_JOB, created.deliveryIds],
    )
    // 本用例到此为止登记的每条投递记录（含前面几条用例）都有一条外箱任务，队列名与确定性 jobId 都对得上
    const tracked = new Set(created.deliveryIds)
    expect(new Set(outbox.rows.map((r) => r.delivery_id))).toEqual(tracked)
    for (const row of outbox.rows) {
      expect(row.queue_name).toBe('notification-queue')
      expect(row.job_id).toBe(`webhook-deliver-${row.delivery_id}`)
    }
  })

  it('业务路径：生成交付包的事件与交付记录同事务落库并投递', async () => {
    const fixture = await createJsonBomFixture(payload, { marker, label: 'outbox-chain' })
    created.userIds.push(...fixture.allUserIds)
    created.roleIds.push(...fixture.roleIds)
    created.customerIds.push(fixture.customerId)
    created.bomFileIds.push(fixture.bomFileId)
    created.storedFileIds.push(...fixture.storedFileIds)
    created.materialIds.push(fixture.materialId)

    const hook = await makeHook('delivery-hook', ['delivery.created'])
    const before = Number((await getDbPool().query<{ n: string }>("SELECT count(*)::text AS n FROM webhook_deliveries wd JOIN webhooks w ON w.id = wd.webhook_id WHERE w.name = $1", [hook.name])).rows[0].n)

    const result = await generateDeliveryPackage(payload, { bomFileId: fixture.bomFileId, user: fixture.user })

    // VITEST 下 flushStagedWebhookEvents 同步完成投递，这里仍轮询一下避免受调度细节影响
    await expect
      .poll(
        async () =>
          getDbPool()
            .query<{ status: string; payload: Record<string, unknown> }>(
              `SELECT wd.status::text AS status, wd.request_body AS payload
                 FROM webhook_deliveries wd JOIN webhooks w ON w.id = wd.webhook_id
                WHERE w.name = $1 AND wd.event = 'delivery.created'
                ORDER BY wd.created_at DESC LIMIT 1`,
              [hook.name],
            )
            .then((res) => res.rows[0]),
        { timeout: 15_000 },
      )
      .toMatchObject({ status: 'delivered', payload: { data: { deliveryRecordId: result.deliveryRecordId } } })

    const after = Number((await getDbPool().query<{ n: string }>("SELECT count(*)::text AS n FROM webhook_deliveries wd JOIN webhooks w ON w.id = wd.webhook_id WHERE w.name = $1", [hook.name])).rows[0].n)
    expect(after).toBe(before + 1)
    await trackDeliveryIdsOf(hook.name)
  })

  it('业务路径：审批通过的事件与审批结果同事务落库，并带上客户', async () => {
    const fixture = await createJsonBomFixture(payload, { marker, label: 'outbox-approval', requireApproval: true })
    created.userIds.push(...fixture.allUserIds)
    created.roleIds.push(...fixture.roleIds)
    created.customerIds.push(fixture.customerId)
    created.bomFileIds.push(fixture.bomFileId)
    created.storedFileIds.push(...fixture.storedFileIds)
    created.materialIds.push(fixture.materialId)

    // 只订阅这个客户的审批事件：此前审批事件不带客户，这样的订阅永远收不到
    const hook = await makeHook('approve-hook', ['bom.review.approved'], { customer: fixture.customerId })

    await fixture.requestApproval()
    await fixture.decideApproval('approve', '可以交付')

    const row = await getDbPool().query<{ status: string; body: Record<string, unknown> }>(
      `SELECT wd.status::text AS status, wd.request_body AS body
         FROM webhook_deliveries wd JOIN webhooks w ON w.id = wd.webhook_id
        WHERE w.name = $1 AND wd.event = 'bom.review.approved'`,
      [hook.name],
    )
    expect(row.rows).toHaveLength(1)
    expect(row.rows[0]?.status).toBe('delivered')
    expect(row.rows[0]?.body?.customerId).toBe(fixture.customerId)
    await trackDeliveryIdsOf(hook.name)
  })

  it('Worker 消费路径：外箱任务里的 deliveryId 经 processWebhookDeliveryJob 认领投递，重复消费自动跳过', async () => {
    const workerHook = await makeHook('worker-hook', ['delivery.created'])

    // 只暂存、不刷出外箱：模拟「业务事务已提交、队列任务还没被消费」
    let stagedDeliveryId = ''
    await runInTransaction(payload, async (req) => {
      const staged = await stageWebhookEventInTransaction(payload, req, { event: 'delivery.created', customerId: null, data: { probe: `${marker}-worker` } })
      const mine = staged.events.find((event) => event.webhookId === workerHook.id)
      stagedDeliveryId = mine?.deliveryId || ''
      created.deliveryIds.push(...staged.events.map((event) => event.deliveryId))
    })
    expect(stagedDeliveryId).not.toBe('')

    const pending = await getDbPool().query<{ status: string; attempts: number }>(
      'SELECT status::text AS status, attempts::int AS attempts FROM webhook_deliveries WHERE id = $1',
      [stagedDeliveryId],
    )
    expect(pending.rows[0]).toMatchObject({ status: 'pending', attempts: 0 })

    // Worker 从外箱任务里拿到的就是这份任务数据
    const outbox = await getDbPool().query<{ payload_data: Record<string, unknown> }>(
      "SELECT payload_data FROM job_outbox WHERE job_name = $1 AND payload_data->>'deliveryId' = $2",
      [WEBHOOK_DELIVER_JOB, stagedDeliveryId],
    )
    const jobData = outbox.rows[0]?.payload_data as WebhookDeliveryJobData
    expect(jobData).toMatchObject({ deliveryId: stagedDeliveryId, webhookId: workerHook.id, event: 'delivery.created' })

    // mock:// 地址在投递函数里直接返回，不会真的联网
    const first = await processWebhookDeliveryJob({ data: jobData, id: `webhook-deliver-${stagedDeliveryId}` } as unknown as Job<WebhookDeliveryJobData>)
    expect(first.skipped).toBe(false)

    const delivered = await getDbPool().query<{ status: string; attempts: number }>(
      'SELECT status::text AS status, attempts::int AS attempts FROM webhook_deliveries WHERE id = $1',
      [stagedDeliveryId],
    )
    expect(delivered.rows[0]).toMatchObject({ status: 'delivered', attempts: 1 })

    // 队列把同一个任务再送一次（Worker 重试、重复入队）：已投递的记录不再外发
    const again = await processWebhookDeliveryJob({ data: jobData, id: `webhook-deliver-${stagedDeliveryId}` } as unknown as Job<WebhookDeliveryJobData>)
    expect(again).toMatchObject({ skipped: true, reason: 'already_claimed_or_settled' })

    // 任务数据缺 deliveryId：不认领任何记录，直接跳过
    const missing = await processWebhookDeliveryJob({ data: {}, id: 'webhook-deliver-' } as unknown as Job<WebhookDeliveryJobData>)
    expect(missing).toEqual({ skipped: true, reason: 'missing_delivery_id' })
  })

  it('排队超过阈值的记录被兜底任务接手时，队列里的同一个任务到达只跳过，不重复投递', async () => {
    const backlogHook = await makeHook('backlog-hook', ['delivery.created'], { url: 'https://autobom.test/backlog' })

    let stagedDeliveryId = ''
    await runInTransaction(payload, async (req) => {
      const staged = await stageWebhookEventInTransaction(payload, req, { event: 'delivery.created', customerId: null, data: { probe: `${marker}-backlog` } })
      const mine = staged.events.find((event) => event.webhookId === backlogHook.id)
      stagedDeliveryId = mine?.deliveryId || ''
      created.deliveryIds.push(...staged.events.map((event) => event.deliveryId))
    })
    expect(stagedDeliveryId).not.toBe('')
    // 队列积压：记录登记后过了阈值还没轮到
    await getDbPool().query(`UPDATE webhook_deliveries SET updated_at = now() - interval '5 minutes' WHERE id = $1`, [stagedDeliveryId])

    // 兜底任务接手这条记录，HTTP 卡在半路（别的用例留下的超时记录不等这道闸）
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let sweepCalls = 0
    const sweepFetch: WebhookFetch = async (input) => {
      if (!String(input).includes('/backlog')) return { ok: true, status: 200, text: async () => 'ok' }
      sweepCalls += 1
      await gate
      return { ok: true, status: 200, text: async () => 'ok' }
    }
    const sweeping = recoverStaleWebhookDeliveries(payload, { staleAfterMs: 120_000, limit: 50, fetchImpl: sweepFetch })
    await expect.poll(() => sweepCalls, { timeout: 10_000 }).toBe(1)

    // 队列里的任务这时才轮到：同一条记录不能再被认领
    let queuedCalls = 0
    const queuedFetch: WebhookFetch = async () => {
      queuedCalls += 1
      return { ok: true, status: 200, text: async () => 'ok' }
    }
    let queued: Awaited<ReturnType<typeof deliverWebhookById>> | undefined
    try {
      queued = await deliverWebhookById(payload, stagedDeliveryId, { fetchImpl: queuedFetch })
      expect(queued).toMatchObject({ skipped: true, reason: 'already_claimed_or_settled' })
    } finally {
      release()
    }
    await sweeping

    expect(queuedCalls).toBe(0)
    const row = await getDbPool().query<{ status: string; attempts: number }>(
      'SELECT status::text AS status, attempts::int AS attempts FROM webhook_deliveries WHERE id = $1',
      [stagedDeliveryId],
    )
    expect(row.rows[0]).toMatchObject({ status: 'delivered', attempts: 1 })
  }, 20_000)

  it('批量重放跳过已被别的进程认领的超时记录；排队中或刚被认领的记录不能人工单条重发', async () => {
    const replayHook = await makeHook('replay-hook', ['delivery.created'], { url: 'https://autobom.test/replay' })

    const deliveryIdOf: Record<string, string> = {}
    await runInTransaction(payload, async (req) => {
      // 三次事件、同一个订阅：各得一条投递记录
      for (const probe of ['replay-first', 'replay-second', 'replay-fresh']) {
        const staged = await stageWebhookEventInTransaction(payload, req, { event: 'delivery.created', customerId: null, data: { probe: `${marker}-${probe}` } })
        created.deliveryIds.push(...staged.events.map((event) => event.deliveryId))
        deliveryIdOf[probe] = staged.events.find((event) => event.webhookId === replayHook.id)?.deliveryId || ''
      }
    })
    const racedId = deliveryIdOf['replay-first']
    const gatedId = deliveryIdOf['replay-second']
    const freshId = deliveryIdOf['replay-fresh']
    expect(racedId && gatedId && freshId).not.toBe('')
    // 前两条排队超过阈值，第三条刚登记。重放按登记时间倒序：先发 second、再发 first
    await getDbPool().query(`UPDATE webhook_deliveries SET updated_at = now() - interval '5 minutes' WHERE id = ANY($1::uuid[])`, [[racedId, gatedId]])

    const admin = await payload.create({
      collection: 'users',
      data: { email: `${marker}-replay-admin@autobom.test`, username: `${marker}-replay-admin`, password: 'TestPassword123!', role: await roleId(payload, 'admin'), status: 'active', _verified: true },
      overrideAccess: true,
    })
    created.userIds.push(String(admin.id))
    // 权限判断要读到角色：带出关系
    const actor = (await payload.findByID({ collection: 'users', id: admin.id, depth: 1, overrideAccess: true })) as never

    const probeOf = (init?: RequestInit) => {
      try {
        return String((JSON.parse(String(init?.body ?? '{}')) as { data?: { probe?: string } }).data?.probe || '')
      } catch {
        return ''
      }
    }
    // 重放先发 second，HTTP 卡在半路（别的用例留下的超时记录与本用例的 first 不等这道闸）
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let replayCalls = 0
    const replayFetch: WebhookFetch = async (_input, init) => {
      const probe = probeOf(init)
      if (probe.startsWith(marker)) replayCalls += 1
      if (probe.endsWith('-second')) await gate
      return { ok: true, status: 200, text: async () => 'ok' }
    }
    const replaying = replayFailedWebhookDeliveries(payload, { actor, webhookId: replayHook.id, sinceHours: 24, limit: 50, includeStalePending: true, fetchImpl: replayFetch })
    await expect.poll(() => replayCalls, { timeout: 10_000 }).toBe(1)

    let queuedCalls = 0
    const queuedFetch: WebhookFetch = async () => {
      queuedCalls += 1
      return { ok: true, status: 200, text: async () => 'ok' }
    }
    let singleCalls = 0
    const singleFetch: WebhookFetch = async () => {
      singleCalls += 1
      return { ok: true, status: 200, text: async () => 'ok' }
    }
    try {
      // 重放还卡在 second 上：队列里的任务这时把 first 认领并投递掉了
      await expect(deliverWebhookById(payload, racedId, { fetchImpl: queuedFetch })).resolves.toMatchObject({ skipped: false, status: 'delivered' })
      // 刚登记的那条还没超过阈值：人工单条重发被拒（409），也不外发
      await expect(retryWebhookDelivery(payload, { deliveryId: freshId, actor, fetchImpl: singleFetch })).rejects.toMatchObject({ status: 409 })
      expect(singleCalls).toBe(0)
    } finally {
      release()
    }
    const replayed = await replaying

    // first 已经被队列投递过：重放轮到它时只跳过，不再外发（second 由重放发一次，first 由队列发一次）
    expect(queuedCalls).toBe(1)
    expect(replayCalls).toBe(1)
    expect(replayed).toMatchObject({ total: 2, succeeded: 1, failed: 0, skipped: 1 })
    const rows = await getDbPool().query<{ id: string; status: string; attempts: number }>(
      'SELECT id::text AS id, status::text AS status, attempts::int AS attempts FROM webhook_deliveries WHERE id = ANY($1::uuid[])',
      [[racedId, gatedId, freshId]],
    )
    expect(rows.rows.find((row) => row.id === gatedId)).toMatchObject({ status: 'delivered', attempts: 1 })
    expect(rows.rows.find((row) => row.id === racedId)).toMatchObject({ status: 'delivered', attempts: 1 })
    // 刚登记的那条没人动过：仍在排队
    expect(rows.rows.find((row) => row.id === freshId)).toMatchObject({ status: 'pending', attempts: 0 })
  }, 20_000)
})
