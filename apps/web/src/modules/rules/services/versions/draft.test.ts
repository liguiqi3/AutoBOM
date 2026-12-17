import type { Payload } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import type { CloneRulesResult } from './clone'
import { pickRulesToClone } from './clone'
import { bundleCodeForToday, createDraftFromVersions, nextVersionCode } from './draft'

const sources = [
  { id: 'v1', versionCode: 'rules-a', hash: 'h1' },
  { id: 'v2', versionCode: 'rules-b', hash: 'h2' },
]

// 规则怎么搬由 clone.ts 负责（要连数据库，见集成用例）；这里换成一个假的，单独测编排
const emptyClone: CloneRulesResult = { counts: { 'classification-rules': 1, 'package-rules': 1, 'regex-patterns': 0 }, skippedDuplicates: 0 }
const fakePayload = (overrides: Partial<Record<string, unknown>> = {}) => {
  const created: Array<{ collection: string; data: Record<string, unknown> }> = []
  const payload = {
    find: vi.fn(async (args: { collection: string; where?: { id?: { in: string[] } } }) => {
      if (args.collection === 'rule-versions') {
        const ids = args.where?.id?.in
        return { docs: ids ? sources.filter((source) => ids.includes(source.id)) : sources, hasNextPage: false }
      }
      return { docs: [], hasNextPage: false }
    }),
    create: vi.fn(async (args: { collection: string; data: Record<string, unknown> }) => {
      created.push(args)
      return { id: args.collection === 'rule-versions' ? 'draft-1' : `row-${created.length}` }
    }),
    delete: vi.fn(async () => ({})),
    ...overrides,
  }
  return { payload: payload as unknown as Payload, created, spies: payload }
}

describe('规则版本复制合并为新草稿', () => {
  it('默认版本号按 bundle-日期-序号 递增且大小写不敏感查重', () => {
    expect(nextVersionCode('bundle-20261124', [])).toBe('bundle-20261124-1')
    expect(nextVersionCode('bundle-20261124', ['bundle-20261124-1', 'BUNDLE-20261124-2'])).toBe('bundle-20261124-3')
    expect(bundleCodeForToday()).toMatch(/^bundle-\d{8}$/)
  })

  it('自定义版本号不得占用 legacy- 前缀（保留给旧规则导入），这时什么都不写', async () => {
    const { payload, spies } = fakePayload()
    const cloneRules = vi.fn(async () => emptyClone)
    await expect(createDraftFromVersions(payload, { sourceVersionIds: ['v1'], versionCode: 'legacy-custom-1' }, { cloneRules })).rejects.toThrow('legacy-')
    expect(spies.create).not.toHaveBeenCalled()
    expect(cloneRules).not.toHaveBeenCalled()
  })

  it('先建草稿，再把来源版本的规则搬进去；条数与去重数原样返回', async () => {
    const { payload, created } = fakePayload()
    const cloneRules = vi.fn(async () => ({ counts: { 'classification-rules': 2, 'package-rules': 3, 'regex-patterns': 0 }, skippedDuplicates: 5 }))

    const result = await createDraftFromVersions(payload, { sourceVersionIds: ['v1', 'v2', 'v1'] }, { cloneRules })

    expect(result).toEqual({ id: 'draft-1', versionCode: expect.stringMatching(/^bundle-\d{8}-1$/), counts: { 'classification-rules': 2, 'package-rules': 3, 'regex-patterns': 0 }, skippedDuplicates: 5 })
    expect(created).toHaveLength(1)
    expect(created[0]?.data).toMatchObject({ status: 'draft', description: '由 rules-a、rules-b 复制合并' })
    // 重复的来源只算一次，顺序按调用方给的来
    expect(cloneRules).toHaveBeenCalledWith(payload, { sourceVersionIds: ['v1', 'v2'], targetVersionId: 'draft-1' })
  })

  it('来源版本缺失时拒绝创建，不产生任何写入', async () => {
    const { payload, spies } = fakePayload()
    const cloneRules = vi.fn(async () => emptyClone)
    await expect(createDraftFromVersions(payload, { sourceVersionIds: ['v1', 'missing'] }, { cloneRules })).rejects.toThrow('来源规则版本不存在')
    expect(spies.create).not.toHaveBeenCalled()
    expect(cloneRules).not.toHaveBeenCalled()
  })

  it('规则搬运失败时只删掉刚建的空草稿，不碰来源版本', async () => {
    const { payload, spies } = fakePayload()
    const cloneRules = vi.fn(async () => {
      throw new Error('boom')
    })
    await expect(createDraftFromVersions(payload, { sourceVersionIds: ['v1'] }, { cloneRules })).rejects.toThrow('boom')
    expect(spies.delete).toHaveBeenCalledTimes(1)
    expect(spies.delete).toHaveBeenCalledWith({ collection: 'rule-versions', id: 'draft-1', overrideAccess: true })
  })

  // 默认版本号是「先查已有、再取下一个空号」，查与插之间没有原子性：两个复制/合并同时到达会算出同一个号，
  // 直到写库撞上唯一约束才发现。下面三条针对撞车之后的处理
  const codeClash = () =>
    Object.assign(new Error('下面的字段是无效的： versionCode'), {
      status: 400,
      data: { errors: [{ path: 'versionCode', message: '值必须唯一' }] },
    })
  const cloneRules = vi.fn(async () => emptyClone)

  it('默认版本号与同时创建的草稿撞车时，重新取号再试', async () => {
    const today = bundleCodeForToday()
    const { payload, spies } = fakePayload()
    // 第一次查已有版本号时还没有人占号；撞车之后再查，能看到别人刚建的那个草稿
    let stored = sources
    spies.find.mockImplementation(async (args: { collection: string; where?: { id?: { in: string[] } } }) => {
      if (args.collection === 'rule-versions') {
        const ids = args.where?.id?.in
        return { docs: ids ? sources.filter((source) => ids.includes(source.id)) : stored, hasNextPage: false }
      }
      return { docs: [], hasNextPage: false }
    })
    const versionCreates: string[] = []
    spies.create.mockImplementation(async (args: { collection: string; data: Record<string, unknown> }) => {
      if (args.collection !== 'rule-versions') return { id: `row-${versionCreates.length}` }
      versionCreates.push(String(args.data.versionCode))
      if (versionCreates.length === 1) {
        stored = [...sources, { id: 'draft-other', versionCode: `${today}-1`, hash: 'other' }]
        throw codeClash()
      }
      return { id: 'draft-1' }
    })

    const result = await createDraftFromVersions(payload, { sourceVersionIds: ['v1'] }, { cloneRules })
    expect(versionCreates).toEqual([`${today}-1`, `${today}-2`])
    expect(result.versionCode).toBe(`${today}-2`)
  })

  it('指定的版本号撞车、遇到别的错误、或一直撞车时，不重试', async () => {
    // 指定的版本号在写库时才发现已被占用：原样抛出，只创建一次
    const requested = fakePayload({
      create: vi.fn(async () => {
        throw codeClash()
      }),
    })
    await expect(createDraftFromVersions(requested.payload, { sourceVersionIds: ['v1'], versionCode: 'rules-c' }, { cloneRules })).rejects.toThrow('versionCode')
    expect(requested.spies.create).toHaveBeenCalledTimes(1)

    // 别的错误（例如数据库连不上）不是撞车，不重试
    const broken = fakePayload({
      create: vi.fn(async () => {
        throw new Error('boom')
      }),
    })
    await expect(createDraftFromVersions(broken.payload, { sourceVersionIds: ['v1'] }, { cloneRules })).rejects.toThrow('boom')
    expect(broken.spies.create).toHaveBeenCalledTimes(1)

    // 一直撞车：试满五次，把最后一次的错误抛出
    const crowded = fakePayload({
      create: vi.fn(async () => {
        throw codeClash()
      }),
    })
    await expect(createDraftFromVersions(crowded.payload, { sourceVersionIds: ['v1'] }, { cloneRules })).rejects.toThrow('versionCode')
    expect(crowded.spies.create).toHaveBeenCalledTimes(5)
  })
})

