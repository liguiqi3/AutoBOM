import { describe, expect, it, vi } from 'vitest'

import { POST } from '@/app/api/bom/[id]/export/route'

// 清单第 194 节：导出请求体里的 showInternalColumns（显示内部列）。这里不连库：登录、BOM、运行、模板解析、审批与队列都换成替身，
// 只看路由自己管的那几件事——请求体的形状、默认值、把参数原样放进导出任务（Worker 怎么用它、文件长什么样由集成用例覆盖）
const state = vi.hoisted(() => ({
  // 有「bom.export」权限点、数据范围「全部」的账号（lib/access/policy 是真实实现，按它的判定给账号）
  user: { id: 'u1', permissions: ['bom.export'], dataScope: 'all' } as unknown,
  queueCalls: [] as Array<{ name: string; data: Record<string, unknown> }>,
}))

vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }))
vi.mock('@/lib/payload', () => ({
  getPayloadClient: async () => ({
    auth: async () => ({ user: state.user }),
    findByID: async () => ({ id: 'bom-1', customer: 'cust-1' }),
    find: async () => ({ docs: [{ id: 'run-1' }] }),
  }),
}))
vi.mock('@/modules/review', () => ({ assertExportAllowed: async () => undefined }))
vi.mock('@/lib/queue/queues', () => ({
  getExportQueue: () => ({
    add: async (name: string, data: Record<string, unknown>) => {
      state.queueCalls.push({ name, data })
      return { id: 'job-1' }
    },
  }),
}))
vi.mock('@/modules/bom', () => ({
  // 与 rowLayers 的 parseBomLayerFilter 同一句认法：'none' 或正整数层号，认不出的是空串（按层导出的行为由集成用例覆盖）
  parseBomLayerFilter: (value: unknown) => {
    if (value === 'none') return 'none'
    const text = String(value ?? '').trim()
    return /^\d{1,4}$/.test(text) && Number(text) >= 1 ? Number(text) : ''
  },
  resolveExportTemplateForBom: async () => null,
}))

const bomId = '11111111-1111-4111-8111-111111111111'
const call = (body?: unknown) =>
  POST(
    new Request(`https://autobom.example/api/bom/${bomId}/export`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    }),
    { params: Promise.resolve({ id: bomId }) },
  )

describe('BOM 导出接口：showInternalColumns（清单第 194 节）', () => {
  it('默认不显示内部列：不带参数时任务上记 false，响应里也带上', async () => {
    state.queueCalls = []
    const response = await call({})
    expect(response.status).toBe(200)
    const result = (await response.json()) as { showInternalColumns?: boolean }
    expect(result.showInternalColumns).toBe(false)
    expect(state.queueCalls).toHaveLength(1)
    expect(state.queueCalls[0]?.data).toMatchObject({ bomFileId: bomId, showInternalColumns: false })
  })

  it('空请求体（旧调用方直接 POST）与没有请求体：照常受理，任务上记 false', async () => {
    state.queueCalls = []
    const noBody = await call()
    expect(noBody.status).toBe(200)
    expect(state.queueCalls[0]?.data).toMatchObject({ showInternalColumns: false })
    const emptyObject = await call({})
    expect(emptyObject.status).toBe(200)
    expect(state.queueCalls[1]?.data).toMatchObject({ showInternalColumns: false })
  })

  it('勾了显示内部列：任务上记 true；与 layer 一起给时两个参数都进任务', async () => {
    state.queueCalls = []
    const response = await call({ showInternalColumns: true })
    expect(response.status).toBe(200)
    const result = (await response.json()) as { showInternalColumns?: boolean }
    expect(result.showInternalColumns).toBe(true)
    expect(state.queueCalls[0]?.data).toMatchObject({ showInternalColumns: true })

    const layered = await call({ showInternalColumns: true, layer: 1 })
    expect(layered.status).toBe(200)
    const layeredResult = (await layered.json()) as { showInternalColumns?: boolean; layer?: unknown }
    expect(layeredResult.showInternalColumns).toBe(true)
    expect(layeredResult.layer).toBe(1)
    expect(state.queueCalls[1]?.data).toMatchObject({ showInternalColumns: true, layer: 1 })
  })

  it('写错类型按参数不合法回 422，不入队', async () => {
    state.queueCalls = []
    for (const body of [{ showInternalColumns: 'yes' }, { showInternalColumns: 1 }, { showInternalColumns: null }]) {
      const response = await call(body)
      expect(response.status, JSON.stringify(body)).toBe(422)
    }
    expect(state.queueCalls).toEqual([])
  })
})
