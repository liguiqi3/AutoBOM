import { describe, expect, it, vi } from 'vitest'

import { normalizeProfileInput, PROFILE_LIMITS, PROFILE_FIELDS, updateOwnProfile } from './profile'

// 个人资料入参的整理（资料这一轮）：只收白名单里的三个字段，字符串裁空白，超长逐项拒，空串表示清掉
describe('个人资料入参的整理', () => {
  it('只收白名单字段：没给的不进 values，别的字段（角色、状态、邮箱…）一律丢掉', () => {
    const { values, errors } = normalizeProfileInput({
      displayName: ' 张工 ',
      jobTitle: '物料工程师',
      organization: '',
      role: 'admin',
      status: 'active',
      email: 'attacker@example.com',
      publicId: 'UAAAAAAA',
    })
    expect(errors).toEqual([])
    expect(values).toEqual({ displayName: '张工', jobTitle: '物料工程师', organization: '' })
    expect(Object.keys(values).every((field) => (PROFILE_FIELDS as readonly string[]).includes(field))).toBe(true)
  })

  it('超长的字段逐项报错，并且不进 values', () => {
    const long = '字'.repeat(PROFILE_LIMITS.displayName + 1)
    const { values, errors } = normalizeProfileInput({ displayName: long, jobTitle: '工' })
    expect(errors).toEqual([{ field: 'displayName', reason: 'tooLong' }])
    expect(values.jobTitle).toBe('工')
    expect(values.displayName).toBeUndefined()
  })

  it('上限本身是放行的（中文按码点数）', () => {
    const exactly = '字'.repeat(PROFILE_LIMITS.displayName)
    const { values, errors } = normalizeProfileInput({ displayName: exactly })
    expect(errors).toEqual([])
    expect(values.displayName).toBe(exactly)
  })

  it('非字符串的取值（机器人或脚本传数字 / null）转成字符串再裁；undefined 表示不改', () => {
    const { values, errors } = normalizeProfileInput({ jobTitle: 123, organization: null })
    expect(errors).toEqual([])
    expect(values.jobTitle).toBe('123')
    expect(values.organization).toBe('')
  })

  it('三个字段的上限与用户集合的 maxLength 一致（资料这一轮定的口径）', () => {
    expect(PROFILE_LIMITS).toEqual({ displayName: 40, jobTitle: 80, organization: 120 })
    expect(PROFILE_FIELDS).toEqual(['displayName', 'jobTitle', 'organization'])
  })
})

// updateOwnProfile 的写库：users 是 auth 集合，改资料只写三列、不走 payload.update（整行写回会冲掉并发登录写进的会话列表）——
// db 连接与审计换成本地替身，用户的读取用一个最小的 Payload 替身
const queries: Array<{ text: string; values: unknown[] }> = []
const audits: Array<Record<string, unknown>> = []
vi.mock('@/lib/db/pool', () => ({
  getDbPool: () => ({
    query: vi.fn(async (text: string, values: unknown[]) => {
      queries.push({ text, values })
      return { rowCount: 1 }
    }),
  }),
}))
vi.mock('@/modules/platform', () => ({
  recordAudit: vi.fn(async (payload: unknown, input: Record<string, unknown>) => {
    audits.push(input)
    return true
  }),
}))

const userRow = (overrides: Record<string, unknown> = {}) => ({
  id: 'u-1',
  email: 'zhang@autobom.test',
  displayName: null,
  jobTitle: null,
  organization: null,
  publicId: 'U1ABCDEFG',
  sessions: [{ id: 'session-1' }],
  ...overrides,
})

const makePayload = (row: Record<string, unknown>) => ({
  findByID: vi.fn(async () => row),
  update: vi.fn(async () => {
    throw new Error('改用户行不该走 payload.update（会把操作开始读到的会话列表整表写回）')
  }),
})

describe('保存个人资料（updateOwnProfile）', () => {
  it('正例：改显示名时一条 UPDATE 只写资料三列与更新时间，补 update_profile 审计，返回并上新值的行', async () => {
    queries.length = 0
    audits.length = 0
    const payload = makePayload(userRow())
    const saved = await updateOwnProfile(payload as never, { userId: 'u-1', values: { displayName: '张工' } })
    expect(payload.update).not.toHaveBeenCalled()
    expect(queries).toHaveLength(1)
    expect(queries[0].text).toContain('UPDATE users SET display_name = $2, job_title = $3, organization = $4')
    // 没给的两列带着刚读到的原值一起写（null 保持 null），不碰会话列表
    expect(queries[0].values).toEqual(['u-1', '张工', null, null])
    expect(saved).toMatchObject({ id: 'u-1', displayName: '张工', jobTitle: null, publicId: 'U1ABCDEFG' })
    expect(audits).toEqual([
      expect.objectContaining({ actor: 'u-1', module: 'security', action: 'update_profile', targetType: 'users', targetId: 'u-1', afterData: { displayName: '张工', jobTitle: null, organization: null } }),
    ])
  })

  it('空串表示清掉：原值有字段的列被写成空串', async () => {
    queries.length = 0
    const payload = makePayload(userRow({ displayName: '张工', jobTitle: '物料工程师' }))
    await updateOwnProfile(payload as never, { userId: 'u-1', values: { jobTitle: '' } })
    expect(queries[0].values).toEqual(['u-1', '张工', '', null])
  })

  it('反例：没有变化就不写库也不记审计（表单打开就保存不发 UPDATE）', async () => {
    queries.length = 0
    audits.length = 0
    const payload = makePayload(userRow({ displayName: '张工' }))
    const same = await updateOwnProfile(payload as never, { userId: 'u-1', values: { displayName: '张工' } })
    expect(queries).toHaveLength(0)
    expect(audits).toHaveLength(0)
    expect(same.displayName).toBe('张工')
  })

  it('反例：多个字段里只要一个变了就写库，其余保持原值', async () => {
    queries.length = 0
    const payload = makePayload(userRow({ jobTitle: '物料工程师', organization: '示例单位' }))
    await updateOwnProfile(payload as never, { userId: 'u-1', values: { displayName: '李工', jobTitle: '物料工程师', organization: '示例单位' } })
    expect(queries).toHaveLength(1)
    expect(queries[0].values).toEqual(['u-1', '李工', '物料工程师', '示例单位'])
  })
})
