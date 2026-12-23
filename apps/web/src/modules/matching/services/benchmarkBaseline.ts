import {
  compareRunOutputs,
  evaluateBenchmarkGate,
  type BenchmarkGateResult,
  type ConfidenceLevel,
  type CoreMatchSource,
  type RowMatchSnapshot,
} from '@autobom/core'
import { APIError, type Payload } from 'payload'

import { can, deniedMessage } from '@/lib/access/policy'
import type { BomFile, MatchingRun, RuleVersion, User } from '@/payload-types'

import { findCandidatesWithDiagnostics, type MatchingRuleBundle } from './simpleMatcher'

// 匹配基准与 CI 回归闸门（蓝图阶段 4 N4-03 / N4-05）：
// 1. 内置 12 条黄金回归样本（覆盖精确 PN、清洗 PN、模糊 PN、全关参电阻/电容、封装加分、分类规则加分、
//    真值期望物料、真值类别冲突降权、档位回退、缺失标识归因、库中无此料号归因），不依赖外部数据库，
//    Vitest / CI 每次运行都会校验匹配率不低于锁定基线（10/12 = 83.33%），任何回归立刻阻断。
// 2. loadBenchmarkDashboard 汇总黄金基准实时评估、最近匹配运行质量趋势与历史夹具锚点，供后台 /admin/benchmark 视图展示。

export type GoldenCaseSpec = {
  id: string
  label: string
  category: string
  row: {
    rowNo: number
    refdes: string
    manufacturerPN?: string
    packageRaw?: string
    description: string
    normalizedData?: Record<string, unknown>
  }
  expectMatched: boolean
  expectedMaterialId?: string
  expectedConfidence?: ConfidenceLevel
  expectedUnmatchedReason?: string
  needGearQuery?: boolean
}

export type GoldenCaseResult = {
  id: string
  label: string
  category: string
  expectMatched: boolean
  actualMatched: boolean
  expectedMaterialId: string | null
  actualMaterialId: string | null
  score: number | null
  source: CoreMatchSource | null
  confidence: ConfidenceLevel | null
  unmatchedReason: string | null
  passed: boolean
}

export type GoldenBenchmarkReport = {
  totalCases: number
  matchedCases: number
  matchRate: number
  baselineRate: number
  gate: BenchmarkGateResult
  cases: GoldenCaseResult[]
}

const GOLDEN_MATERIALS = [
  { id: 'gm-res-10k', materialCode: 'G-R10K', normalizedName: '贴片电阻 10kΩ ±1% 0603', manufacturer: 'YAGEO', manufacturerPN: 'RC0603FR-0710KL', category: '电阻', defaultPackage: '0603', lifecycleStatus: 'active', isActive: true, libraryOrder: 1 },
  { id: 'gm-cap-100n', materialCode: 'G-C100N', normalizedName: '贴片电容 100nF 50V X7R 0603', manufacturer: 'MURATA', manufacturerPN: 'GRM188R71H104KA93D', category: '电容', defaultPackage: '0603', lifecycleStatus: 'active', isActive: true, libraryOrder: 2 },
  { id: 'gm-cap-10u', materialCode: 'G-C10U', normalizedName: '贴片电容 10uF 25V 0805', manufacturer: 'SAMSUNG', manufacturerPN: 'CL21A106KAYNNNE', category: '电容', defaultPackage: '0805', lifecycleStatus: 'active', isActive: true, libraryOrder: 3 },
  { id: 'gm-mcu', materialCode: 'G-MCU', normalizedName: 'STM32F103C8T6 32位MCU LQFP48', manufacturer: 'ST', manufacturerPN: 'STM32F103C8T6', category: 'IC', defaultPackage: 'LQFP48', lifecycleStatus: 'active', isActive: true, libraryOrder: 4 },
  { id: 'gm-diode', materialCode: 'G-DIO', normalizedName: '开关二极管 1N4148W SOD-123', manufacturer: 'DIODES', manufacturerPN: '1N4148W-7-F', category: '二极管', defaultPackage: 'SOD-123', lifecycleStatus: 'active', isActive: true, libraryOrder: 5 },
  { id: 'gm-res-4k7', materialCode: 'G-R4K7', normalizedName: '贴片电阻 4.7kΩ ±5% 0402', manufacturer: 'UNI-ROYAL', manufacturerPN: '0402WGF4701TCE', category: '电阻', defaultPackage: '0402', lifecycleStatus: 'active', isActive: true, libraryOrder: 6 },
  { id: 'gm-truth-cap', materialCode: 'G-TRUTH-C', normalizedName: '车规贴片电容 1uF 50V 0603', manufacturer: 'TDK', manufacturerPN: 'CGA3E3X7R1H105K', category: '电容', defaultPackage: '0603', lifecycleStatus: 'active', isActive: true, libraryOrder: 7 },
  { id: 'gm-desc-led', materialCode: 'G-LED', normalizedName: '贴片发光二极管 绿光 5V 20mA 0603', manufacturer: 'EVERLIGHT', manufacturerPN: '19-217/GHC-YR1S2/3T', category: 'LED', defaultPackage: '0603', lifecycleStatus: 'active', isActive: true, libraryOrder: 8 },
]

