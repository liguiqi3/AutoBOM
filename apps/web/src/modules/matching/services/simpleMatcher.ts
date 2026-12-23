import {
  compareDeterministicCandidates,
  dielectricKeyOf,
  fuzzyPNRelation,
  jaroWinklerSimilarity,
  normalizePNForSimilarity,
  normalizePNText,
  packageKeyOf,
  runStrategyPipeline,
  voltageKeyOf,
  voltageSpellingsOf,
  type CoreCandidate,
  type DeterministicCandidateKey,
  type PipelineResult,
  type StrategyStage,
} from '@autobom/core'
import { isPlaceholderText } from '@autobom/importers'
import { extractPackageFromDescription, packageHintOf } from '@autobom/importers/shared/param-extract'
import type { Payload, Where } from 'payload'

import { SYSTEM_MATERIAL_LIBRARY_ID, scopedToLibraries } from '@/modules/materials'

import { gearFamilies, loadGearLibraries, snapToGearValues } from './gearTable'
import { isStrategyEnabled, mainStrategyOrder, resolveMatchingPolicy, type MatchingPolicy } from './matchingPolicy'

export {
  compareDeterministicCandidates,
  differOnlyInDigits,
  jaroWinklerSimilarity,
  normalizePNForSimilarity,
  type DeterministicCandidateKey,
} from '@autobom/core'

type CandidateInput = CoreCandidate

type ParameterHints = {
  category?: string
  package?: string
  resistance?: string
  capacitance?: string
  tolerance?: string
  voltage?: string
  power?: string
  inductance?: string
  // 电容的介质码（规则里「电容温度特性标准化」这类算子读出来的片段，按原文存）
  temperatureCharacteristic?: string
}

type MatchableRow = {
  manufacturerPN?: string | null
  packageRaw?: string | null
  refdes?: string | null
  description?: string | null
  normalizedData?: unknown
}

type MatchingOptions = {
  matchMode?: '性能优先' | 'MPN优先'
  // 提供客户名时启用真值库增强：事后评分按真值类别加分或降权；期望物料默认只用于核对，
  // 方案里「真值期望物料分」大于 0 时才作为候选（见下面管线里的 truth 一档）
  customerName?: string
  // 提供规则包时启用封装匹配分与分类规则命中加权（P1-01）
  rules?: MatchingRuleBundle
  // 档位查询（P1-01 补齐）：算法候选为空时按最邻近档位值回退（matchSource=gear）
  needGearQuery?: boolean
  // 预取的该客户真值记录（runMatching 一次加载，避免逐行 like 查询；P2-04 后续）
  truthRecords?: TruthRecordLite[]
  // 匹配方案（v0.19.0）：候选数量、各项分值与阈值、策略开关、物料过滤。没给时按默认值（= 引入方案之前的行为）
  policy?: MatchingPolicy
  // 物料库（清单第 205 节）：这次匹配在哪几个物料库里找候选。没给时只有系统库——物料主数据按库隔离，
  // 不带范围的查询会把别的账号的料混进候选。真实的运行（runMatchingForBomFile）按运行记录的库传
  libraries?: readonly string[]
}

type TruthRecordLite = { inputSignature: string; expectedMaterial?: string | { id: string } | null }

// 解析后的完整策略：每次匹配只解析一次，后面全部读它
type ResolvedPolicy = ReturnType<typeof resolveMatchingPolicy>

// 运行规则包：当前 ruleVersion 的分类规则与封装别名库
export type MatchingRuleBundle = {
  classification: Array<{ id?: string; name: string; category: string; priority: number }>
  packageAliases: Map<string, string>
}

export const loadRuleBundle = async (payload: Payload, ruleVersionId: string): Promise<MatchingRuleBundle> => {
  // 不跨版本回退：matching-runs.ruleVersion 必须完整代表本次运行实际读取的规则。
  const [classifications, packages] = await Promise.all([
    payload.find({
          collection: 'classification-rules',
          where: { and: [{ ruleVersion: { equals: ruleVersionId } }, { enabled: { equals: true } }] },
          sort: 'priority',
          limit: 200,
          overrideAccess: true,
        }),
    payload.find({
          collection: 'package-rules',
          where: { and: [{ ruleVersion: { equals: ruleVersionId } }, { enabled: { equals: true } }] },
          limit: 2000,
          overrideAccess: true,
        }),
  ])

  const packageAliases = new Map<string, string>()
  for (const rule of packages.docs) {
    const canonical = String(rule.normalizedPackage || '').trim().toUpperCase()
    if (!canonical) continue
    packageAliases.set(canonical, canonical)
    for (const alias of rule.aliases || []) {
      const token = String(alias?.value ?? '').trim().toUpperCase()
      if (token) packageAliases.set(token, canonical)
    }
  }

  return {
    // 同一个优先级下数据库先返回哪一条是不确定的（取决于执行计划），这里按优先级、名称、编号排定：
    // 同样的规则内容，不管在哪个版本、按什么顺序入库，规则包里的先后都一样
    classification: classifications.docs
      .map((rule) => ({
        id: String(rule.id),
        name: rule.name,
        category: String((rule.outputs as Record<string, unknown> | undefined)?.category ?? rule.name),
        priority: rule.priority || 0,
      }))
      .sort(byRuleOrder),
    packageAliases,
  }
}

// 规则包里分类规则的先后：优先级小的在前，同优先级按名称、再按编号。只比字符的编码顺序，不依赖运行环境的排序规则
const byRuleOrder = (left: { id?: string; name: string; priority: number }, right: { id?: string; name: string; priority: number }) =>
  left.priority - right.priority ||
  (left.name < right.name ? -1 : left.name > right.name ? 1 : 0) ||
  (String(left.id ?? '') < String(right.id ?? '') ? -1 : String(left.id ?? '') > String(right.id ?? '') ? 1 : 0)

// 封装词元归一：经规则别名库映射（大小写/空白不敏感），未命中保留原文大写。用在依据里给人看的叫法上
export const normalizePackageToken = (value: unknown, aliases?: Map<string, string>) => {
  const token = String(value ?? '').trim().toUpperCase()
  if (!token) return ''
  return aliases?.get(token) ?? token
}

// 规则里的封装别名按封装键再排一份：键 → 规范键；规范键 → 这一个封装在规则里的全部写法。
// 别名表跟着规则版本走、一次匹配里是同一个对象，所以按别名表缓存，只排一次
type PackageKeyAliases = { canonicalOf: Map<string, string>; spellingsOf: Map<string, string[]> }
const packageKeyAliasesCache = new WeakMap<Map<string, string>, PackageKeyAliases>()
const packageKeyAliasesOf = (aliases?: Map<string, string>): PackageKeyAliases => {
  const empty: PackageKeyAliases = { canonicalOf: new Map(), spellingsOf: new Map() }
  if (!aliases || aliases.size === 0) return empty
  const cached = packageKeyAliasesCache.get(aliases)
  if (cached) return cached
  const resolved: PackageKeyAliases = { canonicalOf: new Map(), spellingsOf: new Map() }
  for (const [token, canonicalToken] of aliases) {
    const key = packageKeyOf(token)
    const canonical = packageKeyOf(canonicalToken)
    if (!key || !canonical) continue
    resolved.canonicalOf.set(key, canonical)
    const spellings = resolved.spellingsOf.get(canonical) ?? []
    if (!spellings.includes(key)) spellings.push(key)
    resolved.spellingsOf.set(canonical, spellings)
  }
  packageKeyAliasesCache.set(aliases, resolved)
  return resolved
}

// 行上的封装在库里可能写成的全部键：自己的键，加上规则里与它是同一个封装的别的写法。没有封装时是空数组
const libraryPackageKeys = (value: unknown, keyAliases: PackageKeyAliases): string[] => {
  const key = packageKeyOf(value)
  if (!key) return []
  return keyAliases.spellingsOf.get(keyAliases.canonicalOf.get(key) ?? key) ?? [key]
}

