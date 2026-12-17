'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useMemo, useState } from 'react'

import { ResizableTable } from '@/components/ResizableTable'
import { translateOr } from '@/i18n/bilingual'
import { countText, translate } from '@/i18n/dictionaries'
import { clauseSeparator } from '@/i18n/format'
import { useLocale, useT } from '@/i18n/I18nProvider'
import {
  MATCHING_STRATEGIES,
  MATCHING_STRATEGY_LABELS,
  emptyMatchingPolicy,
  isEmptyMatchingPolicy,
  matchingPolicySchema,
  resolveMatchingPolicy,
  type MatchingPolicy,
  type MatchingProfileView,
  type MatchingStrategy,
  type TrialRunResult,
} from '@/modules/matching/client'

type CustomerOption = { id: string; name: string }
type BomOption = { id: string; label: string; customerName: string }
// 数值项 / 布尔项的键：显式列出（MatchingPolicy 的字段都是可选的，映射类型在 undefined 上推不准）
type NumericKey =
  | 'candidateLimit'
  | 'minScore'
  | 'pnExactScore'
  | 'pnFuzzyThreshold'
  | 'pnFuzzyScanLimit'
  | 'parameterBaseScore'
  | 'parameterPerMatch'
  | 'parameterCategoryBonus'
  | 'parameterMaxScore'
  | 'parameterMinMatched'
  | 'packageBonus'
  | 'ruleBonus'
  | 'truthBoost'
  | 'truthDemotion'
  | 'truthExpectedScore'
  | 'gearBaseScore'
  | 'gearPackageBonus'
  | 'descriptorBaseScore'
  | 'descriptorLimit'
  | 'preferredManufacturerBonus'
type BooleanKey = 'pnFuzzyEnabled' | 'gearEnabled' | 'descriptorEnabled' | 'onlyActiveMaterials'
// 能调顺序的主候选（回退策略只看开关）
type MainStrategy = Extract<MatchingStrategy, 'truth' | 'pn' | 'parameter'>
const MAIN_STRATEGIES: readonly MainStrategy[] = ['truth', 'pn', 'parameter']

// 数值项按分组排列；每一项留空就是系统默认（占位符显示默认值）
const NUMERIC_GROUPS: Array<{ key: string; keys: NumericKey[] }> = [
  { key: 'candidates', keys: ['candidateLimit', 'minScore'] },
  { key: 'pn', keys: ['pnExactScore', 'pnFuzzyThreshold', 'pnFuzzyScanLimit'] },
  { key: 'parameter', keys: ['parameterBaseScore', 'parameterPerMatch', 'parameterCategoryBonus', 'parameterMaxScore', 'parameterMinMatched'] },
  { key: 'post', keys: ['packageBonus', 'ruleBonus', 'truthBoost', 'truthDemotion', 'truthExpectedScore'] },
  { key: 'fallback', keys: ['gearBaseScore', 'gearPackageBonus', 'descriptorBaseScore', 'descriptorLimit'] },
  { key: 'material', keys: ['preferredManufacturerBonus'] },
]
const BOOLEAN_KEYS: BooleanKey[] = ['pnFuzzyEnabled', 'gearEnabled', 'descriptorEnabled', 'onlyActiveMaterials']
const LIFECYCLE = ['active', 'trial', 'eol', 'unknown'] as const

