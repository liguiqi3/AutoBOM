import { describe, expect, it, vi } from 'vitest'

import { PAYLOAD_ADMIN_LOCALE_COOKIE } from '@/i18n/config'

import { GET } from '@/app/api/exports/[id]/route'

// 清单第 162 节：导出任务状态里的失败原因（failedReason）是 Worker 里抛出的原句，此前任何语言下都是中文。
// 现在按请求的语言取词（与报价单导出任务的状态接口相同）；没登记译文的原样返回。这里不连库、不连队列
const NO_RUN_MESSAGE = '该 BOM 尚无匹配运行记录，无法导出。'
const state = vi.hoisted(() => ({
  user: null as unknown,
  job: null as { id: string; name: string; failedReason?: string; getState: () => Promise<string> } | null,
}))

vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }))
vi.mock('@/lib/payload', () => ({ getPayloadClient: async () => ({ auth: async () => ({ user: state.user }) }) }))
vi.mock('@/lib/queue/queues', () => ({ getExportQueue: () => ({ getJob: async () => state.job }) }))

const call = (locale?: string) =>
  GET(
    new Request('https://autobom.example/api/exports/job-1', {
      headers: locale === undefined ? {} : { cookie: `${PAYLOAD_ADMIN_LOCALE_COOKIE}=${locale}` },
    }),
    { params: Promise.resolve({ id: 'job-1' }) },
  )
type Body = { success: boolean; state?: string; failedReason?: string | null }
const bodyOf = async (response: Response) => (await response.json()) as Body
const failedJob = (failedReason?: string) => ({
  id: 'job-1',
  name: 'bom-export',
  failedReason,
  progress: 100,
  returnvalue: null,
  timestamp: 1730246400000,
  getState: async () => 'failed',
})

describe('导出任务的状态：失败的原因按请求的语言取词', () => {
  it('没有登录：401；没有「导出任务：查看」权限点：403', async () => {
    state.user = null
    state.job = failedJob(NO_RUN_MESSAGE)
    expect((await call('en')).status).toBe(401)
    state.user = { id: 'u1', permissions: [] }
    expect((await call('en')).status).toBe(403)
  })

  it('任务不存在：404', async () => {
    state.user = { id: 'u1', permissions: ['exports.read'] }
    state.job = null
    expect((await call('en')).status).toBe(404)
  })

  it('中文请求保持原文；请求上没有语言 cookie 时按中文', async () => {
    state.job = failedJob(NO_RUN_MESSAGE)
    for (const response of [await call('zh'), await call()]) {
      expect(await bodyOf(response)).toMatchObject({ success: true, state: 'failed', failedReason: NO_RUN_MESSAGE })
    }
  })

  it('其它语言：登记过译文的原因回那一种语言的说法；没登记译文的原样返回；没有失败时是空值', async () => {
    expect((await bodyOf(await call('en'))).failedReason).toBe('This BOM has no matching run yet and cannot be exported.')
    expect((await bodyOf(await call('ko'))).failedReason).not.toBe(NO_RUN_MESSAGE)

    const unregistered = 'connect ECONNREFUSED 127.0.0.1:6379'
    state.job = failedJob(unregistered)
    expect((await bodyOf(await call('de'))).failedReason).toBe(unregistered)

    state.job = { ...failedJob(), failedReason: undefined, getState: async () => 'completed' }
    expect(await bodyOf(await call('fr'))).toMatchObject({ success: true, state: 'completed', failedReason: null })
  })
})
