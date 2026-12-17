import type { Job } from 'bullmq'

import { getPayloadClient } from '@/lib/payload'
import { deliverWebhookById, type WebhookDeliveryJobData } from '@/modules/platform'
import { runReviewReminders } from '@/modules/review'

// 复核提醒的任务名（调度 ID 与任务名相同）
export const REVIEW_REMINDERS_JOB = 'review-reminders'

// 复核提醒（平台蓝图 9.6）：检查所有有截止时间的待处理 BOM——截止前 24 小时提醒「即将到期」，
// 过了截止时间提醒「已超期」、之后每天再提醒一次；最后清理过了保留期的已读通知。
// 提醒过没有记在 BOM 上，所以这个任务重跑（BullMQ 的重试、Worker 重启后的补跑）不会重复打扰
export const processReviewReminders = async (_job: Job) => {
  const summary = await runReviewReminders(await getPayloadClient())
  console.log(JSON.stringify({ level: 'info', message: 'review reminders done', ...summary }))
  return summary
}

// 事务事件外箱的出站 Webhook 投递任务（v0.38.0）：原子认领待发记录并在事务外发 HTTP，重复派发自动跳过
export const processWebhookDeliveryJob = async (job: Job<WebhookDeliveryJobData>) => {
  const deliveryId = String(job.data?.deliveryId || '').trim()
  if (!deliveryId) return { skipped: true, reason: 'missing_delivery_id' }
  return deliverWebhookById(await getPayloadClient(), deliveryId)
}
