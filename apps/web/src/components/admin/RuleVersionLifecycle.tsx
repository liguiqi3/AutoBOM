import type { Payload, PayloadRequest } from 'payload'
import React from 'react'

import { can } from '@/lib/access/policy'
import { translate } from '@/i18n/dictionaries'
import { labelColon } from '@/i18n/format'
import { localeOf } from '@/i18n/language'
import { readSystemSettings } from '@/lib/settings'
import {
  describeGateProblem,
  describeLatestSimulation,
  evaluatePublishGate,
  readRuleVersionStats,
  type LatestSimulationView,
  type PublishGateEvaluation,
} from '@/modules/rules'
import type { User } from '@/payload-types'

import type { ConfirmActionLabels, ConfirmOverride } from './ConfirmActionButton'
import { CopyVersionButton } from './CopyVersionButton'
import { MergeVersionsButton, type MergeOption } from './MergeVersionsButton'
import { RuleVersionTransitionButton } from './RuleVersionTransitionButton'
import { SimulateVersionButton } from './SimulateVersionButton'

// Payload 渲染编辑页的插槽组件时传入的属性：文档 ID、当前用户、请求上下文里的 Payload 实例与后台语言
type Props = {
  id?: number | string | null
  user?: User | null
  payload?: Payload
  i18n?: PayloadRequest['i18n']
}

const transitionLabels = (
  t: (key: string) => string,
  code: string,
  action: 'publish' | 'archive',
  notice: string,
): ConfirmActionLabels => ({
  submit: t(`adm.ver.${action}Submit`),
  submitting: t(`adm.ver.${action === 'publish' ? 'publishing' : 'archiving'}`),
  heading: t(`adm.ver.${action}Heading`),
  body: t(`adm.ver.${action}Body`).replace('{code}', code),
  confirm: t(`adm.ver.${action}Confirm`),
  cancel: t('common.cancel'),
  success: notice,
})

const RULE_SLUGS = ['classification-rules', 'package-rules', 'regex-patterns'] as const
const familyKey = (slug: (typeof RULE_SLUGS)[number]) => (slug === 'regex-patterns' ? 'operators' : slug === 'package-rules' ? 'package' : 'classification')

