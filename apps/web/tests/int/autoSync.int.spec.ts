import { randomUUID } from 'node:crypto'
import type { Job } from 'bullmq'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Payload } from 'payload'

import { POST as postV1ConvertAsync } from '@/app/api/v1/convert/async/route'
import { POST as postV1OdooConvertAsync } from '@/app/api/v1/integrations/odoo/convert-bom/async/route'
import { GET as getV1Job } from '@/app/api/v1/jobs/[id]/route'
import { getDbPool } from '@/lib/db/pool'
import { getPayloadClient } from '@/lib/payload'
import { getExportQueue, getImportQueue } from '@/lib/queue/queues'
import { deleteObject } from '@/lib/storage/objectStorage'
import { AUTO_SYNC_JOB, autoSyncJobId, planAutoSyncForCompletedBom, runAutoSyncForBom, type AutoSyncJobData } from '@/modules/integrations'
import { createApiKey } from '@/modules/platform'
import { processBomImport, type BomImportJobData } from '@/worker/importWorker'

import { roleId } from '../helpers/roles'
import { lockTeardown } from '../helpers/teardownLock'

// 转化完成后的自动联动（v0.36.0）：
// 1. 连接上的 autoSyncOnComplete 开关由关变开时记录开启人与开启时间，后续修改其它字段不覆盖，关闭时清空
// 2. planAutoSyncForCompletedBom 过滤未开启 / 已停用 / 其它客户连接，并与请求级 pushBack 去重合并
// 3. processBomImport 完成时把任务状态与 auto-sync-bom 外箱记录写进同一个事务；runAutoSyncForBom 落追溯台账（trigger=auto）、
//    审计、通知（完成/失败）、Webhook（trigger=auto）并回写 import-jobs.finalStats.autoSync
// 4. 授权校验：开启人停用、失去 bom.export 权限、超出客户范围或缺失开启人时单目标失败且不阻断其余连接
// 5. Odoo 异步接口 pushBack：缺 deliveries:write → 403；缺 connectionId / 非 Odoo / 停用 / 跨客户 → 422；合法时 202 并触发自动回写

