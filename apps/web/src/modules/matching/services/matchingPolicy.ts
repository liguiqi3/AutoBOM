import { z } from 'zod'

// 匹配方案的结构定义（v0.19.0，BOM 转化自定义第三段）：把匹配器里散落在环境变量与写死常量里的可调参数
// 收口成一份可保存、可按客户绑定、可试跑对比的策略。零 Node / Payload 依赖：设计器、服务端与匹配器共用。
// 原则：DEFAULT_MATCHING_POLICY 的每一项都等于引入方案之前的实际取值——不配方案时行为 100% 不变。
// 例外只有 truthExpectedScore（2026-12-14 起默认 0，见下）：真值表的期望物料不再参与匹配

export const MATCHING_STRATEGIES = ['truth', 'pn', 'parameter', 'gear', 'descriptor'] as const
export type MatchingStrategy = (typeof MATCHING_STRATEGIES)[number]

export const MATCHING_STRATEGY_LABELS: Record<MatchingStrategy, { zh: string; en: string }> = {
  truth: { zh: '真值表历史确认', en: 'Truth table history' },
  pn: { zh: '制造商 PN（精确 + 别名 + 模糊）', en: 'Manufacturer PN (exact / alias / fuzzy)' },
  parameter: { zh: '参数精准匹配', en: 'Parameter match' },
  gear: { zh: '档位回退', en: 'Gear fallback' },
  descriptor: { zh: '描述关键词', en: 'Descriptor keywords' },
}

// 主候选按 order 排序产出；回退候选（档位、描述关键词）只在前面的都没结果时才跑，各看自己的开关
const mainStrategies = ['truth', 'pn', 'parameter'] as const

const weight = (fallback: number) => z.number().int().min(0).max(100).optional().describe(String(fallback))

export const matchingPolicySchema = z.object({
  version: z.literal(1).default(1),
  // 策略开关与顺序：主候选的执行顺序（决定同分时谁排前面），回退候选的开关
  order: z.array(z.enum(mainStrategies)).max(3).optional(),
  disabled: z.array(z.enum(MATCHING_STRATEGIES)).max(5).optional(),
  // 候选数量与门槛
  candidateLimit: z.number().int().min(1).max(20).optional(),
  minScore: z.number().int().min(0).max(100).optional(),
  // PN
  pnExactScore: weight(100),
  pnFuzzyEnabled: z.boolean().optional(),
  pnFuzzyThreshold: z.number().min(0.5).max(1).optional(),
  pnFuzzyScanLimit: z.number().int().min(10).max(1000).optional(),
  // 参数匹配
  parameterBaseScore: weight(58),
  parameterPerMatch: weight(9),
  parameterCategoryBonus: weight(8),
  parameterMaxScore: z.number().int().min(0).max(100).optional(),
  parameterMinMatched: z.number().int().min(1).max(7).optional(),
  // 后置加权
  packageBonus: weight(4),
  ruleBonus: weight(4),
  truthBoost: weight(6),
  truthDemotion: weight(8),
  // 真值表的期望物料：0 = 不采用（默认）——期望物料只用来核对匹配结果；方案里写了大于 0 的分数，匹配才把它当候选
  // （清单第 180 节。此前默认 96：绑了期望物料的行直接拿它当候选，它排第一时「首选不是期望物料」这条核对必然通过，
  // 核对对它不再是独立的检验）
  truthExpectedScore: z.number().int().min(0).max(100).optional().describe('0'),
  // 回退
  gearEnabled: z.boolean().optional(),
  gearBaseScore: z.number().int().min(0).max(100).optional(),
  gearPackageBonus: weight(3),
  descriptorEnabled: z.boolean().optional(),
  descriptorBaseScore: z.number().int().min(0).max(100).optional(),
  descriptorLimit: z.number().int().min(1).max(20).optional(),
  // 物料过滤：排除的生命周期（eol / unknown / trial）；只推荐有效物料（isActive）
  excludeLifecycle: z.array(z.enum(['active', 'trial', 'eol', 'unknown'])).max(4).optional(),
  onlyActiveMaterials: z.boolean().optional(),
  // 优选制造商：命中的候选加分（按物料 manufacturer 不区分大小写包含）
  preferredManufacturers: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
  preferredManufacturerBonus: weight(3),
})

export type MatchingPolicyInput = z.input<typeof matchingPolicySchema>
export type MatchingPolicy = z.output<typeof matchingPolicySchema>