export const MatchingProfileEditor = ({
  mode,
  profileId,
  initial,
  customers,
  boms,
  canWrite,
  canWriteGlobal,
}: {
  mode: 'create' | 'edit'
  profileId?: string
  initial: { name: string; customerId: string | null; description: string; isDefault: boolean; status: 'active' | 'archived'; policy: MatchingPolicy }
  customers: CustomerOption[]
  boms: BomOption[]
  canWrite: boolean
  canWriteGlobal: boolean
}) => {
  const router = useRouter()
  const locale = useLocale()
  const t = useT()
  // 试跑对比表里策略用全称，在词典里（mp.trial.strategy.*）；词典里没有时退回方案定义自带的中英叫法
  const strategyLabel = (strategy: MatchingStrategy) =>
    translateOr(locale, `mp.trial.strategy.${strategy}`, MATCHING_STRATEGY_LABELS[strategy].zh, MATCHING_STRATEGY_LABELS[strategy].en)

  const [name, setName] = useState(initial.name)
  const [customerId, setCustomerId] = useState(initial.customerId ?? '')
  const [description, setDescription] = useState(initial.description)
  const [isDefault, setIsDefault] = useState(initial.isDefault)
  const [status, setStatus] = useState(initial.status)
  const [policy, setPolicy] = useState<MatchingPolicy>(initial.policy)
  const [saving, setSaving] = useState(false)
  const [saveMessage, setSaveMessage] = useState('')
  const [saveError, setSaveError] = useState('')

  const readOnly = !canWrite
  const resolved = useMemo(() => resolveMatchingPolicy(policy), [policy])
  const tunedCount = useMemo(() => {
    const defaults = resolveMatchingPolicy(emptyMatchingPolicy())
    return (Object.keys(defaults) as Array<keyof MatchingPolicy>).filter((key) => key !== 'version' && JSON.stringify(resolved[key]) !== JSON.stringify(defaults[key])).length
  }, [resolved])

  const patchPolicy = useCallback((patch: Partial<MatchingPolicy>) => setPolicy((prev) => ({ ...prev, ...patch, version: 1 })), [])

  // 数值项：输入框按字符串受控，留空 = 删掉这一项（回到默认）；非法输入不写进去
  const [numericDrafts, setNumericDrafts] = useState<Partial<Record<NumericKey, string>>>({})
  const setNumeric = (key: NumericKey, raw: string) => {
    setNumericDrafts((prev) => ({ ...prev, [key]: raw }))
    if (raw.trim() === '') {
      setPolicy((prev) => {
        const next = { ...prev, version: 1 as const }
        delete next[key]
        return next
      })
      return
    }
    const value = Number(raw)
    if (!Number.isFinite(value)) return
    patchPolicy({ [key]: value } as Partial<MatchingPolicy>)
  }
  const numericValue = (key: NumericKey) => numericDrafts[key] ?? (policy[key] !== undefined ? String(policy[key]) : '')
  const numericDefault = (key: NumericKey) => String(resolveMatchingPolicy(emptyMatchingPolicy())[key])

  const [preferredText, setPreferredText] = useState((initial.policy.preferredManufacturers ?? []).join('\n'))
  const setPreferred = (raw: string) => {
    setPreferredText(raw)
    const list = raw
      .split('\n')
      .map((item) => item.trim())
      .filter(Boolean)
    patchPolicy({ preferredManufacturers: list.length > 0 ? list : undefined })
  }

  // 主候选顺序：上下箭头调，禁用的从顺序里去掉（只对主候选开放；回退策略没有顺序）
  const order = resolved.order
  const moveStrategy = (strategy: MainStrategy, delta: -1 | 1) => {
    const index = order.indexOf(strategy)
    const target = index + delta
    if (index < 0 || target < 0 || target >= order.length) return
    const next = [...order]
    next.splice(index, 1)
    next.splice(target, 0, strategy)
    patchPolicy({ order: next })
  }
  const toggleDisabled = (strategy: MatchingStrategy) => {
    const disabled = policy.disabled ?? []
    patchPolicy({ disabled: disabled.includes(strategy) ? disabled.filter((item) => item !== strategy) : [...disabled, strategy] })
  }
  const isDisabled = (strategy: MatchingStrategy) => (policy.disabled ?? []).includes(strategy)
  const toggleLifecycle = (value: (typeof LIFECYCLE)[number]) => {
    const list = policy.excludeLifecycle ?? []
    patchPolicy({ excludeLifecycle: list.includes(value) ? list.filter((item) => item !== value) : [...list, value] })
  }

  // ── 试跑对比 ──
  const [trialBomId, setTrialBomId] = useState('')
  const [trial, setTrial] = useState<TrialRunResult & { baselineResolved?: MatchingPolicy; trialResolved?: MatchingPolicy } | null>(null)
  const [trialBusy, setTrialBusy] = useState(false)
  const [trialError, setTrialError] = useState('')
  const [trialOnlyChanged, setTrialOnlyChanged] = useState(true)
  const runTrial = useCallback(async () => {
    if (!trialBomId) return
    setTrialBusy(true)
    setTrialError('')
    try {
      const res = await fetch('/api/matching-profiles/trial', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bomFileId: trialBomId, policy }),
      })
      const data = (await res.json().catch(() => ({}))) as { trial?: TrialRunResult; message?: string }
      if (!res.ok || !data.trial) throw new Error(data.message || `HTTP ${res.status}`)
      setTrial(data.trial)
    } catch (err) {
      // 回调里按语言取词用 translate(locale, …)：locale 是稳定的字符串，t 每次渲染都是新函数、放不进依赖
      setTrialError(err instanceof Error ? err.message : translate(locale, 'ed.trialFailed'))
    } finally {
      setTrialBusy(false)
    }
  }, [trialBomId, policy, locale])

  // 切换 BOM 时在事件里直接清掉上一次的结果（不用 effect：避免同步 setState 触发级联渲染），避免拿旧结果对比新方案
  const chooseTrialBom = (id: string) => {
    setTrialBomId(id)
    setTrial(null)
  }

  const handleSave = async () => {
    setSaving(true)
    setSaveError('')
    setSaveMessage('')
    try {
      const url = mode === 'create' ? '/api/matching-profiles' : `/api/matching-profiles/${profileId}`
      const res = await fetch(url, {
        method: mode === 'create' ? 'POST' : 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, customerId: customerId || null, description, isDefault, status, policy }),
      })
      const data = (await res.json().catch(() => ({}))) as { profile?: MatchingProfileView; message?: string }
      if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`)
      setSaveMessage(t('mp.saved'))
      if (mode === 'create' && data.profile?.id) router.push(`/matching-profiles/${data.profile.id}`)
      router.refresh()
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : t('ed.saveFailed'))
    } finally {
      setSaving(false)
    }
  }

  const candidateText = (candidates: TrialRunResult['rows'][number]['baseline']) =>
    candidates.length === 0 ? t('mp.trial.none') : candidates.map((candidate) => `${trial?.materialNames[candidate.material] || candidate.material.slice(0, 8)} (${candidate.score})`).join(clauseSeparator(locale))
  const shownRows = trial ? (trialOnlyChanged ? trial.rows.filter((row) => row.changed) : trial.rows) : []

  return (
    <div className="page-stack">
      <div className="page-head">
        <div>
          <Link className="muted" href="/matching-profiles" style={{ fontSize: 13 }}>
            {t('mp.back')}
          </Link>
          <h1 style={{ marginTop: 4 }}>{name.trim() || t('mp.new')}</h1>
        </div>
        <div className="inline-actions">
          {tunedCount > 0 && (
            <span className="badge info" data-testid="mp-tuned-count">
              {t('mp.col.tuned')} {tunedCount}
            </span>
          )}
          {!readOnly && (
            <button className="button primary" data-testid="mp-save" disabled={saving} onClick={() => void handleSave()} type="button">
              {saving ? t('mp.saving') : t('mp.save')}
            </button>
          )}
        </div>
      </div>
      {readOnly && <p className="muted">{t('mp.readOnlyHint')}</p>}
      {saveMessage && (
        <div className="panel" data-testid="mp-save-ok" style={{ borderLeft: '3px solid var(--ok)', padding: '10px 14px' }}>
          {saveMessage}
        </div>
      )}
      {saveError && (
        <div className="panel" role="alert" style={{ borderLeft: '3px solid var(--danger)', color: 'var(--danger)', padding: '10px 14px' }}>
          {saveError}
        </div>
      )}

      {/* 1. 基本信息 */}
      <section className="panel">
        <h3>{t('mp.section.basic')}</h3>
        <div className="et-basic-grid">
          <div className="field">
            <label htmlFor="mp-name">{t('mp.col.name')} *</label>
            <input data-testid="mp-name" disabled={readOnly} id="mp-name" maxLength={80} onChange={(e) => setName(e.target.value)} value={name} />
          </div>
          <div className="field">
            <label htmlFor="mp-customer">{t('mp.field.customer')}</label>
            <select data-testid="mp-customer" disabled={readOnly} id="mp-customer" onChange={(e) => setCustomerId(e.target.value)} value={customerId}>
              {canWriteGlobal && <option value="">{t('mp.scopeGlobal')}</option>}
              {customers.map((customer) => (
                <option key={customer.id} value={customer.id}>
                  {customer.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="mp-status">{t('field.status')}</label>
            <select disabled={readOnly} id="mp-status" onChange={(e) => setStatus(e.target.value as 'active' | 'archived')} value={status}>
              <option value="active">{t('ed.statusActive')}</option>
              <option value="archived">{t('ed.statusArchived')}</option>
            </select>
          </div>
          <div className="field" style={{ gridColumn: '1 / -1' }}>
            <label htmlFor="mp-desc">{t('ed.purpose')}</label>
            <input disabled={readOnly} id="mp-desc" maxLength={500} onChange={(e) => setDescription(e.target.value)} value={description} />
          </div>
        </div>
        <label className="et-check" style={{ marginTop: 10 }}>
          <input checked={isDefault} data-testid="mp-default" disabled={readOnly} onChange={(e) => setIsDefault(e.target.checked)} type="checkbox" />
          {t('mp.defaultLabel')}
        </label>
      </section>

      {/* 2. 策略开关与顺序 */}
      <section className="panel">
        <h3>{t('mp.section.strategies')}</h3>
        <ResizableTable storageKey="matching-profiles.editor.strategies">
          <table className="et-col-table">
            <thead>
              <tr>
                        <th style={{ minWidth: 180 }}>{t('mp.col.strategy')}</th>
                        <th style={{ width: 110 }}>{t('mp.col.enabled')}</th>
                        <th style={{ width: 110 }}>{t('mp.col.order')}</th>
                        <th className="muted">{t('field.description')}</th>
              </tr>
            </thead>
            <tbody>
              {MATCHING_STRATEGIES.map((strategy) => {
                const fallback = strategy === 'gear' || strategy === 'descriptor'
                const switchKey = (strategy === 'gear' ? 'gearEnabled' : strategy === 'descriptor' ? 'descriptorEnabled' : null) as BooleanKey | null
                const enabled = fallback ? Boolean(resolved[switchKey as BooleanKey]) && !isDisabled(strategy) : !isDisabled(strategy)
                const position = MAIN_STRATEGIES.includes(strategy as MainStrategy) ? order.indexOf(strategy as MainStrategy) : -1
                return (
                  <tr data-testid={`mp-strategy-${strategy}`} key={strategy}>
                    <td>{strategyLabel(strategy)}</td>
                    <td>
                      <input
                        checked={enabled}
                        data-testid={`mp-strategy-${strategy}-enabled`}
                        disabled={readOnly}
                        onChange={() => (switchKey ? patchPolicy({ [switchKey]: !enabled } as Partial<MatchingPolicy>) : toggleDisabled(strategy))}
                        type="checkbox"
                      />
                    </td>
                    <td>
                      {fallback ? (
                        <span className="muted" style={{ fontSize: 12 }}>
                          {t('mp.fallbackShort')}
                        </span>
                      ) : (
                        <span className="inline-actions" style={{ gap: 2 }}>
                          <button
                            className="button sm"
                            disabled={readOnly || position <= 0}
                            onClick={() => moveStrategy(strategy as MainStrategy, -1)}
                            type="button"
                          >
                            ↑
                          </button>
                          <span className="muted" style={{ minWidth: 14, textAlign: 'center' }}>
                            {position + 1}
                          </span>
                          <button
                            className="button sm"
                            disabled={readOnly || position < 0 || position >= order.length - 1}
                            onClick={() => moveStrategy(strategy as MainStrategy, 1)}
                            type="button"
                          >
                            ↓
                          </button>
                        </span>
                      )}
                    </td>
                    <td className="muted" style={{ fontSize: 12 }}>
                      {strategy === 'truth' && t('mp.hint.truth')}
                      {strategy === 'pn' && t('mp.hint.pn')}
                      {strategy === 'parameter' && t('mp.hint.parameter')}
                      {strategy === 'gear' && t('mp.hint.gear')}
                      {strategy === 'descriptor' && t('mp.hint.descriptor')}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </ResizableTable>
      </section>

      {/* 3. 分值与阈值 */}
      <section className="panel">
        <h3>{t('mp.section.scoring')}</h3>
        {NUMERIC_GROUPS.map((group) => (
          <div key={group.key} style={{ marginTop: 12 }}>
            <div className="muted" data-testid={`mp-numeric-${group.key}`} style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
              {t(`mp.group.${group.key}`)}
            </div>
            <div className="et-basic-grid" style={{ marginTop: 0 }}>
              {group.keys.map((key) => (
                <div className="field" key={key}>
                  <label htmlFor={`mp-num-${key}`}>{t(`mp.field.${key}`)}</label>
                  <input
                    data-testid={`mp-num-${key}`}
                    disabled={readOnly}
                    id={`mp-num-${key}`}
                    max={100}
                    min={key === 'pnFuzzyThreshold' ? 0.5 : 0}
                    onChange={(e) => setNumeric(key, e.target.value)}
                    placeholder={numericDefault(key)}
                    step={key === 'pnFuzzyThreshold' ? 0.01 : 1}
                    type="number"
                    value={numericValue(key)}
                  />
                </div>
              ))}
            </div>
          </div>
        ))}
        <div className="et-check-row">
          {BOOLEAN_KEYS.map((key) => (
            <label className="et-check" key={key}>
              <input checked={Boolean(resolved[key])} data-testid={`mp-bool-${key}`} disabled={readOnly} onChange={(e) => patchPolicy({ [key]: e.target.checked } as Partial<MatchingPolicy>)} type="checkbox" />
              {t(`mp.field.${key}`)}
            </label>
          ))}
        </div>
      </section>

      {/* 4. 物料过滤与优选 */}
      <section className="panel">
        <h3>{t('mp.section.materials')}</h3>
        <div className="et-check-row" style={{ marginTop: 4 }}>
          <span className="muted" style={{ fontSize: 12 }}>
            {t('mp.field.excludeLifecycle')}：
          </span>
          {LIFECYCLE.map((value) => (
            <label className="et-check" key={value}>
              <input checked={(policy.excludeLifecycle ?? []).includes(value)} data-testid={`mp-lifecycle-${value}`} disabled={readOnly} onChange={() => toggleLifecycle(value)} type="checkbox" />
              {t(`mp.lifecycle.${value}`)}
            </label>
          ))}
        </div>
        <div className="et-basic-grid" style={{ marginTop: 10 }}>
          <div className="field">
            <label htmlFor="mp-preferred">{t('mp.field.preferredManufacturers')}</label>
            <textarea data-testid="mp-preferred" disabled={readOnly} id="mp-preferred" onChange={(e) => setPreferred(e.target.value)} rows={4} value={preferredText} />
          </div>
        </div>
      </section>

      {/* 5. 试跑对比 */}
      <section className="panel" data-testid="mp-trial-panel">
        <div className="et-list-bar">
          <div>
            <h3 style={{ margin: 0 }}>{t('mp.section.trial')}</h3>
            <p className="muted" style={{ margin: '4px 0 0', fontSize: 12 }}>
              {t('mp.trial.hint')}
            </p>
          </div>
          <div className="inline-actions">
            <select aria-label={t('mp.trial.pickBom')} data-testid="mp-trial-bom" onChange={(e) => chooseTrialBom(e.target.value)} value={trialBomId}>
              <option value="">{t('mp.trial.pickBom')}</option>
              {boms.map((bom) => (
                <option key={bom.id} value={bom.id}>
                  {bom.label}（{bom.customerName}）
                </option>
              ))}
            </select>
            <button className="button sm primary" data-testid="mp-trial-run" disabled={!trialBomId || trialBusy} onClick={() => void runTrial()} type="button">
              {trialBusy ? t('mp.trial.running') : t('mp.trial.run')}
            </button>
          </div>
        </div>
        {trialError && (
          <p className="ap-error" role="alert">
            {trialError}
          </p>
        )}
        {trial && (
          <>
            <p className="muted" data-testid="mp-trial-summary" style={{ fontSize: 13 }}>
              {countText(locale, 'mp.trial.summary', trial.rowCount, {
                changed: trial.changedRows,
                lost: trial.lostRows,
                gained: trial.gainedRows,
                baseline: trial.baselineMatched,
                trial: trial.trialMatched,
              })}
              <span className="muted" style={{ marginLeft: 8 }}>
                {t('mp.trial.baseline').replace('{source}', t('mp.trial.baselineDefault'))}
              </span>
            </p>
            {trial.changedRows === 0 ? (
              <p className="muted" data-testid="mp-trial-nochange">
                {t('mp.trial.noChange')}
              </p>
            ) : (
              <>
                <label className="et-check" style={{ margin: '8px 0' }}>
                  <input checked={trialOnlyChanged} onChange={(e) => setTrialOnlyChanged(e.target.checked)} type="checkbox" />
                  {t('mp.trial.onlyChanged')}
                </label>
                <ResizableTable storageKey="matching-profiles.editor.trial">
                  <table>
                    <thead>
                      <tr>
                        <th>{t('mp.trial.col.row')}</th>
                        <th>{t('field.refdes')}</th>
                        <th>{t('mp.trial.col.baseline')}</th>
                        <th>{t('mp.trial.col.trial')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shownRows.map((row) => (
                        <tr data-testid="mp-trial-row" key={row.rowId}>
                          <td className="muted">{row.rowNo}</td>
                          <td>{row.refdes || row.manufacturerPN || <span className="muted">—</span>}</td>
                          <td>{candidateText(row.baseline)}</td>
                          <td>{candidateText(row.trial)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </ResizableTable>
              </>
            )}
          </>
        )}
      </section>
      <span hidden data-testid="mp-is-empty">
        {String(isEmptyMatchingPolicy(policy))}
      </span>
      <span hidden data-testid="mp-schema-ok">
        {String(matchingPolicySchema.safeParse(policy).success)}
      </span>
    </div>
  )
}
