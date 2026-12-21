import { Fragment } from 'react'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import { PageTitle } from '@/components/AppShell'
import { FavoriteStar } from '@/components/FavoriteStar'
import { ListPager } from '@/components/ListPager'
import { ResizableTable } from '@/components/ResizableTable'
import { importJobRoute } from '@/lib/adminRoutes'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { countText } from '@/i18n/dictionaries'
import { getT } from '@/i18n/server'
import { formatParameterValue } from '@/lib/utils/format'
import { getPayloadClient } from '@/lib/payload'
import { findFavorite, loadMaterialDetail, loadMaterialUsageProjects, loadMaterialUsageSummary } from '@/modules/materials'
import { formatDateTime } from '@/lib/utils/datetime'

export const dynamic = 'force-dynamic'

// 标准化参数的展示顺序：键 → 词典键
const parameterKeys = ['category', 'package', 'resistance', 'capacitance', 'tolerance', 'voltage', 'power', 'inductance', 'frequency', 'temperature'] as const

// 指标卡里的日期时间：日期与时间各占一行（样式 .metric-value-datetime）。指标卡的数字字号大，手机宽度下一张卡放不下整串，
// 通用的「数字太长就任意处断开」会把日期从数字中间断开（「11/25/202」 + 「6,」）
const DateTimeMetric = ({ value, locale }: { value: string; locale: string }) => {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return <div className="metric-value">—</div>
  return (
    <div className="metric-value metric-value-datetime">
      <span>{date.toLocaleDateString(locale)}</span>
      <span>{date.toLocaleTimeString(locale, { hour12: false })}</span>
    </div>
  )
}

