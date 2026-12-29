// @vitest-environment node
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { POST as registerRoute } from '@/app/api/auth/register/route'
import config from '@/payload.config'
import { deniedMessage } from '@/lib/access/policy'
import { countActiveBomLocks, isBomJobLocked, withBomJobLock } from '@/lib/db/bomMutex'
import { getDbPool } from '@/lib/db/pool'
import { loadCapacityTrendReport, recordCapacitySnapshot, runCapacitySnapshotTick } from '@/lib/capacityTrendStore'
import { loadStorageReport, loadSystemDiagnostics } from '@/lib/diagnostics'
import { loadQueueMonitor, operateQueueJob, type QueueJobAuditInput, type QueueJobOperation } from '@/lib/queue/monitor'
import { getImportQueue, getRedisConnection } from '@/lib/queue/queues'
import {
  DEFAULT_SYSTEM_SETTINGS,
  invalidateSystemSettings,
  normalizeSystemSettings,
  pickSystemSettings,
  readSystemSettings,
  type SystemSettingsValues,
} from '@/lib/settings'
import { notifyRecipients, pruneReadNotifications } from '@/modules/notify'
import { recordAudit } from '@/modules/platform'
import { enterReviewQueue } from '@/modules/review'
import { roleId } from '../helpers/roles'
import { lockTeardown } from '../helpers/teardownLock'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const HOUR = 3600_000
const DAY = 24 * HOUR

type ActorDoc = Awaited<ReturnType<Payload['findByID']>> & { collection: 'users' }

