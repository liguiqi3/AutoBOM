import type { Job } from 'bullmq'
import type { Payload } from 'payload'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { MAINTENANCE_DAILY_JOB, MAINTENANCE_DAILY_PATTERN, processMaintenanceRunJob, runScheduledMaintenance } from './maintenanceWorker'

import { readSystemSettings, type SystemSettingsValues } from '@/lib/settings'
import {
  claimMaintenanceRun,
  createMaintenanceRun,
  finishMaintenanceRun,
  getMaintenanceRun,
  pruneOperationalLogs,
  reconcileStorage,
  recordAudit,
  type MaintenanceRunRow,
} from '@/modules/platform'

// 数据维护一轮的编排（v0.43.0）：扫描、回收与清理本身用替身（它们各有单元与集成用例），
// 这里看每日维护怎么把三步串起来、哪一步失败怎么记、人工发起的记录怎么认领与收尾、审计在什么条件下写

vi.mock('@/modules/platform', () => ({
  claimMaintenanceRun: vi.fn(),
  createMaintenanceRun: vi.fn(),
  finishMaintenanceRun: vi.fn(),
  getMaintenanceRun: vi.fn(),
  pruneOperationalLogs: vi.fn(),
  reconcileStorage: vi.fn(),
  recordAudit: vi.fn(),
}))

vi.mock('@/lib/settings', () => ({
  readSystemSettings: vi.fn(),
}))

const settingsMock = vi.mocked(readSystemSettings)
const claimMock = vi.mocked(claimMaintenanceRun)
const createMock = vi.mocked(createMaintenanceRun)
const finishMock = vi.mocked(finishMaintenanceRun)
const getMock = vi.mocked(getMaintenanceRun)
const pruneMock = vi.mocked(pruneOperationalLogs)
const reconcileMock = vi.mocked(reconcileStorage)
const auditMock = vi.mocked(recordAudit)

const RUN_ID = '11111111-1111-4111-8111-111111111111'
const NOW = new Date('2026-12-05T10:00:00.000Z')

const settings = (overrides: Partial<SystemSettingsValues> = {}): SystemSettingsValues => ({
  siteName: 'AutoBOM',
  defaultReviewSlaHours: 0,
  notificationRetentionDays: 90,
  enableSelfRegistration: true,
  enableAutoCarryOver: true,
  enableImNotifications: true,
  maintenanceNotice: '',
  orphanObjectGraceDays: 7,
  autoReclaimOrphanObjects: false,
  jobOutboxRetentionDays: 30,
  webhookDeliveryRetentionDays: 90,
  ruleSimulationGateEnabled: false,
  ruleSimulationMaxRateDrop: 0,
  ruleSimulationSampleBomIds: [],
  registrationInviteCode: '',
  capacityAlertWarnPct: 80,
  capacityAlertCriticalPct: 95,
  ...overrides,
})

const scan = (overrides: Record<string, unknown> = {}) => ({
  backend: 'local' as const,
  bucket: 'local',
  scannedAt: NOW.toISOString(),
  truncated: false,
  maxObjects: 200_000,
  objects: 12,
  objectBytes: 1200,
  records: 10,
  recordBytes: 1000,
  otherBucketRecords: 0,
  orphanObjects: 5,
  orphanBytes: 500,
  graceDays: 7,
  reclaimableObjects: 3,
  reclaimableBytes: 300,
  missingObjects: 0,
  sizeMismatch: 0,
  oldestOrphanAt: null,
  newestOrphanAt: null,
  byType: [],
  ...overrides,
})
const sweep = (overrides: Record<string, unknown> = {}) => ({
  deleted: 3,
  deletedBytes: 300,
  failedDeletes: 0,
  firstError: null,
  skippedInGrace: 2,
  remainingOrphans: 2,
  capped: false,
  maxDeletes: 10_000,
  ...overrides,
})
const retentionReport = {
  jobOutbox: { retentionDays: 30, deleted: 4 },
  webhookDeliveries: { retentionDays: 90, deleted: 0 },
  maintenanceRuns: { retentionDays: 90, deleted: 0 },
  requestErrors: { retentionDays: 90, deleted: 0 },
  expiredSessions: { retentionDays: 0, deleted: 2 },
}
const samples = { orphans: [], missing: [], sizeMismatch: [], swept: ['raw/export/2026/11/01/a.xlsx'] }