describe('合并来源重叠时的去重', () => {
  const classification = (over: Record<string, unknown> = {}) => ({ id: 'c', name: '电阻', priority: 1, conditions: {}, outputs: { category: '电阻' }, enabled: true, ...over })
  const pkg = (over: Record<string, unknown> = {}) => ({ id: 'p', normalizedPackage: '0603', aliases: [{ value: '0603-2' }], dimensions: null, priority: 100, enabled: true, ...over })
  const pattern = (over: Record<string, unknown> = {}) => ({ id: 'r', name: '阻值', pattern: '\\d+', flags: 'i', targetField: '阻值', extractType: 'regex', priority: 100, enabled: true, ...over })

  it('内容相同的规则只留先出现的那条，三类各算各的', () => {
    const first = pkg({ id: 'first' })
    const picked = pickRulesToClone({
      // 行 id 不参与签名：id 不同、内容相同的两条算重复
      classifications: [classification(), classification({ id: 'c2' }), classification({ name: '电容' })],
      packages: [first, pkg({ id: 'p2' })],
      patterns: [pattern(), pattern({ flags: 'g' }), pattern({ enabled: false })],
    })
    expect(picked.classifications.map((rule) => rule.id)).toEqual(['c', 'c'])
    expect(picked.packages.map((rule) => rule.id)).toEqual(['first'])
    expect(picked.patterns.map((rule) => rule.id)).toEqual(['r', 'r', 'r'])
    expect(picked.skippedDuplicates).toBe(2)
  })

  it('封装规则的别名参与签名：别名不同就不是重复', () => {
    const picked = pickRulesToClone({ classifications: [], packages: [pkg(), pkg({ aliases: [{ value: '0603-2' }, { value: '0603 Metric' }] })], patterns: [] })
    expect(picked.packages).toHaveLength(2)
    expect(picked.skippedDuplicates).toBe(0)
  })
})