// 阶段 6 第一轮（N6-01 / N6-02 / N6-03）：数据库级 BOM 互斥锁、系统设置及其开关、队列监控与诊断。
// 系统设置是整库共用的一份：会影响到别的用例的开关（IM 推送、通知保留期、默认复核时限、自动沿用）
// 不去改库里那一份，而是用一份替代的读取结果预热读取器的进程内缓存（primeSettings），用完清掉，
// 这样别的用例文件看到的仍是默认值；自助注册的开关是注册入口实时读库的，那一条例外：改库并在 finally 还原
describe('阶段 6：BOM 任务互斥锁、系统设置、队列监控与诊断', () => {
  let payload: Payload
  const marker = `ops-${Date.now().toString(36)}`
  const userIds: string[] = []
  const createdIds = { bomFiles: [] as string[], customers: [] as string[], storedFiles: [] as string[] }
  const jobIds: string[] = []
  let adminDoc: ActorDoc | undefined
  let engineerDoc: ActorDoc | undefined
  let auditorDoc: ActorDoc | undefined
  let plainDoc: ActorDoc | undefined

  const account = async (slug: string, roleCode: 'admin' | 'engineer' | 'auditor' | 'user') => {
    const rid = await roleId(payload, roleCode)
    const user = await payload.create({
      collection: 'users',
      data: { email: `${marker}-${slug}@autobom.local`, username: `${marker}-${slug}`, password: 'TestPassword123!', role: rid, status: 'active' } as never,
      overrideAccess: true,
    })
    userIds.push(String(user.id))
    const loaded = await payload.findByID({ collection: 'users', id: user.id, depth: 1, overrideAccess: true })
    return { ...(loaded as object), collection: 'users' as const } as ActorDoc
  }

  // 用一份替代的设置预热读取缓存：之后的 readSystemSettings（不管传哪个 payload）在缓存有效期内都拿到这一份
  const primeSettings = async (overrides: Partial<SystemSettingsValues>) => {
    invalidateSystemSettings()
    await readSystemSettings({
      findGlobal: async () => ({ ...DEFAULT_SYSTEM_SETTINGS, ...overrides }),
      logger: undefined,
    } as never)
  }

  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    adminDoc = await account('admin', 'admin')
    engineerDoc = await account('engineer', 'engineer')
    // 审计员：能进后台（admin.access、jobs.read），但不能重试、清理任务，也不能改系统设置
    auditorDoc = await account('auditor', 'auditor')
    plainDoc = await account('plain', 'user')
  })

  afterAll(async () => {
    invalidateSystemSettings()
    const pool = getDbPool()
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      // 与其它并行用例文件的收尾事务排队执行，不让两边互相等对方锁住的通知行（成因见 helpers/teardownLock.ts）
      await lockTeardown(client)
      // 只删本用例造的记录：ID 都是从创建结果里原样记下来的
      await client.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [
        userIds,
        [...userIds, ...createdIds.bomFiles, ...createdIds.customers, ...createdIds.storedFiles, ...jobIds, 'system-settings', 'ops-lock-test-bom', 'ops-bom'],
      ])
      await client.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [createdIds.bomFiles])
      await client.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [createdIds.customers])
      await client.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [createdIds.storedFiles])
      // 通知、会话等对 users 是级联删除
      await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
      // 自助注册的开关被改坏时（反向验证），用例里那次「应被拒绝」的注册会真的建出账号：按邮箱查出 ID 再删
      const leftover = await client.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [`${marker}-new@autobom.local`])
      for (const row of leftover.rows) await client.query('DELETE FROM users WHERE id = $1', [row.id])
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
    for (const jobId of jobIds) await getImportQueue()
      .getJob(jobId)
      .then((job) => job?.remove().catch(() => undefined))
  })

  it('N6-01：同一份 BOM 的数据库级互斥锁，跨连接互斥、等待超时报 409、释放后可再获取', async () => {
    const bomId = 'ops-lock-test-bom'
    const pool = getDbPool()
    expect(await isBomJobLocked(bomId)).toBe(false)

    // 连接 A 持锁
    const clientA = await pool.connect()
    await clientA.query('SELECT pg_try_advisory_lock($1::int, hashtext($2::text))', [1094864717, bomId])
    expect(await isBomJobLocked(bomId)).toBe(true)
    expect(await countActiveBomLocks()).toBeGreaterThanOrEqual(1)

    // 连接 B 立即获取失败 → 409
    await expect(withBomJobLock(bomId, { waitMs: 0 }, async () => 'never')).rejects.toMatchObject({ status: 409 })

    // 连接 B 等待期间 A 释放 → B 拿到锁并执行
    const lateRelease = sleep(400).then(() => clientA.query('SELECT pg_advisory_unlock($1::int, hashtext($2::text))', [1094864717, bomId]))
    const result = await withBomJobLock(bomId, { waitMs: 3000 }, async () => {
      await sleep(80)
      return 'acquired'
    })
    await lateRelease
    clientA.release()
    expect(result).toBe('acquired')
    expect(await isBomJobLocked(bomId)).toBe(false)

    // work 抛错时锁也被释放
    await expect(
      withBomJobLock(bomId, { waitMs: 0 }, async () => {
        throw new Error('boom')
      }),
    ).rejects.toThrow('boom')
    expect(await isBomJobLocked(bomId)).toBe(false)
  })

  it('系统设置读取器：读不到时按默认值、整理异常输入、缓存与失效', async () => {
    // 没有 findGlobal 的替代对象（迁移还没跑、或单元测试里的替身）：按默认值，不抛错
    invalidateSystemSettings()
    const fallback = await readSystemSettings({ logger: undefined } as never)
    expect(fallback).toEqual(DEFAULT_SYSTEM_SETTINGS)

    // 异常输入：缺的、类型不对的取默认值；站点名称留空回落到 AutoBOM
    expect(
      normalizeSystemSettings({
        siteName: '  ',
        defaultReviewSlaHours: -5,
        notificationRetentionDays: '30',
        enableSelfRegistration: 'yes',
        enableImNotifications: false,
        maintenanceNotice: '维护',
      } as never),
    ).toEqual({ ...DEFAULT_SYSTEM_SETTINGS, enableImNotifications: false, maintenanceNotice: '维护' })

    // 数据维护四项的默认值（v0.43.0）：宽限期 7 天、默认不自动回收、已派发的外箱保留 30 天、已送达的投递日志保留 90 天
    expect(DEFAULT_SYSTEM_SETTINGS).toMatchObject({ orphanObjectGraceDays: 7, autoReclaimOrphanObjects: false, jobOutboxRetentionDays: 30, webhookDeliveryRetentionDays: 90 })
    // 宽限期只认 1–365 的整数（与后台表单的范围一致）：0、负数、小数、超出的都落回默认——落成 0 就成了「没有宽限期」。
    // 保留期的 0 是合法值（一直保留），保留下来
    const grace = (value: unknown) => normalizeSystemSettings({ orphanObjectGraceDays: value } as never).orphanObjectGraceDays
    for (const invalid of [0, -1, 1.5, 366, Number.NaN, '7', null]) expect(grace(invalid), `grace ${String(invalid)}`).toBe(7)
    expect(grace(1)).toBe(1)
    expect(grace(365)).toBe(365)
    expect(normalizeSystemSettings({ jobOutboxRetentionDays: 0, webhookDeliveryRetentionDays: 0 } as never)).toMatchObject({ jobOutboxRetentionDays: 0, webhookDeliveryRetentionDays: 0 })
    expect(normalizeSystemSettings({ autoReclaimOrphanObjects: true } as never).autoReclaimOrphanObjects).toBe(true)

    // 审计快照取系统设置的这十七项（含数据维护的四项、发布前仿真的三项、注册邀请码与容量告警的两个阈值）
    expect(Object.keys(pickSystemSettings(null))).toEqual([
      'siteName',
      'defaultReviewSlaHours',
      'notificationRetentionDays',
      'enableSelfRegistration',
      'enableAutoCarryOver',
      'enableImNotifications',
      'maintenanceNotice',
      'orphanObjectGraceDays',
      'autoReclaimOrphanObjects',
      'jobOutboxRetentionDays',
      'webhookDeliveryRetentionDays',
      'ruleSimulationGateEnabled',
      'ruleSimulationMaxRateDrop',
      'ruleSimulationSampleBomIds',
      'registrationInviteCode',
      'capacityAlertWarnPct',
      'capacityAlertCriticalPct',
    ])

    // 缓存：两次读取是同一份对象，失效之后重新读
    invalidateSystemSettings()
    const first = await readSystemSettings(payload)
    expect(await readSystemSettings(payload)).toBe(first)
    invalidateSystemSettings()
    expect(await readSystemSettings(payload)).not.toBe(first)
    expect(first.defaultReviewSlaHours).toBe(0)
  })

  it('N6-02：系统设置全局配置，修改需 roles.manage 且每次变更写审计，改完立即生效', async () => {
    // 工程师不能改
    await expect(
      payload.updateGlobal({
        slug: 'system-settings',
        data: { siteName: '不应成功' } as never,
        user: engineerDoc as never,
        overrideAccess: false,
      }),
    ).rejects.toThrow()

    // 管理员修改成功，并写审计 update_system_settings（afterData 与 meta.previous 都是完整的七项）
    const siteName = `站点-${marker}`
    const updated = await payload.updateGlobal({
      slug: 'system-settings',
      data: { siteName, maintenanceNotice: '周日 02:00 升级维护' } as never,
      user: adminDoc as never,
      overrideAccess: false,
    })
    expect(updated.siteName).toBe(siteName)
    expect(updated.maintenanceNotice).toContain('升级维护')

    const audits = await payload.find({
      collection: 'audit-logs',
      where: { and: [{ action: { equals: 'update_system_settings' } }, { targetId: { equals: 'system-settings' } }] },
      limit: 5,
      depth: 0,
      overrideAccess: true,
    })
    expect(audits.totalDocs).toBeGreaterThanOrEqual(1)
    const latest = audits.docs[0] as { afterData?: { siteName?: string }; meta?: { previous?: { siteName?: string } } }
    expect(latest.afterData?.siteName).toBe(siteName)
    expect(latest.meta?.previous?.siteName).toBe('AutoBOM')

    // 保存后同进程立即生效（钩子清掉了读取缓存），不用等缓存过期
    const seen = await readSystemSettings(payload)
    expect(seen.siteName).toBe(siteName)
    expect(seen.maintenanceNotice).toBe('周日 02:00 升级维护')
    // 会影响到别的用例的开关保持默认
    expect(seen.enableImNotifications).toBe(true)

    // 普通用户读不到全局配置
    const hidden = await payload.findGlobal({ slug: 'system-settings', user: plainDoc as never, overrideAccess: false }).catch(() => null)
    expect(hidden?.siteName ?? null).toBeNull()

    // 收尾：站点名称与公告改回默认，别的用例文件看到的仍是 AutoBOM
    await payload.updateGlobal({ slug: 'system-settings', data: { siteName: 'AutoBOM', maintenanceNotice: '' } as never, overrideAccess: true, req: { context: { skipAudit: true } } as never })
  })

  it('系统设置开关：即时通讯推送关掉后业务事件不再推送到群机器人，站内通知照常', async () => {
    await primeSettings({ enableImNotifications: false })
    const result = await notifyRecipients(payload, {
      recipients: [{ id: String(adminDoc?.id), email: `${marker}-admin@autobom.local` }],
      kind: 'review_assigned',
      data: { bomFileId: 'ops-bom', label: 'OPS-BOM', customer: '客户' },
      targetId: 'ops-bom',
      im: true,
    })
    expect(result.notified).toBe(1)
    expect(result.imDispatched).toBe('skipped')

    // 打开（渠道是 mock）：照常投递到发件箱
    await primeSettings({ enableImNotifications: true })
    const enabled = await notifyRecipients(payload, {
      recipients: [{ id: String(adminDoc?.id) }],
      kind: 'review_released',
      data: { bomFileId: 'ops-bom', label: 'OPS-BOM', customer: '客户' },
      targetId: 'ops-bom',
      im: true,
    })
    expect(enabled.imDispatched).toBe('mock')
  })

  it('系统设置开关：已读通知的保留期取「已读通知保留天数」', async () => {
    await primeSettings({ notificationRetentionDays: 7 })
    const now = new Date('2026-12-03T04:00:00.000Z')
    let captured: Record<string, unknown> | undefined
    const stub = {
      find: async (args: { where?: Record<string, unknown> }) => {
        captured = args.where
        return { docs: [] }
      },
      delete: async () => ({ docs: [], errors: [] }),
      logger: undefined,
    }
    expect(await pruneReadNotifications(stub as never, now)).toBe(0)
    expect(captured).toEqual({ readAt: { less_than: new Date(now.getTime() - 7 * DAY).toISOString() } })

    // 调用方显式给天数时以调用方为准，不读设置
    expect(await pruneReadNotifications(stub as never, now, 30)).toBe(0)
    expect(captured).toEqual({ readAt: { less_than: new Date(now.getTime() - 30 * DAY).toISOString() } })
  })

  it('系统设置开关：客户没有配复核时限时，按「默认复核时限」算截止时间（0 = 不设，就没有截止时间）', async () => {
    const customer = await payload.create({
      collection: 'customers',
      data: { name: `运维客户-${marker}`, code: `OPS-${marker.toUpperCase()}`, status: 'active', reviewApprovalRequired: false } as never,
      overrideAccess: true,
    })
    createdIds.customers.push(String(customer.id))
    const storedFile = await payload.create({
      collection: 'stored-files',
      data: {
        filename: `${marker}-sla.xlsx`,
        originalFilename: `${marker}-sla.xlsx`,
        size: 128,
        sha256: `${marker}-sla-sha`,
        storageKey: `ops/${marker}-sla.xlsx`,
        bucket: 'autobom',
        sourceType: 'bom',
      } as never,
      overrideAccess: true,
    })
    createdIds.storedFiles.push(String(storedFile.id))
    const bom = async (label: string) => {
      const doc = await payload.create({
        collection: 'bom-files',
        data: { file: storedFile.id, customer: customer.id, versionLabel: label, hash: `${marker}-${label}`, parseStatus: 'completed', rowCount: 0 } as never,
        overrideAccess: true,
      })
      createdIds.bomFiles.push(String(doc.id))
      return String(doc.id)
    }
    const dueAt = async (id: string) =>
      (await getDbPool().query<{ review_due_at: Date | null }>('SELECT review_due_at FROM bom_files WHERE id = $1', [id])).rows[0]?.review_due_at ?? null

    // 默认不设：没有截止时间
    invalidateSystemSettings()
    const withoutDefault = await bom('无默认')
    await enterReviewQueue(payload, { bomFileId: withoutDefault, customerId: String(customer.id) })
    expect(await dueAt(withoutDefault)).toBeNull()

    // 设了 24 小时：截止时间在 24 小时之后
    await primeSettings({ defaultReviewSlaHours: 24 })
    const withDefault = await bom('默认 24 小时')
    const before = Date.now()
    await enterReviewQueue(payload, { bomFileId: withDefault, customerId: String(customer.id) })
    const due = await dueAt(withDefault)
    expect(due).not.toBeNull()
    const deltaHours = ((due as Date).getTime() - before) / HOUR
    expect(deltaHours).toBeGreaterThan(23.9)
    expect(deltaHours).toBeLessThan(24.6)
    invalidateSystemSettings()
  })

  it('系统设置开关：关闭自助注册后注册接口返回 403，打开后照常受理', async () => {
    const newEmail = `${marker}-new@autobom.local`
    const call = (email: string) =>
      registerRoute(
        new Request('http://localhost/api/auth/register', {
          body: JSON.stringify({ email, password: 'TestPassword123!', confirmPassword: 'TestPassword123!', agreeTerms: true }),
          headers: { 'content-type': 'application/json' },
          method: 'POST',
        }),
      )

    // 注册入口的开关是实时读库的（不走 15 秒缓存），所以这一条改库里的系统设置并在 finally 还原（带 skipAudit，不留审计）
    const previous = (await payload.findGlobal({ slug: 'system-settings', overrideAccess: true })) as { enableSelfRegistration?: boolean }
    const setSelfRegistration = async (value: boolean) => {
      await payload.updateGlobal({
        slug: 'system-settings',
        data: { enableSelfRegistration: value } as never,
        overrideAccess: true,
        context: { skipAudit: true },
      })
    }
    try {
      await setSelfRegistration(false)
      const closed = await call(newEmail)
      expect(closed.status).toBe(403)
      expect(((await closed.json()) as { message: string }).message).toContain('自助注册')
      // 没有留下半截账号
      expect((await payload.count({ collection: 'users', where: { email: { equals: newEmail } }, overrideAccess: true })).totalDocs).toBe(0)

      // 打开：请求进入正常校验（这里用一个已存在的邮箱，停在「邮箱已被使用」，不真的建账号）
      await setSelfRegistration(true)
      const open = await call(`${marker}-admin@autobom.local`)
      expect(open.status).toBe(422)
      expect(((await open.json()) as { message: string }).message).toContain('邮箱已被使用')
    } finally {
      await setSelfRegistration(previous.enableSelfRegistration ?? true)
      invalidateSystemSettings()
    }
  })

  it('N6-02：队列监控读取 6 个队列计数；重试与清理按权限点拦截、校验任务状态并记审计', async () => {
    const monitor = await loadQueueMonitor()
    expect(monitor.available).toBe(true)
    expect(monitor.queues.map((q) => q.name).sort()).toEqual(
      ['export-queue', 'import-queue', 'maintenance-queue', 'matching-queue', 'notification-queue', 'quotation-queue'].sort(),
    )
    expect(monitor.activeBomLocks).toBeGreaterThanOrEqual(0)

    // 队列是各个用例文件共用的：先清掉本用例在以前的中断运行里留下的任务（按 ID 前缀认、按 ID 删）
    const queue = getImportQueue()
    const own = /^ops-(waiting|failed|test)-/
    const stale = await queue.getJobs(['waiting', 'delayed', 'failed', 'completed', 'active'], 0, 500, true)
    for (const job of stale) {
      if (own.test(String(job.id))) await job.remove().catch(() => undefined)
    }
    expect((await queue.getJobs(['waiting', 'delayed', 'failed', 'completed', 'active'], 0, 500, true)).filter((job) => own.test(String(job.id)))).toEqual([])

    const audits: QueueJobAuditInput[] = []
    const operate = (input: QueueJobOperation) =>
      operateQueueJob(input, {
        writeAudit: async (audit) => {
          audits.push(audit)
        },
      })
    const notExist = { queue: 'import-queue', jobId: 'not-exist', action: 'retry' as const }

    // 权限与参数：未登录 401；普通用户卡在 admin.access，审计员卡在动作各自的权限点——拒绝原因要落到具体的权限点上；
    // 未知的队列 422、任务不存在 404
    await expect(operate({ ...notExist, user: null })).rejects.toMatchObject({ status: 401 })
    await expect(operate({ ...notExist, user: plainDoc as never })).rejects.toMatchObject({ status: 403, message: deniedMessage('admin.access') })
    await expect(operate({ ...notExist, user: auditorDoc as never })).rejects.toMatchObject({ status: 403, message: deniedMessage('jobs.retry') })
    await expect(operate({ ...notExist, action: 'remove', user: auditorDoc as never })).rejects.toMatchObject({
      status: 403,
      message: deniedMessage('data.maintain'),
    })
    // 判断的先后：权限先于参数（普通用户对着一个不存在的队列也是 403，不是 422）
    await expect(operate({ queue: 'not-a-queue', jobId: 'x', action: 'retry', user: plainDoc as never })).rejects.toMatchObject({ status: 403 })
    await expect(operate({ queue: 'not-a-queue', jobId: 'x', action: 'retry', user: adminDoc as never })).rejects.toMatchObject({ status: 422 })
    await expect(operate({ ...notExist, user: engineerDoc as never })).rejects.toMatchObject({ status: 404 })
    expect(audits).toEqual([])

    // 等待中的任务：不能重试（422），可以清理。本机没有 Worker 在跑，任务会一直停在等待状态
    const waitingId = `ops-waiting-${marker}`
    jobIds.push(waitingId)
    const waiting = await getImportQueue().add('bom-import', { importJobId: `${marker}-job`, storedFileId: 'x', customerId: 'x' }, { jobId: waitingId })
    expect((await getImportQueue().getJobCounts('waiting')).waiting).toBeGreaterThanOrEqual(1)
    await expect(operate({ queue: 'import-queue', jobId: waitingId, action: 'retry', user: adminDoc as never })).rejects.toMatchObject({ status: 422 })

    const removed = await operate({ queue: 'import-queue', jobId: waitingId, action: 'remove', user: adminDoc as never })
    expect(removed).toMatchObject({ ok: true, action: 'remove', queue: 'import-queue', jobId: waitingId })
    expect(await getImportQueue().getJob(waitingId)).toBeFalsy()
    expect(audits.at(-1)).toMatchObject({
      actor: String(adminDoc?.id),
      module: 'system',
      action: 'remove_queue_job',
      targetType: 'import-queue',
      targetId: waitingId,
      afterData: { queue: 'import-queue', jobId: waitingId, jobName: 'bom-import', action: 'remove' },
    })

    // 失败的任务：可以重试，回到等待状态；这次审计接的是真实的审计服务。
    // 造一个失败任务：BullMQ 只能把「运行中」的任务标记失败，所以只把这一条任务的 ID 放进 active 列表，
    // 再用它的无锁约定（token 传 "0"）标记失败——不经过 Worker，也就不会碰到别的用例放进同一个队列的任务。
    // attempts 设为 1：队列默认重试 3 次，不留重试次数才会真的落进「失败」而不是「延迟重试」
    const failedId = `ops-failed-${marker}`
    jobIds.push(failedId)
    await getImportQueue().add('bom-import', { importJobId: `${marker}-job-2`, storedFileId: 'x', customerId: 'x' }, { jobId: failedId, attempts: 1 })
    await getRedisConnection().lpush(getImportQueue().toKey('active'), failedId)
    const failed = await getImportQueue().getJob(failedId)
    if (!failed) throw new Error('刚放进队列的任务取不到')
    await failed.moveToFailed(new Error('模拟失败'), '0', false)
    expect(await failed.getState()).toBe('failed')
    expect((await loadQueueMonitor()).queues.find((q) => q.name === 'import-queue')?.recentFailed.map((job) => job.id)).toContain(failedId)
    // 「最近失败任务」是最新的在前：连着造 16 条失败任务（窗口是 15 条），本用例的这些条必须倒着排、最新的一条一定在窗口里。
    // 队列是各个用例文件共用的：别的用例留下的失败任务只会把本用例更早的挤出窗口，不改变本用例这几条之间的先后
    // （升序取「最早失败的 15 条」时，这里要么一条都看不到、要么是正序——2026-12-05 本地模拟第二轮就是这么红的）
    const orderedIds = Array.from({ length: 16 }, (_, index) => `ops-failed-order-${marker}-${String(index).padStart(2, '0')}`)
    for (const id of orderedIds) {
      jobIds.push(id)
      await getImportQueue().add('bom-import', { importJobId: `${marker}-job-order`, storedFileId: 'x', customerId: 'x' }, { jobId: id, attempts: 1 })
      await getRedisConnection().lpush(getImportQueue().toKey('active'), id)
      const job = await getImportQueue().getJob(id)
      if (!job) throw new Error('刚放进队列的任务取不到')
      await job.moveToFailed(new Error('模拟失败'), '0', false)
    }
    const ownFailed = (await loadQueueMonitor()).queues
      .find((q) => q.name === 'import-queue')
      ?.recentFailed.map((job) => job.id)
      .filter((id) => id.startsWith(`ops-failed-order-${marker}`))
    expect(ownFailed).toEqual([...(ownFailed ?? [])].sort().reverse())
    expect(ownFailed?.[0]).toBe(orderedIds.at(-1))

    const retried = await operateQueueJob(
      { queue: 'import-queue', jobId: failedId, action: 'retry', user: adminDoc as never },
      { writeAudit: (audit) => recordAudit(payload, audit) },
    )
    expect(retried).toMatchObject({ ok: true, action: 'retry', jobId: failedId })
    expect(await (await getImportQueue().getJob(failedId))?.getState()).toBe('waiting')
    expect(
      (
        await payload.count({
          collection: 'audit-logs',
          where: { and: [{ action: { equals: 'retry_queue_job' } }, { targetId: { equals: failedId } }] },
          overrideAccess: true,
        })
      ).totalDocs,
    ).toBe(1)
    await waiting.remove().catch(() => undefined)
  })

  it('N6-03：存储用量统计与系统诊断（迁移、版本、依赖健康）', async () => {
    const storage = await loadStorageReport()
    expect(['s3', 'local']).toContain(storage.backend)
    expect(storage.totalFiles).toBeGreaterThanOrEqual(0)
    expect(storage.bySource.length).toBeGreaterThanOrEqual(0)
    // 文件数是各来源的合计
    expect(storage.totalFiles).toBe(storage.bySource.reduce((sum, row) => sum + row.fileCount, 0))
    expect(storage.largestFiles.length).toBeLessThanOrEqual(20)

    const diag = await loadSystemDiagnostics()
    expect(diag.appVersion).toMatch(/^\d+\.\d+\.\d+/)
    expect(diag.nodeVersion).toMatch(/^v\d+/)
    expect(diag.postgresVersion).toMatch(/^\d+/)
    expect(diag.migrationsCount).toBeGreaterThanOrEqual(28)
    expect(diag.latestBatch).toBeGreaterThanOrEqual(1)
    expect(diag.recentMigrations.length).toBeGreaterThanOrEqual(1)
    expect(diag.health.checks.database.ok).toBe(true)
    expect(diag.messaging.channels).toHaveProperty('email')
    expect(diag.messaging.channels).toHaveProperty('im')
    expect(diag.activeBomLocks).toBeGreaterThanOrEqual(0)
    // 容量与多实例（清单第 209 节）：连接上限、每进程连接池、可容纳进程数与登录会话统计都能读到
    expect(diag.capacity.database.maxConnections).toBeGreaterThanOrEqual(50)
    expect(diag.capacity.database.perInstanceConnections).toBe(diag.capacity.database.payloadPoolMax + diag.capacity.database.sharedPoolMax)
    expect(diag.capacity.database.perInstanceConnections).toBeGreaterThanOrEqual(7)
    expect(diag.capacity.database.totalConnections).toBeGreaterThanOrEqual(diag.capacity.database.currentDatabaseConnections)
    expect(diag.capacity.database.estimatedInstances).toBeGreaterThanOrEqual(1)
    expect(diag.capacity.sessions.total).toBe(diag.capacity.sessions.active + diag.capacity.sessions.expired)
    expect(diag.capacity.env).toEqual({
      payloadServerUrlConfigured: expect.any(Boolean),
      redisConfigured: expect.any(Boolean),
      objectStorage: expect.stringMatching(/^(s3|local)$/),
    })
    // 容量与会话趋势（v2.39.0）：最近 14 天的连续日序列与告警阈值
    expect(diag.capacityTrend.points).toHaveLength(14)
    expect(diag.capacityTrend.alertSettings).toEqual({ warnPct: 80, criticalPct: 95 })
    expect(['ok', 'warn', 'critical']).toContain(diag.capacityTrend.summary.level)
  })

  it('容量快照（v2.39.0）：当天第一次采一行写入 system_metrics_daily，同一天再跑不重复写；趋势报告读到它', async () => {
    const pool = getDbPool()
    const today = new Date()
    const dayKey = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(today)
    const before = await pool.query<{ snapshot: unknown }>('SELECT snapshot FROM system_metrics_daily WHERE day = $1', [dayKey]).catch(() => null)
    try {
      const first = await runCapacitySnapshotTick(today)
      expect(first.day).toBe(dayKey)
      expect(typeof first.recorded).toBe('boolean')
      const second = await runCapacitySnapshotTick(today)
      expect(second.recorded).toBe(false)
      const report = await loadCapacityTrendReport({ days: 14, alertSettings: { warnPct: 80, criticalPct: 95 } })
      const point = report.points.find((item) => item.day === dayKey)
      expect(point?.recorded).toBe(true)
      expect(point?.maxConnections).toBeGreaterThanOrEqual(50)
      expect(report.summary.latest?.day).toBe(dayKey)
      // 同一天再采一次覆盖同一行（只更新，不新增）
      await recordCapacitySnapshot({ now: today })
      const rows = await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM system_metrics_daily WHERE day = $1', [dayKey])
      expect(rows.rows[0]?.n).toBe(1)
    } finally {
      // 还原：用例开始前今天没有记录就删掉
      if (!before || before.rows.length === 0) await pool.query('DELETE FROM system_metrics_daily WHERE day = $1', [dayKey]).catch(() => undefined)
    }
  })
})
