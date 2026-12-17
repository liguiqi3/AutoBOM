import type { Job } from 'bullmq'
import type { Payload } from 'payload'

import { readSystemSettings } from '@/lib/settings'
import {
  claimMaintenanceRun,
  createMaintenanceRun,
  finishMaintenanceRun,
  getMaintenanceRun,
  pruneOperationalLogs,
  reconcileStorage,
  recordAudit,
  type MaintenanceRunJobData,
  type StorageMaintenanceSamples,
  type StorageSweepReport,
} from '@/modules/platform'

// 数据维护的执行（平台蓝图 4.10，v0.43.0）：扫描、回收与清理都放在 Worker 里，不占请求。
//   maintenance-daily  每日维护：存储对账 → 按系统设置回收过了宽限期的孤儿对象 → 按保留期清理运行记录。
//                      记录由这里建、直接进执行中；三步互不影响，哪一步失败就把原因记在记录上，最后以失败收尾
//   maintenance-run    人工在后台发起的：记录与外箱在同一个事务里建好（platform/services/maintenance.ts），
//                      这里先认领（排队中 → 执行中，比较并设置）再按类型执行；同一个记录只会执行一次

export const MAINTENANCE_DAILY_JOB = 'maintenance-daily'
// 每天 03:30（Worker 所在服务器的时区）
export const MAINTENANCE_DAILY_PATTERN = '30 3 * * *'

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 2000)

// 真的回收了对象才记审计：对象是这一条维护记录，快照里记删了多少个、多少字节、宽限期几天与样例键
export const auditOrphanSweep = async (
  payload: Payload,
  input: { runId: string; sweep: StorageSweepReport; graceDays: number; samples: StorageMaintenanceSamples; requestedBy: string | null },
) =>
  recordAudit(payload, {
    actor: input.requestedBy,
    module: 'system',
    action: 'sweep_storage_objects',
    targetType: 'maintenance-runs',
    targetId: input.runId,
    afterData: { deleted: input.sweep.deleted, deletedBytes: input.sweep.deletedBytes, graceDays: input.graceDays, sampleKeys: input.samples.swept.slice(0, 20) },
    meta: { source: 'data-maintenance' },
  })

export const runScheduledMaintenance = async (payload: Payload, options: { now?: Date } = {}) => {
  const now = options.now ?? new Date()
  // 每一轮都重新读设置：管理员改了宽限期或保留期，下一轮就按新值来
  const settings = await readSystemSettings(payload, { fresh: true })
  const runId = await createMaintenanceRun({ kind: 'scheduled', origin: 'scheduled', status: 'running' })
  const summary: Record<string, unknown> = {}
  let samples: StorageMaintenanceSamples | undefined
  const errors: string[] = []

  try {
    const result = await reconcileStorage({ now, graceDays: settings.orphanObjectGraceDays, sweep: settings.autoReclaimOrphanObjects })
    summary.storage = result.scan
    summary.sweep = result.sweep
    samples = result.samples
    if (result.sweep && result.sweep.deleted > 0) {
      await auditOrphanSweep(payload, { runId, sweep: result.sweep, graceDays: settings.orphanObjectGraceDays, samples: result.samples, requestedBy: null })
    }
    if (result.sweep?.failedDeletes) errors.push(`storage: ${result.sweep.firstError ?? '${result.sweep.failedDeletes} 个对象没有删掉'}`)
  } catch (error) {
    errors.push(`storage: ${errorText(error)}`)
  }

  try {
    const retention = await pruneOperationalLogs(payload, { now, settings })
    summary.retention = retention.report
    errors.push(...retention.errors)
  } catch (error) {
    errors.push(`retention: ${errorText(error)}`)
  }

  if (errors.length > 0) summary.errors = errors
  await finishMaintenanceRun(runId, { status: errors.length > 0 ? 'failed' : 'completed', summary, samples })
  if (errors.length > 0) throw new Error(errors.join('；'))
  return { runId }
}

export const processMaintenanceRunJob = async (payload: Payload, job: Job<MaintenanceRunJobData>, options: { now?: Date } = {}) => {
  const runId = String(job.data?.runId ?? '')
  if (!runId) return { skipped: true as const, reason: 'no-run' }
  // 认领不到：重复投递时前一次已经在执行，或者记录已经结束
  if (!(await claimMaintenanceRun(runId))) return { skipped: true as const, reason: 'not-queued' }
  const run = await getMaintenanceRun(runId)
  if (!run) return { skipped: true as const, reason: 'missing' }

  const now = options.now ?? new Date()
  const summary: Record<string, unknown> = {}
  let samples: StorageMaintenanceSamples | undefined
  try {
    const settings = await readSystemSettings(payload, { fresh: true })
    if (run.kind === 'retention') {
      const retention = await pruneOperationalLogs(payload, { now, settings })
      summary.retention = retention.report
      if (retention.errors.length > 0) throw new Error(retention.errors.join('；'))
    } else {
      const sweep = run.kind === 'storage_sweep'
      const result = await reconcileStorage({ now, graceDays: settings.orphanObjectGraceDays, sweep })
      summary.storage = result.scan
      summary.sweep = result.sweep
      samples = result.samples
      if (result.sweep && result.sweep.deleted > 0) {
        await auditOrphanSweep(payload, { runId, sweep: result.sweep, graceDays: settings.orphanObjectGraceDays, samples: result.samples, requestedBy: run.requestedBy })
      }
      if (result.sweep?.failedDeletes) throw new Error(result.sweep.firstError ?? `${result.sweep.failedDeletes} 个对象没有删掉`)
    }
    await finishMaintenanceRun(runId, { status: 'completed', summary, samples })
    return { runId, status: 'completed' as const }
  } catch (error) {
    // 已经得到的结果一并留在记录上，只有失败的那一步空着
    await finishMaintenanceRun(runId, { status: 'failed', summary, samples, error: errorText(error) })
    throw error
  }
}
