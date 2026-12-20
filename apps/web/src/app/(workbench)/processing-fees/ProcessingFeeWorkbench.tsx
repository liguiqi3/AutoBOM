'use client'

import { useRouter } from 'next/navigation'
import { useCallback, useState } from 'react'

import { ResizableTable } from '@/components/ResizableTable'
import { useLocale, useT } from '@/i18n/I18nProvider'
import type { Locale } from '@/i18n/config'
import { formatDateTime } from '@/lib/utils/datetime'
import {
  FEE_SOURCE_KEYS,
  FEE_STATUS_KEYS,
  PROCESS_CATEGORY_LABELS,
  feeListOf,
  type FeeListSummaryView,
  type ProcessingFeeList,
} from '@/modules/processingFee/client'

import {
  createDraftAction,
  loadFeeVersionAction,
  publishAction,
  registerCodesAction,
  replaceDraftContentAction,
  setFeeCodeMapAction,
  upliftAction,
  type FeeActionResult,
} from './actions'

// 加工费规则库（清单第 197 节）：版本列表 + 版本明细（草稿可整份编辑、统一上调、发布）+ 加工费代码映射，两个页签。
// 页面在服务端读列表与映射传进来；版本的完整内容点开时按需取（loadFeeVersionAction）。
// 草稿的编辑按「整份替换」做：界面上增删改基线与检查项，保存时整份交回去（规则库不做逐条增删）。
// 发布是不可改的破坏性操作，有确认框；映射与登记写完就刷新

type MapRow = {
  id: string
  feeCodeKey: string
  ruleId: string
  note: string
  mappedByName: string
  mappedAt: string | null
}

type RuleRow = { id: string; processCategory: string; packageFamily?: string; feeCNY: number }
type CheckRow = { id: string; risk: 'low' | 'medium' | 'high'; title: string; message: string; adjustmentPerPieceCNY?: number }

const CATEGORIES = ['smt', 'mi', 'ri', 'ai', 'rivet', 'other'] as const
const RISKS: Array<CheckRow['risk']> = ['high', 'medium', 'low']

const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : '')