// 封装的规范键：规则里有的按规则归一，没有的原样。并列判断比两只候选的规格时用
const canonicalPackageKey = (value: unknown, keyAliases: PackageKeyAliases): string => {
  const key = packageKeyOf(value)
  if (!key) return ''
  return keyAliases.canonicalOf.get(key) ?? key
}

// 按封装键查的条件：一组键用「在……之内」，一组只有一个键用「等于」
const packageKeyClause = (keys: string[]): Where | undefined =>
  keys.length === 1 ? { packageKey: { equals: keys[0] } } : keys.length > 1 ? { packageKey: { in: keys } } : undefined

const packageMatchBonus = (policy: ResolvedPolicy) => policy.packageBonus
const classificationRuleBonus = (policy: ResolvedPolicy) => policy.ruleBonus

// 候选数量上限：有方案时按方案；没方案时沿用环境变量（老部署的行为不变）
const limit = (policy?: ResolvedPolicy) => policy?.candidateLimit ?? resolveMatchingPolicy(undefined).candidateLimit

// 纯函数 PN 归一与相似度已迁入 @autobom/core（顶部统一 re-export，保持向后兼容）
const normalizePN = normalizePNText

const pnFuzzyThreshold = (policy: ResolvedPolicy) => policy.pnFuzzyThreshold
const pnFuzzyScanLimit = (policy: ResolvedPolicy) => policy.pnFuzzyScanLimit

const buildFuzzySearchTokens = (value: string) => {
  const raw = normalizePN(value).toUpperCase()
  const compact = normalizePNForSimilarity(raw)
  const tokens = new Set<string>()

  raw
    .split(/[^A-Z0-9]+/)
    .filter((part) => part.length >= 5)
    .sort((left, right) => right.length - left.length)
    .slice(0, 2)
    .forEach((part) => {
      tokens.add(part.slice(0, Math.min(6, part.length)))
      if (part.length >= 8) tokens.add(part.slice(-6))
    })

  if (compact.length >= 8) {
    tokens.add(compact.slice(0, 6))
    tokens.add(compact.slice(-6))
  } else if (compact.length >= 5) {
    tokens.add(compact)
  }

  return [...tokens].filter((token) => token.length >= 5).slice(0, 4)
}

