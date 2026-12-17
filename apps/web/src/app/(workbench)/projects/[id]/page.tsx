import Link from 'next/link'
import { notFound } from 'next/navigation'

import { PageTitle } from '@/components/AppShell'
import { ResizableTable } from '@/components/ResizableTable'
import { StatusBadge } from '@/components/StatusBadge'
import { getT } from '@/i18n/server'
import { can } from '@/lib/access/policy'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getPayloadClient } from '@/lib/payload'
import { formatDateTime } from '@/lib/utils/datetime'
import { getProject } from '@/modules/customers'

export const dynamic = 'force-dynamic'

export default async function ProjectDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const user = await requireAuthenticatedUser()
  const { locale, t } = await getT()

  if (!can(user, 'customers.read')) {
    return (
      <>
        <PageTitle title={t('page.projectDetail.title')} />
        <section className="card">
          <p className="muted">{t('prj.noPermission')}</p>
          <p>
            <Link className="button" href="/dashboard">
              {t('common.backWorkbench')}
            </Link>
          </p>
        </section>
      </>
    )
  }

  const payload = await getPayloadClient()
  const project = await getProject(payload, id, user).catch(() => null)
  if (!project) notFound()

  const canImport = can(user, 'bom.import')
  const canReadBom = can(user, 'bom.read')

  return (
    <>
      <PageTitle
        action={
          <div style={{ display: 'flex', gap: 8 }}>
            <Link className="button" href="/projects">
              {t('prj.detail.back')}
            </Link>
            {canReadBom && (
              <Link className="button" href={`/review?projectId=${project.id}`}>
                {t('prj.detail.reviewQueue')}
              </Link>
            )}
            {/* 换版对比（阶段 5 N5-02）：同项目的 BOM 在对比页里排在最前，按创建时间取最新两版直接对比 */}
            {canReadBom && project.boms.filter((bom) => bom.parseStatus === 'completed').length >= 2 && (
              <Link className="button" data-testid="prj-compare-latest" href={`/bom/compare?base=${project.boms[1].id}&target=${project.boms[0].id}`}>
                {t('cmp.entry.latestTwo')}
              </Link>
            )}
            {canImport && project.boms.length >= 2 && (
              <Link className="button" data-testid="prj-merge-boms" href={`/bom/merge?customerId=${project.customerId}`}>
                {t('merge.entry')}
              </Link>
            )}
            {canImport && (
              <Link className="button primary" href={`/bom-import?customerId=${project.customerId}&projectId=${project.id}`}>
                {t('prj.detail.upload')}
              </Link>
            )}
          </div>
        }
        description={`${project.customerName} · ${project.code}`}
        title={project.name}
      />

      <div className="metric-grid" style={{ marginBottom: 14 }}>
        <div className="card">
          <span className="muted">{t('prj.col.status')}</span>
          <div style={{ marginTop: 6 }}>
            <StatusBadge value={project.status} />
          </div>
        </div>
        <div className="card">
          <span className="muted">{t('prj.col.boms')}</span>
          <div className="metric-value mono-num">{project.bomCount}</div>
        </div>
        <div className="card">
          <span className="muted">{t('prj.col.openReview')}</span>
          <div className="metric-value mono-num">{project.openReviewCount}</div>
        </div>
        <div className="card">
          <span className="muted">{t('prj.col.completedReview')}</span>
          <div className="metric-value mono-num">{project.completedReviewCount}</div>
        </div>
      </div>

      {project.notes && (
        <section className="panel" style={{ marginBottom: 14 }}>
          <h3 style={{ marginTop: 0 }}>{t('prj.col.notes')}</h3>
          <p style={{ marginBottom: 0, whiteSpace: 'pre-wrap' }}>{project.notes}</p>
        </section>
      )}

      <section className="panel">
        <h3 style={{ marginTop: 0 }}>{t('prj.detail.bomsTitle')}</h3>
        <ResizableTable storageKey="projects.detail.boms">
          <table>
            <thead>
              <tr>
                <th>{t('run.col.bom')}</th>
                <th>{t('field.status')}</th>
                <th>{t('field.rows')}</th>
                <th>{t('regex.col.priority')}</th>
                <th>{t('field.createdAt')}</th>
                <th>{t('field.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {project.boms.map((bom) => (
                <tr key={bom.id}>
                  <td>
                    <Link href={`/bom/${bom.id}`}>{bom.versionLabel}</Link>
                  </td>
                  <td>
                    <StatusBadge value={bom.parseStatus} />
                  </td>
                  <td className="mono-num">{bom.rowCount}</td>
                  <td>
                    <StatusBadge value={bom.reviewPriority} />
                  </td>
                  <td style={{ whiteSpace: 'nowrap' }}>{formatDateTime(bom.createdAt, locale)}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    <Link className="button sm" href={`/bom/${bom.id}`}>
                      {t('field.detail')}
                    </Link>{' '}
                    {bom.parseStatus === 'completed' && (
                      <Link className="button sm" href={`/review/${bom.id}`}>
                        {t('rq.action.open')}
                      </Link>
                    )}
                  </td>
                </tr>
              ))}
              {project.boms.length === 0 && (
                <tr>
                  <td className="muted" colSpan={6} style={{ padding: 20, textAlign: 'center' }}>
                    {t('prj.detail.bomsEmpty')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </ResizableTable>
      </section>
    </>
  )
}
