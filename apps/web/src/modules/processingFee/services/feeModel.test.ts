import { describe, expect, it } from 'vitest'

import { generateBaselineFeeList, applyUplift, STANDARD_UPLIFT_PER_PIECE_CNY, type ProcessingFeeList } from '@autobom/core'

import { feeListOf, keysToRegister, mapsOf, publishBlocker, resolveMaterialFee, summaryViewOf, validateDraftContent } from './feeModel'
import { loadPublishedProcessingFeeList, registerFeeCodes } from './sqlClient'

// 加工费规则库的纯函数（清单第 197 节）：文档 ↔ 核心包类型、人工映射优先的取费、发布门槛、登记的幂等计划。
// 连库的服务（发布、映射的写入、审计）在 tests/int/processingFees.int.spec.ts 里（对着真实数据库跑，这里不连）

const list = (overrides: Partial<ProcessingFeeList> = {}): ProcessingFeeList => ({
  ...generateBaselineFeeList(),
  ...overrides,
})

describe('文档 ↔ 核心包的规则库', () => {
  it('feeListOf 把集合文档的宽松形状解析成核心包的类型，坏条目丢掉', () => {
    const parsed = feeListOf({
      version: 'v1',
      note: '第一版',
      source: 'generated',
      sources: [{ url: 'https://example.com', title: 'Example', date: '2026-12-19', usedFor: '检查项口径' }, '不是对象的条目'],
      baseFees: [
        { id: 'smt-0603', processCategory: '贴片', packageFamily: '0603', feeCNY: 0.1 },
        { id: 'bad', processCategory: '认不出', feeCNY: 5 },
        { id: 'no-fee', processCategory: 'smt' },
        '不是对象的条目',
      ],
      dfmChecks: [{ id: 'bga', risk: 'high', title: 'BGA', message: '要 X-ray' }, { id: 'no-title', risk: 'low', message: '没有标题' }],
      uplift: { perPieceCNY: 0.3, reason: '统一上调' },
    })
    expect(parsed).not.toBeNull()
    expect(parsed!.baseFees.map((rule) => rule.id)).toEqual(['smt-0603'])
    expect(parsed!.baseFees[0].processCategory).toBe('smt')
    expect(parsed!.dfmChecks.map((check) => check.id)).toEqual(['bga'])
    expect(parsed!.uplift).toEqual({ perPieceCNY: 0.3, reason: '统一上调' })
    expect(parsed!.sources).toHaveLength(1)
    // 版本号为空的文档按没有规则库处理
    expect(feeListOf({ version: '' })).toBeNull()
    // 来源认不出按人工
    expect(feeListOf({ version: 'v2', source: '别的' })!.source).toBe('manual')
  })

  it('summaryViewOf 挑出列表页要的几个数', () => {
    const view = summaryViewOf({
      id: 'id-1',
      version: 'generated-1-uplift-0.30',
      status: 'active',
      note: '基线 + 0.3',
      source: 'generated',
      baseFees: [{ id: 'smt-default', processCategory: 'smt', feeCNY: 0.15 }],
      dfmChecks: [{ id: 'bga', risk: 'high', title: 'BGA', message: 'X-ray' }],
      uplift: { perPieceCNY: 0.3, reason: '统一上调 0.3 元' },
      publishedAt: '2026-12-19T00:00:00.000Z',
      createdAt: '2026-12-19T00:00:00.000Z',
      createdFrom: { id: 'id-0' },
    })
    expect(view).toMatchObject({ id: 'id-1', status: 'active', baseFeeCount: 1, dfmCheckCount: 1, upliftPerPieceCNY: 0.3, createdFrom: 'id-0' })
  })
})

