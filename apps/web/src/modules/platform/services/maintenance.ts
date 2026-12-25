import type { Payload } from 'payload'

import { runInTransaction } from '@/lib/payload/transaction'
import { enqueueInTransaction, flushOutboxById } from '@/lib/queue/outbox'
import { readSystemSettings } from '@/lib/settings'

import type { ManualMaintenanceRunKind, MaintenanceRunKind, MaintenanceRunRow } from './maintenanceRuns'
import { countActiveMaintenanceRuns, listMaintenanceRuns } from './maintenanceRuns'
import type { StorageMaintenanceSamples, StorageScanReport, StorageSweepReport } from './storageMaintenance'
import { describeStorageBackend } from './storageMaintenance'
import type { RetentionReport } from './dataRetention'
import { countRetentionCandidates } from './dataRetention'

// 数据维护的发起与后台页面要的数据（平台蓝图 4.10，v0.43.0）。实际的扫描、回收与清理在 Worker 里做：
//   人工发起   这里建一条「排队中」的维护记录，并与写外箱在同一个数据库事务里提交（N6-01）——事务回滚就不会留下没人处理的记录
//   每日维护   Worker 自己建记录、自己执行（见 worker/maintenanceWorker.ts）

export const MAINTENANCE_RUN_JOB = 'maintenance-run'
export type MaintenanceRunJobData = { runId: string }

export const requestMaintenanceRun = async (
  payload: Payload,
  input: { kind: ManualMaintenanceRunKind; requestedBy: string },
): Promise<{ runId: string }> => {
  const { runId, outboxId } = await createQueuedRun(payload, input)
  // 事务已提交：立刻尽力投递到队列；Redis 瞬断时由 Worker 的定时中继补发
  await flushOutboxById(outboxId)
  return { runId }
}

const createQueuedRun = (payload: Payload, input: { kind: ManualMaintenanceRunKind; requestedBy: string }) =>
  runInTransaction(payload, async (req) => {
    const run = await payload.create({
      collection: 'maintenance-runs',
      data: { kind: input.kind, origin: 'manual', status: 'queued', requestedBy: input.requestedBy },
      overrideAccess: true,
      req,
    })
    const outboxId = await enqueueInTransaction(
      payload,
      req,
      {
        queue: 'maintenance-queue',
        jobName: MAINTENANCE_RUN_JOB,
        jobId: `${MAINTENANCE_RUN_JOB}-${run.id}`,
        data: { runId: String(run.id) } satisfies MaintenanceRunJobData,
        // 不自动重试：记录认领过一次就是「执行中」，重投也不会再执行；失败了由人重新发起
        options: { attempts: 1 },
      },
    )
    return { runId: String(run.id), outboxId }
  })

// 升级到带接口错误记录的版本之前跑的那几轮，存下来的汇总里没有这一类
type StoredRetentionReport = Omit<RetentionReport, 'requestErrors' | 'expiredSessions'> &
  Partial<Pick<RetentionReport, 'requestErrors' | 'expiredSessions'>>

export type MaintenanceDesk = {
  storage: { backend: 's3' | 'local'; bucket: string }
  settings: {
    orphanObjectGraceDays: number
    autoReclaimOrphanObjects: boolean
    jobOutboxRetentionDays: number
    webhookDeliveryRetentionDays: number
  }
  active: { queued: number; running: number }
  lastStorage: {
    runId: string
    kind: MaintenanceRunKind
    origin: MaintenanceRunRow['origin']
    finishedAt: string | null
    scan: StorageScanReport
    sweep: StorageSweepReport | null
  } | null
  lastRetention: { runId: string; finishedAt: string | null; report: StoredRetentionReport } | null
  retentionCandidates: Record<keyof RetentionReport, number>
  samples: StorageMaintenanceSamples | null
  runs: MaintenanceRunRow[]
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

export const loadMaintenanceDesk = async (payload: Payload, now: Date = new Date()): Promise<MaintenanceDesk> => {
  const settings = await readSystemSettings(payload)
  const [runs, active, retentionCandidates] = await Promise.all([listMaintenanceRuns(30), countActiveMaintenanceRuns(), countRetentionCandidates(settings, now)])

  // 最近一次带着存储对账结果的记录（人工的扫描 / 回收，或每日维护）
  const lastStorageRun = runs.find((run) => run.status === 'completed' && asRecord(run.summary).storage)
  const storage = lastStorageRun ? asRecord(lastStorageRun.summary) : {}
  const lastRetentionRun = runs.find((run) => run.status === 'completed' && asRecord(run.summary).retention)

  return {
    storage: describeStorageBackend(),
    settings: {
      orphanObjectGraceDays: settings.orphanObjectGraceDays,
      autoReclaimOrphanObjects: settings.autoReclaimOrphanObjects,
      jobOutboxRetentionDays: settings.jobOutboxRetentionDays,
      webhookDeliveryRetentionDays: settings.webhookDeliveryRetentionDays,
    },
    active,
    lastStorage: lastStorageRun
      ? {
          runId: lastStorageRun.id,
          kind: lastStorageRun.kind,
          origin: lastStorageRun.origin,
          finishedAt: lastStorageRun.finishedAt,
          scan: storage.storage as StorageScanReport,
          sweep: (storage.sweep as StorageSweepReport | null) ?? null,
        }
      : null,
    lastRetention: lastRetentionRun
      ? { runId: lastRetentionRun.id, finishedAt: lastRetentionRun.finishedAt, report: asRecord(lastRetentionRun.summary).retention as StoredRetentionReport }
      : null,
    retentionCandidates,
    samples: lastStorageRun ? (lastStorageRun.samples as StorageMaintenanceSamples | null) ?? null : null,
    runs,
  }
}
