import 'dotenv/config'

import type { Job } from 'bullmq'
import { Worker } from 'bullmq'

import { measuredProcessor, startWorkerHeartbeat } from '@/lib/metrics/workerStats'
import { getPayloadClient } from '@/lib/payload'
import { flushPendingOutboxJobs } from '@/lib/queue/outbox'
import { getMaintenanceQueue, getNotificationQueue, getRedisConnection } from '@/lib/queue/queues'
import { BOM_COMPARE_EXPORT_JOB, runBomCompareExportJob, type BomCompareExportJobData } from '@/modules/bom'
import { backfillMaterialCosts, performRollback, processCustomerImport, processMaterialImport, processPriceImport, processRuleImport, processTruthImport, runDueScheduledReports, type AdminImportJobData, type RollbackJobData } from '@/modules/conversion'
import { AUTO_SYNC_JOB, type AutoSyncJobData } from '@/modules/integrations'
import {
  hasScheduledMaintenanceSince,
  MAINTENANCE_RUN_JOB,
  recoverStaleWebhookDeliveries,
  WEBHOOK_DELIVER_JOB,
  type MaintenanceRunJobData,
  type WebhookDeliveryJobData,
} from '@/modules/platform'
import { processQuotationExport, processQuotationRun, QUOTE_BATCH_JOB, QUOTE_EXPORT_JOB, type QuoteBatchJobData, type QuoteExportJobData } from '@/modules/quotation'
import { failUnfinishedRuleSimulation, RULE_SIMULATION_JOB, runRuleSimulation } from '@/modules/rules'
// 物料复用统计的定时同步（清单第 196 节）：按复核结论推导 material-usages。逻辑在物料模块的服务里，Worker 只负责定时
import { syncMaterialUsages } from '@/modules/materials'
import { processBomImport } from './importWorker'
import { MAINTENANCE_DAILY_JOB, MAINTENANCE_DAILY_PATTERN, processMaintenanceRunJob, runScheduledMaintenance } from './maintenanceWorker'
import { processMatchingJob } from './matchingWorker'
import { processAutoSyncJob, processExportJob } from './exportWorker'
import { processReviewReminders, processWebhookDeliveryJob, REVIEW_REMINDERS_JOB } from './notificationWorker'
import { runApiUsageMaintenance } from './apiUsageWorker'
import { runCapacitySnapshotTick } from '../lib/capacityTrendStore'

// 指标（v0.40.0）：处理函数经 measuredProcessor 包一层计时与统计，结果写进 Redis 给指标端点汇总
// （autobom_jobs_processed_total、autobom_job_duration_seconds）
// 建队列的 Worker：concurrency 不传时是 BullMQ 默认的 1
const createWorker = (name: string, processor: (job: Job) => Promise<unknown>, options: { concurrency?: number } = {}) =>
  new Worker(name, measuredProcessor(name, processor), { connection: getRedisConnection(), ...options })

const importWorker = createWorker(
  'import-queue',
  async (job) => {
    if (job.name === 'bom-import') return processBomImport(job as any)
    // P1-04：非 BOM 导入（规则 JSON / 真值表 / 物料库 / 价格数据）走同一队列
    if (job.name === 'rule-import') return processRuleImport(job as any)
    if (job.name === 'truth-import') return processTruthImport(job as any)
    if (job.name === 'material-import') return processMaterialImport(job as any)
    if (job.name === 'price-import') return processPriceImport(job)
    if (job.name === 'customer-import') return processCustomerImport(job as Job<AdminImportJobData>)
    // 导入回滚：撤销一次导入产生的数据。失败不自动重试（入队时 attempts 为 1），原因记在任务上
    if (job.name === 'rollback-import') return performRollback(await getPayloadClient(), job.data as RollbackJobData)
    throw new Error(`未知导入任务类型：${job.name}`)
  },
)

// matching-queue（PRD §11.3）：run-matching / rerun-matching，以及发布前仿真 rule-simulation（只读的匹配计算，结果回填仿真记录）
const matchingWorker = createWorker(
  'matching-queue',
  async (job) => {
    if (job.name === 'run-matching' || job.name === 'rerun-matching') return processMatchingJob(job as any)
    // 入队时 attempts 为 1：失败不自动重试，原因记在仿真记录上，要重来就再发起一次
    if (job.name === RULE_SIMULATION_JOB) return runRuleSimulation(await getPayloadClient(), String(job.data.simulationId))
    throw new Error(`未知匹配任务类型：${job.name}`)
  },
)

