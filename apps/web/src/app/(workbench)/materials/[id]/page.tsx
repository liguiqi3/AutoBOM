import Link from 'next/link'
import { notFound } from 'next/navigation'

import { PageTitle } from '@/components/AppShell'
import { ResizableTable } from '@/components/ResizableTable'
import { importJobRoute } from '@/lib/adminRoutes'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getT } from '@/i18n/server'
import { formatParameterValue } from '@/lib/utils/format'
import { loadMaterialDetail } from '@/modules/materials'
import { formatDateTime } from '@/lib/utils/datetime'

export const dynamic = 'force-dynamic'

// 标准化参数的展示顺序：键 → 词典键
const parameterKeys = ['category', 'package', 'resistance', 'capacitance', 'tolerance', 'voltage', 'power', 'inductance', 'frequency', 'temperature'] as const

export default async function MaterialDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const user = await requireAuthenticatedUser()
  const { locale, t } = await getT()
  const detail = await loadMaterialDetail(id, user).catch(() => null)
  if (!detail) notFound()
  const { material, parameters, aliases, sourceJob } = detail

  // 生命周期按物料库口径显示（量产/试产/停产），与列表页一致；未收录的取值回退原文
  const lifecycleKey = `mat.lifecycle.${material.lifecycleStatus}`
  const lifecycle = t(lifecycleKey) === lifecycleKey ? material.lifecycleStatus : t(lifecycleKey)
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
    </>
  )
}