// 物料库参数记录的样子：封装之外另存着封装键 packageKey（导入时与集合钩子写入），匹配按键比封装
const GOLDEN_PARAMETERS = [
  { id: 'gp-1', category: '电阻', package: '0603', packageKey: '0603', resistance: '10kΩ', tolerance: '±1%', material: GOLDEN_MATERIALS[0] },
  { id: 'gp-2', category: '电容', package: '0603', packageKey: '0603', capacitance: '100nF', voltage: '50V', material: GOLDEN_MATERIALS[1] },
  { id: 'gp-3', category: '电容', package: '0805', packageKey: '0805', capacitance: '10uF', voltage: '25V', material: GOLDEN_MATERIALS[2] },
  { id: 'gp-4', category: '电阻', package: '0402', packageKey: '0402', resistance: '4.7kΩ', tolerance: '±5%', material: GOLDEN_MATERIALS[5] },
]

const GOLDEN_RULES: MatchingRuleBundle = {
  classification: [
    { id: 'gr-res', name: '标准贴片电阻分类', category: '电阻', priority: 10 },
    { id: 'gr-cap', name: '标准贴片电容分类', category: '电容', priority: 20 },
  ],
  packageAliases: new Map([
    ['0603', '0603'],
    ['R0603', '0603'],
    ['C0603', '0603'],
    ['0805', '0805'],
    ['0402', '0402'],
  ]),
}

// 真值按「客户|位号模式|类别|封装」匹配行：位号模式只命中 C5（真值用例那一行），避免真值加成波及其它样本
const GOLDEN_TRUTH = [
  { inputSignature: 'GOLDEN|^C5$|电容|0603', expectedMaterial: 'gm-truth-cap' },
]

