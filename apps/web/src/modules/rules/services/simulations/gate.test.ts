import { describe, expect, it } from 'vitest'

import { type Translator, translatorFor } from '@/i18n/language'

import type { GateSimulation, PublishGateSettings, PublishGateVerdict } from './gate'
import { decidePublishGate, describeGateProblem, toGateSettings } from './gate'

// 发布门槛的判定（纯函数）：门槛没开不拦；开了之后只认「算数」的那一份仿真——
// 覆盖当前规则、比的基线是此刻运行采用的版本、（设了固定样本清单时）用清单做的；最后看匹配率降没降过线

const settings = (overrides: Partial<PublishGateSettings> = {}): PublishGateSettings => ({ enabled: true, maxRateDrop: 0, presetBomIds: [], ...overrides })
const simulation = (overrides: Partial<GateSimulation> = {}): GateSimulation => ({
  id: 'sim-1',
  sampleSource: 'custom',
  rulesFingerprint: 'fp',
  baselineVersionId: 'live',
  rowCount: 10,
  baselineRate: 0.8,
  candidateRate: 0.8,
  lostCount: 0,
  changedCount: 0,
  ...overrides,
})
const input = (overrides: Partial<Parameters<typeof decidePublishGate>[0]> = {}) => ({
  settings: settings(),
  fingerprint: 'fp',
  activeVersionId: 'live',
  simulations: [simulation()],
  ...overrides,
})

describe('发布门槛的判定', () => {
  it('门槛没开：不拦，也不要求有仿真', () => {
    expect(decidePublishGate(input({ settings: settings({ enabled: false }), simulations: [] }))).toEqual({ ok: true, simulationId: null })
  })

  it('没有仿真、仿真之后规则改过、一行都没比较到：都算没有算数的仿真', () => {
    expect(decidePublishGate(input({ simulations: [] }))).toEqual({ ok: false, code: 'missing', simulation: null })
    expect(decidePublishGate(input({ simulations: [simulation({ rulesFingerprint: 'old' })] }))).toEqual({
      ok: false,
      code: 'missing',
      simulation: simulation({ rulesFingerprint: 'old' }),
    })
    expect(decidePublishGate(input({ simulations: [simulation({ rowCount: 0 })] }))).toMatchObject({ ok: false, code: 'missing' })
  })

  it('仿真比的基线已不是运行采用的版本：要重新仿真；两边都没有已发布版本时算对得上', () => {
    expect(decidePublishGate(input({ activeVersionId: 'other' }))).toMatchObject({ ok: false, code: 'baseline_changed' })
    expect(decidePublishGate(input({ activeVersionId: null, simulations: [simulation({ baselineVersionId: null })] }))).toEqual({ ok: true, simulationId: 'sim-1' })
  })

  it('匹配率降得比允许的多：拦；正好等于允许的幅度不拦', () => {
    expect(decidePublishGate(input({ simulations: [simulation({ baselineRate: 0.9, candidateRate: 0.85 })] }))).toMatchObject({ ok: false, code: 'rate_drop' })
    expect(decidePublishGate(input({ settings: settings({ maxRateDrop: 0.05 }), simulations: [simulation({ baselineRate: 0.9, candidateRate: 0.85 })] }))).toEqual({
      ok: true,
      simulationId: 'sim-1',
    })
    // 匹配率上升或不变不拦
    expect(decidePublishGate(input({ simulations: [simulation({ baselineRate: 0.7, candidateRate: 0.9 })] }))).toEqual({ ok: true, simulationId: 'sim-1' })
    // 浮点误差不算下降：0.9 − 0.7 在计算机里比 0.2 大一点点，允许 20 个百分点时正好降 20 个百分点不拦
    expect(decidePublishGate(input({ settings: settings({ maxRateDrop: 0.2 }), simulations: [simulation({ baselineRate: 0.9, candidateRate: 0.7 })] }))).toEqual({
      ok: true,
      simulationId: 'sim-1',
    })
    expect(decidePublishGate(input({ settings: settings({ maxRateDrop: 0.19 }), simulations: [simulation({ baselineRate: 0.9, candidateRate: 0.7 })] }))).toMatchObject({
      ok: false,
      code: 'rate_drop',
    })
  })

  it('有多份仿真时只看排在最前面的那一份（调用方按新的在前传入）：它过不了线，后面的再好也不算', () => {
    const older = simulation({ id: 'sim-old', baselineRate: 0.9, candidateRate: 0.9 })
    const newest = simulation({ id: 'sim-new', baselineRate: 0.9, candidateRate: 0.5 })
    expect(decidePublishGate(input({ simulations: [newest, older] }))).toMatchObject({ ok: false, code: 'rate_drop', simulation: { id: 'sim-new' } })
    // 排在前面的一份过了线就过，不往回追究更早的那份
    expect(decidePublishGate(input({ simulations: [older, newest] }))).toEqual({ ok: true, simulationId: 'sim-old' })
  })

  it('设了固定样本清单：只认用清单做的仿真，别的来源的仿真（哪怕更新、哪怕更差）不参与', () => {
    const preset = settings({ presetBomIds: ['bom-1'] })
    // 最新的一份是自选的，过不了线；清单做的那份更早、没有下降：按清单的那份算，过
    const verdict = decidePublishGate(
      input({ settings: preset, simulations: [simulation({ id: 'custom-2', candidateRate: 0.1 }), simulation({ id: 'preset-1', sampleSource: 'preset' })] }),
    )
    expect(verdict).toEqual({ ok: true, simulationId: 'preset-1' })
    // 只有自选的仿真：等于没有算数的仿真
    expect(decidePublishGate(input({ settings: preset, simulations: [simulation({ id: 'custom-2' })] }))).toMatchObject({ ok: false, code: 'missing' })
    // 清单做的那份最新但已过时（之后改过规则）：不往回认更早的清单仿真
    const stalePreset = simulation({ id: 'preset-new', sampleSource: 'preset', rulesFingerprint: 'before-edit' })
    const olderPreset = simulation({ id: 'preset-old', sampleSource: 'preset' })
    expect(decidePublishGate(input({ settings: preset, simulations: [stalePreset, olderPreset] }))).toEqual({ ok: false, code: 'missing', simulation: stalePreset })
  })
})