// 引入方案之前的实际取值。环境变量仍然生效（没有方案时），有方案时以方案为准
export const DEFAULT_MATCHING_POLICY: Required<MatchingPolicy> = {
  version: 1,
  order: ['truth', 'pn', 'parameter'],
  disabled: [],
  candidateLimit: 5,
  minScore: 0,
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
  preferredManufacturerBonus: 3,
}

export const isEmptyMatchingPolicy = (policy: MatchingPolicy | undefined): boolean => {
  if (!policy) return true
  return Object.keys(policy).every((key) => key === 'version' || policy[key as keyof MatchingPolicy] === undefined)
}

// 把方案与默认值合成一份完整的策略；环境变量只在「方案没写这一项」时才补位，保持老部署的行为
export const resolveMatchingPolicy = (
  policy: MatchingPolicy | undefined,
  env: Record<string, string | undefined> = process.env,
): Required<MatchingPolicy> => {
  const envNumber = (name: string, fallback: number) => {
    const raw = env[name]
    if (raw === undefined || raw === '') return fallback
    const value = Number(raw)
    return Number.isFinite(value) ? value : fallback
  }
  const pick = <K extends keyof MatchingPolicy>(key: K): Required<MatchingPolicy>[K] =>
    policy?.[key] !== undefined ? (policy[key] as Required<MatchingPolicy>[K]) : (DEFAULT_MATCHING_POLICY[key] as Required<MatchingPolicy>[K])

  return {
    version: 1,
    order: pick('order'),
    disabled: pick('disabled'),
    candidateLimit: policy?.candidateLimit ?? envNumber('MATCHING_CANDIDATE_LIMIT', DEFAULT_MATCHING_POLICY.candidateLimit),
    minScore: pick('minScore'),
    pnExactScore: pick('pnExactScore'),
    pnFuzzyEnabled: pick('pnFuzzyEnabled'),
    pnFuzzyThreshold: policy?.pnFuzzyThreshold ?? envNumber('PN_FUZZY_THRESHOLD', DEFAULT_MATCHING_POLICY.pnFuzzyThreshold),
    pnFuzzyScanLimit: policy?.pnFuzzyScanLimit ?? envNumber('PN_FUZZY_SCAN_LIMIT', DEFAULT_MATCHING_POLICY.pnFuzzyScanLimit),
    parameterBaseScore: pick('parameterBaseScore'),
    parameterPerMatch: pick('parameterPerMatch'),
    parameterCategoryBonus: pick('parameterCategoryBonus'),
    parameterMaxScore: pick('parameterMaxScore'),
    parameterMinMatched: pick('parameterMinMatched'),
    packageBonus: policy?.packageBonus ?? envNumber('PACKAGE_MATCH_BONUS', DEFAULT_MATCHING_POLICY.packageBonus),
    ruleBonus: policy?.ruleBonus ?? envNumber('CLASSIFICATION_RULE_BONUS', DEFAULT_MATCHING_POLICY.ruleBonus),
    truthBoost: policy?.truthBoost ?? envNumber('TRUTH_CATEGORY_BOOST', DEFAULT_MATCHING_POLICY.truthBoost),
    truthDemotion: policy?.truthDemotion ?? envNumber('TRUTH_CONFLICT_DEMOTION', DEFAULT_MATCHING_POLICY.truthDemotion),
    truthExpectedScore: pick('truthExpectedScore'),
    gearEnabled: pick('gearEnabled'),
    gearBaseScore: pick('gearBaseScore'),
    gearPackageBonus: pick('gearPackageBonus'),
    descriptorEnabled: pick('descriptorEnabled'),
    descriptorBaseScore: pick('descriptorBaseScore'),
    descriptorLimit: pick('descriptorLimit'),
    excludeLifecycle: pick('excludeLifecycle'),
    onlyActiveMaterials: pick('onlyActiveMaterials'),
    preferredManufacturers: pick('preferredManufacturers'),
    preferredManufacturerBonus: pick('preferredManufacturerBonus'),
  }
}

export const isStrategyEnabled = (policy: Required<MatchingPolicy>, strategy: MatchingStrategy): boolean =>
  !policy.disabled.includes(strategy) && (strategy !== 'gear' || policy.gearEnabled) && (strategy !== 'descriptor' || policy.descriptorEnabled)