const payload = { logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } } as unknown as Payload
const jobOf = (data: { runId: string }) => ({ data, attemptsMade: 0, opts: {}, id: `maintenance-run-${data.runId}` }) as unknown as Job<{ runId: string }>
const run = (overrides: Partial<MaintenanceRunRow> = {}): MaintenanceRunRow => ({
  id: RUN_ID,
  kind: 'storage_scan',
  origin: 'manual',
  status: 'running',
  requestedBy: '22222222-2222-4222-8222-222222222222',
  startedAt: NOW.toISOString(),
  finishedAt: null,
  summary: null,
  samples: null,
  error: null,
  createdAt: NOW.toISOString(),
  ...overrides,
})

beforeEach(() => {
  vi.clearAllMocks()
  settingsMock.mockResolvedValue(settings())
  createMock.mockResolvedValue(RUN_ID)
  claimMock.mockResolvedValue(true)
  getMock.mockResolvedValue(run())
  reconcileMock.mockResolvedValue({ scan: scan(), sweep: null, samples })
  pruneMock.mockResolvedValue({ report: retentionReport, errors: [] })
})

describe('每日维护', () => {
  it('任务名与时间表是固定的', () => {
    expect(MAINTENANCE_DAILY_JOB).toBe('maintenance-daily')
    expect(MAINTENANCE_DAILY_PATTERN).toBe('30 3 * * *')
  })

  it('默认只扫描不回收：按设置里的宽限期对账，再按保留期清理，记录以完成收尾，不写审计', async () => {
    await expect(runScheduledMaintenance(payload, { now: NOW })).resolves.toEqual({ runId: RUN_ID })

    expect(settingsMock).toHaveBeenCalledWith(payload, { fresh: true })
    expect(createMock).toHaveBeenCalledWith({ kind: 'scheduled', origin: 'scheduled', status: 'running' })
    expect(reconcileMock).toHaveBeenCalledWith({ now: NOW, graceDays: 7, sweep: false })
    expect(pruneMock).toHaveBeenCalledWith(payload, { now: NOW, settings: settings() })
    expect(auditMock).not.toHaveBeenCalled()
    expect(finishMock).toHaveBeenCalledWith(RUN_ID, { status: 'completed', summary: { storage: scan(), sweep: null, retention: retentionReport }, samples })
  })

  it('设置了自动回收：对账之后回收，真的删掉了才写一条审计（对象是这条维护记录）', async () => {
    settingsMock.mockResolvedValue(settings({ autoReclaimOrphanObjects: true, orphanObjectGraceDays: 3 }))
    reconcileMock.mockResolvedValue({ scan: scan({ graceDays: 3 }), sweep: sweep(), samples })

    await runScheduledMaintenance(payload, { now: NOW })

    expect(reconcileMock).toHaveBeenCalledWith({ now: NOW, graceDays: 3, sweep: true })
    expect(auditMock).toHaveBeenCalledTimes(1)
    expect(auditMock.mock.calls[0]?.[1]).toMatchObject({
      actor: null,
      module: 'system',
      action: 'sweep_storage_objects',
      targetType: 'maintenance-runs',
      targetId: RUN_ID,
      afterData: { deleted: 3, deletedBytes: 300, graceDays: 3, sampleKeys: ['raw/export/2026/11/01/a.xlsx'] },
    })
    expect(finishMock).toHaveBeenCalledWith(RUN_ID, expect.objectContaining({ status: 'completed', summary: expect.objectContaining({ sweep: sweep() }) }))
  })

  it('自动回收一个都没删掉时不写审计', async () => {
    settingsMock.mockResolvedValue(settings({ autoReclaimOrphanObjects: true }))
    reconcileMock.mockResolvedValue({ scan: scan(), sweep: sweep({ deleted: 0, deletedBytes: 0, remainingOrphans: 5, skippedInGrace: 5 }), samples: { ...samples, swept: [] } })

    await runScheduledMaintenance(payload, { now: NOW })

    expect(auditMock).not.toHaveBeenCalled()
    expect(finishMock).toHaveBeenCalledWith(RUN_ID, expect.objectContaining({ status: 'completed' }))
  })

  it('回收时有对象没删掉：记录以失败收尾，原因里带着存储那边的第一条错误；保留期清理照常做', async () => {
    settingsMock.mockResolvedValue(settings({ autoReclaimOrphanObjects: true }))
    const partial = { ...samples, swept: [] }
    reconcileMock.mockResolvedValue({
      scan: scan(),
      sweep: sweep({ deleted: 1, failedDeletes: 2, firstError: 'AccessDenied' }),
      samples: partial,
    })

    await expect(runScheduledMaintenance(payload, { now: NOW })).rejects.toThrow('storage: AccessDenied')

    expect(pruneMock).toHaveBeenCalledTimes(1)
    expect(finishMock).toHaveBeenCalledWith(RUN_ID, {
      status: 'failed',
      summary: { storage: scan(), sweep: sweep({ deleted: 1, failedDeletes: 2, firstError: 'AccessDenied' }), retention: retentionReport, errors: ['storage: AccessDenied'] },
      samples: partial,
    })
  })

  it('对账失败不影响保留期清理：原因记在记录上，最后以失败收尾并把原因抛给队列', async () => {
    reconcileMock.mockRejectedValue(new Error('对象存储连不上'))

    await expect(runScheduledMaintenance(payload, { now: NOW })).rejects.toThrow('storage: 对象存储连不上')

    expect(pruneMock).toHaveBeenCalledTimes(1)
    expect(finishMock).toHaveBeenCalledWith(RUN_ID, { status: 'failed', summary: { retention: retentionReport, errors: ['storage: 对象存储连不上'] }, samples: undefined })
  })

  it('保留期清理失败不影响对账结果：对账的汇总留在记录上，清理的失败原因一并记下', async () => {
    pruneMock.mockRejectedValue(new Error('deadlock detected'))

    await expect(runScheduledMaintenance(payload, { now: NOW })).rejects.toThrow('retention: deadlock detected')

    expect(finishMock).toHaveBeenCalledWith(RUN_ID, {
      status: 'failed',
      summary: { storage: scan(), sweep: null, errors: ['retention: deadlock detected'] },
      samples,
    })
  })

  it('某一类清理出错（其余几类照常）：原因经 errors 记到记录上', async () => {
    pruneMock.mockResolvedValue({ report: { ...retentionReport, webhookDeliveries: { retentionDays: 90, deleted: 0 } }, errors: ['webhookDeliveries: lock timeout'] })

    await expect(runScheduledMaintenance(payload, { now: NOW })).rejects.toThrow('webhookDeliveries: lock timeout')
    expect(finishMock).toHaveBeenCalledWith(RUN_ID, expect.objectContaining({ status: 'failed', summary: expect.objectContaining({ errors: ['webhookDeliveries: lock timeout'] }) }))
  })
})