describe('没过门槛的原因', () => {
  // 记下取词时传进去的参数：数字都在参数里，文案由词典负责
  const recorder = () => {
    const calls: { key: string; params?: Record<string, string | number> }[] = []
    const t: Translator = (key, params) => {
      calls.push({ key, params })
      return key
    }
    return { calls, t }
  }
  const drop: PublishGateVerdict = {
    ok: false,
    code: 'rate_drop',
    simulation: simulation({ baselineRate: 0.8523, candidateRate: 0.8011, lostCount: 12, changedCount: 30 }),
  }

  it('匹配率下降：带上两边的匹配率、下降与允许的百分点（取整）、丢失命中与首选变化的行数', () => {
    const first = recorder()
    describeGateProblem(drop, settings({ maxRateDrop: 0.02 }), first.t)
    expect(first.calls).toEqual([
      {
        key: 'adm.ver.gate.rateDrop',
        // 匹配率存的是 0–1 的数，写给人看时换成百分数、保留两位小数
        params: { baseline: '85.23', draft: '80.11', drop: '5.12', allowed: '2', lost: 12, changed: 30 },
      },
    ])
    // 允许的幅度换算后不是整数时取整：与系统设置那一项的写法一致
    const rounded = recorder()
    describeGateProblem(drop, settings({ maxRateDrop: 0.025 }), rounded.t)
    expect(rounded.calls[0].params?.allowed).toBe('3')
  })

  it('按中文与英文写出来时，数字落在文案里，没有留下占位符', () => {
    const zh = describeGateProblem(drop, settings({ maxRateDrop: 0.02 }), translatorFor('zh'))
    expect(zh).toContain('基线 85.23% → 草稿 80.11%')
    expect(zh).toContain('下降 5.12 个百分点，超过允许的 2 个百分点')
    expect(zh).toContain('丢失命中 12 行、首选变化 30 行')
    const en = describeGateProblem(drop, settings({ maxRateDrop: 0.02 }), translatorFor('en'))
    expect(en).toContain('baseline 85.23% → draft 80.11%')
    expect(en.includes('{')).toBe(false)
  })

  it('没有算数的仿真：按有没有固定样本清单取两种说法；基线变了是另一种；这几种不带数字', () => {
    const missing: PublishGateVerdict = { ok: false, code: 'missing', simulation: null }
    const baselineChanged: PublishGateVerdict = { ok: false, code: 'baseline_changed', simulation: simulation() }
    const { calls, t } = recorder()
    describeGateProblem(missing, settings(), t)
    describeGateProblem(missing, settings({ presetBomIds: ['bom-1'] }), t)
    describeGateProblem(baselineChanged, settings(), t)
    expect(calls).toEqual([
      { key: 'adm.ver.gate.missing', params: undefined },
      { key: 'adm.ver.gate.missingPreset', params: undefined },
      { key: 'adm.ver.gate.baselineChanged', params: undefined },
    ])
  })
})

describe('系统设置换算成门槛用的设置', () => {
  it('允许的下降从整数百分点换成比例；开关与固定样本清单照搬', () => {
    expect(toGateSettings({ ruleSimulationGateEnabled: true, ruleSimulationMaxRateDrop: 20, ruleSimulationSampleBomIds: ['bom-1'] })).toEqual({
      enabled: true,
      maxRateDrop: 0.2,
      presetBomIds: ['bom-1'],
    })
    expect(toGateSettings({ ruleSimulationGateEnabled: false, ruleSimulationMaxRateDrop: 0, ruleSimulationSampleBomIds: [] })).toEqual({
      enabled: false,
      maxRateDrop: 0,
      presetBomIds: [],
    })
  })

  it('换算出来的设置直接交给判定：设置里允许 20 个百分点时，下降 20 个百分点不拦、下降 21 个百分点拦', () => {
    const settings = toGateSettings({ ruleSimulationGateEnabled: true, ruleSimulationMaxRateDrop: 20, ruleSimulationSampleBomIds: [] })
    expect(decidePublishGate({ settings, fingerprint: 'fp', activeVersionId: 'live', simulations: [simulation({ baselineRate: 0.9, candidateRate: 0.7 })] })).toEqual({
      ok: true,
      simulationId: 'sim-1',
    })
    expect(decidePublishGate({ settings, fingerprint: 'fp', activeVersionId: 'live', simulations: [simulation({ baselineRate: 0.9, candidateRate: 0.69 })] })).toMatchObject({
      ok: false,
      code: 'rate_drop',
    })
  })
})
