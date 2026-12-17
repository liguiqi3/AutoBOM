import { describe, expect, it, vi } from 'vitest'

import { PAYLOAD_ADMIN_LOCALE_COOKIE } from '@/i18n/config'

import { GET, POST } from '@/app/api/bom/[id]/lifecycle/route'

// 清单第 166 节：BOM 的状态流转与冻结。这里不连库：登录账号、读取与流转都换成替身，
// 只看路由自己管的那几件事——登录、请求体的形状、原样交出去、失败的原因按请求的语言取词
// （状态机、权限与客户范围的核对在服务里，集成用例 bomLifecycleAndMergeSplit 覆盖）
const SIGN_IN_POST = '请先登录后再操作 BOM 状态。'
const SIGN_IN_GET = '请先登录后再查看 BOM 状态。'
// 与 modules/bom/services/lifecycle.ts 的 LIFECYCLE_MESSAGES 逐字相同（这里把整个模块换成了替身，引不到常量）
const DENIED = '当前账号没有「BOM：状态流转与冻结」权限。'
const SCOPE = '当前账号无权操作该客户的 BOM。'
const INVALID_ACTION = '不支持的状态流转动作。'
const NOT_ARCHIVED = '只有已归档的 BOM 才能取消归档。'
const NOTE_TOO_LONG = '流转说明不能超过 2000 个字符。'
const state = vi.hoisted(() => ({
  user: null as unknown,
  view: null as unknown,
  error: null as unknown,
  calls: [] as Array<{ bomFileId: string; action: string; note: string | undefined }>,
  reads: 0,
}))

vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }))
vi.mock('@/lib/payload', () => ({ getPayloadClient: async () => ({ auth: async () => ({ user: state.user }) }) }))
vi.mock('@/modules/bom', () => ({
  loadBomLifecycle: async () => {
    state.reads += 1
    if (state.error) throw state.error
    return state.view
  },
  transitionBomLifecycle: async (_payload: unknown, input: { bomFileId: string; action: string; note?: string }) => {
    state.calls.push({ bomFileId: input.bomFileId, action: input.action, note: input.note })
    if (state.error) throw state.error
    return state.view
  },
}))

const bomId = '11111111-1111-4111-8111-111111111111'
const url = `https://autobom.example/api/bom/${bomId}/lifecycle`
const headersOf = (locale?: string): Record<string, string> => ({
  'content-type': 'application/json',
  ...(locale === undefined ? {} : { cookie: `${PAYLOAD_ADMIN_LOCALE_COOKIE}=${locale}` }),
})
const post = (body: unknown, locale?: string) =>
  POST(new Request(url, { method: 'POST', headers: headersOf(locale), body: typeof body === 'string' ? body : JSON.stringify(body) }), {
    params: Promise.resolve({ id: bomId }),
  })
const get = (locale?: string) => GET(new Request(url, { headers: headersOf(locale) }), { params: Promise.resolve({ id: bomId }) })
const bodyOf = async (response: Response) => (await response.json()) as Record<string, unknown>
const messageOf = async (response: Response) => String((await bodyOf(response)).message)
const signedIn = { id: 'u1', permissions: ['bom.lifecycle'] }
const view = { lifecycleStatus: 'active', frozen: false, stage: 'ready_to_deliver', canTransition: true, availableActions: ['deliver', 'freeze'], transitions: [] }

describe('BOM 状态流转与冻结的接口', () => {
  it('没有登录：读取与流转都是 401，原因按请求的语言取词，不去读也不去写', async () => {
    state.user = null
    state.calls = []
    state.reads = 0
    expect(await bodyOf(await post({ action: 'deliver' }))).toMatchObject({ success: false, message: SIGN_IN_POST })
    expect(await messageOf(await post({ action: 'deliver' }, 'en'))).toBe('Please sign in before changing the BOM status.')
    expect(await messageOf(await post({ action: 'deliver' }, 'de'))).toBe('Melden Sie sich an, bevor Sie den BOM-Status ändern.')
    expect(await bodyOf(await get())).toMatchObject({ success: false, message: SIGN_IN_GET })
    expect(await messageOf(await get('en'))).toBe('Please sign in before viewing the BOM status.')
    expect(state.calls).toEqual([])
    expect(state.reads).toBe(0)
  })

  it('请求体的形状不对：422，不去流转', async () => {
    state.user = signedIn
    state.calls = []
    for (const body of ['not json', {}, { action: '' }, { action: 5 }, { action: 'deliver', note: 'x'.repeat(2001) }]) {
      const response = await post(body)
      expect(response.status, JSON.stringify(body)).toBe(422)
    }
    expect(state.calls).toEqual([])
  })

  it('动作与说明原样交给服务，结果原样回；读取的结果也原样回', async () => {
    state.user = signedIn
    state.view = view
    state.error = null
    state.calls = []
    expect(await bodyOf(await post({ action: 'reopen_delivery', note: '  客户要求补充替代料  ' }))).toEqual({ success: true, ...view })
    await post({ action: 'freeze' })
    expect(state.calls).toEqual([
      { bomFileId: bomId, action: 'reopen_delivery', note: '  客户要求补充替代料  ' },
      { bomFileId: bomId, action: 'freeze', note: undefined },
    ])
    expect(await bodyOf(await get())).toEqual({ success: true, ...view })
  })

  // 服务里的每一种拒绝（状态机、权限、客户范围、说明过长、动作无效）：状态码照回，原因按请求的语言取词。
  // 2026-12-13 之前路由没有把语言交给统一出口，这几句在英文等语言下回的是中文
  it('服务拒绝：状态码照回，原因按请求的语言取词', async () => {
    state.user = signedIn
    const refusals: Array<[string, number, string]> = [
      [NOT_ARCHIVED, 422, 'Only an archived BOM can be unarchived.'],
      [DENIED, 403, 'This account does not hold the “BOM: lifecycle & freeze” permission.'],
      [SCOPE, 403, 'Your account cannot change the status of this customer’s BOM.'],
      [NOTE_TOO_LONG, 422, 'The lifecycle note cannot exceed 2000 characters.'],
      [INVALID_ACTION, 422, 'Unsupported status transition action.'],
    ]
    expect(refusals.length).toBe(5)
    for (const [message, status, english] of refusals) {
      state.error = Object.assign(new Error(message), { status })
      const chinese = await post({ action: 'unarchive' })
      expect(chinese.status, message).toBe(status)
      expect(await messageOf(chinese), message).toBe(message)

      const englishResponse = await post({ action: 'unarchive' }, 'en')
      expect(englishResponse.status, message).toBe(status)
      expect(await messageOf(englishResponse), message).toBe(english)

      // 读取那一条也走同一个出口
      expect(await messageOf(await get('en')), message).toBe(english)

      for (const locale of ['ja', 'fr', 'de', 'ko'] as const) {
        const text = await messageOf(await post({ action: 'unarchive' }, locale))
        expect(text, `${locale}  ${message}`).not.toBe(message)
        expect(/[\u3400-\u9fff]/.test(text), `${locale} 译文里有汉字：${text}`).toBe(locale === 'ja')
        // 点名权限点的那一句：译文里是它在后台叫法表里的名字
        if (message === DENIED) {
          const names = { ja: 'BOM：ライフサイクルと凍結', fr: 'BOM : cycle de vie et gel', de: 'BOM: Lebenszyklus und Einfrieren', ko: 'BOM: 상태 전환 및 동결' } as const
          expect(text.includes(names[locale]), `${locale} 没有按后台叫法点名权限点：${text}`).toBe(true)
        }
      }
    }
    state.error = null
  })
})
