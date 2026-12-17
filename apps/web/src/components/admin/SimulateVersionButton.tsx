'use client'

import React, { useContext, useId, useMemo, useState } from 'react'

import { Button, Modal, toast, useModal } from '@payloadcms/ui'
import { DrawerDepthContext, drawerZBase } from '@payloadcms/ui/elements/Drawer'

import type { Locale } from '@/i18n/config'
import { countText } from '@/i18n/dictionaries'
import { labelColon } from '@/i18n/format'
import { apiErrorMessage } from '@/lib/utils/apiError'

type BomOption = { id: string; versionLabel: string; customerName: string; rowCount: number }
type VersionOption = { id: string; versionCode: string }
// 「与真值表对不上」的行（rule-simulation-rows 里差异类型是 truth_mismatch 的那些）里弹窗用到的字段
type TruthSideView = { topMaterialId?: string | null; topMaterialCode?: string | null; truthKind?: string | null }
type TruthRowView = {
  id: string
  bomFile?: string | number | { id: string } | null
  bomRowId?: string | null
  rowNo?: number | null
  refdes?: string | null
  description?: string | null
  truth?: { category?: string | null; expectedMaterial?: { code?: string; name?: string } | null } | null
  baseline?: TruthSideView | null
  candidate?: TruthSideView | null
}
// 记录上真值核对的汇总（summary.truthCheck）：两边各自的对得上、核对不了与三种对不上的行数
type TruthSummary = {
  expected?: number
  uncheckable?: number
  total?: number
  consistent?: Record<string, number>
  uncertain?: Record<string, number>
  counts?: Record<string, Record<string, number>>
}

// Worker 跑完回填到记录上的结果（GET /api/rule-simulations/{id}）
type RecordView = {
  id: string
  status: 'queued' | 'running' | 'completed' | 'failed'
  rowCount: number
  truncated: boolean
  baselineRate?: number
  candidateRate?: number
  rateDelta?: number
  lostCount?: number
  changedCount?: number
  gatePassed?: boolean
  errorMessage?: string
  failureCode?: 'draft_gone' | 'samples_gone' | null
  summary?: { gained?: number; scoreChanged?: number; unchanged?: number; diffRows?: number; storedRows?: number; truthCheck?: TruthSummary | null } | null
}

export type SimulateLabels = {
  body: string
  baselineLabel: string
  bomLabel: string
  latest: string
  preset: string
  custom: string
  latestPublished: string
  noBaseline: string
  cancel: string
  close: string
  counts: string
  failed: string
  gateFailed: string
  gatePassed: string
  heading: string
  noDiffs: string
  pickAtLeast: string
  rateRow: string
  running: string
  submit: string
  truncatedNote: string
  viewRecord: string
  viewRows: string
  waiting: string
  workerHint: string
  rowsTruncated: string
  // 记录上记成代码的两种失败原因
  failures: { draft_gone: string; samples_gone: string }
  // 拿真值表核对的一块（清单第 140 节）：两边各核对一遍，对不上的行列出前面一批
  truth: {
    baseline: string
    consistent: string
    draft: string
    expectedMaterial: string
    kinds: { expected_mismatch: string; category_conflict: string; no_candidate: string }
    noTop: string
    none: string
    openRow: string
    summary: string
    title: string
    truthCategory: string
    uncertain: string
    viewAll: string
  }
}

const POLL_INTERVAL_MS = 1500
const POLL_GIVE_UP_MS = 10 * 60 * 1000
const WORKER_HINT_AFTER_MS = 60 * 1000
// 弹窗里最多列多少行对不上的行；全部的在「仿真逐行差异」列表里按差异类型筛出来看
const TRUTH_ROWS_SHOWN = 50
const TRUTH_KINDS = ['expected_mismatch', 'category_conflict', 'no_candidate'] as const

const percent = (value: number) => `${value.toFixed(2)}%`
const signed = (value: number) => `${value >= 0 ? '+' : ''}${value.toFixed(2)}`
const fill = (template: string, values: Record<string, string | number>) =>
  Object.entries(values).reduce((text, [name, value]) => text.split(`{${name}}`).join(String(value)), template)