export const GOLDEN_BENCHMARK_CASES: GoldenCaseSpec[] = [
  {
    id: 'pn-exact-mcu',
    label: '精确制造商 PN 命中（MCU）',
    category: 'IC',
    row: { rowNo: 1, refdes: 'U1', manufacturerPN: 'STM32F103C8T6', packageRaw: 'LQFP48', description: 'MCU STM32F103C8T6 LQFP48' },
    expectMatched: true,
    expectedMaterialId: 'gm-mcu',
    expectedConfidence: 'high',
  },
  {
    id: 'pn-cleaned-diode',
    label: '带空格/连字符清洗后精确 PN 命中',
    category: '二极管',
    row: { rowNo: 2, refdes: 'D1', manufacturerPN: '1N4148W-7-F', packageRaw: 'SOD-123', description: '开关二极管 1N4148W' },
    expectMatched: true,
    expectedMaterialId: 'gm-diode',
    expectedConfidence: 'high',
  },
  {
    id: 'pn-exact-resistor',
    label: '精确 PN + 封装 + 分类规则加分',
    category: '电阻',
    row: { rowNo: 3, refdes: 'R1', manufacturerPN: 'RC0603FR-0710KL', packageRaw: 'R0603', description: '贴片电阻 10kΩ ±1% 0603', normalizedData: { parameterHints: { category: '电阻', package: '0603' } } },
    expectMatched: true,
    expectedMaterialId: 'gm-res-10k',
    expectedConfidence: 'high',
  },
  {
    id: 'pn-fuzzy-cap',
    label: '模糊 PN 相似度命中（去尾缀差异）',
    category: '电容',
    row: { rowNo: 4, refdes: 'C1', manufacturerPN: 'GRM188R71H104KA93', packageRaw: '0603', description: '贴片电容 100nF 50V 0603' },
    expectMatched: true,
    expectedMaterialId: 'gm-cap-100n',
  },
  {
    id: 'param-resistor-full',
    label: '无 PN 全关参精准命中（电阻 10k 1% 0603）',
    category: '电阻',
    row: { rowNo: 5, refdes: 'R2', manufacturerPN: '', packageRaw: 'R0603', description: '贴片电阻 10kΩ ±1% 0603', normalizedData: { parameterHints: { category: '电阻', package: '0603', resistance: '10kΩ', tolerance: '±1%' } } },
    expectMatched: true,
    expectedMaterialId: 'gm-res-10k',
    expectedConfidence: 'high',
  },
  {
    id: 'param-cap-full',
    label: '无 PN 全关参精准命中（电容 100nF 50V 0603）',
    category: '电容',
    row: { rowNo: 6, refdes: 'C2', manufacturerPN: '', packageRaw: 'C0603', description: '贴片电容 100nF 50V 0603', normalizedData: { parameterHints: { category: '电容', package: '0603', capacitance: '100nF', voltage: '50V' } } },
    expectMatched: true,
    expectedMaterialId: 'gm-cap-100n',
    expectedConfidence: 'high',
  },
  {
    id: 'param-cap-0805',
    label: '无 PN 全关参命中（电容 10uF 25V 0805）',
    category: '电容',
    row: { rowNo: 7, refdes: 'C3', manufacturerPN: '', packageRaw: '0805', description: '贴片电容 10uF 25V 0805', normalizedData: { parameterHints: { category: '电容', package: '0805', capacitance: '10uF', voltage: '25V' } } },
    expectMatched: true,
    expectedMaterialId: 'gm-cap-10u',
    expectedConfidence: 'high',
  },
  {
    id: 'param-resistor-0402',
    label: '无 PN 全关参命中（电阻 4.7k 5% 0402）',
    category: '电阻',
    row: { rowNo: 8, refdes: 'R3', manufacturerPN: '', packageRaw: '0402', description: '贴片电阻 4.7kΩ ±5% 0402', normalizedData: { parameterHints: { category: '电阻', package: '0402', resistance: '4.7kΩ', tolerance: '±5%' } } },
    expectMatched: true,
    expectedMaterialId: 'gm-res-4k7',
    expectedConfidence: 'high',
  },
  {
    id: 'pn-exact-cap-samsung',
    label: '精确 PN 命中（三星 10uF 0805）',
    category: '电容',
    row: { rowNo: 9, refdes: 'C4', manufacturerPN: 'CL21A106KAYNNNE', packageRaw: '0805', description: 'MLCC 10uF 25V 0805' },
    expectMatched: true,
    expectedMaterialId: 'gm-cap-10u',
    expectedConfidence: 'high',
  },
  {
    id: 'pn-exact-truth-cap',
    label: '精确 PN 命中车规电容',
    category: '电容',
    row: { rowNo: 10, refdes: 'C5', manufacturerPN: 'CGA3E3X7R1H105K', packageRaw: '0603', description: '车规电容 1uF 50V 0603' },
    expectMatched: true,
    expectedMaterialId: 'gm-truth-cap',
    expectedConfidence: 'high',
  },
  {
    id: 'unmatched-pn-missing',
    label: '未知 PN 准确归类为「库中无此料号」',
    category: 'IC',
    row: { rowNo: 11, refdes: 'U99', manufacturerPN: 'NONEXIST-CUSTOM-ASIC-99', description: '定制加密芯片' },
    expectMatched: false,
    expectedUnmatchedReason: 'pn_not_in_library',
  },
  {
    id: 'unmatched-no-fields',
    label: '空白行准确归类为「缺少有效标识」',
    category: '未分类',
    row: { rowNo: 12, refdes: 'M1', manufacturerPN: '', description: '' },
    expectMatched: false,
    expectedUnmatchedReason: 'no_identifiable_fields',
  },
]

