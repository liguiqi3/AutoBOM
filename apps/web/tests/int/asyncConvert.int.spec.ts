// @vitest-environment node
import type { Job } from 'bullmq'
import { randomBytes } from 'node:crypto'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { roleId } from '../helpers/roles'
import { lockTeardown } from '../helpers/teardownLock'
import config from '@/payload.config'
import { GET as getV1BomExport } from '@/app/api/v1/boms/[id]/export/route'
import { POST as postV1Convert } from '@/app/api/v1/convert/route'
import { POST as postV1ConvertAsync } from '@/app/api/v1/convert/async/route'
import { POST as postV1OdooConvert } from '@/app/api/v1/integrations/odoo/convert-bom/route'
import { POST as postV1OdooConvertAsync } from '@/app/api/v1/integrations/odoo/convert-bom/async/route'
import { GET as getV1Job } from '@/app/api/v1/jobs/[id]/route'
import { getDbPool } from '@/lib/db/pool'
import { getImportQueue } from '@/lib/queue/queues'
import { deleteObject, putObject } from '@/lib/storage/objectStorage'
import { createApiKey } from '@/modules/platform'
import { JSON_BOM_SOURCE_MIME, requestRetry } from '@/modules/conversion'
import { processExportJob, type ExportJobData } from '@/worker/exportWorker'
import { processBomImport, type BomImportJobData } from '@/worker/importWorker'

// v0.34.0 集成测试：Headless API 的异步 JSON 转化（POST /api/v1/convert/async）与任务事件出站 Webhook。
//   受理 → 与 Excel 上传同一种 BOM 转化任务（Worker 按来源文件的 MIME 走 JSON 分支：暂存 → 正式行 → 匹配 → 自动导出）
//   → GET /api/v1/jobs/{id} 的结果摘要 → 导出带回外部行引用 → bom.import.completed
//   幂等键 / 内容去重与并发去重、受理时的校验、失败事件只在重试用尽后发、重试沿用版本标识、导出完成事件，
//   以及 Odoo 清单的异步接口（超过同步接口 500 行上限的清单、line_id 原样回到 odoo_json 导出里）
// 用例自建的记录全部按 ID 清理
type Track = {
  users: string[]
  customers: string[]
  materials: string[]
  apiKeys: string[]
  webhooks: string[]
  stored: string[]
  jobs: string[]
  staging: string[]
  bomFiles: string[]
  rows: string[]
  runs: string[]
  candidates: string[]
}
const emptyTrack = (): Track => ({ users: [], customers: [], materials: [], apiKeys: [], webhooks: [], stored: [], jobs: [], staging: [], bomFiles: [], rows: [], runs: [], candidates: [] })

type Accepted = {
  success: boolean
  data: { jobId: string; storedFileId: string; sha256: string; rowCount: number; invalidRows: number[]; status: string; statusUrl: string }
}
type Duplicate = { success: boolean; duplicate: boolean; data: { jobId: string; jobStatus: string; bomFileId: string | null; statusUrl: string; exportUrl: string | null } }

