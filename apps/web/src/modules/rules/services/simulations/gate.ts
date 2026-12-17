import type { Translator } from '@/i18n/language'
import type { SystemSettingsValues } from '@/lib/settings'

// 发布门槛的判定（纯函数，不查库；查库的部分在 simulation.ts 的 evaluatePublishGate）。
// 系统设置里打开门槛之后，草稿要发布，必须有一份「算数」的仿真记录，且匹配率没有下降超过允许的幅度。
// 越过门槛（带原因）不在这里判：判定只说「过没过」，越不越过由发布的那一步决定，并写审计

export type PublishGateSettings = {
  enabled: boolean
  // 允许的匹配率下降，0–1（0.02 = 2 个百分点）
  maxRateDrop: number
  // 系统设置里的固定样本清单；非空时只有用这份清单做的仿真才算数
  presetBomIds: readonly string[]
}

// 系统设置换算成门槛用的设置。允许的下降在系统设置里是整数百分点，这里换成 0–1 的比例；
// 仿真跑完得出的「门槛结论」与发布时的判定都从这里取，两处不会一个按百分点、一个按比例
export const toGateSettings = (settings: Pick<SystemSettingsValues, 'ruleSimulationGateEnabled' | 'ruleSimulationMaxRateDrop' | 'ruleSimulationSampleBomIds'>): PublishGateSettings => ({
  enabled: settings.ruleSimulationGateEnabled,
  maxRateDrop: settings.ruleSimulationMaxRateDrop / 100,
  presetBomIds: settings.ruleSimulationSampleBomIds,
})

export type GateSimulation = {
  id: string
  sampleSource: string
  rulesFingerprint: string
  baselineVersionId: string | null
  rowCount: number
  // 0–1
  baselineRate: number
  candidateRate: number
  lostCount: number
  changedCount: number
}

export type PublishGateVerdict =
  | { ok: true; simulationId: string | null }
  // missing：没有算数的仿真（没做过、仿真之后规则改过、或一行都没比较到）；baseline_changed：仿真比的基线已不是运行采用的版本；
  // rate_drop：匹配率下降超过了允许的幅度
  | { ok: false; code: 'missing' | 'baseline_changed' | 'rate_drop'; simulation: GateSimulation | null }

export const decidePublishGate = (input: {
  settings: PublishGateSettings
  // 草稿此刻的规则指纹
  fingerprint: string
  // 此刻运行采用的版本（最新已发布的那个；没有已发布版本时是 null）
  activeVersionId: string | null
  // 这个草稿已完成的仿真，新的在前
  simulations: GateSimulation[]
}): PublishGateVerdict => {
  const { settings } = input
  // 门槛没开：仿真只是参考，不拦发布
  if (!settings.enabled) return { ok: true, simulationId: null }
  const usePreset = settings.presetBomIds.length > 0
  const latest = input.simulations.find((simulation) => !usePreset || simulation.sampleSource === 'preset')
  if (!latest || latest.rowCount === 0 || latest.rulesFingerprint !== input.fingerprint) return { ok: false, code: 'missing', simulation: latest ?? null }
  if ((latest.baselineVersionId ?? null) !== (input.activeVersionId ?? null)) return { ok: false, code: 'baseline_changed', simulation: latest }
  if (latest.baselineRate - latest.candidateRate > settings.maxRateDrop + 1e-9) return { ok: false, code: 'rate_drop', simulation: latest }
  return { ok: true, simulationId: latest.id }
}

const percent = (rate: number) => (rate * 100).toFixed(2)

// 没过门槛时写给操作人看的原因。带数字的那一条的中文写法要与 i18n/apiMessages 里的正则对得上：
// 经应用自己的接口发布时，钩子跑在本地调用里、按默认语言抛出，接口这一层再按请求语言查表
export const describeGateProblem = (verdict: Extract<PublishGateVerdict, { ok: false }>, settings: PublishGateSettings, t: Translator): string => {
  if (verdict.code === 'rate_drop' && verdict.simulation) {
    const simulation = verdict.simulation
    return t('adm.ver.gate.rateDrop', {
      baseline: percent(simulation.baselineRate),
      draft: percent(simulation.candidateRate),
      drop: percent(simulation.baselineRate - simulation.candidateRate),
      allowed: String(Math.round(settings.maxRateDrop * 100)),
      lost: simulation.lostCount,
      changed: simulation.changedCount,
    })
  }
  if (verdict.code === 'baseline_changed') return t('adm.ver.gate.baselineChanged')
  return t(settings.presetBomIds.length > 0 ? 'adm.ver.gate.missingPreset' : 'adm.ver.gate.missing')
}