// export-queue（PRD §11.3 / §13.5 / v0.36.0）：export-bom-result / auto-sync-bom
const exportWorker = createWorker(
  'export-queue',
  async (job) => {
    if (job.name === 'export-bom-result') return processExportJob(job as any)
    // BOM 换版对比的 Excel（第 187 节）：差异汇总、物料汇总、逐行差异三张表，按发起人的账号算对比
    if (job.name === BOM_COMPARE_EXPORT_JOB) return runBomCompareExportJob(await getPayloadClient(), job.data as BomCompareExportJobData)
    if (job.name === AUTO_SYNC_JOB) return processAutoSyncJob(job as Job<AutoSyncJobData>)
    throw new Error(`未知导出任务类型：${job.name}`)
  },
)

// notification-queue（平台蓝图 9.6 / v0.38.0）：review-reminders 复核提醒、webhook-deliver 事务外箱出站投递
const notificationWorker = createWorker(
  'notification-queue',
  async (job) => {
    if (job.name === REVIEW_REMINDERS_JOB) return processReviewReminders(job)
    if (job.name === WEBHOOK_DELIVER_JOB) return processWebhookDeliveryJob(job as Job<WebhookDeliveryJobData>)
    throw new Error(`未知通知任务类型：${job.name}`)
  },
)

// quotation-queue（阶段 9）：quote-batch 批量生成草稿报价单、quote-export 导出报价单。
// 批量报价不自动重试（入队时 attempts 为 1）：一份失败只记在任务结果里，其余的照常生成
const quotationWorker = createWorker(
  'quotation-queue',
  async (job) => {
    const payload = await getPayloadClient()
    if (job.name === QUOTE_BATCH_JOB) return processQuotationRun(payload, job as Job<QuoteBatchJobData>)
    if (job.name === QUOTE_EXPORT_JOB) return processQuotationExport(payload, job as Job<QuoteExportJobData>)
    throw new Error(`未知报价任务类型：${job.name}`)
  },
)

// 数据维护（v0.43.0，平台蓝图 4.10）：maintenance-daily 每日维护（存储对账、按设置回收孤儿对象、保留期清理），
// maintenance-run 人工在后台发起的维护。都不自动重试：每一轮都是幂等的扫描与清理，失败了等下一轮或由人重新发起
const maintenanceWorker = createWorker('maintenance-queue', async (job) => {
  if (job.name === MAINTENANCE_DAILY_JOB) return runScheduledMaintenance(await getPayloadClient())
  if (job.name === MAINTENANCE_RUN_JOB) return processMaintenanceRunJob(await getPayloadClient(), job as Job<MaintenanceRunJobData>)
  throw new Error(`未知数据维护任务类型：${job.name}`)
})

quotationWorker.on('completed', (job) => {
  console.log(JSON.stringify({ level: 'info', message: 'quotation job completed', jobId: job.id, name: job.name }))
})

quotationWorker.on('failed', (job, error) => {
  console.error(
    JSON.stringify({
      level: 'error',
      message: 'quotation job failed',
      jobId: job?.id,
      name: job?.name,
      runId: job?.data?.runId,
      quotationId: job?.data?.quotationId,
      error: error.message,
    }),
  )
})

notificationWorker.on('failed', (job, error) => {
  console.error(
    JSON.stringify({
      level: 'error',
      message: 'notification job failed',
      jobId: job?.id,
      name: job?.name,
      error: error.message,
    }),
  )
})

maintenanceWorker.on('failed', (job, error) => {
  console.error(
    JSON.stringify({
      level: 'error',
      message: 'maintenance job failed',
      jobId: job?.id,
      name: job?.name,
      runId: job?.data?.runId,
      error: error.message,
    }),
  )
})

// 复核提醒每小时整点跑一次：BullMQ 的定时调度把下一次投递时间记在 Redis 里，Worker 重启不会重复登记
// （同一个调度 ID 只有一份）。登记失败只记日志——Redis 不可用时上面的 Worker 本来也连不上
const STARTUP_REMINDER_DELAY_MS = 20_000
void getNotificationQueue()
  .upsertJobScheduler(REVIEW_REMINDERS_JOB, { pattern: '0 * * * *' })
  .then(() => console.log(JSON.stringify({ level: 'info', message: 'review reminders scheduled', pattern: '0 * * * *' })))
  .catch((error: unknown) =>
    console.error(JSON.stringify({ level: 'error', message: 'failed to schedule review reminders', error: error instanceof Error ? error.message : String(error) })),
  )