describe('v0.34.0：Headless 异步 JSON 转化 + 任务事件 Webhook', () => {
  let payload: Payload
  const marker = `async-${randomBytes(4).toString('hex')}`
  const track: Track = emptyTrack()
  const objects: Array<{ bucket: string; storage_key: string }> = []
  let customerId = ''
  let customerCode = ''
  let adminActor: Record<string, unknown>
  let adminUserId = ''
  let apiKeyPlain = ''
  let readOnlyKey = ''
  let materialCode = ''
  let materialPN = ''
  let hookName = ''

  const postAsync = (body: unknown, options: { key?: string; idempotencyKey?: string; rawBody?: string } = {}) =>
    postV1ConvertAsync(
      new Request('http://localhost/api/v1/convert/async', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${options.key ?? apiKeyPlain}`,
          ...(options.idempotencyKey ? { 'Idempotency-Key': options.idempotencyKey } : {}),
        },
        body: options.rawBody ?? JSON.stringify(body),
      }),
    )

  const readJob = async (jobId: string) =>
    (
      await getV1Job(new Request(`http://localhost/api/v1/jobs/${jobId}`, { headers: { Authorization: `Bearer ${apiKeyPlain}` } }), {
        params: Promise.resolve({ id: jobId }),
      })
    ).json() as Promise<{
      data: {
        id: string
        status: string
        bomFileId: string | null
        bomStatus: string | null
        inputFormat: string | null
        versionLabel: string | null
        result: { bomFileId: string; rowCount: number; matchedRows: number; pendingRows: number; conversionFileId: string | null } | null
        errorDetails: unknown
      }
    }>

  // 外箱里的任务数据就是 Worker 实际拿到的那份：直接拿它调处理函数（与 run-fixture-batch.ts 一样的做法）
  const runWorkerFromOutbox = async (jobId: string, attemptsMade = 0) => {
    const outbox = await getDbPool().query<{ job_name: string; job_id: string; payload_data: BomImportJobData }>(
      `SELECT job_name, job_id, payload_data FROM job_outbox WHERE payload_data->>'importJobId' = $1 ORDER BY created_at DESC LIMIT 1`,
      [jobId],
    )
    expect(outbox.rows[0]?.job_name).toBe('bom-import')
    return processBomImport({ data: outbox.rows[0].payload_data, attemptsMade, opts: { attempts: 3 }, id: outbox.rows[0].job_id } as unknown as Job<BomImportJobData>)
  }

  const trackJobArtifacts = async (jobId: string, bomFileId: string | null) => {
    track.jobs.push(jobId)
    if (bomFileId) track.bomFiles.push(bomFileId)
    const job = await payload.findByID({ collection: 'import-jobs', id: jobId, depth: 0, overrideAccess: true })
    const sourceFileId = typeof job.sourceFile === 'object' && job.sourceFile ? String((job.sourceFile as { id: unknown }).id) : String(job.sourceFile || '')
    if (sourceFileId) track.stored.push(sourceFileId)
    const conversionFile = (job.finalStats as { conversionFile?: string } | null)?.conversionFile
    if (conversionFile) track.stored.push(String(conversionFile))
  }

  // 出站 Webhook 是 fire-and-forget 异步派发：投递记录先以 pending 落库、发完才改成 delivered / failed，
  // 所以要等到状态落定再返回；断言「没有」时只等一小会儿
  const findDelivery = async (event: string, match: (body: Record<string, unknown>) => boolean, maxAttempts = 40) => {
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
      // 已经落库但还在投递中：等不到落定就原样返回（断言 delivered 时会失败，不会被当成「没有事件」）
      inFlight = hits[0]
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    return inFlight ?? null
  }

  beforeAll(async () => {
    payload = await getPayload({ config })

    customerCode = `${marker.toUpperCase()}-CUST`
    const customer = await payload.create({
      collection: 'customers',
      data: { name: `${marker}-Customer`, code: customerCode, status: 'active' },
      overrideAccess: true,
    })
    customerId = String(customer.id)
    track.customers.push(customerId)

    const admin = await payload.create({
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
    adminUserId = String(admin.id)
    track.users.push(adminUserId)
    adminActor = (await payload.findByID({ collection: 'users', id: adminUserId, depth: 1, overrideAccess: true })) as unknown as Record<string, unknown>

    materialCode = `${marker.toUpperCase()}-CAP-100N`
    materialPN = `${marker.toUpperCase()}-GRM188R71C104K`
    const material = await payload.create({
      collection: 'materials',
      data: {
        materialCode,
        normalizedName: `${marker} 贴片电容 100nF 16V 0603`,
        category: '电容',
        manufacturer: 'MURATA',
        manufacturerPN: materialPN,
        defaultPackage: '0603',
        lifecycleStatus: 'active',
        isActive: true,
      },
      overrideAccess: true,
    })
    track.materials.push(String(material.id))

    const key = await createApiKey(payload, {
      name: `${marker}-AsyncKey`,
      scopes: ['boms:read', 'boms:write', 'materials:read'],
      ownerId: adminUserId,
      allowedCustomers: [customerId],
      rateLimitPerMinute: 300,
      actor: adminActor as never,
    })
    track.apiKeys.push(key.id)
    apiKeyPlain = key.plainTextKey

    const readOnly = await createApiKey(payload, {
      name: `${marker}-ReadOnlyKey`,
      scopes: ['boms:read'],
      ownerId: adminUserId,
      allowedCustomers: [customerId],
      rateLimitPerMinute: 300,
      actor: adminActor as never,
    })
    track.apiKeys.push(readOnly.id)
    readOnlyKey = readOnly.plainTextKey

    // 订阅任务事件：mock:// 协议完全离线，投递记录里能看到完整的事件负载
    hookName = `${marker}-job-events`
    const hook = await payload.create({
      collection: 'webhooks',
      data: {
        name: hookName,
        url: 'mock://local/job-events',
        signingSecret: 'wh-secret-job-events',
        events: ['bom.import.completed', 'bom.import.failed', 'bom.export.completed'],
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
      // 只清理本用例创建的数据：先查出具体 ID，再按 ID 删，放进一个事务
      const ids = async (sql: string, values: unknown[]) => (await client.query(sql, values)).rows.map((row: { id: string }) => row.id)
      const staging = await ids('SELECT id FROM staging_bom_rows WHERE import_job_id = ANY($1::uuid[])', [track.jobs])
      const rows = await ids('SELECT id FROM bom_rows WHERE bom_file_id = ANY($1::uuid[])', [track.bomFiles])
      const candidates = await ids('SELECT id FROM matching_candidates WHERE bom_row_id = ANY($1::uuid[])', [rows])
      const runs = await ids('SELECT id FROM matching_runs WHERE bom_file_id = ANY($1::uuid[])', [track.bomFiles])
      const extraStored = await client.query<{ file_id: string }>('SELECT file_id FROM bom_files WHERE id = ANY($1::uuid[])', [track.bomFiles])
      for (const row of extraStored.rows) if (row.file_id) track.stored.push(row.file_id)
      // 对象存储里的文件不参与外键：记下位置，删完记录再删
      const storedObjects = (
        await client.query('SELECT bucket, storage_key FROM stored_files WHERE id = ANY($1::uuid[])', [[...new Set(track.stored)]])
      ).rows
      const targets = [...track.jobs, ...track.bomFiles, ...track.users, ...track.customers]
      // 受理时已经派发到 BullMQ 的任务也一并移除：留在队列里的话，之后启动的 Worker 会来处理一条已经不存在的任务
      const queueJobIds = (
        await client.query<{ job_id: string }>('SELECT job_id FROM job_outbox WHERE payload_data->>\'importJobId\' = ANY($1::text[])', [track.jobs])
      ).rows.map((row) => row.job_id)
      await client.query('DELETE FROM notifications WHERE target_id::text = ANY($1::text[])', [[...track.bomFiles, ...track.jobs]])
      await client.query('DELETE FROM webhook_deliveries WHERE webhook_id = ANY($1::uuid[])', [track.webhooks])
      await client.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [track.users, targets])
      await client.query('DELETE FROM matching_candidates WHERE id = ANY($1::uuid[])', [candidates])
      await client.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [rows])
      await client.query('DELETE FROM matching_runs WHERE id = ANY($1::uuid[])', [runs])
      await client.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [track.bomFiles])
      await client.query('DELETE FROM staging_bom_rows WHERE id = ANY($1::uuid[])', [staging])
      await client.query('DELETE FROM job_outbox WHERE payload_data->>\'importJobId\' = ANY($1::text[])', [track.jobs])
      await client.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [track.jobs])
      await client.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [[...new Set(track.stored)]])
      await client.query('DELETE FROM webhooks WHERE id = ANY($1::uuid[])', [track.webhooks])
      await client.query('DELETE FROM api_usage_daily WHERE key_id = ANY($1::uuid[])', [track.apiKeys])
      await client.query('DELETE FROM api_keys WHERE id = ANY($1::uuid[])', [track.apiKeys])
      await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [track.users])
      await client.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [track.materials])
      await client.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [track.customers])
      await client.query('COMMIT')
      for (const object of [...storedObjects, ...objects] as Array<{ bucket: string; storage_key: string }>) {
        await deleteObject(object.bucket, object.storage_key).catch(() => undefined)
      }
      // 只移除本用例的任务，不动队列里别人的任务；队列连不上时跳过
      if (queueJobIds.length > 0) {
        try {
          const queue = getImportQueue()
          for (const jobId of queueJobIds) await queue.remove(jobId).catch(() => false)
        } catch {
          // Redis 不可用时留在队列里：CI 上没有 Worker，任务不会被处理
        }
      }
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  })

  it('受理后 Worker 走 JSON 分支跑完整条流水线：暂存、匹配、结果摘要、导出带回行引用、完成事件', async () => {
    const versionLabel = `${marker}-PCBA-A1`
    const res = await postAsync(
      {
        customerCode,
        versionLabel,
        rows: [
          { refdes: 'C1,C2', manufacturerPN: materialPN, description: '100nF 16V 0603', packageRaw: '0603', qty: 2, externalLineId: '501' },
          { refdes: 'U9', manufacturerPN: `${marker}-UNKNOWN-IC`, description: '定制电源 IC', packageRaw: 'QFN', qty: 1, externalLineId: '502' },
          { rowNo: 40, customerPartNumber: 'ACME-RES-10K', description: '贴片电阻 10K', qty: 3, externalLineId: '503' },
          // 三个可匹配字段都没有：进暂存但不进正式表
          { refdes: 'J1', qty: 1, externalLineId: '504' },
        ],
      },
      { idempotencyKey: `${marker}-key-1` },
    )
    expect(res.status).toBe(202)
    const accepted = (await res.json()) as Accepted
    expect(accepted.success).toBe(true)
    expect(accepted.data.status).toBe('queued')
    expect(accepted.data.statusUrl).toBe(`/api/v1/jobs/${accepted.data.jobId}`)
    expect(accepted.data.rowCount).toBe(4)
    expect(accepted.data.invalidRows).toEqual([4])
    const jobId = accepted.data.jobId
    track.jobs.push(jobId)
    track.stored.push(accepted.data.storedFileId)

    // 任务与 Excel 上传是同一种任务；来源文件是 JSON，记录了幂等去重哈希
    const job = await payload.findByID({ collection: 'import-jobs', id: jobId, depth: 1, overrideAccess: true })
    expect(job.jobType).toBe('bom_import')
    expect(job.status).toBe('queued')
    expect(job.stagingStats).toMatchObject({ customerId, source: 'api-v1', inputFormat: 'json', versionLabel, rowCount: 4 })
    expect(typeof (job.stagingStats as { dedupeHash?: unknown }).dedupeHash).toBe('string')
    const sourceFile = job.sourceFile as { mimeType?: string; originalFilename?: string }
    expect(sourceFile.mimeType).toBe(JSON_BOM_SOURCE_MIME)
    expect(sourceFile.originalFilename).toBe(`${versionLabel}.json`)

    // 受理后还没跑：任务查询里没有结果
    const queuedView = await readJob(jobId)
    expect(queuedView.data.status).toBe('queued')
    expect(queuedView.data.inputFormat).toBe('json')
    expect(queuedView.data.versionLabel).toBe(versionLabel)
    expect(queuedView.data.result).toBeNull()

    // Worker：按外箱里的任务数据跑（来源是 JSON → 不解析表格，走同一条 normalize → 暂存 → 正式表 → 匹配）
    const result = await runWorkerFromOutbox(jobId)
    const bomFileId = String(result.bomFileId)
    track.bomFiles.push(bomFileId)
    track.runs.push(String(result.matchingRunId))
    await trackJobArtifacts(jobId, bomFileId)

    const finished = await payload.findByID({ collection: 'import-jobs', id: jobId, depth: 0, overrideAccess: true })
    expect(finished.status).toBe('completed')
    expect(finished.finalStats).toMatchObject({ bomFile: bomFileId, rowCount: 3, matchedRows: 1, pendingRows: 2, skippedByProfile: 0 })
    // 完成时的汇总不丢受理参数：渠道、去重哈希还在，另外记下 BOM 的来源标记
    const finishedStats = finished.stagingStats as Record<string, unknown>
    expect(finishedStats).toMatchObject({ customerId, inputFormat: 'json', versionLabel, bomSource: 'api-json', source: 'api-v1', total: 4, valid: 3, invalid: 1 })
    expect(typeof finishedStats.dedupeHash).toBe('string')

    const pool = getDbPool()
    const staging = await pool.query<{ validation_status: string }>(
      'SELECT validation_status::text AS validation_status FROM staging_bom_rows WHERE import_job_id = $1 ORDER BY row_no',
      [jobId],
    )
    expect(staging.rows.map((row) => row.validation_status)).toEqual(['valid', 'valid', 'invalid', 'valid'])

    const bom = await payload.findByID({ collection: 'bom-files', id: bomFileId, depth: 0, overrideAccess: true })
    expect(bom.versionLabel).toBe(versionLabel)
    expect(bom.source).toBe('api-json')
    expect(bom.parseStatus).toBe('completed')
    expect(bom.rowCount).toBe(3)

    // 正式行：行号沿用调用方给的（没给的按顺序补）、外部行引用留在原始数据里、参数与类别和 Excel 行一样由导入器归一化
    const rows = await pool.query<{ row_no: number; raw_data: Record<string, unknown>; normalized_data: Record<string, unknown>; current_status: string; qty: number | null }>(
      'SELECT row_no::int AS row_no, raw_data, normalized_data, current_status::text AS current_status, qty::float8 AS qty FROM bom_rows WHERE bom_file_id = $1 ORDER BY row_no',
      [bomFileId],
    )
    expect(rows.rows.map((row) => row.row_no)).toEqual([1, 2, 40])
    expect(rows.rows.map((row) => row.raw_data.externalLineId)).toEqual(['501', '502', '503'])
    expect(rows.rows[0].normalized_data.category).toBe('电容类')
    expect(rows.rows[0].qty).toBe(2)
    expect(rows.rows[2].qty).toBe(3)

    // 任务查询：结果摘要是对外契约
    const view = await readJob(jobId)
    expect(view.data.status).toBe('completed')
    expect(view.data.bomFileId).toBe(bomFileId)
    expect(view.data.bomStatus).toBe('completed')
    expect(view.data.result).toMatchObject({ bomFileId, rowCount: 3, matchedRows: 1, pendingRows: 2 })
    expect(typeof view.data.result?.conversionFileId).toBe('string')

    // 导出：Odoo 格式带回外部行引用，匹配上的行是标准物料
    const exportRes = await getV1BomExport(
      new Request(`http://localhost/api/v1/boms/${bomFileId}/export?format=odoo_json`, { headers: { Authorization: `Bearer ${apiKeyPlain}` } }),
      { params: Promise.resolve({ id: bomFileId }) },
    )
    expect(exportRes.status).toBe(200)
    const exported = (await exportRes.json()) as { data: { bom_line_ids: Array<{ external_line_id?: string; product_default_code?: string }> } }
    expect(exported.data.bom_line_ids.map((line) => line.external_line_id)).toEqual(['501', '502', '503'])
    expect(exported.data.bom_line_ids[0].product_default_code).toBe(materialCode)

    // 完成事件：负载里带任务、BOM、行数与匹配情况
    const delivery = await findDelivery('bom.import.completed', (data) => data.jobId === jobId)
    expect(delivery?.status).toBe('delivered')
    const data = (delivery?.request_body as { data?: Record<string, unknown> }).data || {}
    expect(data).toMatchObject({ jobId, bomFileId, versionLabel, source: 'api-json', inputFormat: 'json', rowCount: 3, matchedRows: 1, pendingRows: 2, openRows: 3 })
    expect(typeof data.conversionFileId).toBe('string')
  }, 180_000)

  it('幂等与去重：同一个键返回既有任务，内容相同也算重复，并发只受理一次，校验在受理时给出可读错误', async () => {
    const rows = [{ refdes: 'C7', manufacturerPN: materialPN, description: '100nF 16V 0603', qty: 1 }]
    const key = `${marker}-key-dedupe`

    // 1. 同一个幂等键 + 同样的内容：200，指向既有任务
    const first = (await (await postAsync({ customerCode, versionLabel: `${marker}-DEDUPE`, rows }, { idempotencyKey: key })).json()) as Accepted
    track.jobs.push(first.data.jobId)
    track.stored.push(first.data.storedFileId)
    const replay = await postAsync({ customerCode, versionLabel: `${marker}-DEDUPE`, rows }, { idempotencyKey: key })
    expect(replay.status).toBe(200)
    const replayBody = (await replay.json()) as Duplicate
    expect(replayBody.duplicate).toBe(true)
    expect(replayBody.data.jobId).toBe(first.data.jobId)
    expect(replayBody.data.jobStatus).toBe('queued')
    expect(replayBody.data.bomFileId).toBeNull()

    // 2. 同一个键 + 不一样的内容：键优先，仍然返回既有任务（与同步接口的幂等重放一致）
    const changed = await postAsync({ customerCode, rows: [{ refdes: 'C8', description: '完全不同的行' }] }, { idempotencyKey: key })
    expect(changed.status).toBe(200)
    expect(((await changed.json()) as Duplicate).data.jobId).toBe(first.data.jobId)

    // 3. 没给键 + 与上面相同的内容：按内容哈希命中同一个任务
    const sameContent = await postAsync({ customerCode, versionLabel: `${marker}-DEDUPE`, rows })
    expect(sameContent.status).toBe(200)
    expect(((await sameContent.json()) as Duplicate).data.jobId).toBe(first.data.jobId)

    // 4. 并发：同一个新键同时到达两次，只受理一次（202），另一次查到它建的任务（200）
    const raceKey = `${marker}-key-race`
    const [raceA, raceB] = await Promise.all([
      postAsync({ customerCode, versionLabel: `${marker}-RACE`, rows }, { idempotencyKey: raceKey }),
      postAsync({ customerCode, versionLabel: `${marker}-RACE`, rows }, { idempotencyKey: raceKey }),
    ])
    const statuses = [raceA.status, raceB.status].sort()
    expect(statuses).toEqual([200, 202])
    const raceAccepted = (await (raceA.status === 202 ? raceA : raceB).json()) as Accepted
    const raceDuplicate = (await (raceA.status === 200 ? raceA : raceB).json()) as Duplicate
    expect(raceDuplicate.data.jobId).toBe(raceAccepted.data.jobId)
    expect(raceDuplicate.data.jobStatus).toBe('queued')
    track.jobs.push(raceAccepted.data.jobId)
    track.stored.push(raceAccepted.data.storedFileId)
    const raceJob = await payload.findByID({ collection: 'import-jobs', id: raceAccepted.data.jobId, depth: 0, overrideAccess: true })
    const raceHash = (raceJob.stagingStats as { dedupeHash: string }).dedupeHash
    const raceJobs = await getDbPool().query<{ count: number }>(`SELECT count(*)::int AS count FROM import_jobs WHERE staging_stats->>'dedupeHash' = $1`, [raceHash])
    expect(raceJobs.rows[0].count).toBe(1)
    // 接下来发的请求都应当被拒：被拒的请求不建任务，前后的任务数不变
    const countCustomerJobs = async () =>
      Number(
        (
          await getDbPool().query<{ count: number }>(
            `SELECT count(*)::int AS count FROM import_jobs WHERE staging_stats->>'customerId' = $1`,
            [customerId],
          )
        ).rows[0].count,
      )
    const jobsBefore = await countCustomerJobs()

    // 5. 校验：全部行都缺少可匹配字段 → 422；非法 JSON → 400；项目 / 方案不存在 → 422；只读作用域 → 403；行号重复 → 422
    const allInvalid = await postAsync({ customerCode, rows: [{ refdes: 'J1' }, { qty: 2 }] })
    expect(allInvalid.status).toBe(422)
    expect(((await allInvalid.json()) as { message: string }).message).toContain('manufacturerPN')

    const badJson = await postAsync(null, { rawBody: '{"rows": [' })
    expect(badJson.status).toBe(400)

    const badProject = await postAsync({ customerCode, projectId: '00000000-0000-4000-8000-000000000000', rows })
    expect(badProject.status).toBe(422)
    expect(((await badProject.json()) as { message: string }).message).toContain('项目')

    const badProfile = await postAsync({ customerCode, matchingProfileId: '00000000-0000-4000-8000-000000000000', rows })
    expect(badProfile.status).toBe(422)
    expect(((await badProfile.json()) as { message: string }).message).toContain('匹配方案')

    const readOnly = await postAsync({ customerCode, rows }, { key: readOnlyKey })
    expect(readOnly.status).toBe(403)

    const emptyRows = await postAsync({ customerCode, rows: [] })
    expect(emptyRows.status).toBe(422)

    // 行号：没给的按顺序补；重复的（包括补出来的与显式给的撞上）在受理时拒绝，同步接口同一口径
    const dupRowNo = await postAsync({ customerCode, rows: [{ rowNo: 7, description: '第一行' }, { rowNo: 7, description: '第二行' }] })
    expect(dupRowNo.status).toBe(422)
    expect(((await dupRowNo.json()) as { message: string }).message).toContain('rowNo')

    const mixedRowNo = await postAsync({ customerCode, rows: [{ description: '没给行号' }, { rowNo: 1, description: '给了行号' }] })
    expect(mixedRowNo.status).toBe(422)

    const syncDupRowNo = await postV1Convert(
      new Request('http://localhost/api/v1/convert', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKeyPlain}` },
        body: JSON.stringify({ customerCode, rows: [{ rowNo: 3, description: '第一行' }, { rowNo: 3, description: '第二行' }] }),
      }),
    )
    expect(syncDupRowNo.status).toBe(422)

    expect(await countCustomerJobs()).toBe(jobsBefore)
  }, 120_000)

  it('失败事件只在重试用尽后才发；重试沿用版本标识并把任务跑完', async () => {
    // 直接造一个来源文件不是合法 BOM 的任务（JSON 里没有 rows）
    const broken = await putObject({ type: 'bom', originalFilename: `${marker}-broken.json`, buffer: Buffer.from('{"foo": 1}'), contentType: JSON_BOM_SOURCE_MIME })
    objects.push({ bucket: broken.bucket, storage_key: broken.storageKey })
    const storedFile = await payload.create({
      collection: 'stored-files',
      data: {
        filename: broken.filename,
        originalFilename: `${marker}-broken.json`,
        mimeType: JSON_BOM_SOURCE_MIME,
        size: broken.size,
        sha256: broken.sha256,
        storageKey: broken.storageKey,
        bucket: broken.bucket,
        uploadedBy: adminUserId,
        sourceType: 'bom',
      },
      overrideAccess: true,
    })
    track.stored.push(String(storedFile.id))
    const job = await payload.create({
      collection: 'import-jobs',
      data: {
        jobType: 'bom_import',
        sourceFile: String(storedFile.id),
        sourceHash: broken.sha256,
        status: 'queued',
        retryCount: 0,
        rollbackable: true,
        triggeredBy: adminUserId,
        stagingStats: { customerId, source: 'api-v1', inputFormat: 'json', versionLabel: `${marker}-RETRY`, dedupeHash: broken.sha256 },
      },
      overrideAccess: true,
    })
    track.jobs.push(String(job.id))
    const jobData = {
      importJobId: String(job.id),
      storedFileId: String(storedFile.id),
      customerId,
      uploadedBy: adminUserId,
      versionLabel: `${marker}-RETRY`,
      bomSource: 'api-json',
    } satisfies BomImportJobData

    // 第一次失败（共 3 次尝试）：任务记为失败，但不发失败事件——队列会自动重试
    await expect(
      processBomImport({ data: jobData, attemptsMade: 0, opts: { attempts: 3 }, id: 'retry-test-1' } as unknown as Job<BomImportJobData>),
    ).rejects.toThrow('没有 BOM 明细行')
    expect((await payload.findByID({ collection: 'import-jobs', id: job.id, depth: 0, overrideAccess: true })).status).toBe('failed')
    expect(await findDelivery('bom.import.failed', (data) => data.jobId === String(job.id), 8)).toBeNull()

    // 第三次仍失败：重试用尽，发失败事件
    await expect(
      processBomImport({ data: jobData, attemptsMade: 2, opts: { attempts: 3 }, id: 'retry-test-3' } as unknown as Job<BomImportJobData>),
    ).rejects.toThrow()
    const failedDelivery = await findDelivery('bom.import.failed', (data) => data.jobId === String(job.id))
    expect(failedDelivery?.status).toBe('delivered')
    expect((failedDelivery?.request_body as { data?: Record<string, unknown> }).data).toMatchObject({
      jobId: String(job.id),
      bomFileId: null,
      attempt: 3,
    })
    expect(String((failedDelivery?.request_body as { data?: { reason?: unknown } }).data?.reason)).toContain('没有 BOM 明细行')

    // 把来源文件换成合法内容（同一个 stored-files 记录），按后台「重试」的路径重新入队
    const fixed = await putObject({ type: 'bom', originalFilename: `${marker}-RETRY.json`, buffer: Buffer.from(JSON.stringify({ rows: [{ refdes: 'C9', manufacturerPN: materialPN, description: '100nF 16V 0603', qty: 5 }] })), contentType: JSON_BOM_SOURCE_MIME })
    objects.push({ bucket: fixed.bucket, storage_key: fixed.storageKey })
    await payload.update({
      collection: 'stored-files',
      id: storedFile.id,
      data: { filename: fixed.filename, originalFilename: `${marker}-RETRY.json`, size: fixed.size, sha256: fixed.sha256, storageKey: fixed.storageKey, bucket: fixed.bucket },
      overrideAccess: true,
    })
    await requestRetry(payload, { id: String(job.id), user: adminActor as never })
    expect((await payload.findByID({ collection: 'import-jobs', id: job.id, depth: 0, overrideAccess: true })).status).toBe('queued')

    const retried = await runWorkerFromOutbox(String(job.id))
    const bomFileId = String(retried.bomFileId)
    track.bomFiles.push(bomFileId)
    track.runs.push(String(retried.matchingRunId))
    await trackJobArtifacts(String(job.id), bomFileId)
    const done = await payload.findByID({ collection: 'import-jobs', id: job.id, depth: 0, overrideAccess: true })
    expect(done.status).toBe('completed')
    expect(done.retryCount).toBe(1)
    // 重试沿用原来的版本标识与来源标记；重试前清掉了上一次留下的暂存行
    expect(done.stagingStats).toMatchObject({ versionLabel: `${marker}-RETRY`, bomSource: 'api-json', source: 'api-v1', dedupeHash: broken.sha256 })
    expect((await payload.findByID({ collection: 'bom-files', id: bomFileId, depth: 0, overrideAccess: true })).versionLabel).toBe(`${marker}-RETRY`)
    const stagingLeft = await getDbPool().query('SELECT count(*)::int AS count FROM staging_bom_rows WHERE import_job_id = $1', [job.id])
    expect(stagingLeft.rows[0].count).toBe(1)
    const completedAgain = await findDelivery('bom.import.completed', (data) => data.jobId === String(job.id))
    expect(completedAgain?.status).toBe('delivered')

    // 导出完成事件：已匹配与待确认的行都算「待处理」，大于 0 时是草稿结果
    await processExportJob({ data: { bomFileId, customerId, triggeredBy: adminUserId }, attemptsMade: 0, id: 'export-test' } as unknown as Job<ExportJobData>)
    const exportDelivery = await findDelivery('bom.export.completed', (data) => data.bomFileId === bomFileId)
    expect(exportDelivery?.status).toBe('delivered')
    expect((exportDelivery?.request_body as { data?: Record<string, unknown> }).data).toMatchObject({ bomFileId, rows: 1, openRows: 1, draft: true })
    const exportStats = (exportDelivery?.request_body as { data?: { storedFileId?: unknown } }).data
    if (typeof exportStats?.storedFileId === 'string') track.stored.push(exportStats.storedFileId)
    // 导出语言随任务传给 Worker：没带语言的那一份记的是中文；带了 en 的那份，完成事件里记着 en，文件名是英文
    expect((exportDelivery?.request_body as { data?: Record<string, unknown> }).data).toMatchObject({ exportLocale: 'zh' })
    await processExportJob({ data: { bomFileId, customerId, triggeredBy: adminUserId, locale: 'en' }, attemptsMade: 0, id: 'export-test-en' } as unknown as Job<ExportJobData>)
    const englishDelivery = await findDelivery('bom.export.completed', (data) => data.bomFileId === bomFileId && data.exportLocale === 'en')
    expect(englishDelivery?.status).toBe('delivered')
    const englishStats = (englishDelivery?.request_body as { data?: { storedFileId?: unknown; filename?: unknown } }).data
    expect(englishStats?.filename).toMatch(/-BOM conversion result\.xlsx$/)
    if (typeof englishStats?.storedFileId === 'string') track.stored.push(englishStats.storedFileId)
  }, 180_000)

  it('同步落库的 BOM 也能走 JSON 分支重新转化（来源文件同样是 JSON）', async () => {
    // 同步接口 persist: true 落库的 BOM：来源文件是 application/json，rows 的形状与异步接口一致
    const persisted = await postV1Convert(
      new Request('http://localhost/api/v1/convert', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKeyPlain}`, 'Idempotency-Key': `${marker}-sync-persist` },
        body: JSON.stringify({
          customerCode,
          versionLabel: `${marker}-SYNC`,
          persist: true,
          rows: [
            { refdes: 'C3', manufacturerPN: materialPN, description: '100nF 16V 0603', qty: 4, externalLineId: '777' },
            { refdes: 'U2', manufacturerPN: `${marker}-UNKNOWN-2`, description: '未知物料', qty: 1 },
          ],
        }),
      }),
    )
    expect(persisted.status).toBe(201)
    const persistedBody = (await persisted.json()) as { data: { bomFileId: string } }
    const syncBomId = persistedBody.data.bomFileId
    track.bomFiles.push(syncBomId)
    const syncBom = await payload.findByID({ collection: 'bom-files', id: syncBomId, depth: 1, overrideAccess: true })
    const syncFile = syncBom.file as { id: string; mimeType?: string }
    expect(syncFile.mimeType).toBe(JSON_BOM_SOURCE_MIME)
    track.stored.push(String(syncFile.id))

    // 把它当成「重新解析」：新建任务指向同一个来源文件
    const job = await payload.create({
      collection: 'import-jobs',
      data: {
        jobType: 'bom_import',
        sourceFile: String(syncFile.id),
        sourceHash: 'reparse-of-sync',
        status: 'queued',
        retryCount: 0,
        rollbackable: true,
        triggeredBy: adminUserId,
        stagingStats: { customerId, reparseOf: syncBomId },
      },
      overrideAccess: true,
    })
    track.jobs.push(String(job.id))
    const outboxId = await payload.create({
      collection: 'job-outbox',
      data: {
        queueName: 'import-queue',
        jobName: 'bom-import',
        jobId: `bom-import-reparse-${marker}`,
        payloadData: { importJobId: String(job.id), storedFileId: String(syncFile.id), customerId, uploadedBy: adminUserId, versionLabel: `${marker}-SYNC`, bomSource: 'api-json' } as never,
        jobOptions: null,
        status: 'pending',
        attempts: 0,
      },
      overrideAccess: true,
    })
    expect(String(outboxId.id)).toBeTruthy()

    const result = await runWorkerFromOutbox(String(job.id))
    const newBomId = String(result.bomFileId)
    track.bomFiles.push(newBomId)
    track.runs.push(String(result.matchingRunId))
    await trackJobArtifacts(String(job.id), newBomId)
    const jobAfter = await payload.findByID({ collection: 'import-jobs', id: job.id, depth: 0, overrideAccess: true })
    expect(jobAfter.status).toBe('completed')
    expect(jobAfter.finalStats).toMatchObject({ rowCount: 2, matchedRows: 1, pendingRows: 1 })
    // 受理时写进 stagingStats 的参数在任务完成后仍在：汇总不会把它们覆盖掉（重新解析的来源 reparseOf 此前完成时就没了）
    expect(jobAfter.stagingStats).toMatchObject({ customerId, reparseOf: syncBomId, inputFormat: 'json', versionLabel: `${marker}-SYNC`, bomSource: 'api-json' })
    const newBom = await payload.findByID({ collection: 'bom-files', id: newBomId, depth: 0, overrideAccess: true })
    expect(newBom.versionLabel).toBe(`${marker}-SYNC`)
    expect(newBom.source).toBe('api-json')
    const rows = await getDbPool().query<{ raw_data: Record<string, unknown> }>('SELECT raw_data FROM bom_rows WHERE bom_file_id = $1 ORDER BY row_no', [newBomId])
    expect(rows.rows.map((row) => row.raw_data.externalLineId)).toEqual(['777', undefined])
  }, 180_000)

  it('Odoo 清单的异步接口：超过同步接口的行数上限也能受理，完成后导出与同步接口同形状的结果', async () => {
    const postOdoo = (handler: typeof postV1OdooConvert, body: unknown, options: { key?: string; idempotencyKey?: string } = {}) =>
      handler(
        new Request('http://localhost/api/v1/integrations/odoo/convert-bom', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${options.key ?? apiKeyPlain}`,
            ...(options.idempotencyKey ? { 'Idempotency-Key': options.idempotencyKey } : {}),
          },
          body: JSON.stringify(body),
        }),
      )

    // 520 行：整机 BOM 的常见规模。偶数行按料号能匹配上，奇数行是库里没有的物料
    const lines = Array.from({ length: 520 }, (_, index) => ({
      line_id: 9000 + index,
      product_code: `ODOO-RAW-${index}`,
      manufacturer_pn: index % 2 === 0 ? materialPN : `${marker}-ODOO-UNKNOWN-${index}`,
      description: index % 2 === 0 ? '贴片电容 100nF 16V 0603' : `Odoo 物料 ${index}`,
      product_qty: 1,
      refdes: `C${index + 1}`,
    }))
    const body = { customerCode, bom: { bom_code: `${marker}-ODOO-LARGE`, product_name: 'Odoo 大清单', type: 'normal', product_qty: 1, lines } }

    // 同步接口在请求里等匹配跑完，超过 500 行直接拒绝（沿用此前的状态码 413），并指向异步接口
    const syncRes = await postOdoo(postV1OdooConvert, body)
    expect(syncRes.status).toBe(413)
    expect(JSON.stringify(await syncRes.json())).toContain('convert-bom/async')

    const acceptedRes = await postOdoo(postV1OdooConvertAsync, body, { idempotencyKey: `${marker}-odoo-async` })
    expect(acceptedRes.status).toBe(202)
    const accepted = (await acceptedRes.json()) as Accepted
    expect(accepted.data.rowCount).toBe(520)
    expect(accepted.data.invalidRows).toEqual([])
    expect(accepted.data.statusUrl).toBe(`/api/v1/jobs/${accepted.data.jobId}`)
    const jobId = accepted.data.jobId
    track.jobs.push(jobId)
    track.stored.push(accepted.data.storedFileId)

    const result = await runWorkerFromOutbox(jobId)
    const bomFileId = String(result.bomFileId)
    track.bomFiles.push(bomFileId)
    track.runs.push(String(result.matchingRunId))
    await trackJobArtifacts(jobId, bomFileId)
    const finished = await payload.findByID({ collection: 'import-jobs', id: jobId, depth: 0, overrideAccess: true })
    expect(finished.status).toBe('completed')
    // 版本标识取 Odoo 的清单编码
    expect((finished.stagingStats as Record<string, unknown>).versionLabel).toBe(`${marker}-ODOO-LARGE`)

    // 任务完成后取 odoo_json 导出：与同步接口返回的 odooBom 同形状，line_id 原样回到 external_line_id
    const exportRes = await getV1BomExport(
      new Request(`http://localhost/api/v1/boms/${bomFileId}/export?format=odoo_json`, { headers: { Authorization: `Bearer ${apiKeyPlain}` } }),
      { params: Promise.resolve({ id: bomFileId }) },
    )
    expect(exportRes.status).toBe(200)
    const exported = (await exportRes.json()) as {
      data: {
        schema: string
        code: string
        products_to_upsert: Array<{ default_code: string }>
        bom_line_ids: Array<Record<string, unknown>>
        summary: Record<string, unknown>
      }
    }
    expect(exported.data.schema).toBe('odoo.mrp.bom.v1')
    expect(exported.data.code).toBe(`${marker}-ODOO-LARGE`)
    expect(exported.data.bom_line_ids).toHaveLength(520)
    expect(exported.data.bom_line_ids.map((line) => line.external_line_id)).toEqual(lines.map((line) => String(line.line_id)))
    expect(exported.data.bom_line_ids[0]).toMatchObject({ product_default_code: materialCode, x_autobom_matched: true, x_refdes: 'C1' })
    expect(exported.data.bom_line_ids[1]).toMatchObject({ product_default_code: null, x_autobom_matched: false, x_refdes: 'C2' })
    expect(exported.data.summary).toMatchObject({ total_lines: 520, matched_lines: 260, unmatched_lines: 260, match_rate_pct: 50 })
    expect(exported.data.products_to_upsert).toEqual([expect.objectContaining({ default_code: materialCode })])

    // 重复提交：指向既有任务，取结果的地址就是 odoo_json 导出
    const replayRes = await postOdoo(postV1OdooConvertAsync, body, { idempotencyKey: `${marker}-odoo-async` })
    expect(replayRes.status).toBe(200)
    const replay = (await replayRes.json()) as Duplicate
    expect(replay.duplicate).toBe(true)
    expect(replay.data.jobId).toBe(jobId)
    expect(replay.data.bomFileId).toBe(bomFileId)
    expect(replay.data.exportUrl).toBe(`/api/v1/boms/${bomFileId}/export?format=odoo_json`)

    // v0.36.0：异步接口带 pushBack 时另需 deliveries:write（这把密钥只有 boms:write → 403）；只读作用域 → 403
    const withPushBack = await postOdoo(postV1OdooConvertAsync, { ...body, pushBack: true })
    expect(withPushBack.status).toBe(403)
    expect(JSON.stringify(await withPushBack.json())).toContain('deliveries:write')
    const readOnlyRes = await postOdoo(postV1OdooConvertAsync, body, { key: readOnlyKey })
    expect(readOnlyRes.status).toBe(403)
    // 单次最多 10,000 行
    const tooLargeLines = Array.from({ length: 10_001 }, (_, index) => ({ line_id: index, description: `Odoo 物料 ${index}` }))
    const tooLarge = await postOdoo(postV1OdooConvertAsync, { customerCode, bom: { lines: tooLargeLines } })
    expect(tooLarge.status).toBe(413)
  }, 240_000)
})
