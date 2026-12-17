import type { Payload } from 'payload'

import { formatDateTime } from '@/lib/utils/datetime'
import { emailBody, notifyRecipients } from '@/modules/notify'
import { claimDueQuotaAlerts, pruneApiUsage, recordAudit, type ClaimedQuotaAlert } from '@/modules/platform'

// 开放 API 用量的维护（v0.42.0）：额度提醒与保留期清理。worker/index.ts 每隔一段时间调用一次。
// 提醒该不该发、发给谁之前先认领（modules/platform/services/apiUsageAlerts.ts）：多个 Worker 同时跑、或者这一轮重跑，
// 同一条提醒只会发一次。这个文件只负责发——platform 是叶子模块，不引用通知模块。
// 额度提醒发给密钥的主人：站内通知加邮件（额度用完之后接口调用会失败，只在铃铛里说一声不够）。

// 额度提醒落地的页面：密钥主人看自己名下全部密钥的用量
export const API_USAGE_PAGE = '/account/api-usage'

export type ApiUsageMaintenanceSummary = {
  // 今天检查了多少把设了额度的密钥
  alertsScanned: number
  // 这一次认领到并发出去的提醒
  alertsSent: number
  warned: number
  exhausted: number
  notified: number
  emailed: number
  // 写通知失败的条数。已经记了「已提醒」，不补发
  failed: number
  // 用够了但主人不存在或账号已停用、没提醒的密钥数
  skipped: number
  retentionDays: number
  // 这一次清理掉的过了保留期的用量行
  pruned: number
}

export const sendQuotaAlert = async (payload: Payload, alert: ClaimedQuotaAlert): Promise<{ notified: number; emailed: number }> => {
  const exhausted = alert.threshold >= 100
  const values = {
    name: alert.name,
    prefix: alert.keyPrefix,
    used: alert.used,
    limit: alert.quota,
    level: alert.threshold,
  }
  return notifyRecipients(payload, {
    recipients: [{ id: alert.ownerId, email: alert.ownerEmail }],
    kind: exhausted ? 'api_quota_exhausted' : 'api_quota_warning',
    data: { name: alert.name, prefix: alert.keyPrefix, used: alert.used, limit: alert.quota, level: alert.threshold, dueAt: alert.resetsAt },
    targetId: alert.apiKeyId,
    link: API_USAGE_PAGE,
    // 邮件按密钥主人账号上的通知语言写（没设置时是系统默认语言）：数字照原样，恢复时刻按那种语言写
    email: (t, locale) =>
      emailBody({
        subject: t(exhausted ? 'notif.email.api_quota_exhausted.subject' : 'notif.email.api_quota_warning.subject', { name: alert.name }),
        lines: [t(exhausted ? 'notif.email.api_quota_exhausted.line1' : 'notif.email.api_quota_warning.line1', { ...values, time: formatDateTime(alert.resetsAt, locale) })],
        linkPath: API_USAGE_PAGE,
        linkLabel: t('notif.email.openApiUsage'),
      }),
  })
}

// 跑一轮：先扫额度提醒并认领，逐条发；再清理过了保留期的用量行（删了多少留一条审计）
export const runApiUsageMaintenance = async (payload: Payload, { now = new Date() }: { now?: Date } = {}): Promise<ApiUsageMaintenanceSummary> => {
  const summary: ApiUsageMaintenanceSummary = {
    alertsScanned: 0,
    alertsSent: 0,
    warned: 0,
    exhausted: 0,
    notified: 0,
    emailed: 0,
    failed: 0,
    skipped: 0,
    retentionDays: 0,
    pruned: 0,
  }

  const scan = await claimDueQuotaAlerts({ now })
  summary.alertsScanned = scan.scanned
  summary.skipped = scan.skipped
  for (const alert of scan.claimed) {
    summary.alertsSent += 1
    if (alert.threshold >= 100) summary.exhausted += 1
    else summary.warned += 1
    try {
      const result = await sendQuotaAlert(payload, alert)
      summary.notified += result.notified
      summary.emailed += result.emailed
    } catch (error) {
      summary.failed += 1
      payload.logger?.error({ err: error }, `额度提醒没有发出去（${alert.threshold}%，密钥 ${alert.keyPrefix}）`)
    }
  }

  try {
    const pruned = await pruneApiUsage({ now })
    summary.retentionDays = pruned.retentionDays
    summary.pruned = pruned.deleted
    if (pruned.deleted > 0) {
      await recordAudit(payload, {
        module: 'system',
        action: 'prune_api_usage',
        targetType: 'api-usage-daily',
        targetId: pruned.beforeDay ?? '',
        afterData: { deleted: pruned.deleted, beforeDay: pruned.beforeDay, retentionDays: pruned.retentionDays },
        meta: { source: 'worker' },
      })
    }
  } catch (error) {
    payload.logger?.error({ err: error }, '清理过了保留期的 API 用量失败')
  }
  return summary
}