// 「发布前仿真」（清单第 139 节）：选样本（固定清单 / 最近三份 / 自选）与基线，发起一次仿真。
// 仿真在 Worker 里跑（整份 BOM、两边各一遍），这里建好记录后每 1.5 秒轮询一次，跑完显示匹配率与差异的行数，
// 逐行差异在「仿真逐行差异」列表里按这份记录筛出来看。结果留档，不写候选、不改任何已有记录
export const SimulateVersionButton = ({
  adminRoute,
  baselineOptions,
  currentCode,
  currentId,
  defaultSource,
  labels,
  locale,
  boms,
  presetCount,
  publishedCount,
}: {
  adminRoute: string
  baselineOptions: VersionOption[]
  currentCode: string
  currentId: string
  // 样本的默认选项：系统设置里有固定清单就是它，否则是最近三份
  defaultSource: 'preset' | 'latest'
  labels: SimulateLabels
  locale: Locale
  // 最近 20 份、当前用户够得着的 BOM：自选时从这里挑
  boms: BomOption[]
  presetCount: number
  publishedCount: number
}) => {
  const { closeModal, openModal } = useModal()
  const depth = useContext(DrawerDepthContext)
  const slug = `ab-simulate-${useId().replace(/[^a-zA-Z0-9]/g, '')}`
  const [baselineId, setBaselineId] = useState('')
  const [source, setSource] = useState<'preset' | 'latest' | 'custom'>(defaultSource)
  const [picked, setPicked] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [hint, setHint] = useState('')
  const [record, setRecord] = useState<RecordView | null>(null)
  const [truthRows, setTruthRows] = useState<TruthRowView[]>([])

  const baselineChoices = useMemo(
    () => baselineOptions.filter((option) => option.id !== currentId),
    [baselineOptions, currentId],
  )
  // 没有已发布版本、也没有可比的 BOM 时无从仿真：按钮置灰，原因放在悬停提示里
  const nothingToCompare = publishedCount === 0 || (presetCount === 0 && boms.length === 0)
  const nothingPicked = source === 'custom' && picked.length === 0

  const loadRecord = async (id: string) =>
    (await fetch(`/api/rule-simulations/${encodeURIComponent(id)}?depth=0`).then(async (response) => {
      const body = (await response.json().catch(() => null)) as (RecordView & { message?: string }) | null
      if (!response.ok || !body?.status) throw new Error(apiErrorMessage(body, labels.failed))
      return body
    })) as RecordView

  // 对不上的行从「仿真逐行差异」里取（差异类型是与真值表对不上，按行号）。取不到不影响仿真结果：只少这一份清单
  const loadTruthRows = async (id: string): Promise<TruthRowView[]> => {
    const query = new URLSearchParams({
      'where[simulation][equals]': id,
      'where[kind][equals]': 'truth_mismatch',
      limit: String(TRUTH_ROWS_SHOWN),
      sort: 'rowNo',
      depth: '0',
    })
    const body = (await fetch(`/api/rule-simulation-rows?${query.toString()}`)
      .then((response) => response.json().catch(() => null))
      .catch(() => null)) as { docs?: TruthRowView[] } | null
    return Array.isArray(body?.docs) ? body.docs : []
  }

  const run = async () => {
    setBusy(true)
    setError('')
    setHint('')
    setRecord(null)
    setTruthRows([])
    try {
      const response = await fetch(`/api/rule-versions/${encodeURIComponent(currentId)}/simulate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(baselineId ? { baselineVersionId: baselineId } : {}),
          // 自选才带 BOM；固定清单与最近三份由服务端按当前设置取
          ...(source === 'custom' ? { bomFileIds: picked } : {}),
        }),
      })
      const created = (await response.json().catch(() => null)) as ({ id: string } & { message?: string }) | null
      if (!response.ok || !created?.id) throw new Error(apiErrorMessage(created, labels.failed))

      // 轮询到跑完或失败为止；排队超过一分钟还没动，提示去看 Worker
      const startedAt = Date.now()
      for (;;) {
        const view = await loadRecord(created.id)
        if (view.status === 'completed' || view.status === 'failed') {
          setRecord(view)
          // 有对不上的行时另取前面一批；取不到只是少这份清单，计数还在
          if ((view.summary?.truthCheck?.total ?? 0) > 0) setTruthRows(await loadTruthRows(view.id))
          // 门槛没过也照常留档：发布与否由人决定，门槛拦不拦在系统设置里
          if (view.status === 'completed') {
            if (view.gatePassed) toast.success(labels.gatePassed)
            else toast.error(labels.gateFailed)
          }
          break
        }
        if (Date.now() - startedAt > POLL_GIVE_UP_MS) throw new Error(labels.workerHint)
        if (view.status === 'queued' && Date.now() - startedAt > WORKER_HINT_AFTER_MS) setHint(labels.workerHint)
        setRecord(view)
        await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
      }
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : labels.failed)
    } finally {
      setBusy(false)
    }
  }

  const togglePick = (id: string) => setPicked((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]))

  const summary = record?.summary
  const done = record?.status === 'completed'
  const failed = record?.status === 'failed'

  // 拿真值表核对的一块（清单第 140 节）：计数取自记录上的汇总，清单取自「仿真逐行差异」里差异类型是「与真值表对不上」的行
  const truth = labels.truth
  const truthSummary = record?.status === 'completed' ? (record.summary?.truthCheck ?? null) : null
  const truthCount = (bucket: Record<string, number> | undefined, key: string) => Number(bucket?.[key] ?? 0)
  const truthSideCounts = (side: 'baseline' | 'candidate') =>
    (
      [
        [truth.consistent, truthCount(truthSummary?.consistent, side)],
        [truth.kinds.expected_mismatch, truthCount(truthSummary?.counts?.[side], 'expected_mismatch')],
        [truth.kinds.category_conflict, truthCount(truthSummary?.counts?.[side], 'category_conflict')],
        [truth.kinds.no_candidate, truthCount(truthSummary?.counts?.[side], 'no_candidate')],
        [truth.uncertain, truthCount(truthSummary?.uncertain, side)],
      ] as [string, number][]
    )
      .map(([label, count]) => `${label} ${count}`)
      .join(' · ')
  // 这一边在哪一点上对不上：对得上时只有物料；没有候选时只显示「没有候选」
  const truthSideText = (side: TruthSideView | null | undefined) => {
    const kind =
      side?.truthKind && (TRUTH_KINDS as readonly string[]).includes(side.truthKind)
        ? truth.kinds[side.truthKind as (typeof TRUTH_KINDS)[number]]
        : ''
    if (!side?.topMaterialId) return kind || truth.noTop
    return `${side.topMaterialCode || side.topMaterialId}${kind ? ` · ${kind}` : ''}`
  }
  const truthCell = (value: TruthRowView['truth']) =>
    [value?.category ? `${truth.truthCategory} ${value.category}` : '', value?.expectedMaterial?.code ? `${truth.expectedMaterial} ${value.expectedMaterial.code}` : '']
      .filter(Boolean)
      .join(' · ') || '—'
  // 从这一行点回 BOM 详情的那一行；BOM 已经删了的行没有链接
  const bomRowHref = (row: TruthRowView) => {
    const bomFileId = row.bomFile && typeof row.bomFile === 'object' ? row.bomFile.id : row.bomFile
    return bomFileId && row.bomRowId ? `/bom/${encodeURIComponent(String(bomFileId))}?row=${encodeURIComponent(row.bomRowId)}` : ''
  }
  // 「仿真逐行差异」列表里只看这份仿真里与真值表对不上的行（查询串的写法与逐行差异的入口一致）
  const truthRowsFilter = record ? `where[simulation][equals]=${encodeURIComponent(record.id)}&where[kind][equals]=truth_mismatch` : ''

  return (
    <span className="ab-confirm ab-confirm--compact">
      <Button
        buttonStyle="secondary"
        disabled={nothingToCompare}
        extraButtonProps={{ title: nothingToCompare ? labels.noBaseline : undefined, 'data-testid': 'simulate-open' }}
        onClick={() => {
          setRecord(null)
          setTruthRows([])
          setError('')
          setHint('')
          setSource(defaultSource)
          setPicked([])
          openModal(slug)
        }}
        type="button"
      >
        {labels.submit}
      </Button>
      <Modal className="confirmation-modal ab-simulate" closeOnBlur={false} slug={slug} style={{ zIndex: drawerZBase + depth }}>
        <div className="confirmation-modal__wrapper">
          <div className="confirmation-modal__content ab-simulate__content">
            <h1>{labels.heading}</h1>
            {!record && (
              <>
                <p>{fill(labels.body, { baseline: baselineChoices.find((option) => option.id === baselineId)?.versionCode ?? labels.latestPublished, draft: currentCode })}</p>
                <label className="ab-simulate__field">
                  <span>{labels.baselineLabel}</span>
                  <select data-testid="simulate-baseline" onChange={(event) => setBaselineId(event.target.value)} value={baselineId}>
                    {/* 留空 = 由服务端取此刻运行采用的版本 */}
                    <option value="">{labels.latestPublished}</option>
                    {baselineChoices.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.versionCode}
                      </option>
                    ))}
                  </select>
                </label>
                <fieldset className="ab-simulate__field ab-simulate__sources">
                  <legend>{labels.bomLabel}</legend>
                  {presetCount > 0 && (
                    <label>
                      <input checked={source === 'preset'} data-testid="simulate-source-preset" name={`${slug}-source`} onChange={() => setSource('preset')} type="radio" />
                      <span>{fill(labels.preset, { n: presetCount })}</span>
                    </label>
                  )}
                  <label>
                    <input checked={source === 'latest'} data-testid="simulate-source-latest" name={`${slug}-source`} onChange={() => setSource('latest')} type="radio" />
                    <span>{labels.latest}</span>
                  </label>
                  <label>
                    <input checked={source === 'custom'} data-testid="simulate-source-custom" name={`${slug}-source`} onChange={() => setSource('custom')} type="radio" />
                    <span>{labels.custom}</span>
                  </label>
                  {source === 'custom' && (
                    <div className="ab-simulate__picks" data-testid="simulate-picks">
                      {boms.length === 0 && <p className="ab-simulate__rate">{labels.noBaseline}</p>}
                      {boms.map((option) => (
                        <label key={option.id}>
                          <input checked={picked.includes(option.id)} onChange={() => togglePick(option.id)} type="checkbox" />
                          <span>{`${option.versionLabel} · ${option.customerName} · ${option.rowCount}`}</span>
                        </label>
                      ))}
                    </div>
                  )}
                </fieldset>
                {error && (
                  <p className="ab-simulate__error" role="alert">
                    {error}
                  </p>
                )}
              </>
            )}
            {record && !done && !failed && (
              <>
                <p className="ab-simulate__rate" data-testid="simulate-progress">
                  {record.status === 'queued' ? labels.waiting : labels.running}
                </p>
                {hint && (
                  <p className="ab-simulate__error" role="alert">
                    {hint}
                  </p>
                )}
                {error && (
                  <p className="ab-simulate__error" role="alert">
                    {error}
                  </p>
                )}
              </>
            )}
            {failed && (
              <p className="ab-simulate__error" role="alert">
                {labels.failed}
                {labelColon(locale)}
                {/* 已知的失败原因按语言取词；别的原因显示记录里的错误信息 */}
                {record?.failureCode === 'draft_gone' || record?.failureCode === 'samples_gone'
                  ? labels.failures[record.failureCode]
                  : record?.errorMessage || error || ''}
              </p>
            )}
            {done && record && (
              <>
                <p className="ab-simulate__rate" data-testid="simulate-rate">
                  {fill(labels.rateRow, {
                    baseline: percent(record.baselineRate ?? 0),
                    draft: percent(record.candidateRate ?? 0),
                    delta: signed(record.rateDelta ?? 0),
                  })}
                </p>
                <p className="ab-simulate__counts">
                  {fill(labels.counts, {
                    rows: record.rowCount,
                    gained: summary?.gained ?? 0,
                    lost: record.lostCount ?? 0,
                    changed: record.changedCount ?? 0,
                    score: summary?.scoreChanged ?? 0,
                    same: summary?.unchanged ?? 0,
                  })}
                </p>
                <p className={`ab-simulate__gate ab-simulate__gate--${record.gatePassed ? 'ok' : 'danger'}`} data-testid="simulate-gate">
                  {record.gatePassed ? labels.gatePassed : labels.gateFailed}
                </p>
                {record.truncated && <p className="ab-simulate__rate">{labels.truncatedNote}</p>}
                {(summary?.diffRows ?? 0) === 0 && <p className="ab-simulate__rate">{labels.noDiffs}</p>}
                {(summary?.storedRows ?? 0) > 0 && (
                  <p className="ab-simulate__links">
                    <a href={`${adminRoute}/collections/rule-simulation-rows?where[simulation][equals]=${encodeURIComponent(record.id)}`} rel="noreferrer" target="_blank">
                      {fill(labels.viewRows, { n: summary?.storedRows ?? 0 })}
                    </a>
                  </p>
                )}
                {(summary?.diffRows ?? 0) > (summary?.storedRows ?? 0) && (
                  <p className="ab-simulate__rate">{fill(labels.rowsTruncated, { n: summary?.storedRows ?? 0, total: summary?.diffRows ?? 0 })}</p>
                )}
                {truthSummary && (
                  <section className="ab-simulate__truth" data-testid="simulate-truth">
                    <h2>{truth.title}</h2>
                    <p className="ab-simulate__rate">
                      {fill(truth.summary, {
                        expected: truthSummary.expected ?? 0,
                        hits: (truthSummary.expected ?? 0) + (truthSummary.uncheckable ?? 0),
                      })}
                      {(truthSummary.uncheckable ?? 0) > 0 && ` ${countText(locale, 'rpt.truth.note.uncheckable', truthSummary.uncheckable ?? 0)}`}
                    </p>
                    <p className="ab-simulate__rate">{`${truth.baseline}${labelColon(locale)}${truthSideCounts('baseline')}`}</p>
                    <p className="ab-simulate__rate">{`${truth.draft}${labelColon(locale)}${truthSideCounts('candidate')}`}</p>
                    {(truthSummary.expected ?? 0) > 0 && (truthSummary.total ?? 0) === 0 && (
                      <p className="ab-simulate__rate" data-testid="simulate-truth-none">
                        {truth.none}
                      </p>
                    )}
                    {truthRows.length > 0 && (
                      <ul className="ab-simulate__truth-rows">
                        {truthRows.map((row) => {
                          const href = bomRowHref(row)
                          return (
                            <li key={row.id}>
                              <span className="mono">{`#${row.rowNo ?? '—'}`}</span>
                              {row.refdes && <span className="mono">{row.refdes}</span>}
                              <span className="ab-simulate__truth-cell" title={row.description ?? undefined}>
                                {truthCell(row.truth)}
                              </span>
                              <span>{`${truth.baseline}${labelColon(locale)}${truthSideText(row.baseline)}`}</span>
                              <span>{`${truth.draft}${labelColon(locale)}${truthSideText(row.candidate)}`}</span>
                              {href && (
                                <a href={href} rel="noreferrer" target="_blank">
                                  {truth.openRow}
                                </a>
                              )}
                            </li>
                          )
                        })}
                      </ul>
                    )}
                    {(truthSummary.total ?? 0) > 0 && (
                      <p className="ab-simulate__links">
                        <a href={`${adminRoute}/collections/rule-simulation-rows?${truthRowsFilter}`} rel="noreferrer" target="_blank">
                          {fill(truth.viewAll, { n: truthSummary.total ?? 0 })}
                        </a>
                      </p>
                    )}
                  </section>
                )}
                <p className="ab-simulate__links">
                  <a href={`${adminRoute}/collections/rule-simulations/${encodeURIComponent(record.id)}`} rel="noreferrer" target="_blank">
                    {labels.viewRecord}
                  </a>
                </p>
              </>
            )}
          </div>
          <div className="confirmation-modal__controls">
            {done || failed ? (
              <Button buttonStyle="secondary" onClick={() => closeModal(slug)} size="large" type="button">
                {labels.close}
              </Button>
            ) : (
              <>
                <Button buttonStyle="secondary" disabled={busy} onClick={() => closeModal(slug)} size="large" type="button">
                  {labels.cancel}
                </Button>
                <Button
                  buttonStyle="primary"
                  disabled={busy || nothingPicked}
                  extraButtonProps={{ 'data-testid': 'simulate-run', title: nothingPicked ? labels.pickAtLeast : undefined }}
                  onClick={() => void run()}
                  size="large"
                  type="button"
                >
                  {busy ? labels.running : labels.submit}
                </Button>
              </>
            )}
          </div>
        </div>
      </Modal>
    </span>
  )
}
