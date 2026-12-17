// @vitest-environment node
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { GET as getV1Boms } from '@/app/api/v1/boms/route'
import { POST as importV1 } from '@/app/api/v1/boms/import/route'
import { POST as convertV1 } from '@/app/api/v1/convert/route'
import { POST as convertV1Async } from '@/app/api/v1/convert/async/route'
import { GET as getV1Materials } from '@/app/api/v1/materials/route'
import { GET as getV1Usage } from '@/app/api/v1/usage/route'
import { getDbPool } from '@/lib/db/pool'
import { getImportQueue } from '@/lib/queue/queues'
import { resetMemoryRateLimits } from '@/lib/security/rateLimit'
import { deleteObject, putObject } from '@/lib/storage/objectStorage'
import { ensureStoredFileRecord } from '@/lib/storage/storedFiles'
import {
  createApiKey,
  getApiUsageOverview,
  getApiKeyUsage,
  revokeApiKey,
  setApiKeyDailyQuota,
  withConversionQuota,
} from '@/modules/platform'
import config from '@/payload.config'
import { appLogin } from '../helpers/appLogin'
import { roleId } from '../helpers/roles'

// 开放 API 用量与每日转化额度（v0.41.0）：对着真实的库走一遍网关计数、限流与拒绝的计数、额度的占与还、
// 并发占名额、额度用满后的幂等重放（同步落库、异步 JSON、Excel 导入三个受理点）、调整额度、
// 密钥持有人与登录的人各看到谁的用量、全体概览。自建客户、两个账号与几把密钥，收尾按 ID 删（先删用量行，再删密钥）

const PASSWORD = 'Usage@123456'
const ORIGIN = 'http://localhost:3000'
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

type Session = { cookie: string }
type UsageReport = {
  timeZone: string
  today: string
  quotaResetsAt: string
  days: number
  limits: { rateLimitPerMinute: number; dailyConversionQuota: number | null }
  todayUsage: { requests: number; conversions: number; convertedRows: number; rateLimited: number; denied: number; endpoints: Record<string, number> }
  history: Array<{ day: string }>
}

const rowsOf = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    refdes: `C${index + 1}`,
    manufacturerPN: 'GRM188R71C104KAALD',
    qty: 1,
  }))