export const ProcessingFeeWorkbench = ({
  canManage,
  lists,
  activeId,
  activeVersion,
  activeRules,
  maps,
}: {
  canManage: boolean
  lists: FeeListSummaryView[]
  activeId: string | null
  activeVersion: string | null
  activeRules: RuleRow[]
  maps: MapRow[]
}) => {
  const t = useT()
  const locale = useLocale()
  const router = useRouter()
  const [tab, setTab] = useState<'versions' | 'codes'>('versions')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  // 打开的版本与它的内容；草稿的编辑状态（保存时整份交回）
  const [detail, setDetail] = useState<{ id: string; list: ProcessingFeeList } | null>(null)
  const [draft, setDraft] = useState<{ note: string; source: string; baseFees: RuleRow[]; dfmChecks: CheckRow[] } | null>(null)
  // 统一上调的表单（金额与原因）
  const [upliftAmount, setUpliftAmount] = useState('0.30')
  const [upliftReason, setUpliftReason] = useState('')
  // 代码映射页：筛选、登记框
  const [ruleFilter, setRuleFilter] = useState('all')
  const [newKeys, setNewKeys] = useState('')

  const openVersion = useCallback(
    async (id: string, asDraft: boolean) => {
      const result = await loadFeeVersionAction({ id, locale })
      if (!result.ok) {
        setError(result.message)
        return
      }
      const { list } = result
      setDetail({ id, list })
      setDraft(
        list && asDraft
          ? { note: list.note, source: list.source, baseFees: list.baseFees.map((rule) => ({ ...rule })), dfmChecks: list.dfmChecks.map((check) => ({ ...check })) }
          : null,
      )
      setTab('versions')
    },
    [locale],
  )

  // 动作包装：服务端动作的失败不再靠抛错带回（生产环境的 Next.js 会把 message 掩成通用句），而是返回值里的
  // { ok: false, message }——失败那句直接显示；本地即时校验（下面几处 throw）仍是抛错，也在这里接住
  const run = useCallback(
    async (key: string, action: () => Promise<string | void>) => {
      setBusy(key)
      setError('')
      setNotice('')
      try {
        const message = await action()
        if (typeof message === 'string') setNotice(message)
        router.refresh()
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : t('fee.actionFailed'))
      } finally {
        setBusy('')
      }
    },
    [router, t],
  )

  // 服务端动作的统一调用：预期失败（权限、门槛、校验）作为返回值带回，失败那句已经按界面语言取好词
  const call = useCallback(
    async <T extends Record<string, unknown>>(action: (locale: Locale) => Promise<FeeActionResult<T>>): Promise<({ ok: true } & T) | null> => {
      const result = await action(locale)
      if (!result.ok) {
        setError(result.message)
        return null
      }
      return result
    },
    [locale],
  )

  const openDetail = (id: string) =>
    run(`open-${id}`, async () => {
      const status = lists.find((entry) => entry.id === id)?.status
      await openVersion(id, status === 'draft' && canManage)
      return ''
    })

  const createDraft = (fromId?: string) =>
    run('createDraft', async () => {
      const result = await call((locale) => createDraftAction(fromId ? { locale, fromId } : { locale }))
      if (!result) return ''
      await openVersion(result.id, true)
      return ''
    })

  const publish = (id: string, version: string) => {
    // 发布之后不可改：先确认（破坏性操作的显式确认）
    if (!window.confirm(t('fee.confirm.publish').replace('{version}', version))) return
    return run(`publish-${id}`, async () => {
      const result = await call((locale) => publishAction({ locale, id }))
      if (!result) return ''
      await openVersion(id, false)
      return t('fee.published').replace('{version}', result.version).replace('{archived}', result.archived || '—')
    })
  }

  const reloadDetail = async (id: string, asDraft: boolean) => {
    const result = await loadFeeVersionAction({ id, locale })
    if (!result.ok) {
      setError(result.message)
      return
    }
    const { list } = result
    setDetail({ id, list })
    setDraft(
      list && asDraft
        ? { note: list.note, source: list.source, baseFees: list.baseFees.map((rule) => ({ ...rule })), dfmChecks: list.dfmChecks.map((check) => ({ ...check })) }
        : null,
    )
  }

  const uplift = () => {
    if (!detail) return
    const amount = Number(upliftAmount)
    const reason = upliftReason.trim()
    if (!Number.isFinite(amount) || amount < 0) {
      setError(t('fee.uplift.invalidAmount'))
      return
    }
    if (!reason) {
      setError(t('fee.uplift.needReason'))
      return
    }
    return run('uplift', async () => {
      const result = await call((locale) => upliftAction({ locale, id: detail.id, perPieceCNY: amount, reason }))
      if (!result) return ''
      await reloadDetail(detail.id, true)
      setUpliftReason('')
      return t('fee.uplift.done').replace('{n}', String(amount))
    })
  }

  const saveDraft = () => {
    if (!detail || !draft) return
    return run('save', async () => {
      // 客户端的即时校验（服务端还会再校验一遍）：至少一条基线、金额与工序合法
      const saved = feeListOf({ version: detail.list.version, source: draft.source, baseFees: draft.baseFees, dfmChecks: draft.dfmChecks })
      if (!saved || saved.baseFees.length !== draft.baseFees.length) throw new Error(t('fee.save.invalid'))
      const result = await call((locale) =>
        replaceDraftContentAction({ locale, id: detail.id, content: { note: draft.note, source: draft.source as never, baseFees: draft.baseFees, dfmChecks: draft.dfmChecks } }),
      )
      if (!result) return ''
      await reloadDetail(detail.id, true)
      return t('fee.saved')
    })
  }

  const filteredMaps = maps.filter((row) => {
    if (ruleFilter === 'all') return true
    if (ruleFilter === 'unmapped') return row.ruleId === '' && !row.mappedAt
    if (ruleFilter === 'none') return row.ruleId === '' && Boolean(row.mappedAt)
    return row.ruleId === ruleFilter
  })

  const registerKeys = () =>
    run('registerCodes', async () => {
      const keys = newKeys
        .split(/[\s,;，；]+/)
        .map((key) => key.trim())
        .filter(Boolean)
      if (keys.length === 0) throw new Error(t('fee.codes.needKeys'))
      const result = await call((locale) => registerCodesAction({ locale, keys }))
      if (!result) return ''
      setNewKeys('')
      return `${t('fee.codes.registered')} ${result.registered.length} · ${t('fee.codes.skipped')} ${result.skipped}`
    })

  const setMap = (key: string, ruleId: string, note: string) =>
    run(`map-${key}`, async () => {
      const result = await call((locale) => setFeeCodeMapAction({ locale, key, ruleId, note }))
      if (!result) return ''
      return t('fee.codes.mapSaved').replace('{key}', key)
    })

  const disabled = busy !== ''
  const ruleName = (ruleId: string) => {
    if (!ruleId) return t('fee.codes.ruleNone')
    const rule = activeRules.find((entry) => entry.id === ruleId)
    return rule ? `${rule.id}（${number(rule.feeCNY)}）` : ruleId
  }
  const categoryName = (category: (typeof CATEGORIES)[number]) => (locale === 'zh' ? PROCESS_CATEGORY_LABELS[category].zh : PROCESS_CATEGORY_LABELS[category].en)

  return (
    <>
      <div className="tabs" role="tablist" style={{ marginBottom: 8 }}>
        <button aria-selected={tab === 'versions'} className={`tab ${tab === 'versions' ? 'active' : ''}`} data-testid="fee-tab-versions" onClick={() => setTab('versions')} role="tab" type="button">
          {t('fee.tab.versions')}
        </button>
        <button aria-selected={tab === 'codes'} className={`tab ${tab === 'codes' ? 'active' : ''}`} data-testid="fee-tab-codes" onClick={() => setTab('codes')} role="tab" type="button">
          {t('fee.tab.codes')}
        </button>
      </div>
      {error && <p role="alert" style={{ color: 'var(--danger)', fontSize: 13 }}>{error}</p>}
      {notice && <p style={{ color: 'var(--ok, #15803d)', fontSize: 13 }}>{notice}</p>}

      {tab === 'versions' && (
        <>
          <section className="card" style={{ marginBottom: 10 }}>
            <div style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', fontSize: 13, gap: 10 }}>
              <span className="muted">{t('fee.active.label').replace('{version}', activeVersion || t('fee.active.none'))}</span>
              {canManage && (
                <button className="button primary" data-testid="fee-create-draft" disabled={disabled || !activeId} onClick={() => createDraft()} type="button">
                  {busy === 'createDraft' ? t('common.busy') : t('fee.action.createDraft')}
                </button>
              )}
              {!activeId && canManage && <span className="muted">{t('fee.active.createHint')}</span>}
            </div>
          </section>
          <section className="card">
            <ResizableTable storageKey="processing-fees.versions">
              {/* 操作列钉在右缘（sticky-actions-table）：九列在 1440 宽下比卡片宽，不钉的话按钮要横向滚动才看得到 */}
              <table className="sticky-actions-table">
                <thead>
                  <tr>
                    <th>{t('fee.col.version')}</th>
                    <th>{t('field.status')}</th>
                    <th>{t('fee.col.note')}</th>
                    <th>{t('fee.col.source')}</th>
                    <th>{t('fee.col.uplift')}</th>
                    <th>{t('fee.col.baseFees')}</th>
                    <th>{t('fee.col.dfmChecks')}</th>
                    <th>{t('fee.col.publishedAt')}</th>
                    <th>{t('field.action')}</th>
                  </tr>
                </thead>
                <tbody>
                  {lists.map((entry) => (
                    <tr key={entry.id} data-testid="fee-version-row">
                      <td className="mono">{entry.version}</td>
                      <td><span className={`status ${entry.status === 'active' ? 'ok' : entry.status === 'draft' ? 'warn' : ''}`}>{t(FEE_STATUS_KEYS[entry.status] ?? entry.status)}</span></td>
                      <td style={{ maxWidth: 280 }} title={entry.note}>{entry.note || '—'}</td>
                      <td>{t(FEE_SOURCE_KEYS[entry.source] ?? entry.source)}</td>
                      <td className="mono-num">{entry.upliftPerPieceCNY === null ? '—' : number(entry.upliftPerPieceCNY)}</td>
                      <td className="mono-num">{entry.baseFeeCount}</td>
                      <td className="mono-num">{entry.dfmCheckCount}</td>
                      <td className="mono-num">{entry.publishedAt ? formatDateTime(entry.publishedAt, locale) : '—'}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <button className="button sm" disabled={disabled} onClick={() => openDetail(entry.id)} type="button">
                          {busy === `open-${entry.id}` ? t('common.busy') : t('fee.action.view')}
                        </button>{' '}
                        {canManage && (
                          <button className="button sm" disabled={disabled} onClick={() => createDraft(entry.id)} type="button">{t('fee.action.copyDraft')}</button>
                        )}{' '}
                        {canManage && entry.status === 'draft' && (
                          <button className="button sm primary" disabled={disabled} onClick={() => publish(entry.id, entry.version)} type="button">{t('fee.action.publish')}</button>
                        )}
                      </td>
                    </tr>
                  ))}
                  {lists.length === 0 && (
                    <tr><td className="muted" colSpan={9} style={{ padding: 16, textAlign: 'center' }}>{t('fee.empty')}</td></tr>
                  )}
                </tbody>
              </table>
            </ResizableTable>
          </section>
          {detail && (
            <section className="card" style={{ marginTop: 10 }} data-testid="fee-detail">
              <h3 style={{ fontSize: 15, margin: '0 0 6px' }}>
                {detail.list.version}
                {draft ? <span className="badge" style={{ marginLeft: 8 }}>{t('fee.draftBadge')}</span> : <span className="muted" style={{ fontSize: 12, marginLeft: 8 }}>{t('fee.readonlyBadge')}</span>}
              </h3>
              {draft ? (
                <div style={{ display: 'grid', gap: 8, marginBottom: 10 }}>
                  <label style={{ display: 'flex', alignItems: 'center', fontSize: 13, gap: 8 }}>
                    <span className="muted">{t('fee.col.note')}</span>
                    <input onChange={(event) => setDraft({ ...draft, note: event.target.value })} style={{ flex: 1, minWidth: 260 }} value={draft.note} />
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', fontSize: 13, gap: 8 }}>
                    <span className="muted">{t('fee.col.source')}</span>
                    <select onChange={(event) => setDraft({ ...draft, source: event.target.value })} value={draft.source}>
                      {Object.entries(FEE_SOURCE_KEYS).map(([value, key]) => (
                        <option key={value} value={value}>{t(key)}</option>
                      ))}
                    </select>
                  </label>
                </div>
              ) : (
                detail.list.note && <p className="muted" style={{ fontSize: 12, margin: '0 0 8px' }}>{detail.list.note}</p>
              )}

              <h4 style={{ fontSize: 13, margin: '10px 0 6px' }}>{t('fee.col.baseFees')}</h4>
              <ResizableTable storageKey="processing-fees.base-fees">
                <table>
                  <thead>
                    <tr>
                      <th>{t('fee.col.ruleId')}</th>
                      <th>{t('fee.col.category')}</th>
                      <th>{t('fee.col.family')}</th>
                      <th>{t('fee.col.fee')}</th>
                      {draft && <th />}
                    </tr>
                  </thead>
                  <tbody>
                    {(draft ? draft.baseFees : detail.list.baseFees).map((rule, index) => (
                      <tr key={`${rule.id}-${index}`}>
                        <td className="mono">{rule.id}</td>
                        {draft ? (
                          <>
                            <td>
                              <select onChange={(event) => setDraft({ ...draft, baseFees: draft.baseFees.map((entry, at) => (at === index ? { ...entry, processCategory: event.target.value } : entry)) })} value={rule.processCategory}>
                                {CATEGORIES.map((category) => (
                                  <option key={category} value={category}>{categoryName(category)}</option>
                                ))}
                              </select>
                            </td>
                            <td>
                              <input onChange={(event) => setDraft({ ...draft, baseFees: draft.baseFees.map((entry, at) => (at === index ? { ...entry, packageFamily: event.target.value || undefined } : entry)) })} style={{ width: 90 }} value={rule.packageFamily ?? ''} />
                            </td>
                            <td>
                              <input inputMode="decimal" onChange={(event) => setDraft({ ...draft, baseFees: draft.baseFees.map((entry, at) => (at === index ? { ...entry, feeCNY: Number(event.target.value) } : entry)) })} style={{ width: 90 }} value={number(rule.feeCNY)} />
                            </td>
                            <td>
                              <button className="button sm danger" onClick={() => setDraft({ ...draft, baseFees: draft.baseFees.filter((_, at) => at !== index) })} type="button">{t('common.delete')}</button>
                            </td>
                          </>
                        ) : (
                          <>
                            <td>{rule.packageFamily || <span className="muted">{t('fee.family.default')}</span>}</td>
                            <td className="mono-num">{number(rule.feeCNY)}</td>
                          </>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ResizableTable>
              {draft && (
                <button className="button sm" onClick={() => setDraft({ ...draft, baseFees: [...draft.baseFees, { id: `rule-${draft.baseFees.length + 1}`, processCategory: 'smt', feeCNY: 0.1 }] })} type="button">
                  {t('fee.action.addRule')}
                </button>
              )}

              <h4 style={{ fontSize: 13, margin: '14px 0 6px' }}>{t('fee.col.dfmChecks')}</h4>
              <ResizableTable storageKey="processing-fees.checks">
                <table>
                  <thead>
                    <tr>
                      <th>{t('fee.col.ruleId')}</th>
                      <th>{t('dfm.col.risk')}</th>
                      <th>{t('dfm.col.check')}</th>
                      <th>{t('dfm.col.message')}</th>
                      <th>{t('dfm.col.adj')}</th>
                      {draft && <th />}
                    </tr>
                  </thead>
                  <tbody>
                    {(draft ? draft.dfmChecks : detail.list.dfmChecks).map((check, index) => (
                      <tr key={`${check.id}-${index}`}>
                        <td className="mono">{check.id}</td>
                        {draft ? (
                          <>
                            <td>
                              <select onChange={(event) => setDraft({ ...draft, dfmChecks: draft.dfmChecks.map((entry, at) => (at === index ? { ...entry, risk: event.target.value as CheckRow['risk'] } : entry)) })} value={check.risk}>
                                {RISKS.map((risk) => (
                                  <option key={risk} value={risk}>{t(`dfm.risk.${risk}`)}</option>
                                ))}
                              </select>
                            </td>
                            <td><input onChange={(event) => setDraft({ ...draft, dfmChecks: draft.dfmChecks.map((entry, at) => (at === index ? { ...entry, title: event.target.value } : entry)) })} style={{ width: 140 }} value={check.title} /></td>
                            <td><input onChange={(event) => setDraft({ ...draft, dfmChecks: draft.dfmChecks.map((entry, at) => (at === index ? { ...entry, message: event.target.value } : entry)) })} style={{ width: 320 }} value={check.message} /></td>
                            <td>
                              <input inputMode="decimal" onChange={(event) => setDraft({ ...draft, dfmChecks: draft.dfmChecks.map((entry, at) => (at === index ? { ...entry, adjustmentPerPieceCNY: event.target.value === '' ? undefined : Number(event.target.value) } : entry)) })} style={{ width: 90 }} value={number(check.adjustmentPerPieceCNY)} />
                            </td>
                            <td>
                              <button className="button sm danger" onClick={() => setDraft({ ...draft, dfmChecks: draft.dfmChecks.filter((_, at) => at !== index) })} type="button">{t('common.delete')}</button>
                            </td>
                          </>
                        ) : (
                          <>
                            <td>{check.title}</td>
                            <td className="muted" style={{ fontSize: 12 }}>{check.message}</td>
                            <td className="mono-num">{check.adjustmentPerPieceCNY === undefined ? '—' : number(check.adjustmentPerPieceCNY)}</td>
                          </>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ResizableTable>
              {draft && (
                <button className="button sm" onClick={() => setDraft({ ...draft, dfmChecks: [...draft.dfmChecks, { id: `check-${draft.dfmChecks.length + 1}`, risk: 'low', title: '', message: '' }] })} type="button">
                  {t('fee.action.addCheck')}
                </button>
              )}

              {detail.list.uplift && (
                <p className="muted" style={{ fontSize: 12, margin: '10px 0 0' }}>
                  {t('fee.uplift.current').replace('{n}', String(detail.list.uplift.perPieceCNY)).replace('{reason}', detail.list.uplift.reason || '—')}
                </p>
              )}
              <p className="muted" style={{ fontSize: 12, margin: '6px 0 0' }}>{detail.list.note}</p>

              {draft && canManage && (
                <>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 12 }}>
                    <button className="button primary" data-testid="fee-save-draft" disabled={disabled} onClick={saveDraft} type="button">
                      {busy === 'save' ? t('common.busy') : t('fee.action.save')}
                    </button>
                    <button className="button" disabled={disabled} onClick={() => setDraft(null)} type="button">{t('common.cancel')}</button>
                  </div>
                  <form onSubmit={(event) => { event.preventDefault(); uplift() }} style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', fontSize: 13, gap: 8, marginTop: 12 }}>
                    <span className="muted">{t('fee.uplift.title')}</span>
                    <input aria-label={t('fee.uplift.amount')} inputMode="decimal" onChange={(event) => setUpliftAmount(event.target.value)} style={{ width: 90 }} value={upliftAmount} />
                    <input aria-label={t('fee.uplift.reason')} onChange={(event) => setUpliftReason(event.target.value)} placeholder={t('fee.uplift.reason')} style={{ width: 260 }} value={upliftReason} />
                    <button className="button" data-testid="fee-uplift" disabled={disabled} type="submit">{busy === 'uplift' ? t('common.busy') : t('fee.uplift.apply')}</button>
                  </form>
                </>
              )}
            </section>
          )}
        </>
      )}

      {tab === 'codes' && (
        <>
          <section className="card" style={{ marginBottom: 10 }}>
            <div style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', fontSize: 13, gap: 10 }}>
              <span className="muted">{t('fee.codes.title')}</span>
              <select aria-label={t('fee.codes.filterByRule')} onChange={(event) => setRuleFilter(event.target.value)} value={ruleFilter}>
                <option value="all">{t('common.all')}</option>
                <option value="unmapped">{t('fee.codes.filter.unmapped')}</option>
                <option value="none">{t('fee.codes.filter.none')}</option>
                {activeRules.map((rule) => (
                  <option key={rule.id} value={rule.id}>{ruleName(rule.id)}</option>
                ))}
              </select>
              {canManage && (
                <>
                  <textarea aria-label={t('fee.codes.registerKeys')} onChange={(event) => setNewKeys(event.target.value)} placeholder={t('fee.codes.registerKeys')} rows={2} style={{ flex: 1, minWidth: 240 }} value={newKeys} />
                  <button className="button" data-testid="fee-register-codes" disabled={disabled} onClick={registerKeys} type="button">
                    {busy === 'registerCodes' ? t('common.busy') : t('fee.codes.registerBtn')}
                  </button>
                </>
              )}
            </div>
          </section>
          <section className="card">
            <ResizableTable storageKey="processing-fees.codes">
              <table className="sticky-actions-table">
                <thead>
                  <tr>
                    <th>{t('fee.codes.col.key')}</th>
                    <th>{t('fee.codes.col.rule')}</th>
                    <th>{t('fee.codes.col.note')}</th>
                    <th>{t('fee.codes.col.mapper')}</th>
                    <th>{t('fee.codes.col.mappedAt')}</th>
                    {canManage && <th />}
                  </tr>
                </thead>
                <tbody>
                  {filteredMaps.map((row) => (
                    <tr key={row.id}>
                      <td className="mono">{row.feeCodeKey}</td>
                      <td>{ruleName(row.ruleId)}</td>
                      <td>{row.note || '—'}</td>
                      <td>{row.mappedByName || '—'}</td>
                      <td className="mono-num">{row.mappedAt ? formatDateTime(row.mappedAt, locale) : '—'}</td>
                      {canManage && (
                        <td>
                          <MapEditor
                            busy={busy === `map-${row.feeCodeKey}`}
                            current={{ ruleId: row.ruleId, note: row.note }}
                            onSave={(ruleId, note) => setMap(row.feeCodeKey, ruleId, note)}
                            rules={activeRules.map((rule) => ({ id: rule.id, label: ruleName(rule.id) }))}
                          />
                        </td>
                      )}
                    </tr>
                  ))}
                  {filteredMaps.length === 0 && (
                    <tr><td className="muted" colSpan={canManage ? 6 : 5} style={{ padding: 16, textAlign: 'center' }}>{t('fee.codes.empty')}</td></tr>
                  )}
                </tbody>
              </table>
            </ResizableTable>
          </section>
        </>
      )}
    </>
  )
}

// 一行映射的编辑器：规则下拉（含「人工确认对不上」）与备注，保存后整表刷新。
// 默认带当前值；什么都没改时保存按钮是禁用的——只登记过、还没人决定的行不会被误标成「确认对不上」
const MapEditor = ({ rules, busy, current, onSave }: { rules: Array<{ id: string; label: string }>; busy: boolean; current: { ruleId: string; note: string }; onSave: (ruleId: string, note: string) => void }) => {
  const t = useT()
  const [ruleId, setRuleId] = useState(current.ruleId)
  const [note, setNote] = useState(current.note)
  const changed = ruleId !== current.ruleId || note !== current.note
  return (
    <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 6 }}>
      <select aria-label={t('fee.codes.col.rule')} onChange={(event) => setRuleId(event.target.value)} value={ruleId}>
        <option value="">{t('fee.codes.ruleNone')}</option>
        {rules.map((rule) => (
          <option key={rule.id} value={rule.id}>{rule.label}</option>
        ))}
      </select>
      <input aria-label={t('fee.codes.col.note')} onChange={(event) => setNote(event.target.value)} placeholder={t('fee.codes.col.note')} style={{ width: 140 }} value={note} />
      <button className="button sm" disabled={busy || !changed} onClick={() => onSave(ruleId, note)} type="button">{busy ? t('common.busy') : t('common.save')}</button>
    </span>
  )
}
