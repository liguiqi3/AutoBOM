// @vitest-environment node
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { POST as importV1 } from '@/app/api/v1/boms/import/route'
import { POST as convertV1 } from '@/app/api/v1/convert/route'
import { GET as getV1Usage } from '@/app/api/v1/usage/route'
import { GET as exportV1 } from '@/app/api/v1/usage/export/route'
import { getDbPool } from '@/lib/db/pool'
import { getImportQueue } from '@/lib/queue/queues'
import { resetMemoryRateLimits } from '@/lib/security/rateLimit'
import { deleteObject } from '@/lib/storage/objectStorage'
import {
  claimDueQuotaAlerts,
  createApiKey,
  getApiKeyUsage,
  getApiUsageDailyRows,
  getApiUsageOverview,
  getOwnedApiKeysUsage,
  revokeApiKey,
  setApiKeyDailyQuota,
  usageRetentionCutoff,
} from '@/modules/platform'
import config from '@/payload.config'
import { runApiUsageMaintenance } from '@/worker/apiUsageWorker'
import { processBomImport, type BomImportJobData } from '@/worker/importWorker'

import { appLogin } from '../helpers/appLogin'
import { withFrozenClock } from '../helpers/frozenClock'
import { makeFixtureBom } from '../helpers/makeFixtureBom'
import { roleId } from '../helpers/roles'
import { lockTeardown } from '../helpers/teardownLock'

// 用量运营闭环（v0.42.0）：对着真实的库走一遍额度提醒（到了阈值发站内通知、同一档只提醒一次、调整额度之后再提醒、
// 多个 Worker 同时跑只发一次、主人停用时跳过）、保留期清理与审计、用量导出成 CSV（密钥、登录两种鉴权与公式防护）、
// Excel 导入完成后回填行数。自建客户、几个账号与几把密钥，收尾按 ID 删

const PASSWORD = 'UsageOps@123456'
const ORIGIN = 'http://localhost:3000'
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

type Session = { cookie: string }
type TodayUsage = NonNullable<Awaited<ReturnType<typeof getApiKeyUsage>>>['todayUsage']

const rowsOf = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    refdes: `C${index + 1}`,
    manufacturerPN: 'GRM188R71C104KAALD',
    qty: 1,
  }))