// 启动后补跑一次：Worker 停掉的那段时间里过了截止时间的 BOM 不用等到下一个整点（最多要等近一小时）。
// 提醒过没有记在 BOM 上，多个 Worker 同时启动各自补跑也不会重复发
setTimeout(() => {
  void getNotificationQueue()
    .add(REVIEW_REMINDERS_JOB, {}, { jobId: `${REVIEW_REMINDERS_JOB}-startup-${Date.now()}` })
    .catch((error: unknown) =>
      console.error(JSON.stringify({ level: 'error', message: 'failed to enqueue the startup review reminders', error: error instanceof Error ? error.message : String(error) })),
    )
}, STARTUP_REMINDER_DELAY_MS)

exportWorker.on('completed', (job) => {
  console.log(JSON.stringify({ level: 'info', message: 'export job completed', jobId: job.id, name: job.name }))
})

exportWorker.on('failed', (job, error) => {
  console.error(
    JSON.stringify({
      level: 'error',
      message: 'export job failed',
      jobId: job?.id,
      name: job?.name,
      bomFileId: job?.data?.bomFileId,
      error: error.message,
    }),
  )
})

importWorker.on('completed', (job) => {
  console.log(JSON.stringify({ level: 'info', message: 'import job completed', jobId: job.id, name: job.name }))
})

matchingWorker.on('completed', (job) => {
  console.log(JSON.stringify({ level: 'info', message: 'matching job completed', jobId: job.id, name: job.name }))
})

matchingWorker.on('failed', async (job, error) => {
  console.error(
    JSON.stringify({
      level: 'error',
      message: 'matching job failed',
      jobId: job?.id,
      name: job?.name,
      bomFileId: job?.data?.bomFileId,
      simulationId: job?.data?.simulationId,
      error: error.message,
    }),
  )

  // 兜底回写：仿真任务没能跑完时（Worker 在跑的途中崩溃，任务随后被队列判为中断），仿真记录还停在排队中或运行中——置为失败。
  // runRuleSimulation 自己回写过的，这里什么都不动
  const simulationId = job?.data?.simulationId
  if (job?.name === RULE_SIMULATION_JOB && typeof simulationId === 'string') {
    await failUnfinishedRuleSimulation(await getPayloadClient(), simulationId, error).catch((fallbackError: unknown) =>
      console.error(
        JSON.stringify({ level: 'error', message: 'failed to mark the rule simulation as failed', simulationId, error: fallbackError instanceof Error ? fallbackError.message : String(fallbackError) }),
      ),
    )
  }
})

importWorker.on('failed', async (job, error) => {
  console.error(
    JSON.stringify({
      level: 'error',
      message: 'import job failed',
      jobId: job?.id,
      name: job?.name,
      error: error.message,
    }),
  )

  // 兜底回写：processBomImport 内部异常回写失败时（如 Payload 初始化失败），此处确保任务状态落库
  const importJobId = job?.data?.importJobId
  if (typeof importJobId === 'string' && ['bom-import', 'rule-import', 'truth-import', 'material-import', 'price-import'].includes(String(job?.name))) {
    try {
      const payload = await getPayloadClient()
      await payload.update({
        collection: 'import-jobs',
        data: {
          status: 'failed',
          errorDetails: [
            {
              message: error.message,
              name: error.name,
              stack: error.stack ? error.stack.slice(0, 2000) : undefined,
              stage: 'worker-failed-event',
              at: new Date().toISOString(),
            },
          ],
        },
        where: {
          and: [
            { id: { equals: importJobId } },
            { status: { in: ['queued', 'running'] } },
          ],
        },
        overrideAccess: true,
      })
    } catch (writeError) {
      console.error(
        JSON.stringify({
          level: 'error',
          message: 'failed to write back import job failure in worker event',
          importJobId,
          reason: writeError instanceof Error ? writeError.message : String(writeError),
        }),
      )
    }
  }
})

// 事务任务外箱中继（N6-01）：每秒扫描一次 pending 外箱记录并补发至 BullMQ（FOR UPDATE SKIP LOCKED，多 Worker 安全）。
// Web 进程在业务事务提交后也会立刻尝试派发；这里兜底处理 Redis 瞬断或进程提交后重启导致未派发的任务
let outboxRelayBusy = false
const runOutboxRelay = async () => {
  if (outboxRelayBusy) return
  outboxRelayBusy = true
  try {
    const res = await flushPendingOutboxJobs(50)
    if (res.dispatched > 0 || res.failed > 0) {
      console.log(JSON.stringify({ level: 'info', message: 'job outbox relay tick', ...res }))
    }
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: 'job outbox relay failed',
        error: error instanceof Error ? error.message : String(error),
      }),
    )
  } finally {
    outboxRelayBusy = false
  }
}
void runOutboxRelay()
const outboxRelayTimer = setInterval(() => {
  void runOutboxRelay()
}, 1_000)

