import { describe, expect, it, vi } from 'vitest'

import { GET } from '@/app/api/quotations/[id]/revisions/route'

// 清单第 163 节：一份报价单的历次计价。这里不连库：登录账号、报价单的可见性与列表都换成替身
const DENIED = '当前账号没有「报价：读取」权限。'
const state = vi.hoisted(() => ({
  user: null as unknown,
  result: null as unknown,
  error: null as unknown,
  calls: [] as string[],
}))

vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }))
vi.mock('@/lib/payload', () => ({ getPayloadClient: async () => ({ auth: async () => ({ user: state.user }) }) }))
vi.mock('@/modules/quotation', () => ({
  listQuotationRevisions: async (_payload: unknown, input: { id: string }) => {
    state.calls.push(input.id)
    if (state.error) throw state.error
    return state.result
  },
}))

const quoteId = '11111111-1111-4111-8111-111111111111'
const call = async () => GET(new Request(`https://autobom.example/api/quotations/${quoteId}/revisions`), { params: Promise.resolve({ id: quoteId }) })
const bodyOf = async (response: Response) => (await response.json()) as Record<string, unknown>

describe('报价单的历次计价接口', () => {
  it('没有登录：401，不去读', async () => {
    state.user = null
    state.calls = []
    expect((await call()).status).toBe(401)
    expect(state.calls).toEqual([])
  })

  it('回了这份报价单的历次计价（不带明细），连报价单编号一起', async () => {
    state.user = { id: 'u1', permissions: ['quotes.read'] }
    state.result = [{ id: 'r1', revisionNo: 1, origin: 'create' }]
    state.error = null
    state.calls = []
    const response = await call()
    expect(await bodyOf(response)).toMatchObject({ success: true, quotationId: quoteId, revisions: [{ id: 'r1', revisionNo: 1, origin: 'create' }] })
    expect(state.calls).toEqual([quoteId])
  })

  it('读不到这份报价单：状态码与原因照回（没有权限点 403，范围外与不存在 404 由服务给出）', async () => {
    state.error = Object.assign(new Error(DENIED), { status: 403 })
    expect(await bodyOf(await call())).toMatchObject({ success: false, message: DENIED })
    expect((await call()).status).toBe(403)
  })
})
