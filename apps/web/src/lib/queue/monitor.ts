import type { Job, Queue } from 'bullmq'
import { APIError } from 'payload'

import { can, deniedMessage, type Actor } from '@/lib/access/policy'
import { countActiveBomLocks } from '@/lib/db/bomMutex'

import { loadOutboxStats, type OutboxStats } from './outbox'
import { getExportQueue, getImportQueue, getMaintenanceQueue, getMatchingQueue, getNotificationQueue, getQuotationQueue } from './queues'

// 后台任务队列监控（平台蓝图 4.10 / N6-02）：
// 聚合全部 6 个 BullMQ 队列的等待 / 运行 / 完成 / 失败 / 延迟计数与最近失败任务日志，
// 支持按权限点重试失败任务（jobs.retry）或清理异常任务（data.maintain）。
// 放在平台基础设施层而不是 platform 业务模块里：这里的引用链带着 BullMQ，而 platform 模块的审计几乎被每个路由引用，
// 挂进它的入口会把 BullMQ 拖进登录路由等所有服务端包（本机没装可选的 @valkey/valkey-glide 时开发模式整站编译失败，2026-12-03 踩过）。
// 审计由调用方（路由）注入写入函数：基础设施层不引用业务模块

export const MONITORED_QUEUES = [
  'import-queue',
  'matching-queue',
  'export-queue',
  'notification-queue',
  'quotation-queue',
  'maintenance-queue',
] as const
export type MonitoredQueueName = (typeof MONITORED_QUEUES)[number]

const queueOf = (name: MonitoredQueueName): Queue => {
  switch (name) {
    case 'import-queue':
      return getImportQueue()
    case 'matching-queue':
      return getMatchingQueue()
    case 'export-queue':
      return getExportQueue()
    case 'notification-queue':
      return getNotificationQueue()
    case 'quotation-queue':
      return getQuotationQueue()
    case 'maintenance-queue':
      return getMaintenanceQueue()
  }
}

export const isMonitoredQueue = (value: unknown): value is MonitoredQueueName =>
  typeof value === 'string' && (MONITORED_QUEUES as readonly string[]).includes(value)

export type QueueJobSummary = {
  id: string
  name: string
  queue: MonitoredQueueName
  state: 'failed' | 'active' | 'waiting'
  attemptsMade: number
  timestamp: string
  failedReason: string
  stacktrace: string
  dataSummary: Record<string, string | number | boolean>
}

export type QueueSnapshot = {
  name: MonitoredQueueName
  waiting: number
  active: number
  completed: number
  failed: number
  delayed: number
  paused: number
  recentFailed: QueueJobSummary[]
  recentActive: QueueJobSummary[]
}

export type QueueMonitorReport = {
  available: boolean
  error?: string
  activeBomLocks: number
  outbox: OutboxStats
  queues: QueueSnapshot[]
}

// 任务参数里可以给管理人员看的几个字段（只收标量，不展开整份参数）
const JOB_DATA_KEYS = ['importJobId', 'bomFileId', 'customerId', 'matchingRunId', 'quotationRunId', 'quotationId', 'triggeredBy'] as const

const summarizeJobData = (data: unknown): Record<string, string | number | boolean> => {
  if (!data || typeof data !== 'object') return {}
  const out: Record<string, string | number | boolean> = {}
  for (const key of JOB_DATA_KEYS) {
    const val = (data as Record<string, unknown>)[key]
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') out[key] = val
  }
  return out
}

const toSummary = (queue: MonitoredQueueName, state: QueueJobSummary['state'], job: Job): QueueJobSummary => ({
  id: String(job.id ?? ''),
  name: job.name || '',
  queue,
  state,
  attemptsMade: Number(job.attemptsMade || 0),
  timestamp: job.timestamp ? new Date(job.timestamp).toISOString() : '',
  failedReason: job.failedReason ? String(job.failedReason).slice(0, 500) : '',
  stacktrace: Array.isArray(job.stacktrace) && job.stacktrace.length > 0 ? String(job.stacktrace[0]).slice(0, 800) : '',
  dataSummary: summarizeJobData(job.data),
})

