import type { Payload } from 'payload'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { Locale } from '@/i18n/config'
import { translatorFor, type Translator } from '@/i18n/language'
import { formatDateTime } from '@/lib/utils/datetime'
import { notifyRecipients } from '@/modules/notify'

import { API_USAGE_PAGE, runApiUsageMaintenance } from './apiUsageWorker'
import { claimDueQuotaAlerts, pruneApiUsage, recordAudit, type ClaimedQuotaAlert } from '@/modules/platform'

// 用量维护一轮的编排（v0.42.0）：认领与清理用替身（它们各有自己的单元与集成用例），这里看汇总怎么记、
// 提醒按阈值选哪一种类型、发给谁、邮件怎么写，以及一条失败不影响其余

vi.mock('@/modules/platform', () => ({
  claimDueQuotaAlerts: vi.fn(),
  pruneApiUsage: vi.fn(),
  recordAudit: vi.fn(),
}))

vi.mock('@/modules/notify', () => ({
  notifyRecipients: vi.fn(),
  // 原样返回入参：用例里替通知服务调「给定语言后返回邮件」的函数，核对交给它渲染的主题、正文与链接
  emailBody: vi.fn((input: unknown) => input),
}))

const claimMock = vi.mocked(claimDueQuotaAlerts)
const pruneMock = vi.mocked(pruneApiUsage)
const auditMock = vi.mocked(recordAudit)
const notifyMock = vi.mocked(notifyRecipients)

const alert = (overrides: Partial<ClaimedQuotaAlert> = {}): ClaimedQuotaAlert => ({
  apiKeyId: '11111111-1111-4111-8111-111111111111',
  keyPrefix: 'abk_live_alert',
  name: '生产同步',
  threshold: 80,
  quota: 100,
  used: 80,
  day: '2026-12-05',
  resetsAt: '2026-12-05T16:00:00.000Z',
  ownerId: '22222222-2222-4222-8222-222222222222',
  ownerEmail: 'owner@autobom.test',
  ...overrides,
})

const sent = { notified: 1, emailed: 1, emailFailed: 0, emailSkipped: false }
const nothingToPrune = { retentionDays: 400, beforeDay: '2025-10-31', deleted: 0 }

const payload = { logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } } as unknown as Payload

beforeEach(() => {
  vi.clearAllMocks()
  claimMock.mockResolvedValue({ scanned: 0, skipped: 0, claimed: [] })
  pruneMock.mockResolvedValue(nothingToPrune)
  notifyMock.mockResolvedValue(sent)
})