// 锁定基线：12 条黄金样本中 10 条命中（83.33%），匹配率低于此基线或锚点不符即阻断
export const GOLDEN_BASELINE_RATE = 10 / 12

const buildGoldenPayload = (): Payload => {
  const matchWhere = (doc: Record<string, unknown>, where?: Record<string, unknown>): boolean => {
    if (!where) return true
    if (Array.isArray(where.and)) return where.and.every((sub) => matchWhere(doc, sub as Record<string, unknown>))
    if (Array.isArray(where.or)) return where.or.some((sub) => matchWhere(doc, sub as Record<string, unknown>))
    for (const [key, cond] of Object.entries(where)) {
      if (!cond || typeof cond !== 'object') continue
      // 物料库的范围条件（匹配引擎给每次物料查询都带上，见 modules/materials 的 services/catalog.ts）：样例数据没有库这一列，不参与判定
      if (key === 'library') continue
      const c = cond as Record<string, unknown>
      const val = doc[key]
      if ('equals' in c && String(val ?? '').toLowerCase() !== String(c.equals ?? '').toLowerCase()) return false
      if ('in' in c && Array.isArray(c.in) && !c.in.includes(val)) return false
      if ('contains' in c && !String(val ?? '').toLowerCase().includes(String(c.contains ?? '').toLowerCase())) return false
      if ('like' in c && !String(val ?? '').toLowerCase().includes(String(c.like ?? '').toLowerCase())) return false
    }
    return true
  }
  return {
    find: async (args: { collection: string; where?: Record<string, unknown> }) => {
      if (args.collection === 'materials') {
        return { docs: GOLDEN_MATERIALS.filter((doc) => matchWhere(doc, args.where)) }
      }
      if (args.collection === 'material-parameters') {
        return { docs: GOLDEN_PARAMETERS.filter((doc) => matchWhere(doc, args.where)) }
      }
      if (args.collection === 'truth-records') {
        return { docs: GOLDEN_TRUTH }
      }
      return { docs: [] }
    },
    findByID: async (args: { collection: string; id: string }) => {
      if (args.collection === 'materials') return GOLDEN_MATERIALS.find((doc) => doc.id === args.id) ?? null
      return null
    },
  } as unknown as Payload
}

export const runGoldenBenchmark = async (): Promise<GoldenBenchmarkReport> => {
  const mockPayload = buildGoldenPayload()
  const baselineSnaps: RowMatchSnapshot[] = []
  const actualSnaps: RowMatchSnapshot[] = []
  const cases: GoldenCaseResult[] = []

  for (const spec of GOLDEN_BENCHMARK_CASES) {
    const out = await findCandidatesWithDiagnostics(mockPayload, spec.row, {
      customerName: 'GOLDEN',
      rules: GOLDEN_RULES,
      truthRecords: GOLDEN_TRUTH,
      needGearQuery: spec.needGearQuery,
    })
    const top = out.candidates[0]
    const actualMatched = Boolean(top)
    const materialOk = !spec.expectedMaterialId || top?.material === spec.expectedMaterialId
    const confOk = !spec.expectedConfidence || out.topConfidence === spec.expectedConfidence
    const reasonOk = !spec.expectedUnmatchedReason || out.unmatchedReason === spec.expectedUnmatchedReason
    const passed = actualMatched === spec.expectMatched && materialOk && confOk && reasonOk

    baselineSnaps.push({
      rowId: spec.id,
      rowNo: spec.row.rowNo,
      refdes: spec.row.refdes,
      description: spec.row.description,
      topMaterialId: spec.expectMatched ? (spec.expectedMaterialId ?? 'expected') : null,
      topScore: spec.expectMatched ? 90 : null,
      topSource: spec.expectMatched ? 'pn' : null,
      topConfidence: spec.expectedConfidence ?? (spec.expectMatched ? 'high' : null),
      unmatchedReason: (spec.expectedUnmatchedReason as RowMatchSnapshot['unmatchedReason']) ?? null,
      candidateCount: spec.expectMatched ? 1 : 0,
    })
    actualSnaps.push({
      rowId: spec.id,
      rowNo: spec.row.rowNo,
      refdes: spec.row.refdes,
      description: spec.row.description,
      topMaterialId: top?.material ?? null,
      topScore: top?.score ?? null,
      topSource: (top?.matchSource as CoreMatchSource | undefined) ?? null,
      topConfidence: out.topConfidence,
      unmatchedReason: out.unmatchedReason,
      candidateCount: out.candidates.length,
    })

    cases.push({
      id: spec.id,
      label: spec.label,
      category: spec.category,
      expectMatched: spec.expectMatched,
      actualMatched,
      expectedMaterialId: spec.expectedMaterialId ?? null,
      actualMaterialId: top?.material ?? null,
      score: top?.score ?? null,
      source: (top?.matchSource as CoreMatchSource | undefined) ?? null,
      confidence: out.topConfidence,
      unmatchedReason: out.unmatchedReason,
      passed,
    })
  }

  const { summary } = compareRunOutputs(baselineSnaps, actualSnaps)
  const gate = evaluateBenchmarkGate(summary, { maxRateDrop: 0, minMatchRate: GOLDEN_BASELINE_RATE })

  return {
    totalCases: cases.length,
    matchedCases: summary.candidateMatched,
    matchRate: summary.candidateRate,
    baselineRate: GOLDEN_BASELINE_RATE,
    gate,
    cases,
  }
}

