import { beforeEach, describe, expect, it, vi } from 'vitest'

import { localizeApiMessage } from '@/i18n/apiMessages'
import { deniedMessage } from '@/lib/access/policy'
import { ProcessingFeeError } from '@/modules/processingFee'

import { createDraftAction, loadFeeVersionAction, publishAction } from './actions'

// 加工费页面的 Server Actions（清单第 197 节，合并前评审 P1-1 / P1-2）：
//   每个动作自带鉴权——读动作核对 fees.read，写动作核对 fees.manage，页面级的判定可以被绕开，动作不能只靠它；
//   预期的失败作为返回值带回（生产环境的 Next.js 会把抛错的 message 掩成通用句，页面读不到拒绝原因），
//   4xx 的拒绝按调用方的界面语言取词；意外的错误不回原文——记日志、落接口错误记录，回通用文案与追踪号

const state = vi.hoisted(() => {
  const getPayloadClient = vi.fn()
  return {
    user: null as unknown,
    payload: { marker: 'payload' } as unknown,
    getPayloadClient,
    getFeeListById: vi.fn(),
    publishFeeList: vi.fn(),
    createDraftFrom: vi.fn(),
    recordRequestError: vi.fn(async () => 'recorded' as const),
  }
})

vi.mock('@/lib/auth/currentUser', () => ({ requireAuthenticatedUser: async () => state.user }))
vi.mock('@/lib/payload', () => ({ getPayloadClient: state.getPayloadClient }))
vi.mock('@/lib/errors/record', () => ({ recordRequestError: state.recordRequestError }))
vi.mock('@/modules/processingFee', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/modules/processingFee')>()),
  getFeeListById: state.getFeeListById,
  publishFeeList: state.publishFeeList,
  createDraftFrom: state.createDraftFrom,
}))

// 账号替身：permissions 由用户集合的读取钩子按角色补出来（见 roleResolution），这里直接给判断用的那几个字段
const user = (fields: { roleCode?: string; permissions?: string[] }) => ({
  id: 1,
  roleCode: fields.roleCode ?? 'engineer',
  permissions: fields.permissions ?? [],
  dataScope: 'all',
})

beforeEach(() => {
  state.user = user({ permissions: ['fees.read', 'fees.manage'] })
  state.getPayloadClient.mockReset()
  state.getPayloadClient.mockResolvedValue(state.payload)
  state.getFeeListById.mockReset()
  state.publishFeeList.mockReset()
  state.createDraftFrom.mockReset()
  state.recordRequestError.mockClear()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

describe('Server Actions 的鉴权（每个动作自带，不只靠页面级判定）', () => {
  it('读动作核对 fees.read：没有这个权限点的账号带上任意版本的 id 也拿不到金额，拒绝说明与页面同一口径（点名缺的权限点）', async () => {
    state.user = user({ roleCode: 'user', permissions: [] })
    const en = await loadFeeVersionAction({ locale: 'en', id: 'some-uuid' })
    expect(en.ok).toBe(false)
    if (en.ok) return
    expect(en.message).toBe(localizeApiMessage(deniedMessage('fees.read'), 'en').text)
    expect(en.message).toContain('Processing fees: view')
    // 拒绝结果里没有把任何金额带出去，服务也没被调——登录账号拿到 id 读不到版本全文
    expect(JSON.stringify(en)).not.toContain('feeCNY')
    expect(state.getFeeListById).not.toHaveBeenCalled()
    // 中文界面回中文原文
    expect(await loadFeeVersionAction({ locale: 'zh', id: 'some-uuid' })).toEqual({ ok: false, message: deniedMessage('fees.read') })
  })

  it('有 fees.read 的账号照常：读动作把版本全文带回来', async () => {
    const list = { version: 'generated-1-uplift-0.30', baseFees: [{ id: 'rule-1', feeCNY: 0.4 }] }
    state.getFeeListById.mockResolvedValueOnce({ id: 'doc-1', list })
    const result = await loadFeeVersionAction({ locale: 'zh', id: 'doc-1' })
    expect(result).toEqual({ ok: true, id: 'doc-1', list })
    expect(state.getFeeListById).toHaveBeenCalledWith(state.payload, 'doc-1')
  })

  it('写动作核对 fees.manage：只有 fees.read 的账号发布被拒，动作这一层在服务之外再拦一道', async () => {
    state.user = user({ roleCode: 'auditor', permissions: ['fees.read'] })
    expect(await publishAction({ locale: 'zh', id: 'doc-1' })).toEqual({ ok: false, message: deniedMessage('fees.manage') })
    expect(state.publishFeeList).not.toHaveBeenCalled()
  })
})

describe('预期的失败作为返回值带回（不靠抛错传文案）', () => {
  it('4xx 的拒绝按界面语言取词：英文界面回词典里的英文句，中文界面回原文', async () => {
    state.publishFeeList.mockRejectedValueOnce(new ProcessingFeeError('只有草稿版本的规则库可以发布。', 422))
    expect(await publishAction({ locale: 'en', id: 'doc-1' })).toEqual({ ok: false, message: 'Only a draft of the fee library can be published.' })
    state.publishFeeList.mockRejectedValueOnce(new ProcessingFeeError('只有草稿版本的规则库可以发布。', 422))
    expect(await publishAction({ locale: 'zh', id: 'doc-1' })).toEqual({ ok: false, message: '只有草稿版本的规则库可以发布。' })
  })

  it('带参数的拒绝同样取词（版本号撞车的 pattern 词条）', async () => {
    state.createDraftFrom.mockRejectedValueOnce(new ProcessingFeeError('版本号「pfe-1」已经用过了。', 422))
    expect(await createDraftAction({ locale: 'en' })).toEqual({ ok: false, message: 'The version code "pfe-1" is already in use.' })
  })

  it('意外的错误不回原文：回通用文案与追踪号，日志与接口错误记录里是同一个追踪号', async () => {
    const secret = 'connect ECONNREFUSED 10.0.0.5:5432 for user "autobom"'
    state.createDraftFrom.mockRejectedValueOnce(new Error(secret))
    const result = await createDraftAction({ locale: 'en' })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.message).toMatch(/^The request could not be completed\..*: [0-9A-F]{12}$/)
    expect(result.message).not.toContain('ECONNREFUSED')
    expect(state.recordRequestError).toHaveBeenCalledTimes(1)
    expect(state.recordRequestError).toHaveBeenCalledWith({ requestId: result.message.slice(-12), error: expect.any(Error), status: 500 })
  })

  it('数据库连接拿不到同样按意外错误处理：回通用文案与追踪号并落接口错误记录，不把原文漏给页面', async () => {
    state.getPayloadClient.mockRejectedValueOnce(new Error('connect ECONNREFUSED 10.0.0.5:5432'))
    const result = await publishAction({ locale: 'en', id: 'doc-1' })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.message).toMatch(/^The request could not be completed\..*: [0-9A-F]{12}$/)
    expect(result.message).not.toContain('ECONNREFUSED')
    expect(state.publishFeeList).not.toHaveBeenCalled()
    expect(state.recordRequestError).toHaveBeenCalledTimes(1)
  })
})