describe('一轮用量维护', () => {
  it('认领到的提醒逐条发：不到 100% 是「即将用完」，到了 100% 是「已用完」；都发给密钥的主人', async () => {
    claimMock.mockResolvedValue({ scanned: 2, skipped: 0, claimed: [alert(), alert({ threshold: 100, used: 100 })] })

    const summary = await runApiUsageMaintenance(payload)

    expect(summary).toEqual({
      alertsScanned: 2,
      alertsSent: 2,
      warned: 1,
      exhausted: 1,
      notified: 2,
      emailed: 2,
      failed: 0,
      skipped: 0,
      retentionDays: 400,
      pruned: 0,
    })
    expect(notifyMock).toHaveBeenCalledTimes(2)
    expect(notifyMock.mock.calls[0]?.[1]).toMatchObject({
      recipients: [{ id: '22222222-2222-4222-8222-222222222222', email: 'owner@autobom.test' }],
      kind: 'api_quota_warning',
      link: API_USAGE_PAGE,
      targetId: '11111111-1111-4111-8111-111111111111',
      data: { name: '生产同步', prefix: 'abk_live_alert', used: 80, limit: 100, level: 80, dueAt: '2026-12-05T16:00:00.000Z' },
    })
    expect(notifyMock.mock.calls[1]?.[1]).toMatchObject({ kind: 'api_quota_exhausted', link: '/account/api-usage' })
    // 没有删到行：不留审计
    expect(auditMock).not.toHaveBeenCalled()
  })

  it('邮件按类型取主题与正文，链接指向密钥主人的用量页', async () => {
    claimMock.mockResolvedValue({ scanned: 1, skipped: 0, claimed: [alert(), alert({ threshold: 100, used: 100, apiKeyId: 'k2' })] })
    await runApiUsageMaintenance(payload)

    // 邮件不再是现成的：交给通知服务的是「给定取词函数与语言之后返回邮件」的函数，由它按密钥主人的通知语言调用。
    // 这里替它调一遍：中文一遍、德文一遍，看文字、数字与恢复时刻是不是都跟着语言走
    const renderOf = (call: number) =>
      notifyMock.mock.calls[call]?.[1].email as unknown as (t: Translator, locale: Locale) => { subject: string; lines: string[]; linkPath: string; linkLabel: string }
    expect(typeof renderOf(0)).toBe('function')
    const warning = renderOf(0)(translatorFor('zh'), 'zh')
    expect(warning.subject).toBe('API 密钥额度即将用完：生产同步')
    expect(warning.lines).toHaveLength(1)
    expect(warning.lines[0]).toContain('API 密钥 生产同步（abk_live_alert）今天的转化额度已用掉 80 / 100（达到 80%）')
    expect(warning.lines[0]).toContain(formatDateTime('2026-12-05T16:00:00.000Z', 'zh'))
    expect(warning.linkPath).toBe('/account/api-usage')
    expect(warning.linkLabel).toBe('查看我的 API 用量')

    const exhausted = renderOf(1)(translatorFor('zh'), 'zh')
    expect(exhausted.subject).toBe('API 密钥额度已用完：生产同步')
    expect(exhausted.lines[0]).toContain('今天的转化额度已用完（100 / 100）')

    // 德文的主人收德文：文字换了，数字不换，恢复时刻按德文的写法（日期的写法跟着运行环境的时区，所以对照同一个格式化函数）
    const german = renderOf(0)(translatorFor('de'), 'de')
    const say = translatorFor('de')
    expect(german.subject).toBe(say('notif.email.api_quota_warning.subject', { name: '生产同步' }))
    expect(german.subject).not.toBe(warning.subject)
    expect(german.lines[0]).toContain('80 von 100 (80%)')
    expect(german.lines[0]).toContain(formatDateTime('2026-12-05T16:00:00.000Z', 'de'))
    expect(german.lines[0]).not.toContain('转化')
    expect(german.linkLabel).toBe(say('notif.email.openApiUsage'))
    expect(german.linkPath).toBe('/account/api-usage')
    // 没有邮箱的主人只收站内通知：收件人里的邮箱原样传下去（空就是空）
    claimMock.mockResolvedValue({ scanned: 1, skipped: 0, claimed: [alert({ ownerEmail: null })] })
    await runApiUsageMaintenance(payload)
    expect(notifyMock.mock.calls.at(-1)?.[1]).toMatchObject({ recipients: [{ id: '22222222-2222-4222-8222-222222222222', email: null }] })
  })

  it('一条发失败不影响其余的：失败的记一次，已经记了「已提醒」的不补发', async () => {
    claimMock.mockResolvedValue({
      scanned: 3,
      skipped: 0,
      claimed: [alert({ apiKeyId: 'k1' }), alert({ apiKeyId: 'k2' }), alert({ apiKeyId: 'k3' })],
    })
    notifyMock.mockRejectedValueOnce(new Error('数据库连接断了')).mockResolvedValue(sent)

    const summary = await runApiUsageMaintenance(payload)

    expect(summary).toMatchObject({ alertsSent: 3, warned: 3, notified: 2, emailed: 2, failed: 1 })
    expect(notifyMock).toHaveBeenCalledTimes(3)
    expect((payload.logger.error as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]).toContain('额度提醒没有发出去（80%，密钥 abk_live_alert）')
  })

  it('主人停用而被跳过的密钥数照实记在汇总里，不发', async () => {
    claimMock.mockResolvedValue({ scanned: 4, skipped: 2, claimed: [] })
    expect(await runApiUsageMaintenance(payload)).toMatchObject({ alertsScanned: 4, alertsSent: 0, skipped: 2 })
    expect(notifyMock).not.toHaveBeenCalled()
  })

  it('清理掉了过期的用量行才留一条审计', async () => {
    pruneMock.mockResolvedValue({ retentionDays: 400, beforeDay: '2025-10-31', deleted: 120 })
    const summary = await runApiUsageMaintenance(payload)
    expect(summary).toMatchObject({ retentionDays: 400, pruned: 120 })
    expect(auditMock).toHaveBeenCalledTimes(1)
    expect(auditMock.mock.calls[0]?.[1]).toEqual({
      module: 'system',
      action: 'prune_api_usage',
      targetType: 'api-usage-daily',
      targetId: '2025-10-31',
      afterData: { deleted: 120, beforeDay: '2025-10-31', retentionDays: 400 },
      meta: { source: 'worker' },
    })

    // 不清理（保留天数是 0）时没有截止日，也不留审计
    vi.clearAllMocks()
    pruneMock.mockResolvedValue({ retentionDays: 0, beforeDay: null, deleted: 0 })
    expect(await runApiUsageMaintenance(payload)).toMatchObject({ retentionDays: 0, pruned: 0 })
    expect(auditMock).not.toHaveBeenCalled()
  })

  it('清理失败只记日志：这一轮已经发出去的提醒不受影响', async () => {
    claimMock.mockResolvedValue({ scanned: 1, skipped: 0, claimed: [alert()] })
    pruneMock.mockRejectedValue(new Error('锁等待超时'))

    const summary = await runApiUsageMaintenance(payload)

    expect(summary).toMatchObject({ alertsSent: 1, notified: 1, failed: 0, retentionDays: 0, pruned: 0 })
    expect(auditMock).not.toHaveBeenCalled()
    expect((payload.logger.error as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]).toBe('清理过了保留期的 API 用量失败')
  })
})