const percent = (value: number) => `${value.toFixed(2)}%`
const signed = (value: number) => `${value >= 0 ? '+' : ''}${value.toFixed(2)}`
const when = (value: string, locale: string) => {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat(locale, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(date)
}
const fill = (template: string, values: Record<string, string | number>) =>
  Object.entries(values).reduce((text, [name, value]) => text.split(`{${name}}`).join(String(value)), template)

// 可供合并的其它版本：按创建时间倒序，每个带上三类规则的条数
const mergeOptions = async (payload: Payload, currentId: string, t: (key: string) => string): Promise<MergeOption[]> => {
  const [versions, stats] = await Promise.all([
    payload.find({ collection: 'rule-versions', sort: '-createdAt', limit: 100, depth: 0, overrideAccess: true }).catch(() => null),
    readRuleVersionStats().catch(() => null),
  ])
  if (!versions) return []
  return versions.docs
    .filter((doc) => String(doc.id) !== currentId)
    .map((doc) => {
      const counts = stats?.counts.get(String(doc.id))
      const summary = RULE_SLUGS.map((slug) => `${t(`adm.ver.${familyKey(slug)}`)} ${counts?.[slug] ?? 0}`).join(' · ')
      return { code: String(doc.versionCode ?? ''), id: String(doc.id), status: (doc.status || 'draft') as MergeOption['status'], summary }
    })
}

// 发布前仿真要用的三组选项：可作为基线的已发布版本、当前用户够得着的解析完成的 BOM、系统设置里固定样本清单的份数。
// BOM 一律带当前用户、过访问控制；条数上限与弹窗的展示空间一致
const simulationOptions = async (payload: Payload, user: User | null | undefined) => {
  const [published, boms, settings] = await Promise.all([
    payload.find({ collection: 'rule-versions', where: { status: { equals: 'published' } }, sort: '-publishedAt', limit: 30, depth: 0, overrideAccess: true }).catch(() => null),
    payload
      .find({ collection: 'bom-files', where: { parseStatus: { equals: 'completed' } }, sort: '-createdAt', limit: 20, depth: 1, user: user ?? undefined, overrideAccess: false })
      .catch(() => null),
    readSystemSettings(payload).catch(() => null),
  ])
  return {
    publishedCount: published?.totalDocs ?? 0,
    baselineOptions: (published?.docs ?? []).map((doc) => ({ id: String(doc.id), versionCode: String(doc.versionCode ?? '') })),
    boms: ((boms?.docs ?? []) as Array<{ id: string; versionLabel?: string; rowCount?: number; customer?: unknown }>).map((bom) => ({
      id: String(bom.id),
      versionLabel: String(bom.versionLabel || bom.id),
      customerName: bom.customer && typeof bom.customer === 'object' ? String((bom.customer as { name?: string }).name || '') : '',
      rowCount: Number(bom.rowCount || 0),
    })),
    presetCount: settings?.ruleSimulationSampleBomIds.length ?? 0,
  }
}

// 规则版本编辑页的生命周期条（渲染在文档操作按钮旁边）：处境说明、三类规则的条数（点进去是这个版本的规则），
// 最近一次仿真的结论与发布门槛的状态，以及发布、归档、复制为新草稿、合并四个操作——都先弹确认框，说清楚做了之后会发生什么。
// 发布门槛在服务端预算：不满足时发布按钮不可点，原因就在旁边的处境说明里。仿真门槛没过时按钮照常可点：
// 确认框里说清拦在哪里，要越过就得写原因。这里只决定显示什么，真正的权限与门槛在集合钩子那一层把关
export const RuleVersionLifecycle = async ({ id, user, payload, i18n }: Props) => {
  if (!payload || !id) return null
  // 与后台表单同一条读取路径（带当前用户、过访问控制）：条数与处境说明由集合的读取钩子算好。
  // 本地读取不带后台语言时，读取钩子会按回退语言算处境说明：英文界面下说明成了中文，
  // 发布按钮又是拿说明文字来判断能不能点的，结果完整的草稿也发不出去。所以把插槽收到的后台语言传进去
  const version = await payload
    .findByID({
      collection: 'rule-versions',
      id,
      depth: 0,
      user: user ?? undefined,
      overrideAccess: false,
      req: { i18n } as PayloadRequest,
    })
    .catch(() => null)
  if (!version) return null

  const locale = localeOf(i18n?.language)
  const t = (key: string) => translate(locale, key)
  const code = String(version.versionCode ?? '')
  const versionId = String(version.id)
  const status = version.status || 'draft'
  const note = version.stateNote ?? ''
  const canManage = Boolean(user && can(user, 'rules.publish'))
  const counts: Record<(typeof RULE_SLUGS)[number], number> = {
    'classification-rules': Number(version.classificationCount ?? 0),
    'package-rules': Number(version.packageCount ?? 0),
    'regex-patterns': Number(version.regexCount ?? 0),
  }
  const filter = encodeURIComponent('where[ruleVersion][equals]')
  const adminRoute = payload.config.routes.admin
  // 处境说明的色调：运行中与候选是绿色，缺规则的草稿是琥珀色，已归档与不是运行采用的版本是灰色
  const tone =
    status === 'archived' ? 'muted' : status === 'published' ? (version.isActive ? 'ok' : 'muted') : note === t('adm.ver.candidate') ? 'ok' : 'warn'
  // 只有草稿页需要仿真选项与门槛；归档页与已发布页不查
  const isDraft = status === 'draft'
  const simulation = canManage && isDraft ? await simulationOptions(payload, user) : { publishedCount: 0, baselineOptions: [], boms: [], presetCount: 0 }
  const [latest, gate] =
    canManage && isDraft
      ? await Promise.all([
          describeLatestSimulation(payload, versionId).catch(() => null),
          evaluatePublishGate(payload, versionId).catch(() => null) as Promise<PublishGateEvaluation | null>,
        ])
      : [null, null]
  const blocked = Boolean(gate?.settings.enabled && !gate.verdict.ok)
  const blockedMessage = gate && !gate.verdict.ok ? describeGateProblem(gate.verdict, gate.settings, t) : ''
  // 仿真门槛没过时发布框里的那一块：拦在哪里 + 必须填写的原因
  const override: ConfirmOverride | undefined = blocked
    ? {
        blockedMessage,
        reasonLabel: t('adm.ver.overrideReasonLabel'),
        reasonPlaceholder: t('adm.ver.overrideReasonPlaceholder'),
        requiredMessage: t('adm.ver.gate.overrideReasonRequired'),
        minLength: 5,
        maxLength: 500,
      }
    : undefined
  const rowsFilter = encodeURIComponent('where[simulation][equals]')
  const simulationLink = (simulationId: string, withRows: boolean) => (
    <span className="ab-life__sim-links">
      {withRows && (
        <a href={`${adminRoute}/collections/rule-simulation-rows?${rowsFilter}=${encodeURIComponent(simulationId)}`} rel="noreferrer" target="_blank">
          {t('adm.sim.viewRows')}
        </a>
      )}
      <a href={`${adminRoute}/collections/rule-simulations/${encodeURIComponent(simulationId)}`} rel="noreferrer" target="_blank">
        {t('adm.sim.viewRecord')}
      </a>
    </span>
  )
  const latestText = (item: LatestSimulationView) =>
    `${t('adm.sim.latest')}${fill(t('adm.sim.summary'), {
      baseline: percent(item.baselineRate),
      draft: percent(item.candidateRate),
      delta: signed(item.rateDelta),
      lost: item.lostCount,
      changed: item.changedCount,
    })} · ${[item.requestedByName, when(item.createdAt, locale)].filter(Boolean).join(' · ')}`

  return (
    <div className={`ab-life ab-life--${tone}`}>
      <span className="ab-life__note" title={note}>
        {note}
      </span>
      <span className="ab-life__counts">
        {RULE_SLUGS.map((slug) => (
          <a
            className="ab-life__count"
            href={`${adminRoute}/collections/${slug}?${filter}=${encodeURIComponent(versionId)}`}
            key={slug}
            title={t('adm.ver.rulesOf').replace('{family}', t(`adm.ver.${familyKey(slug)}`))}
          >
            {t(`adm.ver.${familyKey(slug)}`)} <span className="mono">{counts[slug]}</span>
          </a>
        ))}
      </span>
      {latest && (
        <span
          className={`ab-life__sim ab-life__sim--${latest.stale || latest.baselineStale ? 'warn' : latest.gatePassed ? 'ok' : 'danger'}`}
          data-testid="simulation-latest"
          title={latestText(latest)}
        >
          {latestText(latest)}
          {latest.stale && ` ${t('adm.sim.stale')}`}
          {!latest.stale && latest.baselineStale && ` ${t('adm.sim.baselineChanged')}`}
          {simulationLink(latest.id, latest.storedRows > 0)}
        </span>
      )}
      {gate && (
        <span className={`ab-life__sim ab-life__sim--${blocked ? 'danger' : 'ok'}`} data-testid="simulation-gate" title={blocked ? blockedMessage : undefined}>
          {blocked ? `${t('adm.sim.gateBlocked')}${blockedMessage}` : gate.settings.enabled ? t('adm.sim.gateOk') : t('adm.sim.gateOff')}
        </span>
      )}
      {status === 'published' && version.publishGateOverridden && (
        <span className="ab-life__sim ab-life__sim--warn" data-testid="simulation-overridden" title={version.publishGateReason ?? ''}>
          {`${t('adm.sim.gateOverridden')}${version.publishGateReason ? `${labelColon(locale)}${version.publishGateReason}` : ''}`}
        </span>
      )}
      {canManage && isDraft && (
        <RuleVersionTransitionButton
          buttonStyle="primary"
          disabled={note !== t('adm.ver.candidate')}
          disabledReason={note}
          failed={t('ver.actionFailed')}
          labels={transitionLabels(t, code, 'publish', t('adm.ver.published'))}
          next="published"
          override={override}
          versionId={versionId}
        />
      )}
      {canManage && status !== 'archived' && (
        <RuleVersionTransitionButton
          failed={t('ver.actionFailed')}
          labels={transitionLabels(t, code, 'archive', t('adm.ver.archivedNotice'))}
          next="archived"
          versionId={versionId}
        />
      )}
      {canManage && isDraft && (
        <SimulateVersionButton
          adminRoute={adminRoute}
          baselineOptions={simulation.baselineOptions}
          boms={simulation.boms}
          currentCode={code}
          currentId={versionId}
          defaultSource={simulation.presetCount > 0 ? 'preset' : 'latest'}
          labels={{
            baselineLabel: t('adm.sim.baselineLabel'),
            body: t('adm.sim.body'),
            bomLabel: t('adm.sim.sampleLabel'),
            cancel: t('common.cancel'),
            close: t('common.close'),
            counts: t('adm.sim.counts'),
            custom: t('adm.sim.custom'),
            failed: t('adm.sim.failed'),
            failures: { draft_gone: t('adm.sim.failure.draft_gone'), samples_gone: t('adm.sim.failure.samples_gone') },
            gateFailed: t('adm.sim.gateFailed'),
            gatePassed: t('adm.sim.gatePassed'),
            heading: t('adm.sim.heading'),
            latest: t('adm.sim.allBoms'),
            latestPublished: t('adm.sim.latestPublished'),
            noBaseline: t('adm.sim.noBaseline'),
            noDiffs: t('adm.sim.noDiffs'),
            pickAtLeast: t('adm.sim.pickAtLeast'),
            preset: t('adm.sim.preset'),
            rateRow: t('adm.sim.rateRow'),
            rowsTruncated: t('adm.sim.rowsTruncated'),
            running: t('adm.sim.running'),
            submit: t('adm.sim.submit'),
            // 拿真值表核对的一块：叫法与工作台「报表」里的真值表核对共用同一批词
            truth: {
              baseline: t('adm.sim.baselineLabel'),
              consistent: t('rpt.truth.kpi.consistent'),
              draft: t('rw.draft'),
              expectedMaterial: t('feat.truth-tables.s3.title'),
              kinds: {
                expected_mismatch: t('rpt.truth.kind.expected_mismatch'),
                category_conflict: t('rpt.truth.kind.category_conflict'),
                no_candidate: t('rpt.truth.kind.no_candidate'),
              },
              noTop: t('rpt.truth.kind.no_candidate'),
              none: t('adm.sim.truth.none'),
              openRow: t('rpt.truth.openRow'),
              summary: t('rpt.truth.summary'),
              title: t('rpt.truth.title'),
              truthCategory: t('adm.benchmark.colCategory'),
              uncertain: t('rpt.truth.kpi.uncertain'),
              viewAll: t('adm.sim.truth.viewAll'),
            },
            truncatedNote: t('adm.sim.truncatedNote'),
            viewRecord: t('adm.sim.viewRecord'),
            viewRows: t('adm.sim.viewRowsN'),
            waiting: t('adm.sim.waiting'),
            workerHint: t('adm.sim.workerHint'),
          }}
          locale={locale}
          presetCount={simulation.presetCount}
          publishedCount={simulation.publishedCount}
        />
      )}
      {canManage && (
        <>
          <CopyVersionButton
            compact
            labels={{
              body: t('adm.regex.copyBody'),
              cancel: t('common.cancel'),
              confirm: t('adm.regex.copyConfirm'),
              failed: t('adm.regex.copyFailed'),
              heading: t('adm.regex.copyHeading'),
              submit: t('adm.regex.copySubmit'),
              submitting: t('adm.regex.copySubmitting'),
              success: t('adm.ver.versionCreated').replace('{code}', code),
            }}
            versionCode={code}
            versionId={versionId}
          />
          <MergeVersionsButton
            currentCode={code}
            currentId={versionId}
            labels={{
              cancel: t('common.cancel'),
              confirm: t('adm.ver.mergeConfirm'),
              created: t('adm.ver.versionCreated'),
              empty: t('adm.ver.mergeEmpty'),
              failed: t('adm.ver.mergeFailed'),
              heading: t('adm.ver.mergeHeading'),
              merging: t('adm.ver.mergeMerging'),
              none: t('adm.ver.mergeNone'),
              pick: t('adm.ver.mergePick'),
              submit: t('adm.ver.mergeSubmit'),
            }}
            versions={await mergeOptions(payload, versionId, t)}
          />
        </>
      )}
      {!canManage && <span className="ab-life__hint">{t('adm.ver.staffHint')}</span>}
    </div>
  )
}