describe('v0.42.0：用量运营闭环', () => {
  const marker = `usageops-${randomBytes(4).toString('hex')}`
  const created = { users: [] as string[], customers: [] as string[], apiKeys: [] as string[], jobs: [] as string[] }
  const objects = Array<{ bucket: string; storageKey: string }>()
  let payload: Payload
  let admin: Session
  let engineer: Session
  let adminActor: Record<string, unknown>
  let adminUserId = ''
  let engineerUserId = ''
  let sleeperUserId = ''
  let customerId = ''
  let customerCode = ''
  let alertKey: Awaited<ReturnType<typeof createApiKey>>
  let silentKey: Awaited<ReturnType<typeof createApiKey>>
  let engineerKey: Awaited<ReturnType<typeof createApiKey>>
  let formulaKey: Awaited<ReturnType<typeof createApiKey>>
  let importKey: Awaited<ReturnType<typeof createApiKey>>
  let pruneKey: Awaited<ReturnType<typeof createApiKey>>
  let pruneCutoff = ''
  const testStartedAt = new Date()

  const signIn = async (slug: string, roleCode: 'admin' | 'engineer' | 'user'): Promise<{ session: Session; actor: Record<string, unknown> }> => {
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

  const convert = (plainTextKey: string, rows = 1) =>
    convertV1(
      new Request(`${ORIGIN}/api/v1/convert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${plainTextKey}`, 'sec-fetch-site': 'same-origin' },
        body: JSON.stringify({ customerCode, rows: rowsOf(rows) }),
      }),
    )

  const convertMany = async (plainTextKey: string, times: number) => {
    for (let index = 0; index < times; index += 1) {
      const response = await convert(plainTextKey)
      expect(response.status, await response.text()).toBe(200)
    }
  }

  const todayOf = async (apiKeyId: string) => (await getApiKeyUsage(apiKeyId, { days: 1 }))?.todayUsage as TodayUsage

  const alertsOf = async (apiKeyId: string) => {
    const { rows } = await getDbPool().query<{ quota_alerts: Record<string, number> | null }>(
      'SELECT quota_alerts FROM api_usage_daily WHERE key_id = $1 AND day = (SELECT max(day) FROM api_usage_daily WHERE key_id = $1)',
      [apiKeyId],
    )
    return rows[0]?.quota_alerts ?? null
  }

  type NotificationRow = { id: string; recipient_id: string; kind: string; link: string | null; data: Record<string, unknown> }
  const notificationsFor = async (apiKeyId: string) => {
    const { rows } = await getDbPool().query<NotificationRow>('SELECT id, recipient_id, kind::text AS kind, link, data FROM notifications WHERE target_id = $1 ORDER BY created_at', [
      apiKeyId,
    ])
    return rows
  }

  const csvOf = async (request: Request) => {
    const response = await exportV1(request)
    const bytes = new Uint8Array(await response.arrayBuffer())
    // 按 Fetch 的标准，text() 解码 UTF-8 时会去掉开头的 BOM：要验证 BOM 在不在，得看字节
    const hasBom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
    const body = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)
    const headers = {
      status: response.status,
      contentType: response.headers.get('content-type'),
      disposition: response.headers.get('content-disposition'),
      cacheControl: response.headers.get('cache-control'),
    }
    // 去掉开头的 BOM、按 CRLF 拆行，最后一个是结尾换行留下的空串
    const lines = (hasBom ? body.slice(1) : body).split('\r\n')
    return { body, hasBom, lines: lines.slice(0, -1), trailingNewline: body.endsWith('\r\n'), ...headers }
  }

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
    adminUserId = String(adminActor.id)
    const engineerSignedIn = await signIn('engineer', 'engineer')
    engineer = engineerSignedIn.session
    engineerUserId = String(engineerSignedIn.actor.id)
    const sleeperSignedIn = await signIn('sleeper', 'engineer')
    sleeperUserId = String(sleeperSignedIn.actor.id)

    const scopes: Array<'boms:read' | 'boms:write'> = ['boms:read', 'boms:write']
    alertKey = await issueKey({ name: `${marker}-alert`, scopes, ownerId: adminUserId, rateLimitPerMinute: 600, dailyConversionQuota: 10, actor: adminActor as never })
    silentKey = await issueKey({ name: `${marker}-silent`, scopes, ownerId: sleeperUserId, rateLimitPerMinute: 600, dailyConversionQuota: 5, actor: adminActor as never })
    engineerKey = await issueKey({ name: `${marker}-engineer`, scopes, ownerId: engineerUserId, rateLimitPerMinute: 600, actor: adminActor as never })
    formulaKey = await issueKey({ name: '=HYPERLINK("http://evil.example","点我")', scopes: ['boms:read'], ownerId: adminUserId, actor: adminActor as never })
    importKey = await issueKey({ name: `${marker}-import`, scopes, ownerId: adminUserId, rateLimitPerMinute: 600, dailyConversionQuota: 50, actor: adminActor as never })
    pruneKey = await issueKey({ name: `${marker}-prune`, scopes: ['boms:read'], ownerId: adminUserId, actor: adminActor as never })
  }, 60_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    const pool = getDbPool()
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      // 与其它并行用例文件的收尾事务排队执行，不让两边互相等对方锁住的通知行（成因见 helpers/teardownLock.ts）
      await lockTeardown(client)
      // 只清理本用例创建的数据：先查出具体 ID，再按 ID 删，放进一个事务
      const ids = async (sql: string, values: unknown[]) => (await client.query(sql, values)).rows.map((row: { id: string }) => row.id)

      // 任务跑完之后落库的 BOM（中途失败时可能还没登记）：按任务号兜底查出来
      const bomFileIds = await ids('SELECT id FROM bom_files WHERE import_job_id = ANY($1::uuid[])', [created.jobs])
      const staging = await ids('SELECT id FROM staging_bom_rows WHERE import_job_id = ANY($1::uuid[])', [created.jobs])
      const rows = await ids('SELECT id FROM bom_rows WHERE bom_file_id = ANY($1::uuid[])', [bomFileIds])
      const candidates = await ids('SELECT id FROM matching_candidates WHERE bom_row_id = ANY($1::uuid[])', [rows])
      const runs = await ids('SELECT id FROM matching_runs WHERE bom_file_id = ANY($1::uuid[])', [bomFileIds])
      // 来源文件与结果文件的记录：任务的来源文件、任务汇总里的结果文件、BOM 上的文件
      const storedIds = new Set<string>()
      for (const row of (await client.query<{ file_id: string }>('SELECT file_id FROM bom_files WHERE id = ANY($1::uuid[])', [bomFileIds])).rows) {
        if (row.file_id) storedIds.add(row.file_id)
      }
      for (const row of (
        await client.query<{ source_file_id: string | null; final_stats: { conversionFile?: string } | null }>(
          'SELECT source_file_id, final_stats FROM import_jobs WHERE id = ANY($1::uuid[])',
          [created.jobs],
        )
      ).rows) {
        if (row.source_file_id) storedIds.add(row.source_file_id)
        if (row.final_stats?.conversionFile) storedIds.add(String(row.final_stats.conversionFile))
      }
      const storedObjects = (
        await client.query<{ bucket: string; storage_key: string }>('SELECT bucket, storage_key FROM stored_files WHERE id = ANY($1::uuid[])', [[...storedIds]])
      ).rows.map((row) => ({ bucket: row.bucket, storageKey: row.storage_key }))
      const targets = [...created.jobs, ...bomFileIds, ...created.users, ...created.customers]
      // 受理时已经派发到 BullMQ 的任务也一并移除：留在队列里的话，之后启动的 Worker 会来处理一条已经不存在的任务
      const queueJobIds = (
        await client.query<{ job_id: string }>("SELECT job_id FROM job_outbox WHERE payload_data->>'importJobId' = ANY($1::text[])", [created.jobs])
      ).rows.map((row) => row.job_id)
      await client.query('DELETE FROM notifications WHERE target_id::text = ANY($1::text[])', [[...bomFileIds, ...created.jobs, ...created.apiKeys]])
      // 额度提醒发给密钥的主人：按接收人兜底再删一遍本用例账号名下、这两种类型的提醒
      await client.query(
        "DELETE FROM notifications WHERE recipient_id = ANY($1::uuid[]) AND kind IN ('api_quota_warning', 'api_quota_exhausted') AND target_id::text = ANY($2::text[])",
        [created.users, created.apiKeys],
      )
      // 保留期清理留的审计：按动作、对象（截止日）与本用例独有的保留天数认
      if (pruneCutoff) {
        await client.query(
          "DELETE FROM audit_logs WHERE action = 'prune_api_usage' AND target_id = $1 AND created_at >= $2 AND (after_data->>'retentionDays')::int = 397",
          [pruneCutoff, testStartedAt],
        )
      }
      await client.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [
        created.users,
        [...targets, ...created.apiKeys],
      ])
      await client.query('DELETE FROM matching_candidates WHERE id = ANY($1::uuid[])', [candidates])
      await client.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [rows])
      await client.query('DELETE FROM matching_runs WHERE id = ANY($1::uuid[])', [runs])
      await client.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [bomFileIds])
      await client.query('DELETE FROM staging_bom_rows WHERE id = ANY($1::uuid[])', [staging])
      await client.query("DELETE FROM job_outbox WHERE payload_data->>'importJobId' = ANY($1::text[])", [created.jobs])
      await client.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [created.jobs])
      await client.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [[...storedIds]])
      await client.query('DELETE FROM api_usage_daily WHERE key_id = ANY($1::uuid[])', [created.apiKeys])
      await client.query('DELETE FROM api_keys WHERE id = ANY($1::uuid[])', [created.apiKeys])
      await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [created.users])
      await client.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [created.customers])
      await client.query('COMMIT')
      for (const object of [...storedObjects, ...objects]) await deleteObject(object.bucket, object.storageKey).catch(() => undefined)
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

  it('到了 80%：给密钥的主人发一条带链接的站内通知，记下这一档；再跑一轮不重复', async () => {
    await convertMany(alertKey.plainTextKey, 8)
    expect((await todayOf(alertKey.id)).conversions).toBe(8)

    // 扫描是全库的：并行跑着的别的用例的密钥也可能在同一轮里被提醒，所以汇总只断言自洽，结果按自己这把密钥断言
    const summary = await runApiUsageMaintenance(payload)
    expect(summary.alertsScanned).toBeGreaterThanOrEqual(1)
    expect(summary.alertsSent).toBe(summary.notified + summary.failed)

    const notifications = await notificationsFor(alertKey.id)
    expect(notifications).toHaveLength(1)
    expect(notifications[0]?.recipient_id).toBe(adminUserId)
    expect(notifications[0]?.kind).toBe('api_quota_warning')
    expect(notifications[0]?.link).toBe('/account/api-usage')
    expect(notifications[0]?.data).toMatchObject({ name: `${marker}-alert`, prefix: alertKey.keyPrefix, used: 8, limit: 10, level: 80 })
    expect(String(notifications[0]?.data.dueAt)).toMatch(/T16:00:00\.000Z$/)
    expect(await alertsOf(alertKey.id)).toEqual({ 80: 10 })

    // 再跑一轮：同一档、同一个额度不再提醒
    await runApiUsageMaintenance(payload)
    expect(await notificationsFor(alertKey.id)).toHaveLength(1)
    expect((await claimDueQuotaAlerts()).claimed.filter((alert) => alert.apiKeyId === alertKey.id)).toEqual([])
    expect(await notificationsFor(engineerKey.id)).toEqual([])
  }, 120_000)

  it('额度用完：提醒「已用完」；用量报表、名下报表与全体概览列出已提醒的阈值', async () => {
    await convertMany(alertKey.plainTextKey, 2)
    const rejected = await convert(alertKey.plainTextKey)
    expect(rejected.status).toBe(429)

    await runApiUsageMaintenance(payload)
    expect(await alertsOf(alertKey.id)).toEqual({ 80: 10, 100: 10 })
    const notifications = await notificationsFor(alertKey.id)
    expect(notifications.map((notification) => notification.kind)).toEqual(['api_quota_warning', 'api_quota_exhausted'])
    expect(notifications[1]?.data).toMatchObject({ used: 10, limit: 10, level: 100 })

    expect((await getApiKeyUsage(alertKey.id, { days: 1 }))?.quotaAlerts).toEqual(['80', '100'])
    const owned = await getOwnedApiKeysUsage(adminUserId, { days: 1 })
    expect(owned.keys.find((key) => key.keyId === alertKey.id)?.quotaAlerts).toEqual(['80', '100'])
    expect(owned.keys.find((key) => key.keyId === engineerKey.id)).toBeUndefined()
    const overview = await getApiUsageOverview({ days: 1 })
    expect(overview.keys.find((key) => key.keyId === alertKey.id)?.quotaAlerts).toEqual(['80', '100'])
    // 用了但没设额度的密钥（全体概览只列窗口内有用量的）：没有提醒过是空数组
    await getV1Usage(new Request(`${ORIGIN}/api/v1/usage`, { headers: { Authorization: `Bearer ${engineerKey.plainTextKey}`, 'sec-fetch-site': 'same-origin' } }))
    const afterUse = await getApiUsageOverview({ days: 1 })
    expect(afterUse.keys.find((key) => key.keyId === engineerKey.id)?.quotaAlerts).toEqual([])

    // 接口上看得到
    const response = await getV1Usage(new Request(`${ORIGIN}/api/v1/usage?days=1`, { headers: { Authorization: `Bearer ${alertKey.plainTextKey}` } }))
    expect(((await response.json()) as { data: { quotaAlerts: string[] } }).data.quotaAlerts).toEqual(['80', '100'])

    await runApiUsageMaintenance(payload)
    expect(await notificationsFor(alertKey.id)).toHaveLength(2)
  }, 120_000)

  it('调整额度之后：同一档按新额度再提醒一次', async () => {
    await setApiKeyDailyQuota(payload, { id: alertKey.id, dailyConversionQuota: 20, actor: adminActor as never })
    // 10 次还没到新额度的 80%（16 次）
    await runApiUsageMaintenance(payload)
    expect(await notificationsFor(alertKey.id)).toHaveLength(2)

    await convertMany(alertKey.plainTextKey, 6)
    await runApiUsageMaintenance(payload)
    expect(await alertsOf(alertKey.id)).toEqual({ 80: 20, 100: 10 })
    const notifications = await notificationsFor(alertKey.id)
    expect(notifications.map((notification) => notification.kind)).toEqual(['api_quota_warning', 'api_quota_exhausted', 'api_quota_warning'])
    expect(notifications[2]?.data).toMatchObject({ used: 16, limit: 20, level: 80 })
  }, 120_000)

  it('主人账号已停用的密钥不提醒、也不占掉这一档；重新启用之后再提醒', async () => {
    await convertMany(silentKey.plainTextKey, 5)
    await payload.update({ collection: 'users', id: sleeperUserId, data: { status: 'disabled' }, overrideAccess: true })

    await runApiUsageMaintenance(payload)
    expect(await notificationsFor(silentKey.id)).toEqual([])
    expect(await alertsOf(silentKey.id)).toBeNull()

    await payload.update({ collection: 'users', id: sleeperUserId, data: { status: 'active' }, overrideAccess: true })
    // 额度 5 的 80% 是 4 次、现在 5 次：两档一起到，只发「已用完」
    await runApiUsageMaintenance(payload)
    expect(await alertsOf(silentKey.id)).toEqual({ 80: 5, 100: 5 })
    const notifications = await notificationsFor(silentKey.id)
    expect(notifications.map((notification) => [notification.recipient_id, notification.kind])).toEqual([[sleeperUserId, 'api_quota_exhausted']])
    await runApiUsageMaintenance(payload)
    expect(await notificationsFor(silentKey.id)).toHaveLength(1)
  }, 120_000)

  it('已吊销的密钥用量够了也不提醒', async () => {
    const revokedKey = await issueKey({ name: `${marker}-revoked`, scopes: ['boms:read'], ownerId: adminUserId, rateLimitPerMinute: 600, dailyConversionQuota: 10, actor: adminActor as never })
    await convertMany(revokedKey.plainTextKey, 8)
    await revokeApiKey(payload, { id: revokedKey.id, actor: adminActor as never })
    await runApiUsageMaintenance(payload)
    expect(await notificationsFor(revokedKey.id)).toEqual([])
    expect(await alertsOf(revokedKey.id)).toBeNull()
  }, 120_000)

  it('多个 Worker 同时跑：同一条提醒只发一次', async () => {
    const raceKey = await issueKey({ name: `${marker}-race`, scopes: ['boms:read'], ownerId: adminUserId, rateLimitPerMinute: 600, dailyConversionQuota: 10, actor: adminActor as never })
    await convertMany(raceKey.plainTextKey, 8)

    const summaries = await Promise.all([runApiUsageMaintenance(payload), runApiUsageMaintenance(payload), runApiUsageMaintenance(payload)])
    for (const summary of summaries) expect(summary.failed).toBe(0)
    expect(await notificationsFor(raceKey.id)).toHaveLength(1)
    expect(await alertsOf(raceKey.id)).toEqual({ 80: 10 })

    // 这时已经没有可认领的了
    expect((await claimDueQuotaAlerts()).claimed.filter((alert) => alert.apiKeyId === raceKey.id)).toEqual([])
  }, 120_000)

  it('阈值可以配置：按环境变量里的档位提醒', async () => {
    vi.stubEnv('API_USAGE_QUOTA_ALERT_THRESHOLDS', '50,90')
    const customKey = await issueKey({ name: `${marker}-custom`, scopes: ['boms:read'], ownerId: adminUserId, rateLimitPerMinute: 600, dailyConversionQuota: 10, actor: adminActor as never })
    await convertMany(customKey.plainTextKey, 5)
    const summary = await runApiUsageMaintenance(payload)
    // 阈值换成 50 与 90 之后，前面几把密钥也会按新档位各再提醒一次：这里只看这一把
    expect(summary.warned).toBeGreaterThanOrEqual(1)
    const notifications = await notificationsFor(customKey.id)
    expect(notifications).toHaveLength(1)
    expect(notifications[0]?.kind).toBe('api_quota_warning')
    expect(notifications[0]?.data).toMatchObject({ used: 5, limit: 10, level: 50 })
    expect(await alertsOf(customKey.id)).toEqual({ 50: 10 })
    vi.unstubAllEnvs()
    // 恢复默认阈值之后，这一把在 80% 之前不会再提醒
    expect((await claimDueQuotaAlerts()).claimed.filter((alert) => alert.apiKeyId === customKey.id)).toEqual([])
  }, 120_000)

  it('保留期：过了保留期的用量行被清理并留一条审计；没过的不动，再跑一轮不重复记', async () => {
    vi.stubEnv('API_USAGE_RETENTION_DAYS', '397')
    const now = new Date()
    pruneCutoff = usageRetentionCutoff(now, 397)
    const yesterday = usageRetentionCutoff(now, 398)
    const dayBefore = usageRetentionCutoff(now, 399)
    const today = (await todayOf(pruneKey.id)).day
    const pool = getDbPool()
    const insert = (day: string, withAlert = false) =>
      pool.query(
        withAlert
          ? `INSERT INTO api_usage_daily (key_id, key_prefix, day, requests, conversions, quota_alerts) VALUES ($1, $2, $3, 3, 1, '{"80": 1}'::jsonb)`
          : 'INSERT INTO api_usage_daily (key_id, key_prefix, day, requests, conversions) VALUES ($1, $2, $3, 3, 1)',
        [pruneKey.id, pruneKey.keyPrefix, day],
      )
    await insert(dayBefore)
    await insert(yesterday, true)
    await insert(pruneCutoff, true)
    // 保留期之内、但不是今天的一天：带着提醒记录，不算「今日已提醒」。这把密钥今天没有用量行——
    // 窗口里的行都带着提醒记录，「今日已提醒」仍然是空（不看今天那一行的话，无论按什么顺序汇总都会露出来）
    const tenDaysAgo = usageRetentionCutoff(now, 10)
    await insert(tenDaysAgo, true)

    const summary = await runApiUsageMaintenance(payload)
    expect(summary.retentionDays).toBe(397)
    // 清理是全库的：并行的用例如果也留了过期的行，会一起清掉，所以只断言下限
    expect(summary.pruned).toBeGreaterThanOrEqual(2)
    const left = await pool.query<{ day: string }>('SELECT day FROM api_usage_daily WHERE key_id = $1 ORDER BY day', [pruneKey.id])
    expect(left.rows.map((row) => row.day)).toEqual([pruneCutoff, tenDaysAgo].sort())
    // 「今日已提醒」只看今天那一行：今天没有用量行就是没有提醒
    expect((await getApiUsageOverview({ days: 30 })).keys.find((key) => key.keyId === pruneKey.id)?.quotaAlerts).toEqual([])
    expect((await pool.query('SELECT 1 FROM api_usage_daily WHERE key_id = $1 AND day = $2', [pruneKey.id, today])).rows).toHaveLength(0)

    const audit = await pool.query<{ after_data: Record<string, unknown>; module: string; target_type: string }>(
      "SELECT after_data, module::text AS module, target_type FROM audit_logs WHERE action = 'prune_api_usage' AND target_id = $1 AND created_at >= $2 AND (after_data->>'retentionDays')::int = 397",
      [pruneCutoff, testStartedAt],
    )
    expect(audit.rows).toHaveLength(1)
    expect(audit.rows[0]?.after_data).toMatchObject({ beforeDay: pruneCutoff, retentionDays: 397 })
    expect(Number(audit.rows[0]?.after_data.deleted)).toBeGreaterThanOrEqual(2)
    expect(audit.rows[0]?.module).toBe('system')
    expect(audit.rows[0]?.target_type).toBe('api-usage-daily')

    // 再跑一轮：没有可清理的，也不再多记一条审计
    expect(await runApiUsageMaintenance(payload)).toMatchObject({ retentionDays: 397, pruned: 0 })
    const again = await pool.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM audit_logs WHERE action = 'prune_api_usage' AND target_id = $1 AND created_at >= $2 AND (after_data->>'retentionDays')::int = 397",
      [pruneCutoff, testStartedAt],
    )
    expect(again.rows[0]?.n).toBe('1')

    // 0 表示一直保留
    vi.stubEnv('API_USAGE_RETENTION_DAYS', '0')
    await insert(dayBefore)
    expect(await runApiUsageMaintenance(payload)).toMatchObject({ retentionDays: 0, pruned: 0 })
    const kept = await pool.query<{ n: string }>('SELECT count(*)::text AS n FROM api_usage_daily WHERE key_id = $1 AND day = $2', [pruneKey.id, dayBefore])
    expect(kept.rows[0]?.n).toBe('1')
    vi.unstubAllEnvs()
  }, 60_000)

  it('导出（密钥鉴权）：这把密钥逐日的用量，各接口一列；这次导出自己也记一次请求', async () => {
    const before = await todayOf(alertKey.id)
    const csv = await csvOf(new Request(`${ORIGIN}/api/v1/usage/export?days=3`, { headers: { Authorization: `Bearer ${alertKey.plainTextKey}` } }))
    expect(csv.status).toBe(200)
    expect(csv.hasBom).toBe(true)
    expect(csv.contentType).toBe('text/csv; charset=utf-8')
    expect(csv.disposition).toBe('attachment; filename="autobom-api-usage-key-3d.csv"')
    expect(csv.cacheControl).toBe('no-store')
    expect(csv.trailingNewline).toBe(true)
    expect(csv.lines).toHaveLength(4)
    expect(csv.lines[0]).toMatch(/^day,requests,conversions,converted_rows,rate_limited,denied(,|$)/)
    expect(csv.lines[3]?.startsWith(`${before.day},`)).toBe(true)
    // 最后一行是今天：转化次数与用量报表对得上
    expect(Number(csv.lines[3]?.split(',')[2])).toBe(before.conversions)
    expect(csv.lines[0]).toContain('POST /api/v1/convert')
    // 别的密钥不会出现
    expect(csv.body).not.toContain(silentKey.keyPrefix)

    const after = await todayOf(alertKey.id)
    expect((after.endpoints['GET /api/v1/usage/export'] ?? 0) - (before.endpoints['GET /api/v1/usage/export'] ?? 0)).toBe(1)

    // 天数：夹在 1 到 90，不是数字按默认的 7
    const one = await csvOf(new Request(`${ORIGIN}/api/v1/usage/export?days=0`, { headers: { Authorization: `Bearer ${alertKey.plainTextKey}` } }))
    expect(one.disposition).toBe('attachment; filename="autobom-api-usage-key-1d.csv"')
    expect(one.lines).toHaveLength(2)
    const wide = await csvOf(new Request(`${ORIGIN}/api/v1/usage/export?days=500`, { headers: { 'X-API-Key': alertKey.plainTextKey } }))
    expect(wide.disposition).toBe('attachment; filename="autobom-api-usage-key-90d.csv"')
    expect(wide.lines).toHaveLength(91)
    const junk = await csvOf(new Request(`${ORIGIN}/api/v1/usage/export?days=abc`, { headers: { 'X-API-Key': alertKey.plainTextKey } }))
    expect(junk.disposition).toBe('attachment; filename="autobom-api-usage-key-7d.csv"')
    expect(junk.lines).toHaveLength(8)
  }, 60_000)

  it('导出（登录后）：自己名下全部密钥的，别人的不会出现；公式开头的名称被防护', async () => {
    // 先让两把密钥都有点用量
    await getV1Usage(new Request(`${ORIGIN}/api/v1/usage`, { headers: { Authorization: `Bearer ${formulaKey.plainTextKey}`, 'sec-fetch-site': 'same-origin' } }))
    await getV1Usage(new Request(`${ORIGIN}/api/v1/usage`, { headers: { Authorization: `Bearer ${engineerKey.plainTextKey}`, 'sec-fetch-site': 'same-origin' } }))

    const asAdmin = await csvOf(new Request(`${ORIGIN}/api/v1/usage/export?days=2`, { headers: { ...admin, 'sec-fetch-site': 'same-origin' } }))
    expect(asAdmin.status).toBe(200)
    expect(asAdmin.hasBom).toBe(true)
    expect(asAdmin.disposition).toBe('attachment; filename="autobom-api-usage-mine-2d.csv"')
    expect(asAdmin.lines[0]).toBe('key_prefix,key_name,is_active,daily_conversion_quota,day,requests,conversions,converted_rows,rate_limited,denied')
    expect(asAdmin.body).toContain(alertKey.keyPrefix)
    expect(asAdmin.body).toContain(formulaKey.keyPrefix)
    expect(asAdmin.body).not.toContain(engineerKey.keyPrefix)
    // 以 = 开头的名称前面补了单引号：表格软件不会把它当成公式
    expect(asAdmin.body).toContain(`${formulaKey.keyPrefix},"'=HYPERLINK(""http://evil.example"",""点我"")",true,`)
    expect(asAdmin.lines.some((line) => /,[=+@]/.test(line.replace(/"[^"]*"/g, '"')))).toBe(false)

    const asEngineer = await csvOf(new Request(`${ORIGIN}/api/v1/usage/export?days=2`, { headers: { ...engineer, 'sec-fetch-site': 'same-origin' } }))
    expect(asEngineer.status).toBe(200)
    expect(asEngineer.body).toContain(engineerKey.keyPrefix)
    expect(asEngineer.body).not.toContain(alertKey.keyPrefix)

    // 全体密钥每一天的记录（管理人员导出用的那份）：带着绑定账号的邮箱
    const rows = await getApiUsageDailyRows({ days: 1 })
    const alertRows = rows.filter((row) => row.keyPrefix === alertKey.keyPrefix)
    expect(alertRows).toHaveLength(1)
    expect(alertRows[0]).toMatchObject({ name: `${marker}-alert`, ownerEmail: `${marker}-admin@autobom.local`, isActive: true, dailyConversionQuota: 20 })
  }, 60_000)

  it('导出：无效的密钥与未登录都回 401', async () => {
    const invalid = await exportV1(new Request(`${ORIGIN}/api/v1/usage/export`, { headers: { Authorization: 'Bearer abk_live_invalid_key_for_int' } }))
    expect(invalid.status).toBe(401)
    const anonymous = await exportV1(new Request(`${ORIGIN}/api/v1/usage/export`))
    expect(anonymous.status).toBe(401)
  }, 30_000)

  it('Excel 导入：受理时行数按 0 计，任务跑完后把实际行数补到受理那一天；同一个任务再跑一遍不重复补', async () => {
    const excelVersionLabel = `usageops-${marker}-label`
    const versionLabelOfJobBom = async (jobId: string) => {
      const doc = await payload.findByID({ collection: 'import-jobs', id: jobId, depth: 0, overrideAccess: true })
      const bomId = String((doc.finalStats as { bomFile?: string } | null)?.bomFile)
      expect(bomId).not.toBe('undefined')
      return String((await payload.findByID({ collection: 'bom-files', id: bomId, depth: 0, overrideAccess: true })).versionLabel)
    }
    const upload = async (headers: Record<string, string>) => {
      // 每次生成一份新的文件：同一份文件对同一客户再传一次会被当成重放
      const form = new FormData()
      form.set('customerId', customerId)
      // 版本标识：SDK 的 Excel 导入会带；Worker 建的 BOM 用它，不带给原始文件名
      form.set('versionLabel', excelVersionLabel)
      form.set('file', new File([await readFile(await makeFixtureBom())], `usageops-${marker}.xlsx`, { type: XLSX_MIME }))
      return importV1(new Request(`${ORIGIN}/api/v1/boms/import`, { method: 'POST', headers, body: form }))
    }
    const accepted = await upload({ Authorization: `Bearer ${importKey.plainTextKey}`, 'sec-fetch-site': 'same-origin' })
    // 正文只能读一次：先读成文本再断言、再解析
    const acceptedText = await accepted.text()
    expect(accepted.status, acceptedText).toBe(202)
    const acceptedBody = JSON.parse(acceptedText) as { data: { jobId: string; storedFileId: string } }
    created.jobs.push(acceptedBody.data.jobId)

    const acceptedAt = await todayOf(importKey.id)
    expect(acceptedAt.conversions).toBe(1)
    expect(acceptedAt.convertedRows).toBe(0)
    const job = await payload.findByID({ collection: 'import-jobs', id: acceptedBody.data.jobId, depth: 0, overrideAccess: true })
    expect(job.stagingStats).toMatchObject({ source: 'api-v1', apiKeyUsage: { apiKeyId: importKey.id, keyPrefix: importKey.keyPrefix, day: acceptedAt.day } })

    // 外箱里的任务数据就是 Worker 实际拿到的那份：直接拿它调处理函数
    const outbox = await getDbPool().query<{ job_name: string; job_id: string; payload_data: BomImportJobData }>(
      "SELECT job_name, job_id, payload_data FROM job_outbox WHERE payload_data->>'importJobId' = $1 ORDER BY created_at DESC LIMIT 1",
      [acceptedBody.data.jobId],
    )
    expect(outbox.rows[0]?.job_name).toBe('bom-import')
    const jobData = outbox.rows[0]?.payload_data as BomImportJobData
    // 冻住时间：工作簿里的创建时间精确到秒，两轮在同一个「时刻」跑，自动导出的结果就逐字节相同。
    // 时刻取「现在」、两轮共用：原因见 withFrozenClock
    const frozenAt = new Date()
    const runImport = (attempt: number) =>
      withFrozenClock(frozenAt, () =>
        processBomImport({ data: jobData, attemptsMade: attempt, opts: { attempts: 3 }, id: `${outbox.rows[0]?.job_id}-${attempt}` } as never),
      )
    await runImport(0)
    expect((await payload.findByID({ collection: 'import-jobs', id: acceptedBody.data.jobId, depth: 0, overrideAccess: true })).status).toBe('completed')
    // 上传时带的版本标识落到了 BOM 上（任务数据里的 versionLabel 由受理路由写入外箱）
    expect(await versionLabelOfJobBom(acceptedBody.data.jobId)).toBe(excelVersionLabel)

    const completed = await todayOf(importKey.id)
    expect(completed.conversions).toBe(1)
    expect(completed.convertedRows).toBe(3)

    // 队列在提交之后才抛错的话，同一个任务会被再跑一遍：行数不能加第二次。
    // 自动导出的结果与上一轮逐字节相同、存储键也相同——文件库登记入口复用上一轮的记录，重跑不会撞上唯一约束
    // （v0.43.0 之前这里会抛错：结果文件的记录一直都在，再建一次就撞上 storageKey 唯一约束）
    const firstRun = await payload.findByID({ collection: 'import-jobs', id: acceptedBody.data.jobId, depth: 0, overrideAccess: true })
    const firstConversionFile = String((firstRun.finalStats as { conversionFile?: string }).conversionFile)
    expect((await getDbPool().query('SELECT id FROM stored_files WHERE id = $1::uuid', [firstConversionFile])).rows).toHaveLength(1)

    await runImport(1)
    const rerun = await payload.findByID({ collection: 'import-jobs', id: acceptedBody.data.jobId, depth: 0, overrideAccess: true })
    expect(rerun.status).toBe('completed')
    expect(await versionLabelOfJobBom(acceptedBody.data.jobId)).toBe(excelVersionLabel)
    expect(String((rerun.finalStats as { conversionFile?: string }).conversionFile)).toBe(firstConversionFile)
    expect((await getDbPool().query('SELECT id FROM stored_files WHERE id = $1::uuid', [firstConversionFile])).rows).toHaveLength(1)
    expect((await todayOf(importKey.id)).convertedRows).toBe(3)
    expect((await todayOf(importKey.id)).conversions).toBe(1)

    // 登录后的上传不记用量归属：那是会话鉴权，没有密钥
    const webUpload = await upload({ ...admin, 'sec-fetch-site': 'same-origin' })
    const webText = await webUpload.text()
    expect(webUpload.status, webText).toBe(202)
    const webJob = JSON.parse(webText) as { data: { jobId: string } }
    created.jobs.push(webJob.data.jobId)
    const webJobDoc = await payload.findByID({ collection: 'import-jobs', id: webJob.data.jobId, depth: 0, overrideAccess: true })
    expect((webJobDoc.stagingStats as Record<string, unknown>).apiKeyUsage).toBeUndefined()
  }, 180_000)
})