// 主候选顺序：方案给的 order 里被禁用的去掉；MPN 优先 = pn 排到 parameter 前面
export const mainStrategyOrder = (policy: Required<MatchingPolicy>, matchMode?: '性能优先' | 'MPN优先'): MatchingStrategy[] => {
  const base = matchMode === 'MPN优先' ? (['truth', 'pn', 'parameter'] as const) : policy.order
  return base.filter((strategy) => isStrategyEnabled(policy, strategy))
}

// 与导入规格一样给设计器用的「空方案」
export const emptyMatchingPolicy = (): MatchingPolicy => ({ version: 1 })

export type CustomerMatchingPreferences = {
  substitutePolicy?: 'allow' | 'require_approval' | 'strict_pn' | null
  preferredManufacturers?: readonly string[] | null
}

// 把客户偏好叠到匹配策略上（蓝图 4.4、阶段 5 N5-01）：
// - 品牌偏好：匹配方案自己显式配置了优选制造商时以方案为准；方案未配时继承客户优选品牌
// - 替代料策略 strict_pn：只认真值表与原厂料号（精确与别名），四条替代来源都关掉——参数匹配、档位回退、
//   描述关键词加进 disabled，料号模糊匹配关掉（与这个取值的名字、用户文档一致；替代来源的口径见 @autobom/core 的 substitutes）
export const applyCustomerPreferencesToPolicy = (
  policy: MatchingPolicy | undefined,
  prefs: CustomerMatchingPreferences | null | undefined,
): MatchingPolicy | undefined => {
  if (!prefs) return policy
  const brands = (prefs.preferredManufacturers ?? []).map((item) => item.trim()).filter(Boolean)
  const wantBrands = brands.length > 0 && (!policy?.preferredManufacturers || policy.preferredManufacturers.length === 0)
  const wantStrictPn = prefs.substitutePolicy === 'strict_pn'
  if (!wantBrands && !wantStrictPn) return policy

  const next: MatchingPolicy = { ...(policy ?? { version: 1 }), version: 1 }
  if (wantBrands) next.preferredManufacturers = brands
  if (wantStrictPn) {
    const disabled = new Set(next.disabled ?? [])
    for (const strategy of ['parameter', 'gear', 'descriptor'] as const) disabled.add(strategy)
    next.disabled = [...disabled]
    next.pnFuzzyEnabled = false
  }
  return next
}

// 1～2 套开箱即用的预设：客户反馈「模糊匹配带来太多噪声」或「只要在产物料」时一键切换
export const MATCHING_POLICY_PRESETS: ReadonlyArray<{
  id: string
  nameZh: string
  nameEn: string
  descriptionZh: string
  descriptionEn: string
  policy: MatchingPolicy
}> = [
  {
    id: 'strict-pn',
    nameZh: '严格 PN（不要模糊）',
    nameEn: 'Strict PN (no fuzzy)',
    descriptionZh: '关闭 PN 模糊匹配与描述关键词回退，只认精确 / 别名命中与参数精准匹配，候选更少更准。',
    descriptionEn: 'Disables fuzzy PN matching and the descriptor fallback; keeps exact / alias hits and parameter matches only.',
    policy: { version: 1, pnFuzzyEnabled: false, descriptorEnabled: false, candidateLimit: 3 },
  },
  {
    id: 'in-production-only',
    nameZh: '只推荐在产物料',
    nameEn: 'In-production materials only',
    descriptionZh: '排除停产 / 未知 / 试产物料，只推荐有效物料，适合直接交付客户的 BOM。',
    descriptionEn: 'Excludes EOL / unknown / trial materials and recommends active materials only, for BOMs delivered straight to customers.',
    policy: { version: 1, excludeLifecycle: ['eol', 'unknown', 'trial'], onlyActiveMaterials: true },
  },
  {
    id: 'mpn-first',
    nameZh: 'MPN 优先 + 多候选',
    nameEn: 'MPN first with more candidates',
    descriptionZh: '制造商 PN 命中排在参数匹配前面，候选放到 8 个，并把模糊阈值放宽到 0.85。',
    descriptionEn: 'Puts manufacturer PN hits before parameter matches, raises candidates to 8 and relaxes the fuzzy threshold to 0.85.',
    policy: { version: 1, order: ['truth', 'pn', 'parameter'], candidateLimit: 8, pnFuzzyThreshold: 0.85 },
  },
]
