import { describe, expect, it, vi } from 'vitest'

import { PAYLOAD_ADMIN_LOCALE_COOKIE } from '@/i18n/config'

import { POST } from '@/app/api/bom/[id]/sub-bom/route'

// 清单第 164 节：给 BOM 的某一行设置或取消子 BOM。这里不连库：登录账号与写入都换成替身，
// 只看路由自己管的那几件事——登录、请求体的形状、原样交出去、失败的原因按请求的语言取词（权限与引用的核对在服务里，集成用例覆盖）
const SIGN_IN = '请先登录后再设置子 BOM。'
const LOCKED = '这份 BOM 已冻结，不能修改；请先解冻后再操作。'
const state = vi.hoisted(() => ({
  user: null as unknown,
  result: null as unknown,
  error: null as unknown,
  calls: [] as Array<{ bomFileId: string; rowId: string; subBomId: string | null }>,
}))

vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }))
vi.mock('@/lib/payload', () => ({ getPayloadClient: async () => ({ auth: async () => ({ user: state.user }) }) }))
vi.mock('@/modules/bom', () => ({
  setRowSubBom: async (_payload: unknown, input: { bomFileId: string; rowId: string; subBomId: string | null }) => {
    state.calls.push({ bomFileId: input.bomFileId, rowId: input.rowId, subBomId: input.subBomId })
    if (state.error) throw state.error
    return state.result
  },
}))

const bomId = '11111111-1111-4111-8111-111111111111'
const rowId = '22222222-2222-4222-8222-222222222222'
const subId = '33333333-3333-4333-8333-333333333333'
const call = (body: unknown, locale?: string) =>
  POST(
    new Request(`https://autobom.example/api/bom/${bomId}/sub-bom`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(locale === undefined ? {} : { cookie: `${PAYLOAD_ADMIN_LOCALE_COOKIE}=${locale}` }) },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: bomId }) },
  )
const bodyOf = async (response: Response) => (await response.json()) as Record<string, unknown>
const signedIn = { id: 'u1', permissions: ['data.maintain'] }
const set = { rowId, subBomId: subId, previousSubBomId: null, changed: true }

describe('设置子 BOM 的接口', () => {
  it('没有登录：401，原因按请求的语言取词，不去写', async () => {
    state.user = null
    state.calls = []
    expect(await bodyOf(await call({ rowId, subBomId: subId }))).toMatchObject({ success: false, message: SIGN_IN })
    expect(await bodyOf(await call({ rowId, subBomId: subId }, 'en'))).toMatchObject({ success: false, message: 'Please sign in before setting a sub-BOM.' })
    expect(await bodyOf(await call({ rowId, subBomId: subId }, 'de'))).toMatchObject({
      success: false,
      message: 'Melden Sie sich an, bevor Sie eine Unter-BOM setzen.',
    })
    expect(state.calls).toEqual([])
  })

  it('请求体的形状不对：422，不去写', async () => {
    state.user = signedIn
    state.calls = []
    for (const body of ['not json', {}, { rowId: '' }, { rowId: 'x'.repeat(81) }, { rowId, subBomId: '' }, { rowId, subBomId: 5 }, { rowId, subBomId: 'y'.repeat(81) }]) {
      const response = await call(body)
      expect(response.status, JSON.stringify(body)).toBe(422)
    }
    expect(state.calls).toEqual([])
  })

  it('设置与取消原样交给服务（不给子 BOM 就是取消），结果原样回', async () => {
    state.user = signedIn
    state.result = set
    state.error = null
    state.calls = []
    const response = await call({ rowId, subBomId: subId })
    expect(await bodyOf(response)).toEqual({ success: true, ...set })
    await call({ rowId, subBomId: null })
    await call({ rowId })
    expect(state.calls).toEqual([
      { bomFileId: bomId, rowId, subBomId: subId },
      { bomFileId: bomId, rowId, subBomId: null },
      { bomFileId: bomId, rowId, subBomId: null },
    ])
  })

  it('服务拒绝（冻结的 BOM）：状态码照回，原因按请求的语言取词', async () => {
    state.error = Object.assign(new Error(LOCKED), { status: 422 })
    const chinese = await call({ rowId, subBomId: subId })
    expect(chinese.status).toBe(422)
    expect(await bodyOf(chinese)).toMatchObject({ success: false, message: LOCKED })
    const english = await call({ rowId, subBomId: subId }, 'en')
    expect(english.status).toBe(422)
    expect(((await bodyOf(english)).message as string).includes(LOCKED)).toBe(false)
    expect(await bodyOf(await call({ rowId, subBomId: subId }, 'ja'))).toMatchObject({ success: false })
  })
})