export default async function MaterialDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { id } = await params
  const query = await searchParams
  const user = await requireAuthenticatedUser()
  const { locale, t } = await getT()
  const detail = await loadMaterialDetail(id, user).catch(() => null)
  if (!detail) notFound()
  const { material, parameters, aliases, sourceJob } = detail

  // 复用（清单第 196 节）：现状的汇总与项目列表，按最近使用倒序分页（数据由定时同步按复核结论推导）。
  // 使用数据按调用人的客户范围收窄（与集合 read 策略同一个判定）；范围判定为拒绝时按空数据显示空状态
  const payload = await getPayloadClient()
  const usagePage = Math.max(1, Number(typeof query.page === 'string' ? query.page : 0) || 1)
  const [usageSummary, usageProjects] = await Promise.all([
    loadMaterialUsageSummary(payload, id, user).catch(() => null),
    loadMaterialUsageProjects(payload, id, { page: usagePage, limit: 10 }, user).catch(() => null),
  ])
  // 页头操作区的「收藏」星标（资料这一轮）：只读一次收藏状态，切换由 FavoriteStar 自己发请求
  const favorite = await findFavorite(payload, { userId: String(user.id), materialId: material.id }).catch(() => null)

  // 生命周期按物料库口径显示（量产/试产/停产），与列表页一致；未收录的取值回退原文
  const lifecycleKey = `mat.lifecycle.${material.lifecycleStatus}`
  const lifecycle = t(lifecycleKey) === lifecycleKey ? material.lifecycleStatus : t(lifecycleKey)
  // 工序类别与成本口径同理走词典（matd.processCategory.* / matd.costBasis.*）；未收录的取值回退原文
  const dictionaryValue = (prefix: string, value: string) => {
    const dictionaryKey = `${prefix}.${value}`
    return t(dictionaryKey) === dictionaryKey ? value : t(dictionaryKey)
  }
  const record = (parameters ?? {}) as Record<string, unknown>
  const rows = parameterKeys
    .map((key) => [key, String(record[key] ?? '')] as const)
    .filter(([, value]) => value !== '' && value !== 'null' && value !== 'undefined')
  // 参数名走 param.* 词典；未收录的键回退显示键名
  const parameterLabel = (key: string) => {
    const dictionaryKey = `param.${key}`
    return t(dictionaryKey) === dictionaryKey ? key : t(dictionaryKey)
  }

  const field = (label: string, value: React.ReactNode) => (
    <div>
      <span className="muted">{label}</span>
      <strong>{value}</strong>
    </div>
  )

  return (
    <>
      <PageTitle
        title={material.materialCode || t('breadcrumb.materialDetail')}
        description={t('matd.desc').replace('{name}', material.normalizedName)}
        action={
          <div className="page-actions">
            {/* 收藏 / 取消（资料这一轮，只改页头操作区这一处）：切换由 FavoriteStar 发请求 */}
            <FavoriteStar initialFavorited={Boolean(favorite)} materialId={material.id} />
            {/* 改物料主数据可以走审批：带着这一条物料进治理页的「新建申请」对话框，由另一位有「物料：维护」的人批 */}
            <Link className="button" data-testid="matd-request-update" href={`/materials/governance?tab=requests&new=update&target=${material.id}`}>
              {t('matd.requestUpdate')}
            </Link>
            <Link className="button" data-testid="matd-request-deprecate" href={`/materials/governance?tab=requests&new=deprecate&target=${material.id}`}>
              {t('matd.requestDeprecate')}
            </Link>
            <Link className="button" href="/materials">{t('matd.back')}</Link>
          </div>
        }
      />

      <div className="metric-grid">
        <div className="card">
          <span className="muted">{t('mat.col.code')}</span>
          <div className="metric-value compact mono">{material.materialCode}</div>
        </div>
        <div className="card">
          <span className="muted">{t('mat.lifecycle')}</span>
          <div className="metric-value compact">{lifecycle}</div>
        </div>
        <div className="card">
          <span className="muted">{t('matd.libraryOrder')}</span>
          <div className="metric-value">{material.libraryOrder ?? '—'}</div>
        </div>
        <div className="card">
          <span className="muted">{t('matd.aliasCount')}</span>
          <div className="metric-value">{aliases.length}</div>
        </div>
      </div>

      <section className="panel job-detail">
        {field(t('mat.col.name'), material.normalizedName)}
        {field(t('mat.col.mfr'), material.manufacturer || '—')}
        {field(t('mat.col.pn'), material.manufacturerPN || '—')}
        {field(t('matd.category'), material.category || '—')}
        {field(t('matd.defaultPackage'), material.defaultPackage || '—')}
        {field(t('matd.active'), material.isActive ? t('common.yes') : t('common.no'))}
        {field(t('field.updatedAt'), formatDateTime(material.updatedAt, locale))}
        {sourceJob && (
          <div>
            <span className="muted">{t('matd.sourceJob')}</span>
            {/* 后台任务详情仅管理员/工程师/审计员可开；其它角色只显示类型 */}
            <Link href={importJobRoute(sourceJob.id)} title={sourceJob.id}>
              {t(`dash.jobType.${sourceJob.jobType}`) === `dash.jobType.${sourceJob.jobType}` ? sourceJob.jobType : t(`dash.jobType.${sourceJob.jobType}`)}
            </Link>
          </div>
        )}
      </section>

      {/* 成本与加工（第 197 节 A 路）：导入/回填写入的字段，与参数 JSON 同一可见范围（有物料读权限就能看）。
          存量行还没回填、或本来就这两项时显示「—」 */}
      <section className="panel job-detail">
        <h3>{t('matd.costSection')}</h3>
        {field(t('matd.processCategory'), material.processCategory ? dictionaryValue('matd.processCategory', material.processCategory) : '—')}
        {field(t('matd.packageFamily'), material.packageFamily || '—')}
        {field(t('matd.feeCode'), material.processingFeeCode.raw || '—')}
        {field(t('matd.feeCodeKey'), material.processingFeeCode.key || '—')}
        {field(t('matd.costBasis'), material.costBasis ? dictionaryValue('matd.costBasis', material.costBasis) : '—')}
        {field(t('matd.purchaseCost'), material.purchaseCost ?? '—')}
        {field(t('matd.libraryTotalCost'), material.libraryTotalCost ?? '—')}
        {field(t('matd.costRuleVersion'), material.costRuleVersion || '—')}
      </section>

      <section className="panel">
        <h3>{t('matd.parameters')}</h3>
        {rows.length > 0 ? (
          <ResizableTable storageKey="materials.detail.parameters">
            <table>
              <thead>
                <tr>
                  <th>{t('matd.paramName')}</th>
                  <th>{t('matd.paramValue')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(([key, value]) => (
                  <tr key={key}>
                    <td>{parameterLabel(key)}</td>
                    <td className="mono-num" title={value}>{formatParameterValue(value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ResizableTable>
        ) : (
          <p className="muted">{t('matd.noParameters')}</p>
        )}
      </section>

      <section className="panel">
        <h3>{t('matd.aliases')}</h3>
        {aliases.length > 0 ? (
          <ResizableTable storageKey="materials.detail.aliases">
            <table>
              <thead>
                <tr>
                  <th>{t('matd.aliasType')}</th>
                  <th>{t('matd.aliasValue')}</th>
                  <th>{t('matd.aliasVendor')}</th>
                  <th>{t('matd.aliasPrimary')}</th>
                </tr>
              </thead>
              <tbody>
                {aliases.map((alias) => (
                  <tr key={alias.id}>
                    <td>{alias.aliasType || '—'}</td>
                    <td className="mono">{alias.aliasValue}</td>
                    <td>{alias.vendorName || '—'}</td>
                    <td>{alias.isPrimary ? t('common.yes') : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ResizableTable>
        ) : (
          <p className="muted">{t('matd.noAliases')}</p>
        )}
      </section>

      {/* 复用（清单第 196 节，需求 R3）：现状汇总 + 项目列表。项目按 (客户, 项目名) 分组，
          每组带用到这只料的 BOM（最多 5 份，直接给通到 BOM 详情的链接）；数据由定时同步按复核结论推导 */}
      <section className="panel" data-testid="matd-reuse">
        <h3>{t('matd.reuse')}</h3>
        <p className="muted panel-desc">{t('matd.reuse.desc')}</p>
        {usageSummary && usageSummary.bomCount > 0 ? (
          <>
            <div className="metric-grid">
              <div className="card">
                <span className="muted">{t('matd.reuse.bomCount')}</span>
                <div className="metric-value">{usageSummary.bomCount}</div>
              </div>
              <div className="card">
                <span className="muted">{t('matd.reuse.projectCount')}</span>
                <div className="metric-value">{usageSummary.projectCount}</div>
              </div>
              <div className="card">
                <span className="muted">{t('matd.reuse.firstUsed')}</span>
                {usageSummary.firstUsedAt ? <DateTimeMetric locale={locale} value={usageSummary.firstUsedAt} /> : <div className="metric-value">—</div>}
              </div>
              <div className="card">
                <span className="muted">{t('matd.reuse.lastUsed')}</span>
                {usageSummary.lastUsedAt ? <DateTimeMetric locale={locale} value={usageSummary.lastUsedAt} /> : <div className="metric-value">—</div>}
              </div>
            </div>
            {usageProjects && usageProjects.projects.length > 0 ? (
              <>
                <h4>{t('matd.reuse.projects')}</h4>
                <ResizableTable storageKey="materials.detail.reuse">
                  <table>
                    <thead>
                      <tr>
                        <th>{t('matd.reuse.col.project')}</th>
                        <th>{t('matd.reuse.col.customer')}</th>
                        <th>{t('matd.reuse.col.count')}</th>
                        <th>{t('matd.reuse.lastUsed')}</th>
                        <th>{t('matd.reuse.col.boms')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {usageProjects.projects.map((project) => (
                        <tr key={`${project.customerId}|${project.projectName}`}>
                          <td>{project.projectName || '—'}</td>
                          <td>{project.customerName || '—'}</td>
                          <td className="mono-num">{project.bomCount}</td>
                          <td>{formatDateTime(project.lastUsedAt, locale)}</td>
                          <td>
                            {project.boms.map((bom, index) => (
                              <Fragment key={bom.id}>
                                {index > 0 && '、'}
                                <Link href={`/bom/${bom.id}`} title={bom.label}>
                                  {bom.label}
                                </Link>
                              </Fragment>
                            ))}
                            {project.bomCount > project.boms.length && (
                              <span className="muted"> {countText(locale, 'matd.reuse.moreBoms', project.bomCount - project.boms.length)}</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </ResizableTable>
                <ListPager
                  basePath={`/materials/${id}`}
                  limit={10}
                  page={usagePage}
                  params={query}
                  totalDocs={usageProjects.total}
                />
              </>
            ) : null}
          </>
        ) : (
          <p className="muted">{t('matd.reuse.empty')}</p>
        )}
      </section>
    </>
  )
}