const relationId = (value: unknown) => {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object' && 'id' in value) return String(value.id)
  return ''
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

// 这一行带的料号。导入时已经把占位符去掉了；早先导入的行还留着「/」这类写法，这里再筛一遍
const getPNs = (row: MatchableRow): string[] => {
  const normalized = asRecord(row.normalizedData)
  const fromList = Array.isArray(normalized.manufacturerPNs) ? normalized.manufacturerPNs : []
  const candidates = [...fromList, row.manufacturerPN]
    .flatMap((value) => String(value ?? '').split(/\n|\||,|，|;/))
    .map(normalizePN)
    .filter((value) => value && !isPlaceholderText(value))

  return [...new Set(candidates)]
}

// 这一行能带着去查的封装：过导入器的同一道关（packageHintOf）——认得出封装名的用封装名，封装格里短短的一个写法照留，
// 一句话、整段描述都不留。早先导入的行里存的提示可能是整段描述或封装格里的一句描述；存的那一份就是描述本身的，
// 按描述处理（只认得出封装名才算）。导入器没给提示的行（接口直接传来的）拿封装格原文，同样过关
const sameText = (left: unknown, right: unknown) =>
  typeof left === 'string' && typeof right === 'string' && left.trim() === right.trim()

const usablePackageHint = (value: unknown, row: MatchableRow): string | undefined =>
  sameText(value, row.description) ? extractPackageFromDescription(typeof value === 'string' ? value : undefined) : packageHintOf(value)

const getHints = (row: MatchableRow): ParameterHints => {
  const normalized = asRecord(row.normalizedData)
  const hints = asRecord(normalized.parameterHints)
  // 前两处都没有时，再从存着的参数签名（描述与料号拼成的整段文字）里认一次封装名：现在的导入器就是这么做的，
  // 早先导入的行重新匹配时才与重新导入的结果一致（那时描述原样顶上来当封装，不会去料号里认）
  const signature = typeof normalized.parameterSignature === 'string' ? normalized.parameterSignature : undefined
  return {
    category: typeof hints.category === 'string' ? hints.category : undefined,
    package: usablePackageHint(hints.package, row) ?? usablePackageHint(row.packageRaw, row) ?? extractPackageFromDescription(signature),
    resistance: typeof hints.resistance === 'string' ? hints.resistance : undefined,
    capacitance: typeof hints.capacitance === 'string' ? hints.capacitance : undefined,
    tolerance: typeof hints.tolerance === 'string' ? hints.tolerance : undefined,
    voltage: typeof hints.voltage === 'string' ? hints.voltage : undefined,
    power: typeof hints.power === 'string' ? hints.power : undefined,
    inductance: typeof hints.inductance === 'string' ? hints.inductance : undefined,
    temperatureCharacteristic: typeof hints.temperatureCharacteristic === 'string' ? hints.temperatureCharacteristic : undefined,
  }
}

const categoryKeyword = (category?: string) => {
  if (!category) return undefined
  if (category.includes('电阻')) return '电阻'
  if (category.includes('电容')) return '电容'
  if (category.includes('电感')) return '电感'
  if (category.includes('分立')) return '分立'
  if (category.includes('连接')) return '连接'
  // 未识别的类别词（如客户英文类别 CAP/Resistor）不生成 contains 子句：
  // 物料库类别为中文，透传只会毒化 AND 查询
  const legacy = category.replace(/类$/, '')
  return /[\u4e00-\u9fff]/.test(legacy) ? legacy : undefined
}

const parameterKeys: Array<keyof ParameterHints> = [
  'package',
  'resistance',
  'capacitance',
  'tolerance',
  'voltage',
  'power',
  'inductance',
]

// 数值参数：对上一项才说明这只物料的规格。封装、公差、温度特性只是限定，对得再多也定不了是哪一只料
const valueParameterKeys: Array<keyof ParameterHints> = ['resistance', 'capacitance', 'inductance', 'voltage', 'power']

// 物料库里「没有温度特性」的写法，与空值同样当作没记
const noTemperatureText = 'no_temp_char'
// NP0 这一种介质在库里的几种写法（规范写法归成 C0G，见 @autobom/core 的 dielectricKeyOf）
const classOneSpellings = ['NP0', 'NPO', 'C0G', 'COG']

// 行上写了介质的温度特性才算数（规范写法见 dielectricKeyOf）。2026-12-14 之前的规则版本里，算子的词表带 B、D、E、F、R 这些单个字母，
// 电阻的公差码、描述里孤立的字母都会被读成温度特性，这些行其实多半不是电容；介质的写法至少两个字符（X7R、NP0、C0G、SL）。
// 那之前导入的行存着这类提示，所以这里照旧不认，不随规则库文件的更新而去掉
const statedTemperature = (hints: ParameterHints) => {
  const code = dielectricKeyOf(hints.temperatureCharacteristic)
  return code.length >= 2 ? code : undefined
}

// 行上写了介质时的查询条件：库里记着同一个介质的，加上没记的（没记的不加不减，记着别的介质的不取）。
// 按库里存着的写法比，与其余参数一样
const temperatureClause = (code: string): Where => ({
  or: [
    { temperature: { exists: false } },
    { temperature: { equals: '' } },
    { temperature: { equals: noTemperatureText } },
    { temperature: { in: code === 'C0G' ? classOneSpellings : [code] } },
  ],
})

// 行上的耐压与库里的耐压是不是同一种参数：按规范写法比（见 @autobom/core 的 voltageKeyOf）——
// 库里电容的耐压记 VDC、半导体的记 VRRM，行上的提示多半归成了 VDC，按字符串比永远对不上；交流耐压（VAC）是另一个量，不与直流相等。
// 行上的写法认不出时不算对上
const voltageMatches = (hint: unknown, stored: unknown) => {
  const key = voltageKeyOf(hint)
  return key !== '' && voltageKeyOf(stored) === key
}

// 参数匹配的查询条件：每个提示一项等于，封装按键比（行上的封装在库里可能写成的全部键）；行上没有封装时不带封装条件
const buildParameterClauses = (hints: ParameterHints, keyAliases: PackageKeyAliases, relaxed = false) => {
  const clauses: Where[] = []
  const keys = relaxed ? parameterKeys.filter((key) => !['tolerance', 'power'].includes(key)) : parameterKeys
  for (const key of keys) {
    const value = hints[key]
    if (key === 'package') {
      const packageClause = packageKeyClause(libraryPackageKeys(value, keyAliases))
      if (packageClause) clauses.push(packageClause)
      continue
    }
    if (!value) continue
    // 耐压查同一种参数的全部写法（直流：VDC、VRRM、不带字母的 V；交流只有 VAC）；行上的写法认不出时按原文查
    if (key === 'voltage') {
      const spellings = voltageSpellingsOf(value)
      clauses.push(spellings.length > 0 ? { voltage: { in: spellings } } : { voltage: { equals: value } })
      continue
    }
    clauses.push({ [key]: { equals: value } })
  }
  // 介质在三档里都带着：公差、功率、封装可以放宽，行上写明的介质不放宽
  const temperature = statedTemperature(hints)
  if (temperature) clauses.push(temperatureClause(temperature))
  const keyword = categoryKeyword(hints.category)
  if (keyword) clauses.push({ category: { contains: keyword } })
  return clauses
}

// 库里这条参数记录的封装与行上的封装是不是同一个：按键比（库里存的键落在行上封装的全部写法里）
const packageMatches = (hint: string | undefined, storedKey: unknown, keyAliases: PackageKeyAliases) => {
  const keys = libraryPackageKeys(hint, keyAliases)
  return keys.length > 0 && keys.includes(String(storedKey ?? ''))
}

// 库里这条参数记录的值与行上的提示是不是对上了：封装按键比，耐压按规范写法比，其余按原文比
const hintMatches = (key: keyof ParameterHints, hints: ParameterHints, params: Record<string, unknown>) => {
  const value = hints[key]
  if (!value) return false
  return key === 'voltage' ? voltageMatches(value, params.voltage) : String(params[key] ?? '') === value
}

// 命中的提示数：封装按键比，其余见 hintMatches
const matchedHintCount = (hints: ParameterHints, params: Record<string, unknown>, packageMatched: boolean) =>
  parameterKeys.filter((key) => (key === 'package' ? packageMatched : hintMatches(key, hints, params))).length

const addUniqueCandidate = (target: CandidateInput[], candidate: CandidateInput) => {
  const existingIndex = target.findIndex((item) => item.material === candidate.material)
  if (existingIndex >= 0) {
    if (candidate.score > target[existingIndex].score) {
      target[existingIndex] = { ...candidate, rank: target[existingIndex].rank }
    }
    return
  }
  target.push({ ...candidate, rank: target.length + 1 })
}

type FuzzyPNHit = {
  materialId: string
  candidatePN: string
  source: 'materialPN' | 'aliasPN'
  // 命中的物料的编码（依据里指明是哪一只）
  materialCode?: string
  // 候选自己的制造商料号（并列判断时比「是不是同一只料」）；不带时就是 candidatePN
  ownPN?: string
}

const addFuzzyHit = (target: FuzzyPNHit[], hit: FuzzyPNHit) => {
  if (!hit.materialId || !hit.candidatePN) return
  if (target.some((item) => item.materialId === hit.materialId && item.candidatePN === hit.candidatePN)) return
  target.push(hit)
}

const queryFuzzyPNHits = async (payload: Payload, manufacturerPN: string, policy: ResolvedPolicy) => {
  const hits: FuzzyPNHit[] = []
  const tokens = buildFuzzySearchTokens(manufacturerPN)
  if (tokens.length === 0) return hits

  for (const token of tokens) {
    const [materials, aliases] = await Promise.all([
      payload.find({
        collection: 'materials',
        where: { manufacturerPN: { contains: token } },
        limit: pnFuzzyScanLimit(policy),
        overrideAccess: true,
      }),
      payload.find({
        collection: 'material-aliases',
        where: { aliasValue: { contains: token } },
        depth: 1,
        limit: pnFuzzyScanLimit(policy),
        overrideAccess: true,
      }),
    ])

    for (const material of materials.docs) {
      addFuzzyHit(hits, {
        materialId: material.id,
        candidatePN: normalizePN(material.manufacturerPN),
        source: 'materialPN',
        materialCode: String(material.materialCode || ''),
      })
    }

    for (const alias of aliases.docs) {
      addFuzzyHit(hits, {
        materialId: relationId(alias.material),
        candidatePN: normalizePN(alias.aliasValue),
        source: 'aliasPN',
        materialCode: relationCode(alias.material),
        // 候选自己的料号是物料名下的制造商料号；物料没有时才拿别名顶
        ownPN: relationPN(alias.material) || normalizePN(alias.aliasValue),
      })
    }
  }

  return hits
}

const findPNCandidates = async (payload: Payload, row: MatchableRow, policy: ResolvedPolicy): Promise<CandidateInput[]> => {
  const candidates: CandidateInput[] = []
  const manufacturerPNs = getPNs(row)
  if (manufacturerPNs.length === 0) return candidates

  for (const manufacturerPN of manufacturerPNs) {
    const materials = await payload.find({
      collection: 'materials',
      where: { manufacturerPN: { equals: manufacturerPN } },
      limit: limit(policy),
      overrideAccess: true,
    })

    for (const [index, material] of materials.docs.entries()) {
      addUniqueCandidate(candidates, {
        material: material.id,
        rank: index + 1,
        score: policy.pnExactScore,
        matchSource: 'pn',
        reasonSummary: `PN匹配结果：制造商 PN 精确匹配 ${manufacturerPN}`,
        scoreBreakdown: {
          pn: policy.pnExactScore,
          searchedPNs: manufacturerPNs,
          matchedPN: manufacturerPN,
          // 候选自己的物料编码与料号：并列判断时比「是不是同一只料」，依据里也用它指明是哪一只
          materialCode: String(material.materialCode || ''),
          candidatePN: String(material.manufacturerPN || ''),
          normalized: row.normalizedData ?? {},
        },
      })
    }

    const aliases = await payload.find({
      collection: 'material-aliases',
      where: { aliasValue: { equals: manufacturerPN } },
      depth: 1,
      limit: limit(policy),
      overrideAccess: true,
    })

    for (const [index, alias] of aliases.docs.entries()) {
      const materialId = relationId(alias.material)
      if (!materialId) continue
      const code = relationCode(alias.material)
      addUniqueCandidate(candidates, {
        material: materialId,
        rank: index + 1,
        score: policy.pnExactScore,
        matchSource: 'pn',
        reasonSummary: `PN匹配结果：制造商 PN 别名精确匹配 ${manufacturerPN}`,
        scoreBreakdown: {
          pnAlias: policy.pnExactScore,
          searchedPNs: manufacturerPNs,
          matchedPN: manufacturerPN,
          materialCode: code,
          candidatePN: relationPN(alias.material),
          normalized: row.normalizedData ?? {},
        },
      })
    }

    // P2-04：该 PN 已精确命中（本体或别名）时跳过模糊扫描——模糊 token 查询是逐行匹配的主要开销
    if (materials.docs.length > 0 || aliases.docs.length > 0) continue
    // 方案关掉模糊匹配时不再扫描
    if (!policy.pnFuzzyEnabled) continue

    const fuzzyHits = await queryFuzzyPNHits(payload, manufacturerPN, policy)
    for (const hit of fuzzyHits) {
      // 相近的料号只认两种情形：写法不同但字符一样（分隔符、大小写），一边比另一边多出结尾的一段（包装后缀、被截断）。
      // 只差数字的同系列料（10k 与 15k 的电阻）、字母位或长度不同的相近料号（精度 F 对 J）都不算同一只料，不进候选，
      // 交给参数匹配与人工复核；判法在 @autobom/core 的 fuzzyPNRelation
      if (!fuzzyPNRelation(manufacturerPN, hit.candidatePN)) continue
      const similarity = jaroWinklerSimilarity(manufacturerPN, hit.candidatePN)
      if (similarity < pnFuzzyThreshold(policy)) continue
      const score = Math.round(similarity * 100)
      addUniqueCandidate(candidates, {
        material: hit.materialId,
        rank: candidates.length + 1,
        score,
        matchSource: 'pn',
        reasonSummary: `PN匹配结果：制造商 PN 模糊匹配 ${manufacturerPN} -> ${hit.candidatePN}，相似度 ${score}%`,
        scoreBreakdown: {
          pnFuzzy: score,
          algorithm: 'jaro-winkler',
          threshold: pnFuzzyThreshold(policy),
          searchedPNs: manufacturerPNs,
          sourcePN: manufacturerPN,
          matchedPN: hit.candidatePN,
          matchedSource: hit.source,
          materialCode: hit.materialCode || '',
          candidatePN: hit.ownPN || hit.candidatePN,
          normalized: row.normalizedData ?? {},
        },
      })
    }
  }

  // 同分时保持并入的先后，不比库序与物料编码：行上先写的料号在前，同一只料号本体的料号在别名之前——
  // 客户在表里列了几只可以互换的料时，先写的那一只是首选。精确命中、别名命中与模糊命中都按分数排在各自的档里
  return candidates
    .sort((left, right) => right.score - left.score)
    .slice(0, limit(policy))
    .map((candidate, index) => ({ ...candidate, rank: index + 1 }))
}

// 参数匹配一次查询取回的记录数：候选上限的 8 倍（至少 30 条）
const parameterFetchLimit = (policy: ResolvedPolicy) => Math.max(30, policy.candidateLimit * 8)
// 命中的记录比一次取回的多时，最多把这么多条全部取回来再排（见 queryParameterCandidates）；再多就只排先取回的那一批
const parameterFetchAllLimit = 2000

const queryParameterCandidates = async (payload: Payload, clauses: Where[], policy: ResolvedPolicy) => {
  if (clauses.length < 2) return []
  const result = await payload.find({
    collection: 'material-parameters',
    where: { and: clauses },
    depth: 1,
    limit: parameterFetchLimit(policy),
    overrideAccess: true,
  })
  // 命中的比一次取回的多：先取回哪一批取决于数据库的执行计划（换一个索引就换一批），同分的候选会因此无故轮换。
  // 这时全部取回来（不带关联），补上关联的物料，让后面的排序在全部命中里挑，而不是在数据库先截下来的那一段里挑
  const total = typeof result.totalDocs === 'number' ? result.totalDocs : result.docs.length
  if (total <= result.docs.length || total > parameterFetchAllLimit) return result.docs
  const all = await payload.find({
    collection: 'material-parameters',
    where: { and: clauses },
    depth: 0,
    limit: total,
    overrideAccess: true,
  })
  const materialIds = [...new Set(all.docs.map((doc) => relationId(doc.material)).filter(Boolean))]
  if (materialIds.length === 0) return all.docs
  const materials = await payload.find({
    collection: 'materials',
    where: { id: { in: materialIds } },
    depth: 0,
    limit: materialIds.length,
    overrideAccess: true,
  })
  const materialById = new Map(materials.docs.map((doc) => [String(doc.id), doc]))
  return all.docs.map((doc) => ({ ...doc, material: materialById.get(relationId(doc.material)) ?? doc.material }))
}

// 确定性决胜规则 compareDeterministicCandidates 已迁入 @autobom/core（顶部统一 re-export）

const relationCode = (value: unknown) => {
  if (value && typeof value === 'object' && 'materialCode' in value) {
    return String((value as { materialCode?: unknown }).materialCode || '')
  }
  return ''
}

// 关联出来的物料自己的制造商料号（候选的标识之一：并列判断时用它比「是不是同一只料」）
const relationPN = (value: unknown) => {
  if (value && typeof value === 'object' && 'manufacturerPN' in value) {
    return String((value as { manufacturerPN?: unknown }).manufacturerPN || '')
  }
  return ''
}

const relationOrder = (value: unknown): number | undefined => {
  if (value && typeof value === 'object' && 'libraryOrder' in value) {
    const order = (value as { libraryOrder?: unknown }).libraryOrder
    if (typeof order === 'number' && Number.isFinite(order)) return order
  }
  return undefined
}

// 候选的规格：物料库里这一条参数记录的全部字段（空的不要），封装取规范键（规则里有的按别名归一，
// 只差大小写、分隔符的写法是同一个键）。写进 scoreBreakdown.spec：并列判断逐项比两只候选的规格（@autobom/core 的 ties），
// 比 params 多带上频率与温度特性
const specFields = ['category', 'package', 'capacitance', 'resistance', 'tolerance', 'voltage', 'power', 'inductance', 'frequency', 'temperature'] as const

const specOf = (record: unknown, keyAliases: PackageKeyAliases) => {
  // 参数记录（物料库参数表的一条）：不是对象时当作没有字段
  const source = (record && typeof record === 'object' ? record : {}) as Record<string, unknown>
  const spec: Record<string, string> = {}
  for (const field of specFields) {
    const raw = String(source[field] ?? '').trim()
    if (!raw) continue
    spec[field] = field === 'package' ? canonicalPackageKey(source.packageKey ?? raw, keyAliases) : raw
  }
  return spec
}

const findParameterCandidates = async (payload: Payload, row: MatchableRow, policy: ResolvedPolicy, packageAliases?: Map<string, string>): Promise<CandidateInput[]> => {
  const hints = getHints(row)
  const keyAliases = packageKeyAliasesOf(packageAliases)
  const preciseClauses = buildParameterClauses(hints, keyAliases)
  const relaxedClauses = buildParameterClauses(hints, keyAliases, true)
  // 第三档：去掉封装条件——有的客户在封装列里写的是描述文字或自己的代号，按键也找不到库里的封装，带上它查询查不到东西；
  // 参数本身仍可定位候选
  const minimalClauses = buildParameterClauses({ ...hints, package: undefined }, keyAliases)
  // 数值参数一项都没有的行不去查：封装、公差对得再多，也定不了这只物料的规格
  if (!valueParameterKeys.some((key) => hints[key])) return []
  let docs = await queryParameterCandidates(payload, preciseClauses, policy)
  if (docs.length === 0) docs = await queryParameterCandidates(payload, relaxedClauses, policy)
  if (docs.length === 0) docs = await queryParameterCandidates(payload, minimalClauses, policy)

  const scored: Array<{ candidate: CandidateInput; key: DeterministicCandidateKey }> = []
  // 行上写了介质：库里记着别的介质的不算，记着同一个介质的算对上一项，没记的不加不减
  const temperature = statedTemperature(hints)
  for (const parameter of docs) {
    const materialId = relationId(parameter.material)
    if (!materialId) continue
    const params: Record<string, unknown> = {
      package: parameter.package,
      resistance: parameter.resistance,
      capacitance: parameter.capacitance,
      tolerance: parameter.tolerance,
      voltage: parameter.voltage,
      power: parameter.power,
      inductance: parameter.inductance,
      category: parameter.category,
      temperature: parameter.temperature,
    }
    // 封装按键比：库里存的封装键与行上的封装是同一个才算命中，也才在并列决胜时排在前面
    const packageExact = packageMatches(hints.package, parameter.packageKey, keyAliases)
    // 行上写了介质时，记着别的介质的记录查询时就筛掉了（见 temperatureClause），这里只认对得上的（规范写法相同）；
    // 库里记成「没有温度特性」的与哪个介质都对不上，按没记处理
    const temperatureMatched = Boolean(temperature && dielectricKeyOf(parameter.temperature) === temperature)
    const matchedParameters = matchedHintCount(hints, params, packageExact)
    // 行上写明的介质对上了，算多对上一项
    const matched = matchedParameters + (temperatureMatched ? 1 : 0)
    if (matched < policy.parameterMinMatched) continue
    // 至少对上一项数值参数：只对上封装、公差的记录，与这一行是不是同一类物料都说不准
    if (!valueParameterKeys.some((key) => hintMatches(key, hints, params))) continue
    const allEffective = parameterKeys.filter((key) => hints[key]).length + (temperature ? 1 : 0)
    const isFull = allEffective > 0 && matched === allEffective
    const parameterScore = Math.min(
      policy.parameterMaxScore,
      policy.parameterBaseScore + matchedParameters * policy.parameterPerMatch +
        (categoryKeyword(hints.category) && String(parameter.category || '').includes(categoryKeyword(hints.category) || '') ? policy.parameterCategoryBonus : 0),
    )
    // 行上写明了介质、库里没记的，少给一档：四项关参对上时分数已经到了上限，这一项没对上在分数上看不出来。
    // 介质对上的照旧是参数匹配的分数，不越过它去与料号命中比高低
    const score =
      temperature && !temperatureMatched ? Math.max(0, parameterScore - policy.parameterPerMatch) : parameterScore
    const materialCode = relationCode(parameter.material)
    const libraryOrder = relationOrder(parameter.material)

    scored.push({
      candidate: {
        material: materialId,
        rank: scored.length + 1,
        score,
        matchSource: 'precise',
        reasonSummary: isFull
          ? `全关参绝对精准匹配：${matched}/${allEffective} 个关参一致`
          : `非全关参相对精准匹配：${matched}/${allEffective || matched} 个有效关参一致`,
        scoreBreakdown: {
          parameterMatch: score,
          matchedParameters: matched,
          effectiveParameters: allEffective,
          hints,
          params,
          // 候选的规格与它自己的料号：并列判断用
          spec: specOf(parameter, keyAliases),
          candidatePN: relationPN(parameter.material),
          legacyRule: isFull ? '全关参绝对精准匹配' : '非全关参相对精准匹配',
          tieBreak: { packageExact, materialCode, libraryOrder },
        },
      },
      key: { score, packageExact, matchedParameters: matched, libraryOrder, materialCode },
    })
  }

  return scored
    .sort((left, right) => compareDeterministicCandidates(left.key, right.key))
    .slice(0, limit(policy))
    .map((item, index) => ({ ...item.candidate, rank: index + 1 }))
}

// 真值库签名格式（见 truth-records importer）：客户名|位号RE|类别|封装，导入时空段被过滤
// 纯函数：判断一条真值签名是否命中当前 BOM 行（位号按正则测试首个位号，类别/封装宽松比较）
export const matchesTruthSignature = (
  signature: string,
  input: { refdes?: string | null; category?: string | null; package?: string | null },
): boolean => {
  const parts = String(signature || '').split('|').map((part) => part.trim()).filter(Boolean)
  if (parts.length < 2) return false

  const [refdesPattern, truthCategory, truthPackage] = parts.slice(1)
  if (!refdesMatchesPattern(refdesPattern, input.refdes)) return false
  if (truthCategory && !looseEquals(truthCategory, input.category)) return false
  if (truthPackage && !looseEquals(truthPackage, input.package)) return false

  return true
}

const truthScanLimit = () => Number(process.env.TRUTH_SCAN_LIMIT || 200)

const looseEquals = (left?: string | null, right?: string | null) => {
  const lhs = String(left || '').trim()
  const rhs = String(right || '').trim()
  if (!lhs || !rhs) return false
  return lhs === rhs || lhs.includes(rhs) || rhs.includes(lhs)
}

const refdesMatchesPattern = (refdesPattern: string, refdes?: string | null) => {
  const firstDesignator = String(refdes || '').split(/[,，;、\s]+/).filter(Boolean)[0] || ''
  if (!firstDesignator) return false
  try {
    if (!new RegExp(refdesPattern).test(firstDesignator)) return false
  } catch {
    // 签名中的位号不是合法正则时退化为前缀字母比较
    const patternLetters = refdesPattern.replace(/[^A-Za-z]/g, '').toUpperCase()
    const designatorLetters = firstDesignator.replace(/[^A-Za-z]/g, '').toUpperCase()
    if (!patternLetters || patternLetters !== designatorLetters) return false
  }
  return true
}

export type TruthMatch = {
  inputSignature: string
  category?: string
  expectedMaterialId?: string
}

// 真值类别与物料类别的关系：两边都有且算相等时是一致；物料有类别、对不上是冲突；物料没有类别算不出来。
// 事后评分里「真值确认 / 冲突」的加分与降权、拿真值表核对匹配结果的报表，用的是同一个口径
export const truthCategoryRelation = (truthCategory?: string, materialCategory?: string | null): 'confirmed' | 'conflict' | 'unknown' => {
  if (!String(truthCategory || '').trim() || !String(materialCategory || '').trim()) return 'unknown'
  return looseEquals(truthCategory, materialCategory) ? 'confirmed' : 'conflict'
}

// “未知待定”类真值类别不携带确认信息，不参与加权或降权
const isUnknownCategory = (category?: string) => !category || /未知|待定|unknown/i.test(category)

// 解析当前行的真值命中：位号必须命中；类别冲突（双方都有且不一致）视为未命中
// 兼容两类真值数据：带 expectedMaterial 的“期望物料”型，与仅含“类别确认”的客户真值组
const resolveTruthMatch = async (
  payload: Payload,
  row: MatchableRow,
  customerName: string,
  prefetched?: TruthRecordLite[],
): Promise<TruthMatch | null> => {
  // 优先使用预取列表（文件级一次查询）；否则按行查询
  const docs: TruthRecordLite[] = prefetched
    ? prefetched
    : (
        await payload.find({
          collection: 'truth-records',
          where: { inputSignature: { like: `${customerName}|%` } },
          limit: truthScanLimit(),
          overrideAccess: true,
        })
      ).docs as unknown as TruthRecordLite[]
  return pickTruthMatch(docs, row)
}

// 从一批真值记录里挑出命中当前行的那一条。
// 同一个签名在库里可能有好几条记录（源文件里同一客户、位号前缀、类别、封装出现多次，只是期望参数不同）：
// 优先取绑定了期望物料的那一条，让结果不依赖记录的返回顺序。
// 此前取第一条命中的——把期望物料绑在靠后的那条上，匹配时不会生效
export const pickTruthMatch = (docs: TruthRecordLite[], row: MatchableRow): TruthMatch | null => {
  const hints = getHints(row)
  let firstHit: TruthMatch | null = null

  for (const truth of docs) {
    const expectedMaterialRaw = truth.expectedMaterial
    const expectedMaterialId =
      typeof expectedMaterialRaw === 'object' && expectedMaterialRaw
        ? String(expectedMaterialRaw.id)
        : expectedMaterialRaw || undefined
    const parts = String(truth.inputSignature || '').split('|').map((part) => part.trim()).filter(Boolean)
    if (parts.length < 2) continue
    const [refdesPattern, truthCategory, truthPackage] = parts.slice(1)
    if (!refdesPattern || !refdesMatchesPattern(refdesPattern, row.refdes)) continue
    if (truthPackage && !looseEquals(truthPackage, hints.package)) continue
    if (truthCategory && hints.category && !looseEquals(truthCategory, hints.category)) continue
    const match: TruthMatch = {
      inputSignature: truth.inputSignature,
      category: isUnknownCategory(truthCategory) ? undefined : truthCategory,
      expectedMaterialId,
    }
    if (match.expectedMaterialId) return match
    firstHit ??= match
  }
  return firstHit
}

const truthCategoryBoost = (policy: ResolvedPolicy) => policy.truthBoost
const truthConflictDemotion = (policy: ResolvedPolicy) => policy.truthDemotion

// 统一后置评分（P1-01）：封装匹配分 + 分类规则命中加权 + 真值确认/冲突，一次物料元信息查询
// 仅在存在真值命中时重排（真值确认前置），规则加分保持既有模式优先排序
const applyPostMatchScores = async (
  payload: Payload,
  candidates: CandidateInput[],
  context: {
    truth?: TruthMatch | null
    rules?: MatchingRuleBundle
    rowPackage?: string
    rowCategory?: string
  },
  policy: ResolvedPolicy,
): Promise<CandidateInput[]> => {
  if (candidates.length === 0) return candidates
  const hasPackageRules = Boolean(context.rules?.packageAliases && context.rules.packageAliases.size > 0)
  // 输出类别与行的类别相符的规则。同一个优先级下常有几条（「电阻」「电阻类本地SMT封装库」都与「电阻类」相符），
  // 哪一条与物料的类别对得上要逐条看，不能只看排在最前面的那一条
  const rowRules = context.rules?.classification.filter((rule) => looseEquals(rule.category, context.rowCategory)) ?? []
  if (!context.truth?.category && !hasPackageRules && rowRules.length === 0) return candidates

  const materialIds = candidates.map((candidate) => candidate.material).filter(Boolean)
  const materials = materialIds.length
    ? await payload.find({
        collection: 'materials',
        where: { id: { in: materialIds } },
        limit: 100,
        overrideAccess: true,
      })
    : { docs: [] }
  const metaById = new Map(
    materials.docs.map((material) => [
      material.id,
      {
        category: String(material.category || ''),
        defaultPackage: String(material.defaultPackage || ''),
        libraryOrder: typeof material.libraryOrder === 'number' ? material.libraryOrder : undefined,
      },
    ]),
  )

  const keyAliases = packageKeyAliasesOf(context.rules?.packageAliases)
  // 依据里给人看的叫法：规则别名归一后的词元（没有别名时是原文大写）
  const rowPackageToken = normalizePackageToken(context.rowPackage, context.rules?.packageAliases)
  const rowPackageKey = canonicalPackageKey(context.rowPackage, keyAliases)

  const scored = candidates.map((candidate) => {
    const meta = metaById.get(candidate.material)
    const materialCategory = meta?.category || ''
    const breakdown = { ...candidate.scoreBreakdown }
    const notes: string[] = []
    let score = candidate.score
    let truthCategoryConfirmed: boolean | undefined

    // 封装匹配分：行与物料的封装是同一个（按封装键比：只差大小写、分隔符的写法算同一个，规则里的封装别名也算同一个）
    if (rowPackageKey) {
      const materialToken = normalizePackageToken(meta?.defaultPackage, context.rules?.packageAliases)
      const materialKey = canonicalPackageKey(meta?.defaultPackage, keyAliases)
      if (materialKey && materialKey === rowPackageKey) {
        score = Math.max(score, Math.min(99, score + packageMatchBonus(policy)))
        breakdown.packageMatch = { row: rowPackageToken, material: materialToken, bonus: packageMatchBonus(policy) }
      }
    }

    // 分类规则命中加权：只要有一条规则既与行的类别相符、又与物料的类别相符就加分。
    // 先前取的是第一条与行类别相符的规则，再看它与物料的类别对不对得上：同优先级下谁排在前面取决于规则在库里的物理顺序，
    // 同样内容的规则换个版本、换一种入库顺序，同一行的分数就不一样了（原样复制出的草稿对基线也不是零差异）。
    // 几条都对得上时取规则包里排在最前面的那一条写进依据（规则包里的先后是排定的，见 loadRuleBundle），加多少分都一样
    const ruleHit = rowRules.find((rule) => looseEquals(rule.category, materialCategory))
    if (ruleHit) {
      score = Math.max(score, Math.min(99, score + classificationRuleBonus(policy)))
      breakdown.ruleHit = {
        ...(ruleHit.id ? { ruleId: ruleHit.id } : {}),
        rule: ruleHit.name,
        category: ruleHit.category,
        bonus: classificationRuleBonus(policy),
      }
      notes.push(`规则命中 ${ruleHit.name}`)
    }

    // 真值类别确认/冲突（可解释决策全部写入 breakdown）
    if (context.truth?.category) {
      const relation = truthCategoryRelation(context.truth.category, materialCategory)
      truthCategoryConfirmed = relation === 'confirmed'
      breakdown.truthCategory = context.truth.category
      breakdown.truthCategoryConfirmed = truthCategoryConfirmed
      breakdown.truthCategoryBoost = truthCategoryConfirmed ? truthCategoryBoost(policy) : 0
      if (truthCategoryConfirmed) {
        score = Math.max(score, Math.min(99, score + truthCategoryBoost(policy)))
        notes.push(`真值库确认类别 ${context.truth.category}`)
      } else if (relation === 'conflict') {
        score = Math.max(1, score - truthConflictDemotion(policy))
        breakdown.truthCategoryConflict = true
        breakdown.truthCategoryDemotion = truthConflictDemotion(policy)
        notes.push(`真值库类别 ${context.truth.category} 与物料类别 ${materialCategory} 冲突，已降权`)
      }
    }

    return {
      candidate: {
        ...candidate,
        score,
        scoreBreakdown: breakdown,
        reasonSummary: notes.length > 0 ? `${candidate.reasonSummary}；${notes.join('；')}` : candidate.reasonSummary,
      },
      meta,
      truthCategoryConfirmed,
    }
  })

  const ranked = scored.map((item, index) => ({ item, index })).sort((left, right) => {
    if (context.truth?.category) {
      const confirmedDiff = Number(right.item.truthCategoryConfirmed ? 1 : 0) - Number(left.item.truthCategoryConfirmed ? 1 : 0)
      if (confirmedDiff !== 0) return confirmedDiff
      const scoreDiff = right.item.candidate.score - left.item.candidate.score
      if (scoreDiff !== 0) return scoreDiff
    }
    return left.index - right.index
  })

  return ranked.map((entry) => entry.item.candidate)
}

// 档位候选（P1-01 补齐，旧系统“档位查询”语义）：精确关参无匹配时按最邻近档位值回退查询
const findGearCandidates = async (payload: Payload, row: MatchableRow, policy: ResolvedPolicy, packageAliases?: Map<string, string>): Promise<CandidateInput[]> => {
  const hints = getHints(row)
  const keyword = categoryKeyword(hints.category)
  // 族探测：优先按中文类别关键词；无关键词（如客户英文类别 CAP）时按已提取的参数键推断
  const family =
    gearFamilies.find((item) => keyword && item.libKey.includes(keyword)) ??
    gearFamilies.find((item) => Boolean(hints[item.valueKey]))
  const rawText = family ? hints[family.valueKey] : undefined
  if (!family || !rawText) return []

  const libs = await loadGearLibraries()
  const gears = libs[family.valueKey] || []
  const raw = family.parse(rawText)
  if (raw === undefined || !Number.isFinite(raw) || gears.length === 0) return []
  const snapped = snapToGearValues(raw, gears, 2)
  if (snapped.length === 0) return []

  // 只有四位尺寸码才带着封装查（别的写法带上去查不到东西，不带反而还能按档位找到候选）。
  // 封装按键比：0603_06 这类写法的键也是尺寸码；规则里与它是同一个封装的别的写法一起查
  const keyAliases = packageKeyAliasesOf(packageAliases)
  const packageKeys = /^\d{4}$/.test(packageKeyOf(hints.package)) ? libraryPackageKeys(hints.package, keyAliases) : []
  const packageClause = packageKeyClause(packageKeys)
  const snappedTexts = snapped.map((value) => family.format(value))
  const candidates: CandidateInput[] = []

  for (const gear of snapped) {
    const clauses: Where[] = [{ [family.valueKey]: { equals: family.format(gear) } }]
    if (packageClause) clauses.push(packageClause)
    if (keyword) clauses.push({ category: { contains: keyword } })

    for (const parameter of await queryParameterCandidates(payload, clauses, policy)) {
      const materialId = relationId(parameter.material)
      if (!materialId) continue
      const params = {
        package: parameter.package,
        resistance: parameter.resistance,
        capacitance: parameter.capacitance,
        tolerance: parameter.tolerance,
        voltage: parameter.voltage,
        power: parameter.power,
        inductance: parameter.inductance,
        category: parameter.category,
      }
      const packageExact = packageKeys.includes(String(parameter.packageKey ?? ''))
      const score = Math.min(75, policy.gearBaseScore + (packageExact ? policy.gearPackageBonus : 0))
      addUniqueCandidate(candidates, {
        material: materialId,
        rank: candidates.length + 1,
        score,
        matchSource: 'gear',
        reasonSummary: `以设定关参档位的查询结果：${family.label} ${rawText} 无精确匹配，邻近档位 ${snappedTexts.join(' / ')}`,
        scoreBreakdown: {
          gear: { family: family.valueKey, original: rawText, snapped: snappedTexts },
          matchedParameters: matchedHintCount(hints, params, packageExact),
          hints,
          params,
          // 候选的规格与它自己的料号：并列判断用
          spec: specOf(parameter, keyAliases),
          candidatePN: relationPN(parameter.material),
          tieBreak: { packageExact, materialCode: relationCode(parameter.material) },
        },
      })
    }
  }

  return candidates
    .sort((left, right) =>
      compareDeterministicCandidates(
        { score: left.score, materialCode: String((left.scoreBreakdown as Record<string, any>)?.tieBreak?.materialCode ?? '') },
        { score: right.score, materialCode: String((right.scoreBreakdown as Record<string, any>)?.tieBreak?.materialCode ?? '') },
      ),
    )
    .slice(0, limit(policy))
    .map((candidate, index) => ({ ...candidate, rank: index + 1 }))
}

// ===== 描述关键词匹配（第五档回退，2026-09-16）=====
// 面向无 PN 命中且无阻容感参数的半导体/连接器行（如 Fairmont 的
// "DIODE, Signal-Schottky, 30V 200mA SOD-323"）：从描述提取器件类型关键词
// 与封装词元，映射到物料库中文类别后按 类别+封装 查询，matchSource=rule

export type DescriptorFeatures = {
  typeKeyword?: string
  categoryFragments: string[]
  packageVariants: string[]
  voltage?: string
  current?: string
}

const descriptorTypeMap: Array<{ keyword: string; fragments: string[] }> = [
  { keyword: 'schottky', fragments: ['肖特基'] },
  { keyword: 'zener', fragments: ['稳压二极管'] },
  { keyword: 'tvs', fragments: ['瞬态抑制'] },
  { keyword: 'transient', fragments: ['瞬态抑制'] },
  { keyword: 'fast recovery', fragments: ['快恢复'] },
  { keyword: 'rectifier', fragments: ['整流'] },
  { keyword: 'npn', fragments: ['NPN三极管'] },
  { keyword: 'pnp', fragments: ['PNP三极管'] },
  { keyword: 'gate driver', fragments: ['驱动IC'] },
  { keyword: 'ldo', fragments: ['集成稳压', 'DC-DC'] },
  { keyword: 'regulator', fragments: ['集成稳压', 'DC-DC'] },
  { keyword: 'mosfet', fragments: ['MOS管', '场效应'] },
  { keyword: 'fet', fragments: ['MOS管', '场效应'] },
  { keyword: 'bjt', fragments: ['三极管'] },
  { keyword: 'transistor', fragments: ['三极管'] },
  { keyword: 'diode', fragments: ['二极管'] },
  { keyword: 'conn', fragments: ['连接器'] },
  { keyword: 'header', fragments: ['连接器'] },
]

const packagePattern =
  /\b(SOT\s?-?\s?(?:23-?5|235|23|223|323|363|563|89)|SOD\s?-?\s?(?:123FL|123|323|523|723)|SOIC\s?-?\d+|SSOP\s?-?\d+|MSOP\s?-?\d+|TSSOP\s?-?\d+|SOP\s?-?\d+|QFN\s?-?\d*|DFN\s?-?\d*|DPAK|TO\s?-?(?:92|220|252))\b/gi

// 纯函数：从行描述/类别文本提取描述匹配特征
export const extractDescriptorFeatures = (input: {
  description?: string | null
  category?: string | null
}): DescriptorFeatures => {
  const text = `${input.description || ''} ${input.category || ''}`
  if (!text.trim()) return { categoryFragments: [], packageVariants: [] }

  const lower = text.toLowerCase()
  const hit = descriptorTypeMap.find((item) => lower.includes(item.keyword))

  const packageVariants: string[] = []
  for (const match of text.matchAll(packagePattern)) {
    const raw = match[1].toUpperCase().replace(/[\s-]/g, '')
    const hyphenless = raw
    const withHyphen = raw.replace(/^(SOT|SOD|SOIC|SSOP|MSOP|TSSOP|SOP|QFN|DFN|TO)(\d+.*)$/, '$1-$2')
    for (const variant of new Set([hyphenless, withHyphen])) packageVariants.push(variant)
  }

  const voltage = text.match(/\b(\d+(?:\.\d+)?)\s*V(?:dc|ac)?\b/i)?.[0]
  const current = text.match(/\b(\d+(?:\.\d+)?)\s*(?:m)?A\b/i)?.[0]

  return {
    typeKeyword: hit?.keyword,
    categoryFragments: hit?.fragments ?? [],
    packageVariants: [...new Set(packageVariants)],
    voltage,
    current,
  }
}

const findDescriptorCandidates = async (payload: Payload, row: MatchableRow, policy: ResolvedPolicy): Promise<CandidateInput[]> => {
  const hints = getHints(row)
  const description = String(row.description || '')
  const features = extractDescriptorFeatures({ description, category: hints.category })
  // 质量门槛：器件类型关键词与封装词元缺一不可，避免粗匹配噪声
  if (features.categoryFragments.length === 0 || features.packageVariants.length === 0) return []

  const result = await payload.find({
    collection: 'materials',
    where: {
      and: [
        { or: features.categoryFragments.map((fragment) => ({ category: { contains: fragment } })) },
        { or: features.packageVariants.map((variant) => ({ defaultPackage: { equals: variant } })) },
      ],
    },
    limit: 30,
    depth: 0,
    overrideAccess: true,
  })

  const candidates: CandidateInput[] = []
  for (const material of result.docs) {
    addUniqueCandidate(candidates, {
      material: material.id,
      rank: candidates.length + 1,
      score: Math.min(68, policy.descriptorBaseScore + (features.voltage ? 3 : 0) + (features.current ? 2 : 0)),
      matchSource: 'rule',
      reasonSummary: `描述关键词匹配：${features.typeKeyword} → ${features.categoryFragments.join('/')}，封装 ${features.packageVariants[0]}${features.voltage ? `，${features.voltage}` : ''}${features.current ? `，${features.current}` : ''}`,
      scoreBreakdown: {
        descriptor: { typeKeyword: features.typeKeyword, categoryFragments: features.categoryFragments, packageVariants: features.packageVariants, voltage: features.voltage, current: features.current },
        materialCode: String(material.materialCode || ''),
        candidatePN: String(material.manufacturerPN || ''),
      },
    })
  }

  return candidates
    .sort((left, right) =>
      compareDeterministicCandidates(
        { score: left.score, materialCode: String((left.scoreBreakdown as Record<string, any>)?.materialCode ?? '') },
        { score: right.score, materialCode: String((right.scoreBreakdown as Record<string, any>)?.materialCode ?? '') },
      ),
    )
    .slice(0, Math.min(policy.descriptorLimit, limit(policy)))
    .map((candidate, index) => ({ ...candidate, rank: index + 1 }))
}

// 带完整诊断信息的策略管线入口（N4-01 / N4-02）：
// 将各策略装配成可插拔的 StrategyStage 交给 @autobom/core 的 runStrategyPipeline 统一编排，
// 自动给每个候选补充 confidence（高/中/低）与结构化 evidence[]，并在无候选时精准归因 unmatchedReason。
export const findCandidatesWithDiagnostics = async (
  payload: Payload,
  row: MatchableRow,
  options: MatchingOptions = {},
): Promise<PipelineResult> => {
  const policy = resolveMatchingPolicy(options.policy)
  // 物料目录的查询范围：物料、参数、别名上的每一次查询都限定在这次运行的物料库里（services/catalog.ts 的接缝）。
  // 真值记录不属于物料主数据，照旧用原样的 payload 查
  const catalog = scopedToLibraries(payload, options.libraries?.length ? options.libraries : [SYSTEM_MATERIAL_LIBRARY_ID])
  const truthMatch = options.customerName
    ? await resolveTruthMatch(payload, row, options.customerName, options.truthRecords)
    : null

  const hints = getHints(row)
  const pns = getPNs(row)
  const effectiveParamCount = parameterKeys.filter((key) => Boolean(hints[key])).length
  // 数值参数的个数：一项都没有的行，参数匹配不会给候选
  const valueParamCount = valueParameterKeys.filter((key) => Boolean(hints[key])).length

  // 可插拔主策略表（每个策略独立可替换）
  // truth：真值表的期望物料。默认不采用（分数 0）——期望物料是拿来核对匹配结果的，直接当候选的话，
  // 它排第一的行上「首选不是期望物料」这条核对必然通过，对它就不再是独立的检验；真值记录又按「客户|位号RE|类别|封装」命中，
  // 同一个位号前缀下的多行共用一条记录，绑一只物料会安到每一行上（清单第 180 节）。
  // 方案里显式给了大于 0 的分数才采用，做法与以前相同：一只按方案给分的候选，排不排第一还要与别的候选比分
  const stageRegistry: Record<'truth' | 'pn' | 'parameter', StrategyStage<void>> = {
    truth: {
      id: 'truth',
      // 期望物料要在这几个库里才采用：真值表是平台一份，它指的料多半在系统库里，拿它当私有库的候选就串库了
      run: async () => {
        const expectedId = truthMatch?.expectedMaterialId
        if (!expectedId || policy.truthExpectedScore <= 0) return []
        const inScope = await catalog.find({ collection: 'materials', where: { id: { equals: expectedId } }, depth: 0, limit: 1, overrideAccess: true })
        return inScope.docs.length === 0
          ? []
          : [
              {
                material: expectedId,
                rank: 1,
                score: policy.truthExpectedScore,
                matchSource: 'truth',
                reasonSummary: `真值库历史确认物料：${truthMatch.inputSignature}`,
                scoreBreakdown: {
                  truth: policy.truthExpectedScore,
                  signature: truthMatch.inputSignature,
                  note: '客户历史人工确认过的输入签名，优先于算法候选',
                },
              },
            ]
      }
    },
    pn: {
      id: 'pn',
      run: () => findPNCandidates(catalog, row, policy),
    },
    parameter: {
      id: 'parameter',
      run: () => findParameterCandidates(catalog, row, policy, options.rules?.packageAliases),
    },
  }

  // 主策略按方案顺序装配（MPN 优先 = pn 提前；方案禁用的策略不进入管线）
  const mainStages: StrategyStage<void>[] = mainStrategyOrder(policy, options.matchMode)
    .filter((id): id is 'truth' | 'pn' | 'parameter' => id in stageRegistry)
    .map((id) => stageRegistry[id])

  // 回退策略（仅当前面无候选时依次尝试）
  const fallbackStages: StrategyStage<void>[] = []
  if ((options.needGearQuery || policy.gearEnabled) && isStrategyEnabled(policy, 'gear')) {
    fallbackStages.push({ id: 'gear', fallback: true, run: () => findGearCandidates(catalog, row, policy, options.rules?.packageAliases) })
  }
  if (isStrategyEnabled(policy, 'descriptor')) {
    fallbackStages.push({ id: 'descriptor', fallback: true, run: () => findDescriptorCandidates(catalog, row, policy) })
  }

  return runStrategyPipeline({
    context: undefined,
    mainStages,
    fallbackStages,
    postScore: (list) =>
      applyPostMatchScores(
        catalog,
        list,
        {
          truth: truthMatch,
          rules: options.rules,
          rowPackage: hints.package,
          rowCategory: hints.category,
        },
        policy,
      ),
    materialFilter: (list) => applyMaterialPolicy(catalog, list, policy),
    minScore: policy.minScore,
    limit: limit(policy),
    baseDiagnostics: {
      hasPN: pns.length > 0,
      effectiveParamCount,
      valueParamCount,
      minParamRequired: policy.parameterMinMatched,
      hasDescription: Boolean(String(row.description || '').trim()),
      disabledStrategies: policy.disabled,
    },
  })
}

export const findCandidatesForRow = async (payload: Payload, row: MatchableRow, options: MatchingOptions = {}) =>
  (await findCandidatesWithDiagnostics(payload, row, options)).candidates

// 物料层面的过滤与偏好：一次查询把候选涉及的物料读出来，按方案排除生命周期 / 非有效物料、给优选制造商加分。
// 默认方案不做任何过滤（excludeLifecycle 为空、onlyActiveMaterials 为 false、preferredManufacturers 为空），行为与之前完全一致
const applyMaterialPolicy = async (payload: Payload, candidates: CandidateInput[], policy: ResolvedPolicy): Promise<CandidateInput[]> => {
  const needsLifecycle = policy.excludeLifecycle.length > 0
  if (!needsLifecycle && !policy.onlyActiveMaterials && policy.preferredManufacturers.length === 0) return candidates
  const materialIds = candidates.map((candidate) => candidate.material).filter(Boolean)
  if (materialIds.length === 0) return candidates
  const { docs } = await payload.find({ collection: 'materials', where: { id: { in: materialIds } }, limit: 100, depth: 0, overrideAccess: true })
  const metaById = new Map(docs.map((material) => [material.id, { lifecycle: material.lifecycleStatus, isActive: material.isActive !== false, manufacturer: String(material.manufacturer || '')}]))

  const preferred = policy.preferredManufacturers.map((name) => name.trim().toLowerCase()).filter(Boolean)
  const kept: CandidateInput[] = []
  for (const candidate of candidates) {
    const meta = metaById.get(candidate.material)
    if (needsLifecycle && meta?.lifecycle && policy.excludeLifecycle.includes(meta.lifecycle)) continue
    if (policy.onlyActiveMaterials && meta && !meta.isActive) continue
    const manufacturer = meta?.manufacturer.toLowerCase() ?? ''
    const preferredHit = preferred.length > 0 && manufacturer !== '' && preferred.some((name) => manufacturer.includes(name) || name.includes(manufacturer))
    if (!preferredHit) {
      kept.push(candidate)
      continue
    }
    const score = Math.min(99, candidate.score + policy.preferredManufacturerBonus)
    kept.push({
      ...candidate,
      score,
      scoreBreakdown: { ...candidate.scoreBreakdown, preferredManufacturer: { manufacturer: meta?.manufacturer, bonus: policy.preferredManufacturerBonus } },
      reasonSummary: `${candidate.reasonSummary}；优选制造商 ${meta?.manufacturer}`,
    })
  }
  // 加分后同分顺序不变：稳定排序让优选的排到前面
  return kept
    .map((candidate, index) => ({ candidate, index }))
    .sort((left, right) => right.candidate.score - left.candidate.score || left.index - right.index)
    .map((entry) => entry.candidate)
}

export const ensureDefaultRuleVersion = async (payload: Payload, userId?: string) => {
  const findPublished = () =>
    payload.find({
      collection: 'rule-versions',
      where: {
        status: {
          equals: 'published',
        },
      },
      sort: '-publishedAt',
      limit: 1,
      overrideAccess: true,
    })

  const existing = (await findPublished()).docs[0]
  if (existing) return existing

  try {
    return await payload.create({
      collection: 'rule-versions',
      data: {
        versionCode: 'legacy-bootstrap-v1',
        status: 'published',
        description: '系统自动创建的初始规则版本，用于首次 BOM 转化验收。',
        hash: 'legacy-bootstrap-v1',
        publishedAt: new Date().toISOString(),
        createdBy: userId,
      },
      overrideAccess: true,
    })
  } catch (error) {
    // 初始版本的版本号是唯一的。多个进程同时处理「库里还没有已发布版本」的首次导入时，
    // 落在后面的那个会因为版本号重复而失败：取回已经建好的那个继续用，不让导入任务因此失败
    const created = (await findPublished()).docs[0]
    if (created) return created
    throw error
  }
}
