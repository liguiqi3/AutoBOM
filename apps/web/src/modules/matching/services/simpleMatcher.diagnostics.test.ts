import type { Payload } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { findCandidatesWithDiagnostics } from './simpleMatcher'

// N4-01 / N4-02：simpleMatcher 走 @autobom/core 策略管线后的置信分级、结构化依据与未匹配原因分类
const material = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  materialCode: `D-${id}`,
  manufacturerPN: `MPN-${id}`,
  manufacturer: 'MURATA',
  category: '电容',
  defaultPackage: '0603',
  lifecycleStatus: 'active',
  isActive: true,
  libraryOrder: 1,
  ...extra,
})

const buildPayload = (options: { materials?: ReturnType<typeof material>[]; parameters?: unknown[]; truth?: unknown[] } = {}) =>
  ({
    find: vi.fn(async (args: { collection: string }) => {
      if (args.collection === 'materials') return { docs: options.materials ?? [] }
      if (args.collection === 'material-parameters') return { docs: options.parameters ?? [] }
      if (args.collection === 'truth-records') return { docs: options.truth ?? [] }
      return { docs: [] }
    }),
    findByID: vi.fn(async () => ({})),
  }) as unknown as Payload

describe('findCandidatesWithDiagnostics（N4-02 置信分级、结构化依据与未匹配原因）', () => {
  it('精确 PN 命中返回 high 置信度，并将 confidence 与 evidence 写入 scoreBreakdown', async () => {
    const payload = buildPayload({ materials: [material('exact', { manufacturerPN: 'GRM188R71H104KA93D' })] })
    const result = await findCandidatesWithDiagnostics(payload, {
      manufacturerPN: 'GRM188R71H104KA93D',
      packageRaw: '0603',
      description: '贴片电容 100nF 50V 0603',
      normalizedData: {},
    })
    expect(result.unmatchedReason).toBeNull()
    expect(result.topConfidence).toBe('high')
    expect(result.candidates).toHaveLength(1)
    expect(result.candidates[0].confidence).toBe('high')
    expect(result.candidates[0].evidence?.some((item) => item.kind === 'pn_exact')).toBe(true)
    expect(result.candidates[0].scoreBreakdown?.confidence).toBe('high')
    expect(Array.isArray(result.candidates[0].scoreBreakdown?.evidence)).toBe(true)
  })

  it('无 PN、无足够参数且无描述时归类为 no_identifiable_fields', async () => {
    const payload = buildPayload()
    const result = await findCandidatesWithDiagnostics(payload, {
      manufacturerPN: '',
      description: '',
      normalizedData: { parameterHints: {} },
    })
    expect(result.candidates).toHaveLength(0)
    expect(result.topConfidence).toBeNull()
    expect(result.unmatchedReason).toBe('no_identifiable_fields')
  })

  it('提供了制造商 PN 但物料库无匹配且无回退命中时归类为 pn_not_in_library', async () => {
    const payload = buildPayload()
    const result = await findCandidatesWithDiagnostics(payload, {
      manufacturerPN: 'UNKNOWN-PN-99999',
      description: '未知器件',
      normalizedData: { parameterHints: { category: 'IC' } },
    })
    expect(result.candidates).toHaveLength(0)
    expect(result.unmatchedReason).toBe('pn_not_in_library')
  })

  it('无 PN 且有效参数不足最低关参门槛时归类为 params_insufficient', async () => {
    const payload = buildPayload()
    const result = await findCandidatesWithDiagnostics(payload, {
      manufacturerPN: '',
      description: '贴片电容',
      normalizedData: { parameterHints: { category: '电容', package: '0603' } },
    })
    expect(result.candidates).toHaveLength(0)
    expect(result.unmatchedReason).toBe('params_insufficient')
  })

  it('候选命中但因物料生命周期策略（excludeLifecycle）全被滤掉时归类为 filtered_by_lifecycle', async () => {
    const payload = buildPayload({
      materials: [material('eol', { manufacturerPN: 'EOL-PART-1', lifecycleStatus: 'eol' })],
    })
    const result = await findCandidatesWithDiagnostics(
      payload,
      { manufacturerPN: 'EOL-PART-1', description: 'EOL 料件', normalizedData: {} },
      { policy: { version: 1, excludeLifecycle: ['eol'] } },
    )
    expect(result.candidates).toHaveLength(0)
    expect(result.unmatchedReason).toBe('filtered_by_lifecycle')
  })

  it('候选命中但低于方案 minScore 门槛时归类为 filtered_by_min_score', async () => {
    const payload = buildPayload({
      materials: [material('low', { manufacturerPN: 'PART-LOW-1' })],
    })
    const result = await findCandidatesWithDiagnostics(
      payload,
      { manufacturerPN: 'PART-LOW-1', description: '电阻', normalizedData: {} },
      { policy: { version: 1, pnExactScore: 70, minScore: 90, disabled: ['parameter', 'descriptor', 'gear'] } },
    )
    expect(result.candidates).toHaveLength(0)
    expect(result.unmatchedReason).toBe('filtered_by_min_score')
  })

  it('对应策略被方案禁用（例如禁用 PN 策略且仅有 PN）时归类为 strategy_disabled', async () => {
    const payload = buildPayload({ materials: [material('exact', { manufacturerPN: 'DISABLED-PN-1' })] })
    const result = await findCandidatesWithDiagnostics(
      payload,
      { manufacturerPN: 'DISABLED-PN-1', description: '', normalizedData: {} },
      { policy: { version: 1, disabled: ['pn', 'parameter', 'descriptor', 'gear'] } },
    )
    expect(result.candidates).toHaveLength(0)
    expect(result.unmatchedReason).toBe('strategy_disabled')
  })
})
