import { randomUUID } from 'node:crypto'
import type { Job } from 'bullmq'
import type { Payload, PayloadRequest } from 'payload'
import type { PoolClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { getDbPool } from '@/lib/db/pool'
import { getPayloadClient } from '@/lib/payload'
import { deleteObject, putObject } from '@/lib/storage/objectStorage'
import { JSON_BOM_SOURCE_MIME } from '@/modules/conversion'
import { pushBomToOdoo, retryAutoSyncForJob, runAutoSyncForBom } from '@/modules/integrations'
import type { WebhookEventType } from '@/modules/platform'
import { processBomImport, type BomImportJobData } from '@/worker/importWorker'

import { lockTeardown } from '../helpers/teardownLock'
import { createJsonBomFixture } from '../helpers/webhookOutboxFixture'
import { roleId } from '../helpers/roles'

// v0.39.0 事件外箱收尾：剩余的三类业务事件也与业务写入同事务登记
// 1. 导入最终失败：任务置失败与失败事件同一个事务，事件写不进去时任务不记为失败、也不留事件；非最终的一次失败不发事件
// 2. 连接器同步成功：追溯台账、审计与完成事件同一个事务，事件写不进去时台账不落库、调用报错
// 3. 自动联动：任务摘要回写与失败事件同一个事务，事件写不进去时摘要不回写
// 4. 失败连接重试成功：不再发失败事件，只发完成事件
//
// 让事件登记按需失败一次（按事件类型），用来验证「事件写不进去 → 业务状态也不落库」
const controls = vi.hoisted(() => ({ failNextPayload: '', failNextPg: '' }))

vi.mock('@/modules/platform', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/modules/platform')>()
  return {
    ...actual,
    stageWebhookEventInTransaction: vi.fn(async (payload: Payload, req: PayloadRequest, input: { event: string }) => {
      if (controls.failNextPayload === input.event) {
        controls.failNextPayload = ''
        throw new Error('模拟：事件外箱写不进去')
      }
      return actual.stageWebhookEventInTransaction(payload, req, input as never)
    }),
    stageWebhookEventInPgTransaction: vi.fn(async (client: PoolClient, input: { event: string }) => {
      if (controls.failNextPg === input.event) {
        controls.failNextPg = ''
        throw new Error('模拟：事件外箱写不进去')
      }
      return actual.stageWebhookEventInPgTransaction(client, input as never)
    }),
  }
})