export const loadQueueMonitor = async (): Promise<QueueMonitorReport> => {
  const [activeBomLocks, outbox] = await Promise.all([
    countActiveBomLocks().catch(() => 0),
    loadOutboxStats(),
  ])
  try {
    const queues = await Promise.all(
      MONITORED_QUEUES.map(async (name): Promise<QueueSnapshot> => {
        const q = queueOf(name)
        const [counts, failedJobs, activeJobs] = await Promise.all([
          q.getJobCounts('waiting', 'active', 'completed', 'failed', 'delayed'),
          // 「最近失败任务」是最新的在前（降序）：升序取到的是最早失败的 15 条，失败任务一多，新失败的反而看不到
          // （2026-12-05 本地模拟第二轮抓到：别的用例留下十几条失败任务之后，刚失败的那条不在窗口里）
          q.getJobs(['failed'], 0, 14, false),
          q.getJobs(['active'], 0, 9, true),
        ])
        return {
          name,
          waiting: counts.waiting ?? 0,
          active: counts.active ?? 0,
          completed: counts.completed ?? 0,
          failed: counts.failed ?? 0,
          delayed: counts.delayed ?? 0,
          paused: counts.paused ?? 0,
          recentFailed: failedJobs.map((j) => toSummary(name, 'failed', j)),
          recentActive: activeJobs.map((j) => toSummary(name, 'active', j)),
        }
      }),
    )
    return { available: true, activeBomLocks, outbox, queues }
  } catch (error) {
    return {
      available: false,
      error: error instanceof Error ? error.message : String(error),
      activeBomLocks,
      outbox,
      queues: [],
    }
  }
}

export type QueueJobOperation = { queue: string; jobId: string; action: 'retry' | 'remove'; user: Actor | null }

// 操作队列任务之后要落的那条审计，由调用方接进审计服务（形状与 platform 模块的 AuditInput 兼容）
export type QueueJobAuditInput = {
  actor: string
  module: 'system'
  action: 'retry_queue_job' | 'remove_queue_job'
  targetType: MonitoredQueueName
  targetId: string
  afterData: { queue: MonitoredQueueName; jobId: string; jobName: string; action: 'retry' | 'remove' }
}

export const operateQueueJob = async (
  input: QueueJobOperation,
  deps: { writeAudit: (audit: QueueJobAuditInput) => Promise<unknown> },
): Promise<{ ok: true; queue: MonitoredQueueName; jobId: string; action: 'retry' | 'remove' }> => {
  if (!input.user) throw new APIError('请先登录后再操作队列任务。', 401)
  if (!can(input.user, 'admin.access')) throw new APIError(deniedMessage('admin.access'), 403)
  const requiredPerm = input.action === 'retry' ? 'jobs.retry' : 'data.maintain'
  if (!can(input.user, requiredPerm)) throw new APIError(deniedMessage(requiredPerm), 403)
  if (!isMonitoredQueue(input.queue)) throw new APIError('未知的队列名称。', 422)
  const jobId = input.jobId.trim()
  if (!jobId) throw new APIError('缺少任务 ID。', 422)

  const job = await queueOf(input.queue).getJob(jobId)
  if (!job) throw new APIError('队列任务不存在或已被清理。', 404)

  // 只有失败的任务能重试；运行中的任务被 Worker 锁着，清理会失败，给出说得通的原因而不是 500
  const state = await job.getState()
  if (input.action === 'retry' && state !== 'failed') throw new APIError('只有已失败的任务可以重试。', 422)
  if (input.action === 'remove' && state === 'active') throw new APIError('运行中的任务不能清理，请等它结束或失败后再处理。', 422)

  if (input.action === 'retry') {
    await job.retry()
  } else {
    await job.remove()
  }

  const jobName = job.name || ''
  await deps.writeAudit({
    actor: String(input.user.id),
    module: 'system',
    action: input.action === 'retry' ? 'retry_queue_job' : 'remove_queue_job',
    targetType: input.queue,
    targetId: jobId,
    afterData: { queue: input.queue, jobId, jobName, action: input.action },
  })
  return { ok: true, queue: input.queue, jobId, action: input.action }
}