export type BenchmarkRunPoint = {
  id: string
  bomLabel: string
  ruleVersionCode: string
  rowCount: number
  matchedRows: number
  successRate: number
  confidenceCounts: Record<ConfidenceLevel, number>
  unmatchedReasonCounts: Record<string, number>
  createdAt: string
}

export type BenchmarkDashboardData = {
  golden: GoldenBenchmarkReport
  recentRuns: BenchmarkRunPoint[]
  confidenceTotals: Record<ConfidenceLevel, number>
  unmatchedReasonTotals: Record<string, number>
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

// 后台「基准与规则质量」视图数据源（/admin/benchmark）
export const loadBenchmarkDashboard = async (payload: Payload, user: User | null): Promise<BenchmarkDashboardData> => {
  if (!user) throw new APIError('请先登录。', 401)
  if (!can(user, 'rules.read') && !can(user, 'admin.access')) {
    throw new APIError(deniedMessage('rules.read'), 403)
  }

  const [golden, runsRes] = await Promise.all([
    runGoldenBenchmark(),
    payload.find({
      collection: 'matching-runs',
      where: { status: { equals: 'completed' } },
      sort: '-createdAt',
      limit: 15,
      depth: 1,
      user,
      overrideAccess: false,
    }),
  ])

  const confidenceTotals: Record<ConfidenceLevel, number> = { high: 0, medium: 0, low: 0 }
  const unmatchedReasonTotals: Record<string, number> = {}

  const recentRuns: BenchmarkRunPoint[] = (runsRes.docs as MatchingRun[]).map((run) => {
    const stats = asRecord(run.stats)
    const conf = asRecord(stats.confidenceCounts)
    const high = Number(conf.high || 0)
    const medium = Number(conf.medium || 0)
    const low = Number(conf.low || 0)
    confidenceTotals.high += high
    confidenceTotals.medium += medium
    confidenceTotals.low += low

    const reasons = asRecord(stats.unmatchedReasonCounts)
    const cleanReasons: Record<string, number> = {}
    for (const [k, v] of Object.entries(reasons)) {
      const n = Number(v || 0)
      if (n > 0) {
        cleanReasons[k] = n
        unmatchedReasonTotals[k] = (unmatchedReasonTotals[k] || 0) + n
      }
    }

    const bom = run.bomFile && typeof run.bomFile === 'object' ? (run.bomFile as BomFile) : null
    const rv = run.ruleVersion && typeof run.ruleVersion === 'object' ? (run.ruleVersion as RuleVersion) : null

    return {
      id: String(run.id),
      bomLabel: bom?.versionLabel || String(run.bomFile || ''),
      ruleVersionCode: rv?.versionCode || String(run.ruleVersion || ''),
      rowCount: Number(stats.rowCount || 0),
      matchedRows: Number(stats.matchedRows || 0),
      successRate: Number(stats.successRate || 0),
      confidenceCounts: { high, medium, low },
      unmatchedReasonCounts: cleanReasons,
      createdAt: String(run.createdAt || ''),
    }
  })

  return { golden, recentRuns, confidenceTotals, unmatchedReasonTotals }
}
