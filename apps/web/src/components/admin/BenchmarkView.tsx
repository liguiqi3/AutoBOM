import Link from 'next/link'
import type { AdminViewServerProps } from 'payload'
import React from 'react'

import { UNMATCHED_REASON_META, type ConfidenceLevel, type UnmatchedReason } from '@autobom/core'
import { ResizableTable } from '@/components/ResizableTable'
import { translate } from '@/i18n/dictionaries'
import { localeOf } from '@/i18n/language'
import { confidenceText, loadBenchmarkDashboard, unmatchedReasonText } from '@/modules/matching'
import { loadRuleEffectiveness } from '@/modules/rules'
import type { User } from '@/payload-types'

const percent = (value: number) => `${(value * 100).toFixed(1)}%`

const sourceLabels: Record<string, string> = {
  pn: 'PN',
  precise: 'PARAM',
  gear: 'GEAR',
  truth: 'TRUTH',
  rule: 'RULE',
}

// Payload 后台「基准与规则质量」视图（/admin/benchmark）：
// 黄金基准（锁定样本，匹配率不低于基线即通过）+ 最近 15 次匹配运行的质量趋势 + 规则有效性统计。
// 读取一律显式关闭 overrideAccess 并带上当前用户；统计口径与发布前仿真、CI 闸门同源
export const BenchmarkView = async ({ initPageResult }: AdminViewServerProps) => {
  const { req } = initPageResult
  const payload = req.payload
  const user = req.user as User | undefined
  // 后台界面的语言（六种之一；不是的按中文）。置信分级与未匹配原因的叫法按它从词典取（核心包自己只带中英两种）
  const locale = localeOf(req.i18n?.language)
  const t = (key: string) => translate(locale, key)
  // 统计里的原因代码不在核心包的清单里时（旧数据），原样显示代码
  const reasonLabel = (reason: string): string =>
    Object.hasOwn(UNMATCHED_REASON_META, reason) ? unmatchedReasonText(reason as UnmatchedReason, locale) : reason

  const { golden, recentRuns, confidenceTotals, unmatchedReasonTotals } = await loadBenchmarkDashboard(payload, user ?? null)
  const effectiveness = await loadRuleEffectiveness(payload, { user: user ?? null })

  const confidenceLevels: ConfidenceLevel[] = ['high', 'medium', 'low']
  const confidenceEntries = confidenceLevels.filter((level) => (confidenceTotals[level] || 0) > 0)
  const reasonEntries = Object.entries(unmatchedReasonTotals)
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1])

  return (
    <div className="ab">
      <header className="ab__head">
        <div>
          <h1>{t('adm.benchmark.title')}</h1>
          <p>{t('adm.benchmark.desc')}</p>
        </div>
        <div className="ab__actions">
          <Link className="ab__link" href="/admin/collections/rule-versions">
            {t('adm.benchmark.linkVersions')}
          </Link>
          <Link className="ab__link" href="/matching-runs">
            {t('adm.benchmark.linkRuns')}
          </Link>
        </div>
      </header>

      <section className="ab__kpis" aria-label={t('adm.benchmark.goldenTitle')}>
        <div className="ab__kpi">
          <span className="ab__kpi-label">{t('adm.benchmark.goldenRate')}</span>
          <span className="ab__kpi-value">{percent(golden.matchRate)}</span>
        </div>
        <div className="ab__kpi">
          <span className="ab__kpi-label">{t('adm.benchmark.goldenBaseline')}</span>
          <span className="ab__kpi-value">{percent(golden.baselineRate)}</span>
        </div>
        <div className={`ab__kpi${golden.gate.passed ? '' : ' ab__kpi--danger'}`}>
          <span className="ab__kpi-label">{t('adm.benchmark.gate')}</span>
          <span className="ab__kpi-value">
            <span className={`ab-pill ab-pill--${golden.gate.passed ? 'ok' : 'danger'}`}>{golden.gate.passed ? t('adm.benchmark.gatePassed') : t('adm.benchmark.gateFailed')}</span>
          </span>
        </div>
        <div className="ab__kpi">
          <span className="ab__kpi-label">{t('adm.benchmark.ruleOverride')}</span>
          <span className="ab__kpi-value">{effectiveness.summary.overallOverrideRate === null ? '—' : percent(effectiveness.summary.overallOverrideRate)}</span>
        </div>
      </section>

      <div className="ab__grid">
        <section className="ab__card">
          <h2>{t('adm.benchmark.goldenTitle')}</h2>
          <ResizableTable className="ab-table-wrap" storageKey="admin.benchmark.golden">
            <table className="ab-table">
              <thead>
                <tr>
                  <th>{t('adm.benchmark.colCase')}</th>
                  <th>{t('adm.benchmark.colExpect')}</th>
                  <th>{t('adm.benchmark.colActual')}</th>
                  <th>{t('field.score')}</th>
                  <th>{t('run.d.confidence')}</th>
                </tr>
              </thead>
              <tbody>
                {golden.cases.map((item) => (
                  <tr key={item.id}>
                    <td title={item.id}>{item.label}</td>
                    <td>{item.expectMatched ? t('adm.benchmark.matched') : t('adm.benchmark.unmatched')}</td>
                    <td>
                      <span className={`ab-pill ab-pill--${item.passed ? 'ok' : 'danger'}`}>{item.passed ? t('adm.benchmark.pass') : t('adm.benchmark.fail')}</span>
                      <span className="ab-table-note">{item.actualMaterialId || item.unmatchedReason || '—'}</span>
                    </td>
                    <td>{item.score ?? '—'}</td>
                    <td>{item.confidence ? confidenceText(item.confidence, locale) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ResizableTable>
        </section>

        <section className="ab__card">
          <h2>{t('adm.benchmark.confidenceTitle')}</h2>
          {confidenceEntries.length === 0 ? (
            <p className="ab__empty">{t('adm.empty')}</p>
          ) : (
            <ul className="ab-bar-list">
              {confidenceEntries.map((level) => {
                const total = confidenceEntries.reduce((sum, key) => sum + confidenceTotals[key], 0)
                const share = total > 0 ? confidenceTotals[level] / total : 0
                return (
                  <li key={level}>
                    <span className="ab-bar-label">{confidenceText(level, locale)}</span>
                    <span className="ab-bar-track">
                      <span className={`ab-bar-fill ab-bar-fill--${level}`} style={{ width: `${Math.round(share * 100)}%` }} />
                    </span>
                    <span className="ab-bar-value">{confidenceTotals[level]}</span>
                  </li>
                )
              })}
            </ul>
          )}
          <h2 className="ab-sub">{t('adm.benchmark.unmatchedTitle')}</h2>
          {reasonEntries.length === 0 ? (
            <p className="ab__empty">{t('adm.empty')}</p>
          ) : (
            <ul className="ab-bar-list">
              {reasonEntries.map(([reason, count]) => {
                const label = reasonLabel(reason)
                const total = reasonEntries.reduce((sum, [, n]) => sum + n, 0)
                return (
                  <li key={reason}>
                    <span className="ab-bar-label" title={label}>
                      {label}
                    </span>
                    <span className="ab-bar-track">
                      <span className="ab-bar-fill ab-bar-fill--reason" style={{ width: `${total > 0 ? Math.round((count / total) * 100) : 0}%` }} />
                    </span>
                    <span className="ab-bar-value">{count}</span>
                  </li>
                )
              })}
            </ul>
          )}
        </section>

        <section className="ab__card">
          <h2>{t('adm.benchmark.recentTitle')}</h2>
          {recentRuns.length === 0 ? (
            <p className="ab__empty">{t('adm.empty')}</p>
          ) : (
            <ResizableTable className="ab-table-wrap" storageKey="admin.benchmark.runs">
              <table className="ab-table">
                <thead>
                  <tr>
                    <th>{t('adm.benchmark.colBom')}</th>
                    <th>{t('adm.benchmark.colRuleVersion')}</th>
                    <th>{t('field.rate')}</th>
                    <th>{t('run.d.confidence')}</th>
                  </tr>
                </thead>
                <tbody>
                  {recentRuns.map((run) => (
                    <tr key={run.id}>
                      <td>
                        <a className="ab-link" href={`/matching-runs/${run.id}`} title={run.bomLabel}>
                          {run.bomLabel || '—'}
                        </a>
                      </td>
                      <td title={run.ruleVersionCode}>{run.ruleVersionCode || '—'}</td>
                      <td>{percent(run.successRate)}</td>
                      <td className="ab-table-note">
                        {confidenceLevels.map((level) => `${confidenceText(level, locale)} ${run.confidenceCounts[level]}`).join(' · ')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ResizableTable>
          )}
        </section>

        <section className="ab__card">
          <h2>{t('adm.benchmark.effectTitle')}</h2>
          <p className="ab__empty">{t('adm.benchmark.effectDesc')}</p>
          <ResizableTable className="ab-table-wrap" storageKey="admin.benchmark.rules">
            <table className="ab-table">
              <thead>
                <tr>
                  <th>{t('adm.benchmark.colRule')}</th>
                  <th>{t('adm.benchmark.colCategory')}</th>
                  <th>{t('adm.benchmark.colHits')}</th>
                  <th>{t('adm.benchmark.colTop1')}</th>
                  <th>{t('adm.benchmark.colConfirmed')}</th>
                  <th>{t('adm.benchmark.colOverridden')}</th>
                  <th>{t('adm.benchmark.colOverrideRate')}</th>
                </tr>
              </thead>
              <tbody>
                {effectiveness.classificationRules.slice(0, 12).map((rule) => (
                  <tr key={`${rule.ruleVersionId}|${rule.ruleName}`}>
                    <td title={rule.versionCode}>
                      {rule.ruleName || '—'}
                      {/* 同一版本内的同名规则（旧规则库里一类多条关键词变体）合并成一行 */}
                      {rule.groupSize > 1 && <span className="ab-table-note">{t('adm.benchmark.groupOf').replace('{n}', String(rule.groupSize))}</span>}
                    </td>
                    <td>{rule.category || '—'}</td>
                    <td>{rule.hitCount}</td>
                    <td>{rule.top1HitCount}</td>
                    <td>{rule.confirmedCount}</td>
                    <td className={rule.overriddenCount > 0 ? 'ab-table-num--danger' : ''}>{rule.overriddenCount}</td>
                    <td>{rule.overrideRate === null ? '—' : percent(rule.overrideRate)}</td>
                  </tr>
                ))}
                {effectiveness.classificationRules.length === 0 && (
                  <tr>
                    <td colSpan={7}>{t('adm.empty')}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </ResizableTable>
          <h2 className="ab-sub">{t('adm.benchmark.strategyTitle')}</h2>
          <ResizableTable className="ab-table-wrap" storageKey="admin.benchmark.sources">
            <table className="ab-table">
              <thead>
                <tr>
                  <th>{t('field.source')}</th>
                  <th>{t('adm.benchmark.colHits')}</th>
                  <th>{t('adm.benchmark.colTop1')}</th>
                  <th>{t('adm.benchmark.colConfirmed')}</th>
                  <th>{t('adm.benchmark.colOverridden')}</th>
                  <th>{t('adm.benchmark.colOverrideRate')}</th>
                </tr>
              </thead>
              <tbody>
                {effectiveness.strategyBreakdown.map((row) => (
                  <tr key={row.source}>
                    <td>{sourceLabels[row.source] || row.source}</td>
                    <td>{row.hitCount}</td>
                    <td>{row.top1HitCount}</td>
                    <td>{row.confirmedCount}</td>
                    <td className={row.overriddenCount > 0 ? 'ab-table-num--danger' : ''}>{row.overriddenCount}</td>
                    <td>{row.overrideRate === null ? '—' : percent(row.overrideRate)}</td>
                  </tr>
                ))}
                {effectiveness.strategyBreakdown.length === 0 && (
                  <tr>
                    <td colSpan={6}>{t('adm.empty')}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </ResizableTable>
        </section>
      </div>
    </div>
  )
}
