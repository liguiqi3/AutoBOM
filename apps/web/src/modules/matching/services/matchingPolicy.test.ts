import { describe, expect, it } from 'vitest'

import {
  DEFAULT_MATCHING_POLICY,
  MATCHING_POLICY_PRESETS,
  applyCustomerPreferencesToPolicy,
  isEmptyMatchingPolicy,
  isStrategyEnabled,
  mainStrategyOrder,
  matchingPolicySchema,
  resolveMatchingPolicy,
} from './matchingPolicy'

// 匹配方案（v0.19.0）：默认值 = 引入方案之前的实际取值（例外只有真值期望物料分：0 = 不采用）；环境变量只在方案没写时补位；预设都合法
describe('匹配方案', () => {
  it('默认方案的每一项都等于引入方案之前的实际取值，只有真值期望物料分例外', () => {
    expect(DEFAULT_MATCHING_POLICY).toMatchObject({
      order: ['truth', 'pn', 'parameter'],
      candidateLimit: 5,
      pnExactScore: 100,
      pnFuzzyEnabled: true,
      pnFuzzyThreshold: 0.9,
      pnFuzzyScanLimit: 120,
      parameterBaseScore: 58,
      parameterPerMatch: 9,
      parameterCategoryBonus: 8,
      parameterMaxScore: 95,
      parameterMinMatched: 2,
      packageBonus: 4,
      ruleBonus: 4,
      truthBoost: 6,
      truthDemotion: 8,
      // 2026-12-14 起默认不采用（此前 96）：真值表的期望物料只用于核对，方案里显式给分才当候选
      truthExpectedScore: 0,
      gearEnabled: false,
      gearBaseScore: 70,
      gearPackageBonus: 3,
      descriptorEnabled: true,
      descriptorBaseScore: 62,
      descriptorLimit: 3,
      excludeLifecycle: [],
      onlyActiveMaterials: false,
      preferredManufacturers: [],
    })
  })

  it('没有方案时环境变量照常生效（老部署行为不变）；有方案时以方案为准', () => {
    const env = { MATCHING_CANDIDATE_LIMIT: '8', PN_FUZZY_THRESHOLD: '0.85', PACKAGE_MATCH_BONUS: '7', TRUTH_CATEGORY_BOOST: '9' }
    const fromEnv = resolveMatchingPolicy(undefined, env)
    expect(fromEnv.candidateLimit).toBe(8)
    expect(fromEnv.pnFuzzyThreshold).toBe(0.85)
    expect(fromEnv.packageBonus).toBe(7)
    expect(fromEnv.truthBoost).toBe(9)
    // 方案写了的以方案为准；没写的仍然由环境变量补位
    const explicit = resolveMatchingPolicy({ version: 1, candidateLimit: 3, pnFuzzyEnabled: false }, env)
    expect(explicit.candidateLimit).toBe(3)
    expect(explicit.pnFuzzyEnabled).toBe(false)
    expect(explicit.pnFuzzyThreshold).toBe(0.85)
    expect(explicit.packageBonus).toBe(7)
    // 坏的环境变量值回落到默认
    expect(resolveMatchingPolicy(undefined, { MATCHING_CANDIDATE_LIMIT: 'abc' }).candidateLimit).toBe(5)
    expect(resolveMatchingPolicy(undefined, { MATCHING_CANDIDATE_LIMIT: '' }).candidateLimit).toBe(5)
  })

  it('空方案与没给方案等价；方案只写 version 也算空', () => {
    expect(isEmptyMatchingPolicy(undefined)).toBe(true)
    expect(isEmptyMatchingPolicy({ version: 1 })).toBe(true)
    expect(isEmptyMatchingPolicy({ version: 1, candidateLimit: 5 })).toBe(false)
    expect(resolveMatchingPolicy({ version: 1 })).toEqual(resolveMatchingPolicy(undefined))
  })

  it('策略开关：disabled 优先；档位与描述关键词各看自己的开关；主候选顺序按方案、MPN 优先时 pn 提前', () => {
    const base = resolveMatchingPolicy({ version: 1 })
    expect(isStrategyEnabled(base, 'gear')).toBe(false)
    expect(isStrategyEnabled(base, 'descriptor')).toBe(true)
    expect(mainStrategyOrder(base, '性能优先')).toEqual(['truth', 'pn', 'parameter'])
    expect(mainStrategyOrder(base, 'MPN优先')).toEqual(['truth', 'pn', 'parameter'])
    expect(mainStrategyOrder(resolveMatchingPolicy({ version: 1, order: ['truth', 'parameter', 'pn'] }), '性能优先')).toEqual(['truth', 'parameter', 'pn'])
    // MPN 优先覆盖方案的顺序
    expect(mainStrategyOrder(resolveMatchingPolicy({ version: 1, order: ['truth', 'parameter', 'pn'] }), 'MPN优先')).toEqual(['truth', 'pn', 'parameter'])
    const off = resolveMatchingPolicy({ version: 1, disabled: ['truth', 'parameter'], gearEnabled: true, descriptorEnabled: false })
    expect(mainStrategyOrder(off, '性能优先')).toEqual(['pn'])
    expect(isStrategyEnabled(off, 'gear')).toBe(true)
    expect(isStrategyEnabled(off, 'descriptor')).toBe(false)
    // disabled 也能关掉档位（即便 gearEnabled）
    expect(isStrategyEnabled(resolveMatchingPolicy({ version: 1, gearEnabled: true, disabled: ['gear'] }), 'gear')).toBe(false)
  })

  it('Schema 校验：越界与未知策略被拒；三套预设全部合法', () => {
    expect(matchingPolicySchema.safeParse({ version: 1, candidateLimit: 50 }).success).toBe(false)
    expect(matchingPolicySchema.safeParse({ version: 1, pnFuzzyThreshold: 0.2 }).success).toBe(false)
    expect(matchingPolicySchema.safeParse({ version: 1, order: ['nope'] }).success).toBe(false)
    expect(matchingPolicySchema.safeParse({ version: 1, excludeLifecycle: ['discontinued'] }).success).toBe(false)
    expect(matchingPolicySchema.safeParse({ version: 1, version2: 1 }).success).toBe(true)
    expect(matchingPolicySchema.safeParse({ version: 2 }).success).toBe(false)
    for (const preset of MATCHING_POLICY_PRESETS) {
      expect(matchingPolicySchema.safeParse(preset.policy).success, preset.id).toBe(true)
    }
    // 空对象补上 version
    expect(matchingPolicySchema.parse({}).version).toBe(1)
  })

  it('客户偏好叠加：方案未配置品牌时继承客户优选品牌；strict_pn 关掉四条替代来源', () => {
    expect(applyCustomerPreferencesToPolicy(undefined, null)).toBeUndefined()
    expect(applyCustomerPreferencesToPolicy(undefined, { substitutePolicy: 'allow', preferredManufacturers: [] })).toBeUndefined()

    // 继承客户优选品牌
    const inherited = applyCustomerPreferencesToPolicy(undefined, { preferredManufacturers: [' TDK ', 'MURATA'], substitutePolicy: 'allow' })
    expect(inherited?.preferredManufacturers).toEqual(['TDK', 'MURATA'])
    expect(inherited?.disabled).toBeUndefined()
    expect(inherited?.pnFuzzyEnabled).toBeUndefined()

    // 方案显式配了优选品牌时以方案为准，不被客户品牌覆盖
    const kept = applyCustomerPreferencesToPolicy({ version: 1, preferredManufacturers: ['YAGEO'] }, { preferredManufacturers: ['TDK'], substitutePolicy: 'allow' })
    expect(kept?.preferredManufacturers).toEqual(['YAGEO'])

    // require_approval 不改策略：替代料照常给，只是复核时要写依据（在复核结论里拦）
    const requireReview = applyCustomerPreferencesToPolicy({ version: 1, candidateLimit: 4 }, { substitutePolicy: 'require_approval' })
    expect(requireReview).toEqual({ version: 1, candidateLimit: 4 })

    // strict_pn：参数、档位、描述关键词进 disabled（与既有 disabled 合并去重），料号模糊关掉
    const strict = applyCustomerPreferencesToPolicy({ version: 1, disabled: ['descriptor'], pnFuzzyEnabled: true }, { substitutePolicy: 'strict_pn' })
    expect(strict?.disabled).toEqual(['descriptor', 'parameter', 'gear'])
    expect(strict?.pnFuzzyEnabled).toBe(false)
    const strictResolved = resolveMatchingPolicy(strict)
    expect(isStrategyEnabled(strictResolved, 'parameter')).toBe(false)
    expect(isStrategyEnabled(strictResolved, 'gear')).toBe(false)
    expect(isStrategyEnabled(strictResolved, 'descriptor')).toBe(false)
    expect(strictResolved.pnFuzzyEnabled).toBe(false)
    expect(mainStrategyOrder(strictResolved, '性能优先')).toEqual(['truth', 'pn'])

    // 没有方案时同样成立
    const bare = resolveMatchingPolicy(applyCustomerPreferencesToPolicy(undefined, { substitutePolicy: 'strict_pn' }))
    expect(bare.disabled).toEqual(['parameter', 'gear', 'descriptor'])
    expect(bare.pnFuzzyEnabled).toBe(false)
  })
})