describe('转化完成后的自动联动（v0.36.0）', () => {
  let payload: Payload
  const marker = `as-${randomUUID().slice(0, 8)}`
  let adminUserId = ''
  let adminActor: Record<string, unknown> = {}
  let secondAdminId = ''
  let secondAdminActor: Record<string, unknown> = {}
  let restrictedUserId = ''
  let noExportUserId = ''
  let inactiveUserId = ''
  let customerId = ''
  let customerCode = ''
  let otherCustomerId = ''
  let materialPN = ''
  let fullKeyPlain = ''
  let writeOnlyKeyPlain = ''
  let hookName = ''

  const track = {
    customers: [] as string[],
    materials: [] as string[],
    users: [] as string[],
    roles: [] as string[],
    apiKeys: [] as string[],
    webhooks: [] as string[],
    connections: [] as string[],
    jobs: [] as string[],
    bomFiles: [] as string[],
    stored: [] as string[],
  }

  const postJson = (
    handler: (req: Request) => Promise<Response>,
    url: string,
    body: unknown,
    options: { key?: string; idempotencyKey?: string } = {},
  ) =>
    handler(
      new Request(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${options.key ?? fullKeyPlain}`,
          'Content-Type': 'application/json',
          ...(options.idempotencyKey ? { 'Idempotency-Key': options.idempotencyKey } : {}),
        },
        body: JSON.stringify(body),
      }),
    )

  const readJob = async (jobId: string) =>
    (
      await getV1Job(new Request(`http://localhost/api/v1/jobs/${jobId}`, { headers: { Authorization: `Bearer ${fullKeyPlain}` } }), {
        params: Promise.resolve({ id: jobId }),
      })
    ).json() as Promise<{
      data: {
        id: string
        status: string
        bomFileId: string | null
        autoSync: {
          status: string
          total: number
          succeeded: number
          failed: number
          results: Array<{ connectionId: string; provider: string; source: string; ok: boolean; externalKey?: string; error?: string }>
        } | null
      }
    }>

  const trackJobArtifacts = async (jobId: string, bomFileId: string | null) => {
    track.jobs.push(jobId)
    if (bomFileId) track.bomFiles.push(bomFileId)
    const job = await payload.findByID({ collection: 'import-jobs', id: jobId, depth: 0, overrideAccess: true })
    const sourceFileId = typeof job.sourceFile === 'object' && job.sourceFile ? String((job.sourceFile as { id: unknown }).id) : String(job.sourceFile || '')
    if (sourceFileId) track.stored.push(sourceFileId)
    const conversionFile = (job.finalStats as { conversionFile?: string } | null)?.conversionFile
    if (conversionFile) track.stored.push(String(conversionFile))
  }

  const runImportFromOutbox = async (jobId: string) => {
    const outbox = await getDbPool().query<{ job_name: string; job_id: string; payload_data: BomImportJobData }>(
      `SELECT job_name, job_id, payload_data FROM job_outbox
        WHERE job_name = 'bom-import' AND payload_data->>'importJobId' = $1
        ORDER BY created_at DESC LIMIT 1`,
      [jobId],
    )
    expect(outbox.rows[0]?.job_name).toBe('bom-import')
    return processBomImport({
      data: outbox.rows[0].payload_data,
      attemptsMade: 0,
      opts: { attempts: 3 },
      id: outbox.rows[0].job_id,
    } as unknown as Job<BomImportJobData>)
  }

  const findDelivery = async (event: string, match: (data: Record<string, unknown>) => boolean, maxAttempts = 40) => {
    type Delivery = { id: string; status: string; request_body: Record<string, unknown> }
    let inFlight: Delivery | undefined
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const { rows } = await getDbPool().query<Delivery>(
        `SELECT wd.id, wd.status::text AS status, wd.request_body
           FROM webhook_deliveries wd
           JOIN webhooks w ON w.id = wd.webhook_id
          WHERE w.name = $1 AND wd.event = $2
          ORDER BY wd.created_at DESC`,
        [hookName, event],
      )
      const hits = rows.filter((row) => match((row.request_body as { data?: Record<string, unknown> }).data || {}))
      const settled = hits.find((row) => row.status !== 'pending')
      if (settled) return settled
      inFlight = hits[0]
      await new Promise((resolve) => setTimeout(resolve, 60))
    }
    return inFlight
  }

  beforeAll(async () => {
    payload = await getPayloadClient()
    const adminRoleId = await roleId(payload, 'admin')
    const createUser = async (email: string, username: string, role: string, extra: Record<string, unknown> = {}) => {
      const created = await payload.create({
        collection: 'users',
        data: { email, username, password: 'AutoSync@Test123', role, status: 'active', _verified: true, ...extra } as never,
        overrideAccess: true,
      })
      track.users.push(String(created.id))
      return created
    }

    const admin = await createUser(`${marker}-admin@autobom.test`, `${marker}-admin`, adminRoleId)
    adminUserId = String(admin.id)
    adminActor = (await payload.findByID({ collection: 'users', id: adminUserId, depth: 1, overrideAccess: true })) as unknown as Record<string, unknown>

    const admin2 = await createUser(`${marker}-admin2@autobom.test`, `${marker}-admin2`, adminRoleId)
    secondAdminId = String(admin2.id)
    secondAdminActor = (await payload.findByID({ collection: 'users', id: secondAdminId, depth: 1, overrideAccess: true })) as unknown as Record<string, unknown>

    customerCode = `${marker.toUpperCase()}-CUST`
    const customer = await payload.create({
      collection: 'customers',
      data: { name: `${marker} 自动联动客户`, code: customerCode, status: 'active' },
      overrideAccess: true,
    })
    customerId = String(customer.id)
    track.customers.push(customerId)

    const otherCustomer = await payload.create({
      collection: 'customers',
      data: { name: `${marker} 其它客户`, code: `${marker.toUpperCase()}-OTHER`, status: 'active' },
      overrideAccess: true,
    })
    otherCustomerId = String(otherCustomer.id)
    track.customers.push(otherCustomerId)

    // 三个用于负向授权测试的账号：1) 无 bom.export 权限 2) 有 bom.export 但只能访问其它客户 3) 已停用
    const noExportRole = await payload.create({
      collection: 'roles',
      data: {
        name: `${marker}-no-export`,
        code: `as_${marker.slice(3)}_no_export`,
        dataScope: 'all',
        permissions: ['bom.read'],
        status: 'active',
      } as never,
      overrideAccess: true,
    })
    track.roles.push(String(noExportRole.id))
    const noExportUser = await createUser(`${marker}-noexport@autobom.test`, `${marker}-noexport`, String(noExportRole.id))
    noExportUserId = String(noExportUser.id)

    const scopedRole = await payload.create({
      collection: 'roles',
      data: {
        name: `${marker}-scoped`,
        code: `as_${marker.slice(3)}_scoped`,
        dataScope: 'customers',
        permissions: ['bom.read', 'bom.export'],
        status: 'active',
      } as never,
      overrideAccess: true,
    })
    track.roles.push(String(scopedRole.id))
    const restrictedUser = await createUser(`${marker}-scoped@autobom.test`, `${marker}-scoped`, String(scopedRole.id), {
      accessibleCustomers: [otherCustomerId],
    })
    restrictedUserId = String(restrictedUser.id)

    const inactiveUser = await createUser(`${marker}-inactive@autobom.test`, `${marker}-inactive`, adminRoleId, { status: 'disabled' })
    inactiveUserId = String(inactiveUser.id)

    materialPN = `${marker.toUpperCase()}-RC0603FR-0710KL`
    const material = await payload.create({
      collection: 'materials',
      data: {
        materialCode: `${marker.toUpperCase()}-R10K`,
        normalizedName: `${marker} 贴片电阻 10K 1% 0603`,
        category: '电阻',
        manufacturer: 'YAGEO',
        manufacturerPN: materialPN,
        defaultPackage: '0603',
        lifecycleStatus: 'active',
        isActive: true,
      },
      overrideAccess: true,
    })
    track.materials.push(String(material.id))

    const fullKey = await createApiKey(payload, {
      name: `${marker}-FullKey`,
      scopes: ['boms:read', 'boms:write', 'deliveries:write', 'materials:read'],
      ownerId: adminUserId,
      allowedCustomers: [customerId],
      rateLimitPerMinute: 300,
      actor: adminActor as never,
    })
    track.apiKeys.push(fullKey.id)
    fullKeyPlain = fullKey.plainTextKey

    const writeOnlyKey = await createApiKey(payload, {
      name: `${marker}-WriteOnlyKey`,
      scopes: ['boms:read', 'boms:write'],
      ownerId: adminUserId,
      allowedCustomers: [customerId],
      rateLimitPerMinute: 300,
      actor: adminActor as never,
    })
    track.apiKeys.push(writeOnlyKey.id)
    writeOnlyKeyPlain = writeOnlyKey.plainTextKey

    hookName = `${marker}-sync-events`
    const hook = await payload.create({
      collection: 'webhooks',
      data: {
        name: hookName,
        url: 'mock://local/auto-sync-events',
        signingSecret: 'wh-secret-auto-sync',
        events: ['integration.sync.completed', 'integration.sync.failed'],
        customer: customerId,
        isActive: true,
        maxRetries: 1,
        timeoutMs: 3000,
      },
      overrideAccess: true,
    })
    track.webhooks.push(String(hook.id))
  }, 60_000)

  afterAll(async () => {
    const client = await getDbPool().connect()
    try {
      await client.query('BEGIN')
      // 与其它并行用例文件的收尾事务排队执行，不让两边互相等对方锁住的通知行（成因见 helpers/teardownLock.ts）
      await lockTeardown(client)
      const ids = async (sql: string, values: unknown[]) => (await client.query(sql, values)).rows.map((row: { id: string }) => row.id)
      // 补收中途失败可能漏记的本客户 BOM 与任务
      const extraBoms = await ids('SELECT id FROM bom_files WHERE customer_id = ANY($1::uuid[])', [track.customers])
      const allBoms = [...new Set([...track.bomFiles, ...extraBoms])]
      const extraJobs = await ids(
        `SELECT id FROM import_jobs WHERE staging_stats->>'customerId' = ANY($1::text[])`,
        [track.customers],
      )
      const allJobs = [...new Set([...track.jobs, ...extraJobs])]
      const staging = await ids('SELECT id FROM staging_bom_rows WHERE import_job_id = ANY($1::uuid[])', [allJobs])
      const rows = await ids('SELECT id FROM bom_rows WHERE bom_file_id = ANY($1::uuid[])', [allBoms])
      const candidates = await ids('SELECT id FROM matching_candidates WHERE bom_row_id = ANY($1::uuid[])', [rows])
      const runs = await ids('SELECT id FROM matching_runs WHERE bom_file_id = ANY($1::uuid[])', [allBoms])
      const extraStored = await client.query<{ file_id: string }>('SELECT file_id FROM bom_files WHERE id = ANY($1::uuid[])', [allBoms])
      for (const row of extraStored.rows) if (row.file_id) track.stored.push(row.file_id)
      const jobStored = await client.query<{ source_file_id: string | null }>('SELECT source_file_id FROM import_jobs WHERE id = ANY($1::uuid[])', [allJobs])
      for (const row of jobStored.rows) if (row.source_file_id) track.stored.push(row.source_file_id)

      const storedObjects = (
        await client.query('SELECT bucket, storage_key FROM stored_files WHERE id = ANY($1::uuid[])', [[...new Set(track.stored)]])
      ).rows
      const queueJobs = (
        await client.query<{ queue_name: string; job_id: string }>(
          `SELECT queue_name, job_id FROM job_outbox
            WHERE payload_data->>'importJobId' = ANY($1::text[])
               OR payload_data->>'bomFileId' = ANY($2::text[])`,
          [allJobs, allBoms],
        )
      ).rows
      const targets = [...allJobs, ...allBoms, ...track.users, ...track.customers, ...track.connections]

      await client.query('DELETE FROM external_links WHERE connection_id = ANY($1::uuid[]) OR local_id = ANY($2::text[])', [track.connections, allBoms])
      await client.query('DELETE FROM notifications WHERE target_id::text = ANY($1::text[]) OR recipient_id = ANY($2::uuid[])', [[...allBoms, ...allJobs], track.users])
      await client.query('DELETE FROM webhook_deliveries WHERE webhook_id = ANY($1::uuid[])', [track.webhooks])
      await client.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [track.users, targets])
      await client.query('DELETE FROM matching_candidates WHERE id = ANY($1::uuid[])', [candidates])
      await client.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [rows])
      await client.query('DELETE FROM matching_runs WHERE id = ANY($1::uuid[])', [runs])
      await client.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [allBoms])
      await client.query('DELETE FROM staging_bom_rows WHERE id = ANY($1::uuid[])', [staging])
      await client.query(
        `DELETE FROM job_outbox
          WHERE payload_data->>'importJobId' = ANY($1::text[])
             OR payload_data->>'bomFileId' = ANY($2::text[])`,
        [allJobs, allBoms],
      )
      await client.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [allJobs])
      await client.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [[...new Set(track.stored)]])
      await client.query('DELETE FROM integration_connections WHERE id = ANY($1::uuid[])', [track.connections])
      await client.query('DELETE FROM webhooks WHERE id = ANY($1::uuid[])', [track.webhooks])
      await client.query('DELETE FROM api_usage_daily WHERE key_id = ANY($1::uuid[])', [track.apiKeys])
      await client.query('DELETE FROM api_keys WHERE id = ANY($1::uuid[])', [track.apiKeys])
      await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [track.users])
      await client.query('DELETE FROM roles WHERE id = ANY($1::uuid[])', [track.roles])
      await client.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [track.materials])
      await client.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [track.customers])
      await client.query('COMMIT')

      for (const object of storedObjects as Array<{ bucket: string; storage_key: string }>) {
        await deleteObject(object.bucket, object.storage_key).catch(() => undefined)
      }
      for (const qj of queueJobs) {
        try {
          const q = qj.queue_name === 'export-queue' ? getExportQueue() : getImportQueue()
          await q.remove(qj.job_id).catch(() => false)
        } catch {
          // Redis 不可用时跳过
        }
      }
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  })

  it('连接上的 autoSyncOnComplete 钩子：关→开记开启人，改其它字段不覆盖，开→关清空', async () => {
    const conn = await payload.create({
      collection: 'integration-connections',
      data: {
        name: `${marker}-HookOdoo`,
        type: 'odoo',
        mode: 'mock',
        baseUrl: 'mock://odoo-hook',
        customer: customerId,
        isActive: true,
        autoSyncOnComplete: false,
      },
      user: adminActor,
      overrideAccess: false,
    })
    track.connections.push(String(conn.id))
    expect(conn.autoSyncOnComplete).toBe(false)
    expect(conn.autoSyncEnabledBy).toBeFalsy()
    expect(conn.autoSyncEnabledAt).toBeFalsy()

    // 关 → 开：记录第一位管理员
    const turnedOn = await payload.update({
      collection: 'integration-connections',
      id: conn.id,
      data: { autoSyncOnComplete: true },
      user: adminActor,
      overrideAccess: false,
    })
    const enabledById =
      typeof turnedOn.autoSyncEnabledBy === 'object' && turnedOn.autoSyncEnabledBy
        ? String(turnedOn.autoSyncEnabledBy.id)
        : String(turnedOn.autoSyncEnabledBy || '')
    expect(enabledById).toBe(adminUserId)
    expect(turnedOn.autoSyncEnabledAt).toBeTruthy()
    const firstEnabledAt = turnedOn.autoSyncEnabledAt

    // 另一位管理员改连接名称，开关保持开启：不能覆盖原开启人与开启时间
    const editedByOther = await payload.update({
      collection: 'integration-connections',
      id: conn.id,
      data: { name: `${marker}-HookOdoo-Renamed` },
      user: secondAdminActor,
      overrideAccess: false,
    })
    const stillById =
      typeof editedByOther.autoSyncEnabledBy === 'object' && editedByOther.autoSyncEnabledBy
        ? String(editedByOther.autoSyncEnabledBy.id)
        : String(editedByOther.autoSyncEnabledBy || '')
    expect(stillById).toBe(adminUserId)
    expect(editedByOther.autoSyncEnabledAt).toBe(firstEnabledAt)

    // 开 → 关：一并清空开启人与开启时间
    const turnedOff = await payload.update({
      collection: 'integration-connections',
      id: conn.id,
      data: { autoSyncOnComplete: false },
      user: secondAdminActor,
      overrideAccess: false,
    })
    expect(turnedOff.autoSyncOnComplete).toBe(false)
    expect(turnedOff.autoSyncEnabledBy).toBeFalsy()
    expect(turnedOff.autoSyncEnabledAt).toBeFalsy()
  })

  it('连接级自动同步：转化完成后经事务外箱入队，执行落追溯（trigger=auto）、审计、通知与任务摘要', async () => {
    // 建 5 条连接，验证规划过滤：
    // 1. 当前客户 Odoo + 开关开（命中）
    // 2. 当前客户 Jira + 开关开（命中）
    // 3. 当前客户 Confluence + 开关关（不命中）
    // 4. 当前客户 Odoo + 已停用 + 开关开（不命中）
    // 5. 其它客户 Odoo + 开关开（不命中）
    const odooOn = await payload.create({
      collection: 'integration-connections',
      data: { name: `${marker}-OdooAuto`, type: 'odoo', mode: 'mock', baseUrl: 'mock://odoo-auto', customer: customerId, isActive: true, autoSyncOnComplete: true },
      user: adminActor,
      overrideAccess: false,
    })
    const jiraOn = await payload.create({
      collection: 'integration-connections',
      data: { name: `${marker}-JiraAuto`, type: 'jira', mode: 'mock', baseUrl: 'mock://jira-auto', config: { projectKey: 'AUTO' }, customer: customerId, isActive: true, autoSyncOnComplete: true },
      user: adminActor,
      overrideAccess: false,
    })
    const confOff = await payload.create({
      collection: 'integration-connections',
      data: { name: `${marker}-ConfOff`, type: 'confluence', mode: 'mock', baseUrl: 'mock://conf-off', customer: customerId, isActive: true, autoSyncOnComplete: false },
      user: adminActor,
      overrideAccess: false,
    })
    const odooDisabled = await payload.create({
      collection: 'integration-connections',
      data: { name: `${marker}-OdooOff`, type: 'odoo', mode: 'mock', baseUrl: 'mock://odoo-off', customer: customerId, isActive: false, autoSyncOnComplete: true },
      user: adminActor,
      overrideAccess: false,
    })
    const otherCustOdoo = await payload.create({
      collection: 'integration-connections',
      data: { name: `${marker}-OtherOdoo`, type: 'odoo', mode: 'mock', baseUrl: 'mock://odoo-other', customer: otherCustomerId, isActive: true, autoSyncOnComplete: true },
      user: adminActor,
      overrideAccess: false,
    })
    track.connections.push(String(odooOn.id), String(jiraOn.id), String(confOff.id), String(odooDisabled.id), String(otherCustOdoo.id))

    const planned = await planAutoSyncForCompletedBom(payload, { customerId })
    const plannedIds = planned.map((t) => t.connectionId)
    expect(plannedIds).toContain(String(odooOn.id))
    expect(plannedIds).toContain(String(jiraOn.id))
    expect(plannedIds).not.toContain(String(confOff.id))
    expect(plannedIds).not.toContain(String(odooDisabled.id))
    expect(plannedIds).not.toContain(String(otherCustOdoo.id))

    // 提交异步 JSON 转化并运行导入 Worker
    const acceptRes = await postJson(
      postV1ConvertAsync,
      'http://localhost/api/v1/convert/async',
      {
        customerCode,
        versionLabel: `${marker}-AutoSync-V1`,
        rows: [
          { rowNo: 1, refdes: 'R1', manufacturerPN: materialPN, description: '10K 0603', qty: 2 },
          { rowNo: 2, refdes: 'U9', description: '未知芯片待补库', qty: 1 },
        ],
      },
      { idempotencyKey: `${marker}-conn-auto` },
    )
    expect(acceptRes.status).toBe(202)
    const { data: accepted } = (await acceptRes.json()) as { data: { jobId: string } }
    const importRes = await runImportFromOutbox(accepted.jobId)
    await trackJobArtifacts(accepted.jobId, importRes.bomFileId)

    // 导入完成的同时，auto-sync-bom 已写进事务外箱（export-queue）且任务状态里的 autoSync 先置为 queued
    const jobBeforeSync = await readJob(accepted.jobId)
    expect(jobBeforeSync.data.status).toBe('completed')
    expect(jobBeforeSync.data.autoSync?.status).toBe('queued')
    expect(jobBeforeSync.data.autoSync?.total).toBeGreaterThanOrEqual(2)

    const outboxRow = await getDbPool().query<{ queue_name: string; job_name: string; job_id: string; payload_data: AutoSyncJobData }>(
      `SELECT queue_name, job_name, job_id, payload_data FROM job_outbox
        WHERE job_name = $1 AND payload_data->>'bomFileId' = $2
        ORDER BY created_at DESC LIMIT 1`,
      [AUTO_SYNC_JOB, importRes.bomFileId],
    )
    expect(outboxRow.rows[0]?.queue_name).toBe('export-queue')
    expect(outboxRow.rows[0]?.job_id).toBe(autoSyncJobId(importRes.bomFileId))

    // 执行自动联动处理
    const syncRun = await runAutoSyncForBom(payload, outboxRow.rows[0].payload_data)
    expect(syncRun.skipped).toBe(false)
    expect(syncRun.summary?.status).toBe('completed')
    expect(syncRun.summary?.failed).toBe(0)
    expect(syncRun.summary?.results.map((r) => r.connectionId)).toEqual(expect.arrayContaining([String(odooOn.id), String(jiraOn.id)]))

    // GET /api/v1/jobs/{id} 反映完成状态
    const jobAfterSync = await readJob(accepted.jobId)
    expect(jobAfterSync.data.autoSync?.status).toBe('completed')
    expect(jobAfterSync.data.autoSync?.succeeded).toBe(syncRun.summary?.total)

    // 外部追溯台账带 trigger = 'auto'，未开启开关的连接没有写入
    const links = await payload.find({
      collection: 'external-links',
      where: { and: [{ localCollection: { equals: 'bom-files' } }, { localId: { equals: importRes.bomFileId } }] },
      depth: 0,
      overrideAccess: true,
    })
    expect(links.docs.length).toBeGreaterThanOrEqual(2)
    for (const link of links.docs) {
      const meta = (link.metadata || {}) as { trigger?: string }
      expect(meta.trigger).toBe('auto')
    }
    expect(links.docs.some((l) => String(l.connection) === String(confOff.id))).toBe(false)

    // 审计日志记录了 sync_external_auto
    const audits = await payload.find({
      collection: 'audit-logs',
      where: { and: [{ action: { equals: 'sync_external_auto' } }, { targetId: { equals: importRes.bomFileId } }] },
      depth: 0,
      overrideAccess: true,
    })
    expect(audits.totalDocs).toBe(1)

    // 站内通知发给开启人
    const notifs = await payload.find({
      collection: 'notifications',
      where: { and: [{ kind: { equals: 'external_sync_completed' } }, { targetId: { equals: importRes.bomFileId } }] },
      depth: 0,
      overrideAccess: true,
    })
    expect(notifs.totalDocs).toBeGreaterThanOrEqual(1)

    // 出站 Webhook 带 trigger = 'auto'
    const delivery = await findDelivery(
      'integration.sync.completed',
      (data) => data.bomFileId === importRes.bomFileId && data.provider === 'odoo' && data.trigger === 'auto',
    )
    expect(delivery?.status).toBe('delivered')

    // 幂等验证：再次运行同一个 auto-sync 任务，外部连接原地更新（action=updated），追溯台账不重复
    const secondRun = await runAutoSyncForBom(payload, outboxRow.rows[0].payload_data)
    expect(secondRun.summary?.results.every((r) => r.ok && r.action === 'updated')).toBe(true)

    // 收尾关掉这两个连接级开关，以免影响后续专门测 pushBack 的用例
    await payload.update({ collection: 'integration-connections', id: odooOn.id, data: { autoSyncOnComplete: false }, user: adminActor, overrideAccess: false })
    await payload.update({ collection: 'integration-connections', id: jiraOn.id, data: { autoSyncOnComplete: false }, user: adminActor, overrideAccess: false })
  }, 120_000)

  it('Odoo 异步接口 pushBack：作用域/参数拦截，合法时转化完成后自动回写 Odoo', async () => {
    const odooTarget = await payload.create({
      collection: 'integration-connections',
      data: { name: `${marker}-OdooPushBack`, type: 'odoo', mode: 'mock', baseUrl: 'mock://odoo-pb', customer: customerId, isActive: true, autoSyncOnComplete: false },
      user: adminActor,
      overrideAccess: false,
    })
    const jiraConn = await payload.create({
      collection: 'integration-connections',
      data: { name: `${marker}-NotOdoo`, type: 'jira', mode: 'mock', baseUrl: 'mock://jira-pb', customer: customerId, isActive: true },
      user: adminActor,
      overrideAccess: false,
    })
    const otherCustOdoo = await payload.create({
      collection: 'integration-connections',
      data: { name: `${marker}-OtherCustOdooPB`, type: 'odoo', mode: 'mock', baseUrl: 'mock://odoo-pb-other', customer: otherCustomerId, isActive: true },
      user: adminActor,
      overrideAccess: false,
    })
    track.connections.push(String(odooTarget.id), String(jiraConn.id), String(otherCustOdoo.id))

    const odooBom = {
      bom_code: `${marker}-PB-BOM`,
      product_code: `${marker}-PB-PROD`,
      product_name: '自动回写主板',
      lines: [{ line_id: 101, manufacturer_pn: materialPN, description: '10K 0603', product_qty: 4, refdes: 'R1,R2' }],
    }

    // 1. 只有 boms:write 缺 deliveries:write → 403
    const noScope = await postJson(
      postV1OdooConvertAsync,
      'http://localhost/api/v1/integrations/odoo/convert-bom/async',
      { customerCode, pushBack: true, connectionId: String(odooTarget.id), bom: odooBom },
      { key: writeOnlyKeyPlain },
    )
    expect(noScope.status).toBe(403)

    // 2. 开启 pushBack 但没给 connectionId → 422
    const missingConn = await postJson(
      postV1OdooConvertAsync,
      'http://localhost/api/v1/integrations/odoo/convert-bom/async',
      { customerCode, pushBack: true, bom: odooBom },
    )
    expect(missingConn.status).toBe(422)

    // 3. connectionId 指向 Jira 连接 → 422
    const wrongType = await postJson(
      postV1OdooConvertAsync,
      'http://localhost/api/v1/integrations/odoo/convert-bom/async',
      { customerCode, pushBack: true, connectionId: String(jiraConn.id), bom: odooBom },
    )
    expect(wrongType.status).toBe(422)

    // 4. connectionId 限定了其它客户 → 422
    const wrongCust = await postJson(
      postV1OdooConvertAsync,
      'http://localhost/api/v1/integrations/odoo/convert-bom/async',
      { customerCode, pushBack: true, connectionId: String(otherCustOdoo.id), bom: odooBom },
    )
    expect(wrongCust.status).toBe(422)

    // 5. 合法请求 → 202，完成后外箱里有 auto-sync-bom（source=push_back）
    const okRes = await postJson(
      postV1OdooConvertAsync,
      'http://localhost/api/v1/integrations/odoo/convert-bom/async',
      { customerCode, pushBack: true, connectionId: String(odooTarget.id), bom: odooBom },
      { idempotencyKey: `${marker}-pb-ok` },
    )
    expect(okRes.status).toBe(202)
    const { data: accepted } = (await okRes.json()) as { data: { jobId: string } }

    const importRes = await runImportFromOutbox(accepted.jobId)
    await trackJobArtifacts(accepted.jobId, importRes.bomFileId)

    const outboxRow = await getDbPool().query<{ payload_data: AutoSyncJobData }>(
      `SELECT payload_data FROM job_outbox
        WHERE job_name = $1 AND payload_data->>'bomFileId' = $2
        ORDER BY created_at DESC LIMIT 1`,
      [AUTO_SYNC_JOB, importRes.bomFileId],
    )
    expect(outboxRow.rows[0]?.payload_data.targets).toEqual([
      { connectionId: String(odooTarget.id), source: 'push_back', actorId: adminUserId },
    ])

    const syncRes = await runAutoSyncForBom(payload, outboxRow.rows[0].payload_data)
    expect(syncRes.summary?.status).toBe('completed')
    expect(syncRes.summary?.results[0]?.ok).toBe(true)
    expect(syncRes.summary?.results[0]?.source).toBe('push_back')

    const jobView = await readJob(accepted.jobId)
    expect(jobView.data.autoSync?.status).toBe('completed')
    expect(jobView.data.autoSync?.results[0]?.externalKey).toContain('mock-odoo-bom-')
  }, 120_000)

  it('授权失效与部分失败：开启人停用 / 无导出权 / 跨客户单目标失败，其余有效目标照常完成并通知失败', async () => {
    const validConn = await payload.create({
      collection: 'integration-connections',
      data: { name: `${marker}-ValidConf`, type: 'confluence', mode: 'mock', baseUrl: 'mock://conf-ok', customer: customerId, isActive: true, autoSyncOnComplete: true },
      user: adminActor,
      overrideAccess: false,
    })
    const inactiveEnablerConn = await payload.create({
      collection: 'integration-connections',
      data: { name: `${marker}-InactiveEnabler`, type: 'odoo', mode: 'mock', baseUrl: 'mock://odoo-inact', customer: customerId, isActive: true, autoSyncOnComplete: true },
      user: adminActor,
      overrideAccess: false,
    })
    const noExportConn = await payload.create({
      collection: 'integration-connections',
      data: { name: `${marker}-NoExportEnabler`, type: 'jira', mode: 'mock', baseUrl: 'mock://jira-noexp', customer: customerId, isActive: true, autoSyncOnComplete: true },
      user: adminActor,
      overrideAccess: false,
    })
    const outOfScopeConn = await payload.create({
      collection: 'integration-connections',
      data: { name: `${marker}-OutOfScopeEnabler`, type: 'odoo', mode: 'mock', baseUrl: 'mock://odoo-scope', customer: customerId, isActive: true, autoSyncOnComplete: true },
      user: adminActor,
      overrideAccess: false,
    })
    const turnedOffLaterConn = await payload.create({
      collection: 'integration-connections',
      data: { name: `${marker}-TurnedOffLater`, type: 'jira', mode: 'mock', baseUrl: 'mock://jira-off', customer: customerId, isActive: true, autoSyncOnComplete: false },
      user: adminActor,
      overrideAccess: false,
    })
    track.connections.push(
      String(validConn.id),
      String(inactiveEnablerConn.id),
      String(noExportConn.id),
      String(outOfScopeConn.id),
      String(turnedOffLaterConn.id),
    )

    // 先跑一次普通异步转化拿到一份真实 BOM 与导入任务
    await payload.update({ collection: 'integration-connections', id: validConn.id, data: { autoSyncOnComplete: false }, user: adminActor, overrideAccess: false })
    await payload.update({ collection: 'integration-connections', id: inactiveEnablerConn.id, data: { autoSyncOnComplete: false }, user: adminActor, overrideAccess: false })
    await payload.update({ collection: 'integration-connections', id: noExportConn.id, data: { autoSyncOnComplete: false }, user: adminActor, overrideAccess: false })
    await payload.update({ collection: 'integration-connections', id: outOfScopeConn.id, data: { autoSyncOnComplete: false }, user: adminActor, overrideAccess: false })

    const acceptRes = await postJson(
      postV1ConvertAsync,
      'http://localhost/api/v1/convert/async',
      {
        customerCode,
        versionLabel: `${marker}-PartialFail-V1`,
        rows: [{ rowNo: 1, refdes: 'R1', manufacturerPN: materialPN, description: '10K 0603', qty: 1 }],
      },
      { idempotencyKey: `${marker}-partial-fail` },
    )
    expect(acceptRes.status).toBe(202)
    const { data: accepted } = (await acceptRes.json()) as { data: { jobId: string } }
    const importRes = await runImportFromOutbox(accepted.jobId)
    await trackJobArtifacts(accepted.jobId, importRes.bomFileId)

    // 把 4 条目标重新设为开启，唯独 turnedOffLaterConn 保持关闭（模拟排队期间管理员关掉开关）
    for (const id of [validConn.id, inactiveEnablerConn.id, noExportConn.id, outOfScopeConn.id]) {
      await payload.update({ collection: 'integration-connections', id, data: { autoSyncOnComplete: true }, user: adminActor, overrideAccess: false })
    }

    const res = await runAutoSyncForBom(payload, {
      bomFileId: importRes.bomFileId,
      importJobId: accepted.jobId,
      customerId,
      triggeredBy: adminUserId,
      targets: [
        { connectionId: String(validConn.id), source: 'connection', actorId: adminUserId },
        { connectionId: String(inactiveEnablerConn.id), source: 'connection', actorId: inactiveUserId },
        { connectionId: String(noExportConn.id), source: 'connection', actorId: noExportUserId },
        { connectionId: String(outOfScopeConn.id), source: 'connection', actorId: restrictedUserId },
        // 排队期间被关闭：应安静跳过，不计入失败也不执行
        { connectionId: String(turnedOffLaterConn.id), source: 'connection', actorId: adminUserId },
      ],
    })

    expect(res.skipped).toBe(false)
    expect(res.summary?.status).toBe('partial')
    expect(res.summary?.total).toBe(4)
    expect(res.summary?.succeeded).toBe(1)
    expect(res.summary?.failed).toBe(3)

    const byConn = new Map(res.summary!.results.map((r) => [r.connectionId, r]))
    expect(byConn.get(String(validConn.id))?.ok).toBe(true)
    expect(byConn.get(String(inactiveEnablerConn.id))?.error).toContain('停用')
    expect(byConn.get(String(noExportConn.id))?.error).toContain('导出')
    expect(byConn.get(String(outOfScopeConn.id))?.error).toContain('无权访问该客户')
    expect(byConn.has(String(turnedOffLaterConn.id))).toBe(false)

    // 失败通知发给相关人
    const failNotifs = await payload.find({
      collection: 'notifications',
      where: { and: [{ kind: { equals: 'external_sync_failed' } }, { targetId: { equals: importRes.bomFileId } }] },
      depth: 0,
      overrideAccess: true,
    })
    expect(failNotifs.totalDocs).toBeGreaterThanOrEqual(1)

    // 出站失败 Webhook 带 trigger = 'auto'
    const failDelivery = await findDelivery(
      'integration.sync.failed',
      (data) => data.bomFileId === importRes.bomFileId && data.connectionId === String(inactiveEnablerConn.id) && data.trigger === 'auto',
    )
    expect(failDelivery?.status).toBe('delivered')

    // 关闭开关收尾
    for (const id of [validConn.id, inactiveEnablerConn.id, noExportConn.id, outOfScopeConn.id]) {
      await payload.update({ collection: 'integration-connections', id, data: { autoSyncOnComplete: false }, user: adminActor, overrideAccess: false })
    }
  }, 120_000)
})
