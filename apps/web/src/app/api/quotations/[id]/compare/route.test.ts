import { describe, expect, it, vi } from 'vitest'

import { PAYLOAD_ADMIN_LOCALE_COOKIE } from '@/i18n/config'

import { GET } from '@/app/api/quotations/[id]/compare/route'

// 清单第 163 节：两次计价之间的逐行差异。这里不连库：登录账号、报价单的可见性与对比都换成替身，
// 只看路由自己管的那几件事——登录、两端是不是合法的第几次、原样交出去、失败的原因按请求的语言取词
const MISSING = '没有第 9 次计价记录。'
const state = vi.hoisted(() => ({
  user: null as unknown,
  result: null as unknown,
  error: null as unknown,
  calls: [] as Array<{ id: string; from?: number; to?: number }>,
}))

vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }))
vi.mock('@/lib/payload', () => ({ getPayloadClient: async () => ({ auth: async () => ({ user: state.user }) }) }))
vi.mock('@/modules/quotation', () => ({
  loadQuotationCompare: async (_payload: unknown, input: { id: string; from?: number; to?: number }) => {
    state.calls.push({ id: input.id, from: input.from, to: input.to })
    if (state.error) throw state.error
    return state.result
  },
}))

const quoteId = '11111111-1111-4111-8111-111111111111'
const call = (query = '', locale?: string) =>
  GET(
    new Request(`https://autobom.example/api/quotations/${quoteId}/compare${query}`, {
      headers: locale === undefined ? {} : { cookie: `${PAYLOAD_ADMIN_LOCALE_COOKIE}=${locale}` },
    }),
    { params: Promise.resolve({ id: quoteId }) },
  )
const bodyOf = async (response: Response) => (await response.json()) as Record<string, unknown>
const signedIn = { id: 'u1', permissions: ['quotes.read'] }
const compared = {
  revisions: [{ id: 'r1', revisionNo: 1 }, { id: 'r2', revisionNo: 2 }],
  from: { id: 'r1', revisionNo: 1 },
  to: { id: 'r2', revisionNo: 2 },
  diff: { comparable: true, rows: [] },
}

describe('两次计价之间的差异接口', () => {
  it('没有登录：401，不去对比', async () => {
    state.user = null
    state.calls = []
    const response = await call()
    expect(response.status).toBe(401)
    expect(state.calls).toEqual([])
  })

  it('两端不是正整数：422，不去对比', async () => {
    state.user = signedIn
    state.calls = []
    for (const query of ['?from=abc', '?from=0', '?to=-1', '?from=1.5', '?to=%20']) {
      const response = await call(query)
      expect(response.status, query).toBe(422)
    }
    expect(state.calls).toEqual([])
  })

  it('两端原样交给服务（不给的两端是空值），结果连报价单编号一起回', async () => {
    state.result = compared
    state.error = null
    state.calls = []
    const response = await call('?from=1&to=2')
    expect(await bodyOf(response)).toMatchObject({ success: true, quotationId: quoteId, ...compared })
    const latest = await call()
    expect(latest.status).toBe(200)
    expect(state.calls).toEqual([
      { id: quoteId, from: 1, to: 2 },
      { id: quoteId, from: undefined, to: undefined },
    ])
  })

  it('服务报「没有这一次」：状态码照回，原因按请求的语言取词', async () => {
    state.error = Object.assign(new Error(MISSING), { status: 404 })
    expect(await bodyOf(await call('?from=9'))).toMatchObject({ success: false, message: MISSING })
    expect(await bodyOf(await call('?from=9', 'en'))).toMatchObject({ success: false, message: 'This quotation has no pricing run 9.' })
    const french = await call('?from=9', 'fr')
    expect(french.status).toBe(404)
    expect(((await bodyOf(french)).message as string).includes(MISSING)).toBe(false)
  })
})