describe('取费：人工映射优先', () => {
  it('有映射按映射取规则（含上调），映射到空串是人工确认对不上，不再自动解析', () => {
    const l = list()
    const smt0603 = l.baseFees.find((rule) => rule.id === 'smt-size-0603')!
    // 人工把键 FEE-1 指到 0603 那条：工序字段认不出的料也按这条算（生成的基线不含上调，单件 0.1）
    const viaMap = resolveMaterialFee({ feeCodeKey: 'fee_1', processCategory: '', packageKey: '' }, { list: l, maps: { 'FEE-1': smt0603.id } })
    expect(viaMap).toMatchObject({ status: 'resolved', feePerPiece: 0.1, ruleId: 'smt-size-0603', via: 'map' })
    // 键归一后对上（fee_1 → FEE-1）
    // 人工确认对不上：就算自动解析能取到，也不取
    const unmapped = resolveMaterialFee({ feeCodeKey: 'FEE-2', packageKey: '0603' }, { list: l, maps: { 'FEE-2': '' } })
    expect(unmapped).toEqual({ status: 'unmapped' })
    // 映射指向的规则不在现行版本里：按解析不出处理
    const stale = resolveMaterialFee({ feeCodeKey: 'FEE-3' }, { list: l, maps: { 'FEE-3': 'rule-gone' } })
    expect(stale).toEqual({ status: 'no-rule' })
  })

  it('没有映射才走自动解析；解析不出回 no-rule；没有现行库回 no-library', () => {
    const l = list()
    // 0603 的贴片：基线 0.1（生成的清单不含上调）
    const auto = resolveMaterialFee({ processCategory: 'smt', packageKey: '0603' }, { list: l, maps: {} })
    expect(auto).toMatchObject({ status: 'resolved', feePerPiece: 0.1, ruleId: 'smt-size-0603', via: 'rule' })
    // 工序认不出、封装也不是尺寸码：解析不出
    expect(resolveMaterialFee({ processCategory: '', packageKey: 'SOT-23' }, { list: l, maps: {} })).toEqual({ status: 'no-rule' })
    // 没有规则库：整个没有加工费这一项
    expect(resolveMaterialFee({ processCategory: 'smt', packageKey: '0603' }, { list: null, maps: {} })).toEqual({ status: 'no-library' })
  })

  it('上调体现在取费结果里：基线 + STANDARD_UPLIFT_PER_PIECE_CNY', () => {
    const l = applyUplift(generateBaselineFeeList(), STANDARD_UPLIFT_PER_PIECE_CNY, '统一上调 0.3 元')
    const fee = resolveMaterialFee({ processCategory: 'mi' }, { list: l })
    // 机插基线 0.15 + 0.3
    expect(fee).toMatchObject({ status: 'resolved', feePerPiece: 0.45, ruleId: 'mi' })
    // 没有上调的基线按基线本身取
    const noUplift = resolveMaterialFee({ processCategory: 'mi' }, { list: generateBaselineFeeList() })
    expect(noUplift).toMatchObject({ feePerPiece: 0.15 })
  })
})

describe('人工映射的登记与幂等', () => {
  it('mapsOf 只收人映射过的行：只登记过（mappedBy 空）的行不算映射', () => {
    const rows = [
      { feeCodeKey: 'SMT-0603', ruleId: 'smt-size-0603', mappedBy: 'user-1' },
      { feeCodeKey: 'FEE-X', ruleId: '', mappedBy: 'user-1' }, // 人工确认对不上
      { feeCodeKey: 'FEE-Y', ruleId: '', mappedBy: null }, // 只登记过
    ]
    expect(mapsOf(rows)).toEqual({ 'SMT-0603': 'smt-size-0603', 'FEE-X': '' })
  })

  it('keysToRegister 归一、去重、去掉已登记的；重复执行结果为空（幂等计划）', () => {
    const plan = keysToRegister(['smt_0603 ', 'SMT-0603', 'fee 2', '', '--'], [])
    expect(plan).toEqual(['SMT-0603', 'FEE-2'])
    // 第二次跑（已登记的不动）：计划为空
    expect(keysToRegister(['SMT-0603', 'FEE-2'], plan)).toEqual([])
  })
})

