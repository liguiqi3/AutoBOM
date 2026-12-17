import { describe, expect, it, vi } from 'vitest'

import { PAYLOAD_ADMIN_LOCALE_COOKIE } from '@/i18n/config'
import { localizeApiMessage } from '@/i18n/apiMessages'

import { GET } from '@/app/api/quotations/[id]/export/status/route'

// 清单第 162 节：报价单导出任务失败的原因（failedReason）是 Worker 里抛出的原句（中文），此前任何语言下都是中文，
// 页面上也就原样显示（与第 147 节通知渠道的缺项说明是同一类问题）。现在按请求的语言取词；没登记译文的原样返回。
// 这里不连库、不连队列：登录账号、报价单的可见性与任务都换成替身
const FONT_MESSAGE = '生成 PDF 需要的字体文件读不到，请确认部署里带着 assets/fonts 目录。'
const state = vi.hoisted(() => ({
  user: null as unknown,
  job: null as { id: string; failedReason?: string; getState: () => Promise<string> } | null,
}))

vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }))
vi.mock('@/lib/payload', () => ({ getPayloadClient: async () => ({ auth: async () => ({ user: state.user }) }) }))
vi.mock('@/modules/quotation', () => ({ loadQuotationFor: async () => undefined }))
vi.mock('@/lib/queue/queues', () => ({ getQuotationQueue: () => ({ getJob: async () => state.job }) }))

const quoteId = '11111111-1111-4111-8111-111111111111'
const jobId = `quote-export-${quoteId}-1730246400000`
const statusOf = (id: string, locale?: string) =>
  GET(
    new Request(`https://autobom.example/api/quotations/${quoteId}/export/status?jobId=${encodeURIComponent(id)}`, {
      headers: locale === undefined ? {} : { cookie: `${PAYLOAD_ADMIN_LOCALE_COOKIE}=${locale}` },
    }),
    { params: Promise.resolve({ id: quoteId }) },
  )
const call = (locale?: string) => statusOf(jobId, locale)
type Body = { success: boolean; state?: string; failedReason?: string | null }
const bodyOf = async (response: Response) => (await response.json()) as Body
const failedJob = (failedReason?: string) => ({ id: jobId, failedReason, getState: async () => 'failed' })

describe('报价单导出任务的状态：失败的原因按请求的语言取词', () => {
  it('没有登录：401，不回任务状态', async () => {
    state.user = null
    state.job = failedJob(FONT_MESSAGE)
    const response = await call('en')
    expect(response.status).toBe(401)
    expect((await bodyOf(response)).failedReason).toBeUndefined()
  })

  it('任务编号不是这份报价单的：404，不去查任务', async () => {
    state.user = { id: 'u1', permissions: ['quotes.read'] }
    state.job = failedJob(FONT_MESSAGE)
    const response = await statusOf(`quote-export-22222222-2222-4222-8222-222222222222-1730246400000`, 'en')
    expect(response.status).toBe(404)
    expect((await bodyOf(response)).failedReason).toBeUndefined()
  })

  it('中文请求保持原文；请求上没有语言 cookie 时按中文', async () => {
    for (const response of [await call('zh'), await call()]) {
      expect(await bodyOf(response)).toMatchObject({ success: true, state: 'failed', failedReason: FONT_MESSAGE })
    }
  })

  it('其它语言：登记过译文的原因回那一种语言的说法，任务状态不变', async () => {
    expect((await bodyOf(await call('en'))).failedReason).toBe(
      'The font files needed to generate the PDF cannot be read. Check that the deployment includes the assets/fonts directory.',
    )
    for (const locale of ['ja', 'fr', 'de', 'ko'] as const) {
      const { failedReason, state: jobState } = await bodyOf(await call(locale))
      expect(failedReason).toBe(localizeApiMessage(FONT_MESSAGE, locale).text)
      expect(failedReason).not.toBe(FONT_MESSAGE)
      expect(jobState).toBe('failed')
    }
  })

  it('没登记译文的出错原文原样返回；任务没有失败时是空值', async () => {
    state.job = failedJob('connect ECONNREFUSED 127.0.0.1:6379')
    expect((await bodyOf(await call('en'))).failedReason).toBe('connect ECONNREFUSED 127.0.0.1:6379')
    const unregistered = 'quotation export failed: sheet "报价明细" not found'
    state.job = failedJob(unregistered)
    expect((await bodyOf(await call('fr'))).failedReason).toBe(unregistered)
    state.job = { id: jobId, getState: async () => 'completed' }
    expect(await bodyOf(await call('de'))).toMatchObject({ success: true, state: 'completed', failedReason: null })
  })
})