// 定时报表后台自动调度（N7-04）：每分钟检查一次启用的 scheduled-reports，命中 Cron 且本分钟未跑过即自动执行并发送邮件/IM
let scheduledReportsBusy = false
const runScheduledReportsTick = async () => {
  if (scheduledReportsBusy) return
  scheduledReportsBusy = true
  try {
    const res = await runDueScheduledReports(await getPayloadClient(), new Date())
    if (res.executed > 0 || res.failed > 0) {
      console.log(JSON.stringify({ level: 'info', message: 'scheduled reports tick', ...res }))
    }
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: 'scheduled reports tick failed',
        error: error instanceof Error ? error.message : String(error),
      }),
    )
  } finally {
    scheduledReportsBusy = false
  }
}
const scheduledReportsTimer = setInterval(() => {
  void runScheduledReportsTick()
}, 60_000)

// 出站 Webhook 超时待发自愈（v0.37.0）：每分钟捞起进程重启遗留的超时 pending 投递并补发（SKIP LOCKED 多 Worker 安全）
let webhookRecoveryBusy = false
const runWebhookRecoveryTick = async () => {
  if (webhookRecoveryBusy) return
  webhookRecoveryBusy = true
  try {
    const res = await recoverStaleWebhookDeliveries(await getPayloadClient(), { staleAfterMs: 120_000, limit: 20 })
    if (res.scanned > 0) {
      console.log(JSON.stringify({ level: 'info', message: 'webhook stale recovery tick', ...res }))
    }
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: 'webhook stale recovery tick failed',
        error: error instanceof Error ? error.message : String(error),
      }),
    )
  } finally {
    webhookRecoveryBusy = false
  }
}
const webhookRecoveryTimer = setInterval(() => {
  void runWebhookRecoveryTick()
}, 60_000)

// 开放 API 用量的维护（v0.42.0）：额度提醒与保留期清理。每 30 秒跑一次——提醒讲究及时，每一轮只是一条很轻的查询。
// 认领与清理对多 Worker 安全：同一条提醒只会发一次，同一行只会被删一次
let apiUsageBusy = false
const runApiUsageTick = async () => {
  if (apiUsageBusy) return
  apiUsageBusy = true
  try {
    const res = await runApiUsageMaintenance(await getPayloadClient(), { now: new Date() })
    if (res.alertsSent > 0 || res.failed > 0 || res.pruned > 0) {
      console.log(JSON.stringify({ level: 'info', message: 'api usage maintenance tick', ...res }))
    }
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: 'api usage maintenance tick failed',
        error: error instanceof Error ? error.message : String(error),
      }),
    )
  } finally {
    apiUsageBusy = false
  }
}
void runApiUsageTick()
const apiUsageTimer = setInterval(() => {
  void runApiUsageTick()
}, 30_000)

// 每日容量快照（v2.39.0）：每 5 分钟一轮，今天还没有快照就采一次（同一天只采第一轮；多 Worker 用咨询锁互斥）。
// 运维台「容量与多实例」的趋势与告警阈值读这张表；采到一次打一行日志
// （注意：定时轮会在迁移尚未跑到 system_metrics_daily 时按失败记日志，不要开成大范围报错）
let capacitySnapshotBusy = false
const runCapacitySnapshot = async () => {
  if (capacitySnapshotBusy) return
  capacitySnapshotBusy = true
  try {
    const res = await runCapacitySnapshotTick(new Date())
    if (res.recorded) {
      console.log(JSON.stringify({ level: 'info', message: 'capacity daily snapshot recorded', day: res.day }))
    }
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: 'capacity daily snapshot failed',
        error: error instanceof Error ? error.message : String(error),
      }),
    )
  } finally {
    capacitySnapshotBusy = false
  }
}
setTimeout(() => void runCapacitySnapshot(), 20_000)
const capacitySnapshotTimer = setInterval(() => {
  void runCapacitySnapshot()
}, 5 * 60_000)