describe('发布门槛与草稿校验', () => {
  it('publishBlocker：至少一条基线才能发布', () => {
    expect(publishBlocker(list())).toBe('')
    expect(publishBlocker(list({ baseFees: [] }))).toContain('基线')
    expect(publishBlocker(null)).toContain('不存在')
  })

  it('validateDraftContent：id 重复、金额负数、工序认不出、检查项缺标题都拦下', () => {
    const ok = validateDraftContent({ baseFees: [{ id: 'a', processCategory: 'smt', feeCNY: 0.1 }], dfmChecks: [{ id: 'bga', risk: 'high', title: 'BGA', message: 'x' }] })
    expect(ok).toEqual([])
    const problems = validateDraftContent({
      baseFees: [
        { id: 'a', processCategory: 'smt', feeCNY: -1 },
        { id: 'a', processCategory: '认不出', feeCNY: 1 },
        { processCategory: 'smt', feeCNY: 1 },
      ],
      dfmChecks: [
        { id: 'c', risk: 'low', title: '', message: '' },
        { id: 'c', risk: 'low', title: '重复', message: 'x' },
        { id: 'd', risk: 'low', title: '没有金额可以', message: 'x', adjustmentPerPieceCNY: -0.5 },
      ],
      uplift: { perPieceCNY: -0.1, reason: '' },
    })
    expect(problems.length).toBeGreaterThanOrEqual(6)
    expect(validateDraftContent({ baseFees: [], dfmChecks: [] })).toEqual(['基线至少要有一条规则。'])
    expect(problems.join('')).toContain('统一上调的金额不能是负数。')
  })
})

describe('只有一个数据库连接时的两个入口（与 A 路的接缝）', () => {
  // 假的 query：把 SQL 与参数记下来，回 pg 风格的 { rows }
  const fakeClient = (rows: unknown[] = []) => {
    const calls: Array<{ sql: string; values?: unknown[] }> = []
    return {
      calls,
      query: async (sql: string, values?: unknown[]) => {
        calls.push({ sql, values })
        return { rows: rows.slice() }
      },
    }
  }

  it('loadPublishedProcessingFeeList 取 active 的那一份（snake_case 行 → 核心包类型）；没有或出错回 null', async () => {
    const baseline = generateBaselineFeeList()
    const row = {
      version: baseline.version,
      note: baseline.note,
      source: 'generated',
      sources: baseline.sources,
      base_fees: baseline.baseFees,
      dfm_checks: baseline.dfmChecks,
      uplift: { perPieceCNY: 0.3, reason: '统一上调' },
    }
    const loaded = await loadPublishedProcessingFeeList(fakeClient([row]))
    expect(loaded).not.toBeNull()
    expect(loaded!.version).toBe(baseline.version)
    expect(loaded!.baseFees).toHaveLength(baseline.baseFees.length)
    expect(loaded!.uplift?.perPieceCNY).toBe(0.3)
    // 没有行：null
    expect(await loadPublishedProcessingFeeList(fakeClient([]))).toBeNull()
    // 表还没有（连接报错）：null，调用方按「没有加工费」处理
    const broken = { query: async () => { throw new Error('relation does not exist') } }
    expect(await loadPublishedProcessingFeeList(broken)).toBeNull()
  })

  it('registerFeeCodes 归一去重、按批插、ON CONFLICT 幂等', async () => {
    const client = fakeClient()
    await registerFeeCodes(client, ['smt_0603 ', 'SMT-0603', 'fee 2', '', 'FEE-2'])
    expect(client.calls).toHaveLength(1)
    expect(client.calls[0].sql).toContain('ON CONFLICT ("fee_code_key") DO NOTHING')
    expect(client.calls[0].values).toEqual(['SMT-0603', 'FEE-2'])
    // 空清单不写库
    const idle = fakeClient()
    await registerFeeCodes(idle, ['--', ''])
    expect(idle.calls).toHaveLength(0)
  })
})