describe('开放 API 用量与每日转化额度', () => {
  const marker = `usage-${randomBytes(4).toString('hex')}`
  const created = { users: [] as string[], customers: [] as string[], apiKeys: [] as string[] }
  // 重放那条用例落库的记录：异步任务停在排队（没有 Worker），同步落库的 BOM 带行、匹配运行与候选
  const produced = { jobIds: [] as string[], bomFileIds: [] as string[], storedFileIds: [] as string[] }
  // 对象存储里的文件不参与外键：记下位置，删完记录再删
  const objects = Array<{ bucket: string; storageKey: string }>()
  let payload: Payload
  let admin: Session
  let engineer: Session
  let adminActor: Record<string, unknown>
  let engineerActor: Record<string, unknown>
  let customerId = ''
  let customerCode = ''
  let limited: Awaited<ReturnType<typeof createApiKey>>
  let readOnly: Awaited<ReturnType<typeof createApiKey>>
  let engineerKey: Awaited<ReturnType<typeof createApiKey>>

  const signIn = async (slug: string, roleCode: 'admin' | 'engineer'): Promise<{ session: Session; actor: Record<string, unknown> }> => {
    const email = `${marker}-${slug}@autobom.local`
    const user = await payload.create({
      collection: 'users',
      data: {
        email,
        username: `${marker}-${slug}`,
        password: PASSWORD,
        role: await roleId(payload, roleCode),
        status: 'active',
        _verified: true,
      } as never,
      overrideAccess: true,
    })
    created.users.push(String(user.id))
    const { token } = await appLogin(payload, { email, password: PASSWORD })
    const actor = await payload.findByID({ collection: 'users', id: user.id, depth: 1, overrideAccess: true })
    return { session: { cookie: `payload-token=${token}` }, actor: actor as unknown as Record<string, unknown> }
  }

  const issueKey = async (input: Parameters<typeof createApiKey>[1]) => {
    const issued = await createApiKey(payload, input)
    created.apiKeys.push(issued.id)
    return issued
  }

  const withKey = (plainTextKey: string, method = 'GET') =>
    new Request(`${ORIGIN}/api/v1/usage`, { method, headers: { Authorization: `Bearer ${plainTextKey}`, 'sec-fetch-site': 'same-origin' } })

  const convert = (plainTextKey: string, rows: number, code = customerCode, extra: Record<string, unknown> = {}) =>
    convertV1(
      new Request(`${ORIGIN}/api/v1/convert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${plainTextKey}`, 'sec-fetch-site': 'same-origin' },
        body: JSON.stringify({ customerCode: code, rows: rowsOf(rows), ...extra }),
      }),
    )

  const todayOf = async (apiKeyId: string) => (await getApiKeyUsage(apiKeyId, { days: 1 }))?.todayUsage

  beforeAll(async () => {
    resetMemoryRateLimits()
    payload = await getPayload({ config: await config })

    const customer = await payload.create({
      collection: 'customers',
      data: { name: `${marker}-Cust`, code: `${marker}-CU`, status: 'active' },
      overrideAccess: true,
    })
    created.customers.push(String(customer.id))
    customerId = String(customer.id)
    customerCode = String(customer.code)

    const adminSignedIn = await signIn('admin', 'admin')
    admin = adminSignedIn.session
    adminActor = adminSignedIn.actor
    const engineerSignedIn = await signIn('engineer', 'engineer')
    engineer = engineerSignedIn.session
    engineerActor = engineerSignedIn.actor

    limited = await issueKey({
      name: `${marker}-limited`,
      scopes: ['boms:read', 'boms:write'],
      ownerId: String(adminActor.id),
      rateLimitPerMinute: 60,
      dailyConversionQuota: 2,
      actor: adminActor as never,
    })
    readOnly = await issueKey({
      name: `${marker}-read-only`,
      scopes: ['boms:read'],
      ownerId: String(adminActor.id),
      actor: adminActor as never,
    })
    engineerKey = await issueKey({
      name: `${marker}-engineer`,
      scopes: ['boms:read'],
      ownerId: String(engineerActor.id),
      actor: adminActor as never,
    })
  }, 60_000)

  afterAll(async () => {
    const pool = getDbPool()
    if (produced.bomFileIds.length > 0) {
      const files = await pool.query<{ file_id: string | null }>('SELECT file_id FROM bom_files WHERE id = ANY($1::uuid[])', [
        produced.bomFileIds,
      ])
      for (const row of files.rows) if (row.file_id) produced.storedFileIds.push(row.file_id)
    }
    if (produced.storedFileIds.length > 0) {
      const stored = await pool.query<{ bucket: string; storage_key: string }>('SELECT bucket, storage_key FROM stored_files WHERE id = ANY($1::uuid[])', [
        [...new Set(produced.storedFileIds)],
      ])
      objects.push(...stored.rows.map((row) => ({ bucket: row.bucket, storageKey: row.storage_key })))
    }
    if (produced.jobIds.length > 0) {
      const queued = await pool.query<{ job_id: string }>("SELECT job_id FROM job_outbox WHERE payload_data->>'importJobId' = ANY($1::text[])", [
        produced.jobIds,
      ])
      // 受理时已经派发到 BullMQ 的任务也一并移除：留在队列里的话，之后启动的 Worker 会来处理一条已经不存在的任务
      try {
        const queue = getImportQueue()
        for (const row of queued.rows) await queue.remove(row.job_id).catch(() => false)
      } catch {
        // Redis 不可用时留在队列里：CI 上跑集成用例时没有 Worker，任务不会被处理
      }
    }
    const targets = [...produced.jobIds, ...produced.bomFileIds]
    if (targets.length > 0) await pool.query('DELETE FROM notifications WHERE target_id::text = ANY($1::text[])', [targets])
    if (produced.jobIds.length > 0) {
      await pool.query('DELETE FROM staging_bom_rows WHERE import_job_id = ANY($1::uuid[])', [produced.jobIds])
      await pool.query("DELETE FROM job_outbox WHERE payload_data->>'importJobId' = ANY($1::text[])", [produced.jobIds])
    }
    if (produced.bomFileIds.length > 0) {
      await pool.query('DELETE FROM matching_candidates WHERE bom_row_id IN (SELECT id FROM bom_rows WHERE bom_file_id = ANY($1::uuid[]))', [
        produced.bomFileIds,
      ])
      await pool.query('DELETE FROM bom_rows WHERE bom_file_id = ANY($1::uuid[])', [produced.bomFileIds])
      await pool.query('DELETE FROM matching_runs WHERE bom_file_id = ANY($1::uuid[])', [produced.bomFileIds])
      await pool.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [produced.bomFileIds])
    }
    // 任务与来源文件要在账号之前删（任务的触发人、BOM 的来源文件都带着外键）
    if (produced.jobIds.length > 0) await pool.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [produced.jobIds])
    if (produced.storedFileIds.length > 0) {
      await pool.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [[...new Set(produced.storedFileIds)]])
    }
    if (created.apiKeys.length > 0) {
      await pool.query('DELETE FROM api_usage_daily WHERE key_id = ANY($1::uuid[])', [created.apiKeys])
      await pool.query('DELETE FROM api_keys WHERE id = ANY($1::uuid[])', [created.apiKeys])
    }
    if (created.users.length > 0) {
      await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [
        created.users,
        [...created.users, ...created.apiKeys, ...targets],
      ])
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [created.users])
    }
    if (created.customers.length > 0) {
      await pool.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [created.customers])
    }
    // 记录删完再删对象：其中一条来源文件只是占位的记录，对象存储里没有对应的文件，删不到就算了
    for (const object of objects) await deleteObject(object.bucket, object.storageKey).catch(() => undefined)
  })

  it('签发时记下每日转化额度，留空表示不限', () => {
    expect(limited.dailyConversionQuota).toBe(2)
    expect(readOnly.dailyConversionQuota).toBeNull()
    expect(engineerKey.dailyConversionQuota).toBeNull()
  })

  it('密钥查自己的用量：限额、时区、日键与按接口的请求数；这次查询自己也算一次', async () => {
    const response = await getV1Usage(withKey(limited.plainTextKey))
    expect(response.status).toBe(200)
    expect(response.headers.get('X-RateLimit-Limit')).toBe('60')
    const report = (await response.json()) as { success: boolean; data: UsageReport }
    expect(report.success).toBe(true)
    expect(report.data.timeZone).toBe('Asia/Shanghai')
    expect(report.data.days).toBe(7)
    expect(report.data.limits).toEqual({ rateLimitPerMinute: 60, dailyConversionQuota: 2 })
    expect(report.data.history).toHaveLength(7)
    expect(report.data.history.at(-1)?.day).toBe(report.data.today)
    expect(report.data.quotaResetsAt).toMatch(/^\d{4}-\d{2}-\d{2}T16:00:00\.000Z$/)
    expect(report.data.todayUsage.requests).toBeGreaterThanOrEqual(1)
    expect(report.data.todayUsage.endpoints['GET /api/v1/usage']).toBeGreaterThanOrEqual(1)

    // days 不是数字时按默认值，超出上限时夹到 90
    const clamped = (await (await getV1Usage(withKey(limited.plainTextKey))).json()) as { data: UsageReport }
    const wide = (await (
      await getV1Usage(new Request(`${ORIGIN}/api/v1/usage?days=200`, { headers: { 'X-API-Key': limited.plainTextKey } }))
    ).json()) as { data: UsageReport }
    expect(clamped.data.days).toBe(7)
    expect(wide.data.days).toBe(90)
    expect(wide.data.history).toHaveLength(90)
  })

  it('鉴权通过的请求按接口计数', async () => {
    const before = await todayOf(limited.id)
    const listed = await getV1Boms(new Request(`${ORIGIN}/api/v1/boms?limit=1`, { headers: { 'X-API-Key': limited.plainTextKey } }))
    expect(listed.status).toBe(200)
    const after = await todayOf(limited.id)
    expect(after?.requests).toBe((before?.requests ?? 0) + 1)
    expect((after?.endpoints['GET /api/v1/boms'] ?? 0) - (before?.endpoints['GET /api/v1/boms'] ?? 0)).toBe(1)
  })

  it('缺作用域与已吊销的密钥记「被拒绝」，不记转化', async () => {
    const before = await todayOf(readOnly.id)
    // 只有 boms:read 的密钥去查物料：缺 materials:read，在这里被拒
    const denied = await getV1Materials(new Request(`${ORIGIN}/api/v1/materials?q=${marker}`, { headers: { 'X-API-Key': readOnly.plainTextKey } }))
    expect(denied.status).toBe(403)
    const afterDenied = await todayOf(readOnly.id)
    expect(afterDenied?.denied).toBe((before?.denied ?? 0) + 1)
    expect(afterDenied?.requests).toBe(before?.requests ?? 0)

    const revocable = await issueKey({ name: `${marker}-revoked`, scopes: ['boms:read'], ownerId: String(adminActor.id), actor: adminActor as never })
    expect((await getV1Boms(new Request(`${ORIGIN}/api/v1/boms`, { headers: { 'X-API-Key': revocable.plainTextKey } }))).status).toBe(200)
    await revokeApiKey(payload, { id: revocable.id, actor: adminActor as never })
    const revoked = await getV1Boms(new Request(`${ORIGIN}/api/v1/boms`, { headers: { 'X-API-Key': revocable.plainTextKey } }))
    expect(revoked.status).toBe(401)
    expect((await todayOf(revocable.id))?.denied).toBe(1)
  })

  it('每日转化额度：失败的请求不占名额，用到上限为止都受理，再用完的那次回 429、带 code 与明细、名额不占', async () => {
    // 客户不存在：还没走到占名额的那一步就失败，用量表不动
    const failed = await convert(limited.plainTextKey, 2, `${marker}-NO-SUCH-CUSTOMER`)
    expect(failed.status).toBe(404)
    // 匹配方案不存在：名额已经占了，转化失败时还回去
    const failedAfterReserve = await convert(limited.plainTextKey, 2, customerCode, { matchingProfileId: randomUUID() })
    expect(failedAfterReserve.status).toBe(404)
    expect((await todayOf(limited.id))?.conversions).toBe(0)

    expect((await convert(limited.plainTextKey, 3)).status).toBe(200)
    expect((await convert(limited.plainTextKey, 3)).status).toBe(200)

    const exceeded = await convert(limited.plainTextKey, 3)
    expect(exceeded.status).toBe(429)
    const body = (await exceeded.json()) as {
      success: boolean
      message: string
      code: string
      details: { limit: number; used: number; day: string; timeZone: string; resetsAt: string; retryAfterSec: number }
    }
    expect(body.success).toBe(false)
    expect(body.code).toBe('quota_exceeded')
    const todayKey = (await getApiKeyUsage(limited.id, { days: 1 }))?.today
    expect(body.details).toMatchObject({ limit: 2, used: 2, day: todayKey, timeZone: 'Asia/Shanghai' })
    expect(body.details.retryAfterSec).toBeGreaterThan(0)
    expect(exceeded.headers.get('Retry-After')).toBe(String(body.details.retryAfterSec))
    expect(body.message).not.toMatch(/not found/i)

    const today = await todayOf(limited.id)
    expect(today?.conversions).toBe(2)
    expect(today?.convertedRows).toBe(6)
  })

  it('额度用完之后，幂等重放照样拿得到既有结果、不占名额（同步落库与异步 JSON）', async () => {
    const replayKey = await issueKey({
      name: `${marker}-replay`,
      scopes: ['boms:read', 'boms:write'],
      ownerId: String(adminActor.id),
      dailyConversionQuota: 2,
      actor: adminActor as never,
    })
    const headers = (idempotencyKey?: string) => ({
      'Content-Type': 'application/json',
      Authorization: `Bearer ${replayKey.plainTextKey}`,
      'sec-fetch-site': 'same-origin',
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
    })
    type SyncResult = { data: { bomFileId: string; idempotentReplay: boolean } }

    // 同步落库：同一个幂等键第二次是重放，返回同一份 BOM
    const postSync = () =>
      convertV1(
        new Request(`${ORIGIN}/api/v1/convert`, {
          method: 'POST',
          headers: headers(`${marker}-sync`),
          body: JSON.stringify({ customerCode, persist: true, rows: rowsOf(2) }),
        }),
      )
    const persisted = await postSync()
    expect(persisted.status).toBe(201)
    const persistedBody = (await persisted.json()) as SyncResult
    produced.bomFileIds.push(persistedBody.data.bomFileId)

    // 异步 JSON：内容相同的第二次是重复受理，拿回同一个任务
    const postAsync = () =>
      convertV1Async(
        new Request(`${ORIGIN}/api/v1/convert/async`, {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify({ customerCode, versionLabel: `${marker}-REPLAY`, rows: rowsOf(2) }),
        }),
      )
    const accepted = await postAsync()
    expect(accepted.status).toBe(202)
    const acceptedBody = (await accepted.json()) as { data: { jobId: string; storedFileId: string } }
    produced.jobIds.push(acceptedBody.data.jobId)
    produced.storedFileIds.push(acceptedBody.data.storedFileId)

    // 额度 2 已经用满：新的转化被拒
    expect((await convert(replayKey.plainTextKey, 1)).status).toBe(429)

    // 重放不受额度影响：拿到的还是原来的 BOM 与任务
    const replayed = await postSync()
    expect(replayed.status).toBe(200)
    expect(((await replayed.json()) as SyncResult).data).toMatchObject({
      idempotentReplay: true,
      bomFileId: persistedBody.data.bomFileId,
    })
    const duplicated = await postAsync()
    expect(duplicated.status).toBe(200)
    expect((await duplicated.json()) as { duplicate: boolean; data: { jobId: string } }).toMatchObject({
      duplicate: true,
      data: { jobId: acceptedBody.data.jobId },
    })

    // Excel 导入：判断重放的依据是「同一客户下同样内容的 BOM 已经落库」。先自己存一份同样的内容拿到对象存储里的位置——
    // 接口再存的是同一个 key，收尾时删掉它，不留孤儿文件；再直接建一条这样哈希的 BOM 记录
    const bytes = Buffer.from(`usage-replay-${marker}`)
    const digest = createHash('sha256').update(bytes).digest('hex')
    objects.push(await putObject({ type: 'bom', originalFilename: 'replay.xlsx', buffer: bytes, contentType: XLSX_MIME }))
    const placeholder = await ensureStoredFileRecord(payload, {
      storageKey: `usage-replay/${marker}/placeholder.xlsx`,
      filename: 'placeholder.xlsx',
      originalFilename: 'placeholder.xlsx',
      mimeType: XLSX_MIME,
      size: bytes.length,
      sha256: digest,
      bucket: 'autobom',
      sourceType: 'bom',
    })
    produced.storedFileIds.push(String(placeholder.id))
    const existingBom = await payload.create({
      collection: 'bom-files',
      data: { file: placeholder.id, customer: customerId, versionLabel: `${marker}-EXISTING`, hash: digest, parseStatus: 'completed', rowCount: 1 },
      overrideAccess: true,
    })
    produced.bomFileIds.push(String(existingBom.id))

    const upload = () => {
      const form = new FormData()
      form.set('customerId', customerId)
      form.set('file', new File([bytes], 'replay.xlsx', { type: XLSX_MIME }))
      return importV1(
        new Request(`${ORIGIN}/api/v1/boms/import`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${replayKey.plainTextKey}`, 'sec-fetch-site': 'same-origin' },
          body: form,
        }),
      )
    }
    const replayUpload = await upload()
    expect(replayUpload.status).toBe(200)
    expect(await replayUpload.json()).toMatchObject({ duplicate: true })

    const today = await todayOf(replayKey.id)
    expect(today?.conversions).toBe(2)
    // 行数：同步落库的 2 行 + 异步受理时带上的 2 行（任务还没跑，没有 Worker）
    expect(today?.convertedRows).toBe(4)
  })

  it('并发：额度只剩一个时，同时占名额的转化只受理一个', async () => {
    const raceKey = await issueKey({
      name: `${marker}-race`,
      scopes: ['boms:read'],
      ownerId: String(adminActor.id),
      dailyConversionQuota: 1,
      actor: adminActor as never,
    })
    const todayKey = (await getApiKeyUsage(raceKey.id, { days: 1 }))?.today
    expect(todayKey).toBeTruthy()
    // 用量行先建出来：占名额的那条语句要等在这一行的锁上
    await getDbPool().query('INSERT INTO api_usage_daily (key_id, key_prefix, day, requests) VALUES ($1, $2, $3, 0)', [
      raceKey.id,
      raceKey.keyPrefix,
      todayKey,
    ])

    // 用自己的连接，不占应用那个只有 5 个连接的共享连接池（三个占名额的请求会把池子占满）。
    // 数「有几个等在锁上」要用另一条连接：拿着行锁的那个事务里反复查 pg_stat_activity，读到的是第一次查询时的快照
    const gate = new Client({ connectionString: process.env.DATABASE_URL })
    const poller = new Client({ connectionString: process.env.DATABASE_URL })
    await gate.connect()
    await poller.connect()
    const waitFor = async (condition: () => Promise<boolean>) => {
      const deadline = Date.now() + 10_000
      while (!(await condition())) {
        if (Date.now() > deadline) throw new Error('等不到三个占名额的请求都停在行锁上')
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
    }
    const blockedReservations = async () => {
      const { rows } = await poller.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%INSERT INTO api_usage_daily%'`,
      )
      return Number(rows[0]?.n ?? 0) >= 3
    }
    try {
      // 用另一个连接锁住当天的用量行：三个转化都停在「占名额」上，等它们都到了再放行。
      // 占名额是一条「累加并读回」的语句，后来的一方等前者提交之后读到的才是排在自己之前的累计值；
      // 先读后写的话，三个请求这时候已经各自读完了「还没用」，放行之后会一起被受理
      await gate.query('BEGIN')
      await gate.query('SELECT 1 FROM api_usage_daily WHERE key_id = $1 AND day = $2 FOR UPDATE', [raceKey.id, todayKey])
      const auth = { authType: 'api_key' as const, apiKeyId: raceKey.id, keyPrefix: raceKey.keyPrefix, dailyConversionQuota: 1 }
      const fired = Array.from({ length: 3 }, () =>
        withConversionQuota({
          auth,
          run: async (reserve) => {
            await reserve()
            return { idempotentReplay: false }
          },
          isReplay: (outcome) => outcome.idempotentReplay,
          rowsOf: () => 1,
        }),
      )
      await waitFor(blockedReservations)
      await gate.query('ROLLBACK')

      const settled = await Promise.allSettled(fired)
      expect(settled.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1)
      const rejected = settled.filter((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected')
      expect(rejected).toHaveLength(2)
      for (const outcome of rejected) expect(outcome.reason).toMatchObject({ status: 429, code: 'quota_exceeded' })
    } finally {
      await gate.query('ROLLBACK').catch(() => undefined)
      await gate.end()
      await poller.end()
    }
    const today = await todayOf(raceKey.id)
    expect(today?.conversions).toBe(1)
    expect(today?.convertedRows).toBe(1)
  })

  it('调整额度：没有权限的被拒、非法的取值被拒；调高之后立刻能多用，改成不限之后就不再拦', async () => {
    await expect(setApiKeyDailyQuota(payload, { id: limited.id, dailyConversionQuota: 9, actor: engineerActor as never })).rejects.toMatchObject({ status: 403 })

    // 范围校验在服务里做：回的是读得懂的中文提示。字段自身的校验也会拦住这些值、状态码同样是 400，
    // 所以这里连提示一起断言——只断言状态码的话，服务里不查范围也发现不了
    const rejectMessage = async (value: number) => {
      let caught: unknown
      try {
        await setApiKeyDailyQuota(payload, { id: limited.id, dailyConversionQuota: value, actor: adminActor as never })
      } catch (error) {
        caught = error
      }
      expect(caught).toMatchObject({ status: 400 })
      return String((caught as { message?: string }).message)
    }
    expect(await rejectMessage(0)).toMatch(/^每日转化额度必须是 1 到 1000000 之间的整数/)
    expect(await rejectMessage(2.5)).toMatch(/^每日转化额度必须是 1 到 1000000 之间的整数/)
    expect(await rejectMessage(5_000_000)).toMatch(/^每日转化额度必须是 1 到 1000000 之间的整数/)
    expect((await todayOf(limited.id))?.conversions).toBe(2)

    const raised = await setApiKeyDailyQuota(payload, { id: limited.id, dailyConversionQuota: 3, actor: adminActor as never })
    expect(raised.dailyConversionQuota).toBe(3)
    expect((await convert(limited.plainTextKey, 1)).status).toBe(200)
    // 用满了新的额度
    expect((await convert(limited.plainTextKey, 1)).status).toBe(429)

    await setApiKeyDailyQuota(payload, { id: limited.id, dailyConversionQuota: null, actor: adminActor as never })
    expect((await getApiKeyUsage(limited.id, { days: 1 }))?.limits.dailyConversionQuota).toBeNull()
    expect((await convert(limited.plainTextKey, 1)).status).toBe(200)
    expect((await todayOf(limited.id))?.conversions).toBe(4)

    // 调得比今天已用的还低：之后的转化都被拒，已经受理的不动
    await setApiKeyDailyQuota(payload, { id: limited.id, dailyConversionQuota: 1, actor: adminActor as never })
    expect((await convert(limited.plainTextKey, 1)).status).toBe(429)
    expect((await todayOf(limited.id))?.conversions).toBe(4)

    const audit = await payload.find({
      collection: 'audit-logs',
      where: { and: [{ action: { equals: 'update_api_key_quota' } }, { targetId: { equals: limited.id } }] },
      overrideAccess: true,
    })
    // 调成 3、改成不限、调回 1：三次成功的调整各记一条，被拒的那几次不留审计
    expect(audit.totalDocs).toBe(3)
  })

  it('登录后只看到自己名下的密钥，别人的密钥不会出现', async () => {
    const asEngineer = await getV1Usage(new Request(`${ORIGIN}/api/v1/usage`, { headers: { ...engineer, 'sec-fetch-site': 'same-origin' } }))
    expect(asEngineer.status).toBe(200)
    const engineerReport = (await asEngineer.json()) as { data: { keys: Array<{ keyId: string; todayUsage: UsageReport['todayUsage'] }> } }
    expect(engineerReport.data.keys.map((key) => key.keyId)).toEqual([engineerKey.id])

    await getV1Boms(new Request(`${ORIGIN}/api/v1/boms`, { headers: { 'X-API-Key': engineerKey.plainTextKey } }))
    const afterUse = (await (await getV1Usage(new Request(`${ORIGIN}/api/v1/usage`, { headers: { ...engineer, 'sec-fetch-site': 'same-origin' } }))).json()) as {
      data: { keys: Array<{ keyId: string; todayUsage: UsageReport['todayUsage'] }> }
    }
    expect(afterUse.data.keys[0]?.todayUsage.endpoints['GET /api/v1/boms']).toBe(1)

    const asAdmin = await getV1Usage(new Request(`${ORIGIN}/api/v1/usage`, { headers: { ...admin, 'sec-fetch-site': 'same-origin' } }))
    const adminReport = (await asAdmin.json()) as { data: { keys: Array<{ keyId: string }> } }
    const adminKeyIds = adminReport.data.keys.map((key) => key.keyId)
    expect(adminKeyIds).toEqual(expect.arrayContaining([limited.id, readOnly.id]))
    expect(adminKeyIds).not.toContain(engineerKey.id)
  })

  it('超过每分钟限流的请求回 429 并记「被限流」', async () => {
    const burst = await issueKey({
      name: `${marker}-burst`,
      scopes: ['boms:read'],
      ownerId: String(adminActor.id),
      rateLimitPerMinute: 10,
      actor: adminActor as never,
    })
    resetMemoryRateLimits()
    let limitedResponses = 0
    // 每分钟 10 次：一分钟内的第 11 次起被拦。限流按对齐到整分的 60 秒窗口计数（lib/security/rateLimit.ts），所以每一次请求都
    // 不跨过整分：离整分不到 5 秒就等到下一个窗口再发，这样每一次请求落在哪个窗口是确定的。跨过整分时计数清零，
    // 接着发总会再撞上——放行的次数于是是「换窗口之前放行的」加「最后那个窗口里放行的 10 次」。
    // （此前断言的是放行次数是 10 的整数倍：整分落在头 10 次请求中间时会误报，2026-12-11 改对）
    const windowMs = 60_000
    const currentWindow = () => Math.floor(Date.now() / windowMs)
    const waitAwayFromBoundary = async () => {
      const remaining = windowMs - (Date.now() % windowMs)
      if (remaining < 5000) await new Promise((resolve) => setTimeout(resolve, remaining + 100))
    }
    let window = currentWindow()
    let passedInWindow = 0
    let passedBeforeSwitch = 0
    for (let attempt = 0; attempt < 40 && limitedResponses === 0; attempt += 1) {
      await waitAwayFromBoundary()
      if (currentWindow() !== window) {
        passedBeforeSwitch += passedInWindow
        passedInWindow = 0
        window = currentWindow()
      }
      const response = await getV1Boms(new Request(`${ORIGIN}/api/v1/boms`, { headers: { 'X-API-Key': burst.plainTextKey } }))
      // 等过之后这一次请求应当整个落在同一个窗口里；不成立说明 5 秒的余量不够
      expect(currentWindow(), 'REQUEST_CROSSED_WINDOW_BOUNDARY').toBe(window)
      if (response.status === 429) {
        limitedResponses += 1
        // 限流的 429 也是带 code 的公开错误：Retry-After 与每分钟的限额一起回
        expect(String(response.headers.get('Retry-After'))).toMatch(/^\d+$/)
        const body = (await response.json()) as { code: string; details: { limit: number; windowSec: number } }
        expect(body.code).toBe('rate_limited')
        expect(body.details).toEqual({ limit: 10, windowSec: 60 })
      } else {
        expect(response.status).toBe(200)
        passedInWindow += 1
      }
    }
    expect(limitedResponses).toBe(1)
    const today = await todayOf(burst.id)
    expect(today?.rateLimited).toBe(1)
    // 被拦的那个窗口里正好放行了 10 次；记下的请求数是换窗口之前放行的次数加这 10 次
    expect(passedInWindow).toBe(10)
    expect(today?.requests).toBe(passedBeforeSwitch + passedInWindow)
  })

  it('全体概览按密钥汇总今天与窗口内的数', async () => {
    const overview = await getApiUsageOverview({ days: 1 })
    const limitedRow = overview.keys.find((key) => key.keyId === limited.id)
    expect(limitedRow).toMatchObject({
      keyPrefix: limited.keyPrefix,
      name: `${marker}-limited`,
      ownerEmail: `${adminActor.email as string}`,
      isActive: true,
      dailyConversionQuota: 1,
    })
    expect(limitedRow?.todayUsage.conversions).toBe(4)
    expect(limitedRow?.totals.conversions).toBe(4)
    expect(overview.keys.some((key) => key.keyId === engineerKey.id)).toBe(true)
    expect(overview.totals.requests).toBeGreaterThan(0)
  })
})