// 物料复用统计的定时同步（清单第 196 节，需求 R3）：每分钟一轮，按复核结论的水位推导 material-usages。
// 第一次运行等于全量回填（source 记 backfill），之后按水位增量。服务自己拿数据库级的咨询锁，
// 管理员手动触发的那一轮与这里的定时轮并发时只有一轮在跑，另一轮直接跳过；跳过与无变化的轮不打日志
let usageSyncBusy = false
const runUsageSyncTick = async () => {
  if (usageSyncBusy) return
  usageSyncBusy = true
  try {
    const res = await syncMaterialUsages(await getPayloadClient())
    if (res.mode !== 'skipped' && (res.added > 0 || res.removed > 0 || res.mode === 'backfill')) {
      console.log(JSON.stringify({ level: 'info', message: 'material usage sync tick', ...res }))
    }
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: 'material usage sync tick failed',
        error: error instanceof Error ? error.message : String(error),
      }),
    )
  } finally {
    usageSyncBusy = false
  }
}
void runUsageSyncTick()
const usageSyncTimer = setInterval(() => {
  void runUsageSyncTick()
}, 60_000)

// 数据维护（v0.43.0）：每天 03:30（Worker 所在服务器的时区）跑一轮。Worker 启动 60 秒后补跑一次——
// 最近 24 小时跑过就不补（Redis 被清空、调度没登记上时才需要）；补跑的任务 ID 按日期写死，多个 Worker 同时启动也只入队一次
void getMaintenanceQueue()
  .upsertJobScheduler(MAINTENANCE_DAILY_JOB, { pattern: MAINTENANCE_DAILY_PATTERN })
  .then(() => console.log(JSON.stringify({ level: 'info', message: 'daily maintenance scheduled', pattern: MAINTENANCE_DAILY_PATTERN })))
  .catch((error: unknown) =>
    console.error(JSON.stringify({ level: 'error', message: 'failed to schedule daily maintenance', error: error instanceof Error ? error.message : String(error) })),
  )
const STARTUP_MAINTENANCE_DELAY_MS = 60_000
setTimeout(() => {
  void (async () => {
    try {
      if (await hasScheduledMaintenanceSince(new Date(Date.now() - 24 * 60 * 60 * 1000))) return
      const dayKey = new Date().toISOString().slice(0, 10)
      await getMaintenanceQueue().add(MAINTENANCE_DAILY_JOB, {}, { jobId: `${MAINTENANCE_DAILY_JOB}-catchup-${dayKey}`, attempts: 1 })
      console.log(JSON.stringify({ level: 'info', message: 'startup maintenance catch-up enqueued', dayKey }))
    } catch (error) {
      console.error(
        JSON.stringify({ level: 'error', message: 'failed to enqueue the startup maintenance catch-up', error: error instanceof Error ? error.message : String(error) }),
      )
    }
  })()
}, STARTUP_MAINTENANCE_DELAY_MS)

// 存量物料的成本回填（第 197 节 A 路）：升级后 Worker 启动 45 秒补跑一轮（等迁移与依赖都就绪）。
// 扫完就停、不排程下一轮：写 cost_basis 还空着的行；规则清单已发布时再把 no-rule 的行按现行清单重拆
// （「等有了规则再拆」的兑现，同一版清单第二遍不再动），幂等；没扫完（到轮数上限）剩下的等下次重启
// 或 pnpm materials:backfill-costs 手工补跑。失败只记日志——回填没完成不影响 Worker 的其它工作
const STARTUP_COST_BACKFILL_DELAY_MS = 45_000
setTimeout(() => {
  void backfillMaterialCosts()
    .then((result) => console.log(JSON.stringify({ level: 'info', message: 'material cost backfill finished', ...result })))
    .catch((error: unknown) =>
      console.error(JSON.stringify({ level: 'error', message: 'material cost backfill failed', error: error instanceof Error ? error.message : String(error) })),
    )
}, STARTUP_COST_BACKFILL_DELAY_MS)

// Worker 心跳（v0.40.0）：立刻写一次、之后每 30 秒续期，指标端点据此数出 autobom_workers_alive；退出时删掉自己的键
const stopHeartbeat = startWorkerHeartbeat()

const stopRelay = () => {
  clearInterval(outboxRelayTimer)
  clearInterval(scheduledReportsTimer)
  clearInterval(webhookRecoveryTimer)
  clearInterval(apiUsageTimer)
  clearInterval(capacitySnapshotTimer)
  clearInterval(usageSyncTimer)
  void stopHeartbeat()
}
process.on('SIGINT', stopRelay)
process.on('SIGTERM', stopRelay)