describe('人工发起的维护记录', () => {
  it('认领不到（重复投递，或者记录已经结束）就什么都不做', async () => {
    claimMock.mockResolvedValue(false)

    await expect(processMaintenanceRunJob(payload, jobOf({ runId: RUN_ID }), { now: NOW })).resolves.toEqual({ skipped: true, reason: 'not-queued' })
    expect(reconcileMock).not.toHaveBeenCalled()
    expect(pruneMock).not.toHaveBeenCalled()
    expect(finishMock).not.toHaveBeenCalled()
  })

  it('没有任务数据、或者记录已经不在：跳过', async () => {
    await expect(processMaintenanceRunJob(payload, jobOf({ runId: '' }), { now: NOW })).resolves.toEqual({ skipped: true, reason: 'no-run' })
    getMock.mockResolvedValue(null)
    await expect(processMaintenanceRunJob(payload, jobOf({ runId: RUN_ID }), { now: NOW })).resolves.toEqual({ skipped: true, reason: 'missing' })
    expect(reconcileMock).not.toHaveBeenCalled()
  })

  it('存储对账：只扫描，结果写回记录', async () => {
    await expect(processMaintenanceRunJob(payload, jobOf({ runId: RUN_ID }), { now: NOW })).resolves.toEqual({ runId: RUN_ID, status: 'completed' })

    expect(claimMock).toHaveBeenCalledWith(RUN_ID)
    expect(reconcileMock).toHaveBeenCalledWith({ now: NOW, graceDays: 7, sweep: false })
    expect(pruneMock).not.toHaveBeenCalled()
    expect(auditMock).not.toHaveBeenCalled()
    expect(finishMock).toHaveBeenCalledWith(RUN_ID, { status: 'completed', summary: { storage: scan(), sweep: null }, samples })
  })

  it('回收孤儿对象：对账之后回收，审计的发起人是在后台点的人', async () => {
    getMock.mockResolvedValue(run({ kind: 'storage_sweep' }))
    reconcileMock.mockResolvedValue({ scan: scan(), sweep: sweep(), samples })

    await processMaintenanceRunJob(payload, jobOf({ runId: RUN_ID }), { now: NOW })

    expect(reconcileMock).toHaveBeenCalledWith({ now: NOW, graceDays: 7, sweep: true })
    expect(auditMock.mock.calls[0]?.[1]).toMatchObject({ actor: '22222222-2222-4222-8222-222222222222', action: 'sweep_storage_objects', targetId: RUN_ID })
    expect(finishMock).toHaveBeenCalledWith(RUN_ID, { status: 'completed', summary: { storage: scan(), sweep: sweep() }, samples })
  })

  it('回收一个都没删掉时不写审计，记录照样以完成收尾', async () => {
    getMock.mockResolvedValue(run({ kind: 'storage_sweep' }))
    const nothing = sweep({ deleted: 0, deletedBytes: 0, remainingOrphans: 5, skippedInGrace: 5 })
    const empty = { ...samples, swept: [] }
    reconcileMock.mockResolvedValue({ scan: scan(), sweep: nothing, samples: empty })

    await expect(processMaintenanceRunJob(payload, jobOf({ runId: RUN_ID }), { now: NOW })).resolves.toEqual({ runId: RUN_ID, status: 'completed' })

    expect(reconcileMock).toHaveBeenCalledWith({ now: NOW, graceDays: 7, sweep: true })
    expect(auditMock).not.toHaveBeenCalled()
    expect(finishMock).toHaveBeenCalledWith(RUN_ID, { status: 'completed', summary: { storage: scan(), sweep: nothing }, samples: empty })
  })

  it('回收时有对象没删掉：删掉的那部分照写审计，记录以失败收尾并把存储那边的第一条错误抛给队列', async () => {
    getMock.mockResolvedValue(run({ kind: 'storage_sweep' }))
    const partialSweep = sweep({ deleted: 1, failedDeletes: 2, firstError: 'AccessDenied' })
    reconcileMock.mockResolvedValue({ scan: scan(), sweep: partialSweep, samples })

    await expect(processMaintenanceRunJob(payload, jobOf({ runId: RUN_ID }), { now: NOW })).rejects.toThrow('AccessDenied')

    expect(auditMock).toHaveBeenCalledTimes(1)
    expect(finishMock).toHaveBeenCalledWith(RUN_ID, { status: 'failed', summary: { storage: scan(), sweep: partialSweep }, samples, error: 'AccessDenied' })
  })

  it('保留期清理：只做清理，汇总里只有保留期的结果', async () => {
    getMock.mockResolvedValue(run({ kind: 'retention' }))

    await processMaintenanceRunJob(payload, jobOf({ runId: RUN_ID }), { now: NOW })

    expect(reconcileMock).not.toHaveBeenCalled()
    expect(pruneMock).toHaveBeenCalledWith(payload, { now: NOW, settings: settings() })
    expect(finishMock).toHaveBeenCalledWith(RUN_ID, { status: 'completed', summary: { retention: retentionReport }, samples: undefined })
  })

  it('执行失败：已经得到的结果留在记录上，记下原因并把错误抛给队列', async () => {
    getMock.mockResolvedValue(run({ kind: 'storage_sweep' }))
    reconcileMock.mockRejectedValue(new Error('bucket not found'))

    await expect(processMaintenanceRunJob(payload, jobOf({ runId: RUN_ID }), { now: NOW })).rejects.toThrow('bucket not found')
    expect(finishMock).toHaveBeenCalledWith(RUN_ID, { status: 'failed', summary: {}, samples: undefined, error: 'bucket not found' })
  })

  it('保留期清理里某一类出错：记录以失败收尾', async () => {
    getMock.mockResolvedValue(run({ kind: 'retention' }))
    pruneMock.mockResolvedValue({ report: retentionReport, errors: ['jobOutbox: relation does not exist'] })

    await expect(processMaintenanceRunJob(payload, jobOf({ runId: RUN_ID }), { now: NOW })).rejects.toThrow('jobOutbox: relation does not exist')
    expect(finishMock).toHaveBeenCalledWith(RUN_ID, { status: 'failed', summary: { retention: retentionReport }, samples: undefined, error: 'jobOutbox: relation does not exist' })
  })
})