describe('v0.39.0：事件外箱收尾', () => {
  let payload: Payload
  const marker = `eoc-${randomUUID().slice(0, 8)}`
  const created = {
    userIds: [] as string[],
    roleIds: [] as string[],
    customerIds: [] as string[],
    bomFileIds: [] as string[],
    storedFileIds: [] as string[],
    materialIds: [] as string[],
    jobIds: [] as string[],
    connectionIds: [] as string[],
    webhookIds: [] as string[],
  }
  const objects: Array<{ bucket: string; storageKey: string }> = []

  const trackFixture = (fixture: Awaited<ReturnType<typeof createJsonBomFixture>>) => {
    created.userIds.push(...fixture.allUserIds)
    created.roleIds.push(...fixture.roleIds)
    created.customerIds.push(fixture.customerId)
    created.bomFileIds.push(fixture.bomFileId)
    created.storedFileIds.push(...fixture.storedFileIds)
    created.materialIds.push(fixture.materialId)
  }

  // 订阅一律绑定本用例的客户：并行的用例也在发同类事件，全局订阅会把它们的事件收进来。
  // mock:// 地址里带 fail 字样会被投递函数当成「模拟失败」，订阅名与地址都别用它
  const makeHook = async (suffix: string, events: WebhookEventType[], customerId: string) => {
    const hook = await payload.create({
      collection: 'webhooks',
      data: {
        name: `${marker}-${suffix}`,
        url: `mock://local/${suffix}`,
        signingSecret: `wh-secret-${suffix}`,
        events,
        customer: customerId,
        isActive: true,
      } as never,
      overrideAccess: true,
    })
    created.webhookIds.push(String(hook.id))
    return { id: String(hook.id), name: String(hook.name) }
  }

  // 某个订阅名下、事件类型匹配、data 满足条件的投递记录
  const deliveriesOf = async <T extends Record<string, unknown>>(hookName: string, event: string, matches: (data: T) => boolean) => {
    const { rows } = await getDbPool().query<{ id: string; status: string; body: Record<string, unknown> }>(
      `SELECT wd.id::text AS id, wd.status::text AS status, wd.request_body AS body
         FROM webhook_deliveries wd JOIN webhooks w ON w.id = wd.webhook_id
        WHERE w.name = $1 AND wd.event = $2
        ORDER BY wd.created_at ASC`,
      [hookName, event],
    )
    return rows.filter((row) => matches(((row.body as { data?: T }).data ?? {}) as T))
  }

  // 连接绑定本用例的客户：未绑定客户的连接对所有客户生效，并行的「一键同步」会把它算进总数
  const makeConnection = async (suffix: string, customerId: string) => {
    const conn = await payload.create({
      collection: 'integration-connections',
      data: { name: `${marker}-${suffix}`, type: 'odoo', mode: 'mock', baseUrl: 'mock://odoo.local', customer: customerId, isActive: true },
      overrideAccess: true,
    })
    created.connectionIds.push(String(conn.id))
    return String(conn.id)
  }

  let brokenCount = 0
  const brokenSource = async () => {
    brokenCount += 1
    // 直接造一个来源文件不是合法 BOM 的任务（JSON 里没有 rows）。存储键按文件名派生且有唯一约束，每次用不同的名字
    const filename = `${marker}-broken-${brokenCount}.json`
    const broken = await putObject({ type: 'bom', originalFilename: filename, buffer: Buffer.from('{"foo": 1}'), contentType: JSON_BOM_SOURCE_MIME })
    objects.push({ bucket: broken.bucket, storageKey: broken.storageKey })
    const storedFile = await payload.create({
      collection: 'stored-files',
      data: {
        filename: broken.filename,
        originalFilename: filename,
        mimeType: JSON_BOM_SOURCE_MIME,
        size: broken.size,
        sha256: broken.sha256,
        storageKey: broken.storageKey,
        bucket: broken.bucket,
        sourceType: 'bom',
      },
      overrideAccess: true,
    })
    created.storedFileIds.push(String(storedFile.id))
    const job = await payload.create({
      collection: 'import-jobs',
      data: {
        jobType: 'bom_import',
        sourceFile: String(storedFile.id),
        sourceHash: broken.sha256,
        status: 'queued',
        retryCount: 0,
        rollbackable: true,
        stagingStats: { customerId: created.customerIds[0] || null, source: 'int', inputFormat: 'json', versionLabel: `${marker}-BROKEN`, dedupeHash: broken.sha256 },
      },
      overrideAccess: true,
    })
    created.jobIds.push(String(job.id))
    return {
      jobId: String(job.id),
      jobData: {
        importJobId: String(job.id),
        storedFileId: String(storedFile.id),
        customerId: created.customerIds[0] || '',
        versionLabel: `${marker}-BROKEN`,
        bomSource: 'api-json',
      } satisfies BomImportJobData,
    }
  }

  const jobStatus = async (jobId: string) =>
    String((await getDbPool().query<{ status: string }>('SELECT status::text AS status FROM import_jobs WHERE id = $1', [jobId])).rows[0]?.status)

  beforeAll(async () => {
    payload = await getPayloadClient()
  }, 60_000)

  afterAll(async () => {
    // 并行的用例还在发同类事件：先把本用例的订阅停用，之后不再有新的投递记录挂上来
    if (created.webhookIds.length > 0) {
      await getDbPool().query('UPDATE webhooks SET is_active = false WHERE id = ANY($1::uuid[])', [created.webhookIds])
    }
    const client = await getDbPool().connect()
    // 停用之前已经匹配上的事件，仍可能在本事务「删投递记录」与「删订阅」两条之间插进来一条投递记录，
    // 删订阅时撞上非空外键：整段事务重来（重来时按当时的 ID 重新查）
    let stored: Array<{ bucket: string; storage_key?: string }> = []
    const purge = async (): Promise<boolean> => {
      await client.query('BEGIN')
      // 与其它并行用例文件的收尾事务排队执行，不让两边互相等对方锁住的通知行（成因见 helpers/teardownLock.ts）
      await lockTeardown(client)
      try {
        // 只清理本用例创建的数据：先查出具体 ID，再按 ID 删，放进一个事务
        const ids = async (sql: string, values: unknown[]) => (await client.query(sql, values)).rows.map((row: { id: string }) => row.id)
        const targets = [...created.bomFileIds, ...created.jobIds]
        const deliveries = await ids('SELECT id FROM webhook_deliveries WHERE webhook_id = ANY($1::uuid[])', [created.webhookIds])
        const outbox = await ids("SELECT id FROM job_outbox WHERE job_name = 'webhook-deliver' AND payload_data->>'deliveryId' = ANY($1::text[])", [deliveries])
        await client.query('DELETE FROM webhook_deliveries WHERE id = ANY($1::uuid[])', [deliveries])
        await client.query('DELETE FROM job_outbox WHERE id = ANY($1::uuid[])', [outbox])
        await client.query('DELETE FROM audit_logs WHERE target_id = ANY($1::text[]) OR actor_id = ANY($2::uuid[])', [[...targets, ...created.webhookIds], created.userIds])
        await client.query('DELETE FROM notifications WHERE target_id::text = ANY($1::text[])', [targets])
        await client.query('DELETE FROM external_links WHERE connection_id = ANY($1::uuid[]) OR local_id = ANY($2::text[])', [created.connectionIds, created.bomFileIds])
        await client.query('DELETE FROM integration_connections WHERE id = ANY($1::uuid[])', [created.connectionIds])
        await client.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [created.jobIds])
        const rowIds = await ids('SELECT id FROM bom_rows WHERE bom_file_id = ANY($1::uuid[])', [created.bomFileIds])
        const reviews = await ids('SELECT id FROM bom_row_reviews WHERE bom_row_id = ANY($1::uuid[])', [rowIds])
        const candidates = await ids('SELECT id FROM matching_candidates WHERE bom_row_id = ANY($1::uuid[])', [rowIds])
        const runs = await ids('SELECT id FROM matching_runs WHERE bom_file_id = ANY($1::uuid[])', [created.bomFileIds])
        const bomStored = await client.query<{ file_id: string }>('SELECT file_id FROM bom_files WHERE id = ANY($1::uuid[])', [created.bomFileIds])
        const allStored = [...new Set([...created.storedFileIds, ...bomStored.rows.map((r) => r.file_id)])]
        stored = (await client.query('SELECT bucket, storage_key FROM stored_files WHERE id = ANY($1::uuid[])', [allStored])).rows
        await client.query('DELETE FROM bom_row_reviews WHERE id = ANY($1::uuid[])', [reviews])
        await client.query('DELETE FROM matching_candidates WHERE id = ANY($1::uuid[])', [candidates])
        await client.query('DELETE FROM matching_runs WHERE id = ANY($1::uuid[])', [runs])
        await client.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [rowIds])
        await client.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [created.bomFileIds])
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
      for (const object of [...stored, ...objects] as Array<{ bucket: string; storage_key?: string; storageKey?: string }>) {
        const key = object.storage_key || object.storageKey
        if (key) await deleteObject(object.bucket, key).catch(() => undefined)
      }
    } finally {
      client.release()
    }
  })

  it('导入最终失败：任务置失败与失败事件同一个事务——事件写不进去时任务不记为失败；非最终的一次失败不发事件', async () => {
    const customer = await payload.create({ collection: 'customers', data: { name: `${marker} 失败客户`, code: `${marker.toUpperCase()}-FAIL`, status: 'active' }, overrideAccess: true })
    created.customerIds.push(String(customer.id))
    const { jobId, jobData } = await brokenSource()
    const hook = await makeHook('import-final-hook', ['bom.import.failed'], String(customer.id))

    // 第一次失败（共 3 次尝试）：任务记为失败，但不登记失败事件——队列会自动重试
    await expect(
      processBomImport({ data: jobData, attemptsMade: 0, opts: { attempts: 3 }, id: `${marker}-try-1` } as unknown as Job<BomImportJobData>),
    ).rejects.toThrow('没有 BOM 明细行')
    expect(await jobStatus(jobId)).toBe('failed')
    expect(await deliveriesOf(hook.name, 'bom.import.failed', (data) => data.jobId === jobId)).toHaveLength(0)

    // 最终的一次失败，但事件外箱写不进去：整个事务回滚，任务不能被单独记为「失败」
    await getDbPool().query(`UPDATE import_jobs SET status = 'running' WHERE id = $1`, [jobId])
    controls.failNextPayload = 'bom.import.failed'
    await expect(
      processBomImport({ data: jobData, attemptsMade: 2, opts: { attempts: 3 }, id: `${marker}-try-3` } as unknown as Job<BomImportJobData>),
    ).rejects.toThrow()
    expect(await jobStatus(jobId)).toBe('running')
    expect(await deliveriesOf(hook.name, 'bom.import.failed', (data) => data.jobId === jobId)).toHaveLength(0)

    // 再来一次：任务置失败与事件登记一起提交，事件经外箱投递
    await expect(
      processBomImport({ data: jobData, attemptsMade: 2, opts: { attempts: 3 }, id: `${marker}-try-4` } as unknown as Job<BomImportJobData>),
    ).rejects.toThrow()
    expect(await jobStatus(jobId)).toBe('failed')
    const delivered = await deliveriesOf(hook.name, 'bom.import.failed', (data) => data.jobId === jobId)
    expect(delivered).toHaveLength(1)
    expect(delivered[0]).toMatchObject({ status: 'delivered', body: { data: { attempt: 3, bomFileId: null } } })
  }, 60_000)

  it('连接器同步成功：追溯台账、审计与完成事件同一个事务——事件写不进去时台账不落库、调用报错；重跑后一起落库并投递', async () => {
    const fixture = await createJsonBomFixture(payload, { marker, label: 'connector' })
    trackFixture(fixture)
    const admin = await payload.create({
      collection: 'users',
      data: { email: `${marker}-admin@autobom.test`, username: `${marker}-admin`, password: 'TestPassword123!', role: await roleId(payload, 'admin'), status: 'active', _verified: true },
      overrideAccess: true,
    })
    created.userIds.push(String(admin.id))
    const actor = await payload.findByID({ collection: 'users', id: admin.id, depth: 1, overrideAccess: true })
    const connectionId = await makeConnection('odoo-mock', fixture.customerId)
    const hook = await makeHook('sync-completed-hook', ['integration.sync.completed'], fixture.customerId)
    const ledgerRows = async () =>
      Number(
        (
          await getDbPool().query<{ n: string }>('SELECT count(*)::text AS n FROM external_links WHERE connection_id = $1 AND local_id = $2', [connectionId, fixture.bomFileId])
        ).rows[0]?.n || 0,
      )
    const completedFor = () => deliveriesOf<{ connectionId?: string }>(hook.name, 'integration.sync.completed', (data) => data.connectionId === connectionId)

    // 事件写不进去：台账写入与审计一起回滚，调用以失败返回
    controls.failNextPayload = 'integration.sync.completed'
    await expect(pushBomToOdoo(payload, { connectionId, bomFileId: fixture.bomFileId, actor: actor as never })).rejects.toThrow('事件外箱写不进去')
    expect(await ledgerRows()).toBe(0)
    expect(await completedFor()).toHaveLength(0)

    const result = await pushBomToOdoo(payload, { connectionId, bomFileId: fixture.bomFileId, actor: actor as never })
    expect(await ledgerRows()).toBe(1)
    const delivered = await completedFor()
    expect(delivered).toHaveLength(1)
    expect(delivered[0]).toMatchObject({ status: 'delivered', body: { customerId: fixture.customerId, data: { externalBomId: result.externalBomId, trigger: 'manual' } } })
  }, 60_000)

  it('自动联动：任务摘要回写与失败事件同一个事务——事件写不进去时摘要不回写；写进去后摘要与事件一起落库', async () => {
    const fixture = await createJsonBomFixture(payload, { marker, label: 'autosync' })
    trackFixture(fixture)
    const { jobId } = await brokenSource()
    const hook = await makeHook('sync-error-hook', ['integration.sync.failed'], fixture.customerId)
    // 目标指向一个不存在的连接：直接失败，不联网
    const missingConnectionId = randomUUID()
    const run = () =>
      runAutoSyncForBom(payload, {
        bomFileId: fixture.bomFileId,
        importJobId: jobId,
        customerId: fixture.customerId,
        targets: [{ connectionId: missingConnectionId, source: 'connection', actorId: null }],
      })
    const summaryOf = async () =>
      (await getDbPool().query<{ auto: unknown }>("SELECT final_stats->'autoSync' AS auto FROM import_jobs WHERE id = $1", [jobId])).rows[0]?.auto
    const failedFor = () => deliveriesOf<{ importJobId?: string }>(hook.name, 'integration.sync.failed', (data) => data.importJobId === jobId)

    controls.failNextPg = 'integration.sync.failed'
    const first = await run()
    expect(first.summary).toMatchObject({ status: 'failed', failed: 1 })
    expect(await summaryOf()).toBeNull()
    expect(await failedFor()).toHaveLength(0)

    const second = await run()
    expect(second.summary).toMatchObject({ status: 'failed', failed: 1 })
    expect(await summaryOf()).toMatchObject({ status: 'failed', failed: 1 })
    const delivered = await failedFor()
    expect(delivered).toHaveLength(1)
    expect(delivered[0]).toMatchObject({ status: 'delivered', body: { data: { connectionId: missingConnectionId, trigger: 'auto' } } })
  }, 60_000)

  it('失败连接重试成功：不再发失败事件，只发完成事件，摘要回到已完成', async () => {
    const fixture = await createJsonBomFixture(payload, { marker, label: 'retry' })
    trackFixture(fixture)
    // 授权账号没有 bom.export：自动联动第一次必然失败；重试时由管理员身份执行
    const weakRole = await payload.create({
      collection: 'roles',
      data: { name: `事件外箱弱角色 ${marker}`, code: `eoc-${marker}`, permissions: ['bom.read'], dataScope: 'own', isSystem: false, status: 'active' },
      overrideAccess: true,
    })
    created.roleIds.push(String(weakRole.id))
    const weakUser = await payload.create({
      collection: 'users',
      data: { email: `${marker}-weak@autobom.test`, username: `${marker}-weak`, password: 'TestPassword123!', role: String(weakRole.id), status: 'active', _verified: true },
      overrideAccess: true,
    })
    created.userIds.push(String(weakUser.id))
    const admin = await payload.create({
      collection: 'users',
      data: { email: `${marker}-retry-admin@autobom.test`, username: `${marker}-retry-admin`, password: 'TestPassword123!', role: await roleId(payload, 'admin'), status: 'active', _verified: true },
      overrideAccess: true,
    })
    created.userIds.push(String(admin.id))
    const actor = await payload.findByID({ collection: 'users', id: admin.id, depth: 1, overrideAccess: true })
    const connectionId = await makeConnection('odoo-retry', fixture.customerId)
    const failedHook = await makeHook('retry-error-hook', ['integration.sync.failed'], fixture.customerId)
    const completedHook = await makeHook('retry-completed-hook', ['integration.sync.completed'], fixture.customerId)

    const job = await payload.create({
      collection: 'import-jobs',
      data: {
        jobType: 'bom_import',
        sourceFile: fixture.storedFileIds[0],
        sourceHash: `${marker}-retry`,
        status: 'completed',
        retryCount: 0,
        rollbackable: false,
        finalStats: { bomFile: fixture.bomFileId },
      },
      overrideAccess: true,
    })
    created.jobIds.push(String(job.id))
    const jobId = String(job.id)
    const bomFileId = fixture.bomFileId

    const first = await runAutoSyncForBom(payload, {
      bomFileId,
      importJobId: jobId,
      customerId: fixture.customerId,
      // 请求级目标（push_back）：不受连接级开关影响，连接级的目标在开关关闭时会被安静跳过
      targets: [{ connectionId, source: 'push_back', actorId: String(weakUser.id) }],
    })
    expect(first.summary).toMatchObject({ status: 'failed', failed: 1 })
    const failedCount = async () =>
      (await deliveriesOf<{ bomFileId?: string; connectionId?: string }>(failedHook.name, 'integration.sync.failed', (data) => data.bomFileId === bomFileId && data.connectionId === connectionId)).length
    const completedCount = async () =>
      (await deliveriesOf<{ bomFileId?: string; connectionId?: string }>(completedHook.name, 'integration.sync.completed', (data) => data.bomFileId === bomFileId && data.connectionId === connectionId)).length
    expect(await failedCount()).toBe(1)
    expect(await completedCount()).toBe(0)

    // 管理员重试：这次成功，失败事件不再发，只发完成事件
    const retried = await retryAutoSyncForJob(payload, { importJobId: jobId, actor: actor as never })
    expect(retried.summary).toMatchObject({ status: 'completed', succeeded: 1, failed: 0 })
    expect(await failedCount()).toBe(1)
    expect(await completedCount()).toBe(1)

    // 再重试一次：没有失败的连接可重试，直接 422，什么事件都不发
    await expect(retryAutoSyncForJob(payload, { importJobId: jobId, actor: actor as never })).rejects.toMatchObject({ status: 422 })
    expect(await failedCount()).toBe(1)
    expect(await completedCount()).toBe(1)
  }, 60_000)
})
