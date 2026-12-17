'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useMemo, useState } from 'react'

import { ResizableTable } from '@/components/ResizableTable'
import { StatusBadge } from '@/components/StatusBadge'
import { useLocale, useT } from '@/i18n/I18nProvider'
import { formatDateTime } from '@/lib/utils/datetime'
import {
  PROJECT_STATUSES,
  SUBSTITUTE_POLICIES,
  type CustomerPreferenceView,
  type ProjectStatus,
  type ProjectView,
  type SubstitutePolicy,
} from '@/modules/customers/client'

type SimpleOption = { id: string; name: string; customerId?: string }

type Props = {
  initialProjects: ProjectView[]
  initialPreferences: CustomerPreferenceView[]
  customers: SimpleOption[]
  exportTemplates: SimpleOption[]
  matchingProfiles: SimpleOption[]
  canWrite: boolean
  initialTab?: 'projects' | 'preferences'
}

type ProjectDraft = {
  id: string | null
  name: string
  code: string
  customerId: string
  status: ProjectStatus
  notes: string
}

type PrefDraft = {
  customerId: string
  customerName: string
  preferredExportTemplateId: string
  preferredMatchingProfileId: string
  substitutePolicy: SubstitutePolicy
  brandsText: string
  reviewSlaHours: string
  reviewApprovalRequired: boolean
}

export const ProjectsWorkbench = ({
  initialProjects,
  initialPreferences,
  customers,
  exportTemplates,
  matchingProfiles,
  canWrite,
  initialTab = 'projects',
}: Props) => {
  const locale = useLocale()
  const t = useT()
  const router = useRouter()

  const [tab, setTab] = useState<'projects' | 'preferences'>(initialTab)
  const [projects, setProjects] = useState<ProjectView[]>(initialProjects)
  const [preferences, setPreferences] = useState<CustomerPreferenceView[]>(initialPreferences)

  // 项目筛选
  const [filterCustomer, setFilterCustomer] = useState('')
  const [filterStatus, setFilterStatus] = useState('')
  const [filterQuery, setFilterQuery] = useState('')

  // 项目编辑表单（新建 / 编辑共用）
  const [projectDraft, setProjectDraft] = useState<ProjectDraft | null>(null)
  const [projectBusy, setProjectBusy] = useState(false)
  const [projectError, setProjectError] = useState('')

  // 客户偏好编辑表单
  const [prefDraft, setPrefDraft] = useState<PrefDraft | null>(null)
  const [prefBusy, setPrefBusy] = useState(false)
  const [prefError, setPrefError] = useState('')
  const [prefNotice, setPrefNotice] = useState('')

  const filteredProjects = useMemo(() => {
    const q = filterQuery.trim().toLowerCase()
    return projects.filter((item) => {
      if (filterCustomer && item.customerId !== filterCustomer) return false
      if (filterStatus && item.status !== filterStatus) return false
      if (q && !item.name.toLowerCase().includes(q) && !item.code.toLowerCase().includes(q)) return false
      return true
    })
  }, [projects, filterCustomer, filterStatus, filterQuery])

  const kpi = useMemo(
    () => ({
      total: projects.length,
      active: projects.filter((item) => item.status === 'active').length,
      boms: projects.reduce((sum, item) => sum + item.bomCount, 0),
      openReview: projects.reduce((sum, item) => sum + item.openReviewCount, 0),
    }),
    [projects],
  )

  const openNewProject = () => {
    setProjectError('')
    setProjectDraft({
      id: null,
      name: '',
      code: '',
      customerId: filterCustomer || customers[0]?.id || '',
      status: 'active',
      notes: '',
    })
  }

  const openEditProject = (item: ProjectView) => {
    setProjectError('')
    setProjectDraft({
      id: item.id,
      name: item.name,
      code: item.code,
      customerId: item.customerId,
      status: item.status,
      notes: item.notes,
    })
  }

  const submitProject = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!projectDraft) return
    setProjectBusy(true)
    setProjectError('')
    try {
      const url = projectDraft.id ? `/api/projects/${projectDraft.id}` : '/api/projects'
      const method = projectDraft.id ? 'PATCH' : 'POST'
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: projectDraft.name,
          code: projectDraft.code || undefined,
          customerId: projectDraft.customerId,
          status: projectDraft.status,
          notes: projectDraft.notes,
        }),
      })
      const data = (await res.json().catch(() => ({}))) as { project?: ProjectView; message?: string }
      if (!res.ok || !data.project) throw new Error(data.message || `HTTP ${res.status}`)
      const saved = data.project
      setProjects((prev) => (projectDraft.id ? prev.map((item) => (item.id === saved.id ? saved : item)) : [saved, ...prev]))
      setProjectDraft(null)
      router.refresh()
    } catch (error) {
      setProjectError(error instanceof Error ? error.message : t('prj.saveFailed'))
    } finally {
      setProjectBusy(false)
    }
  }

  const removeProject = async (item: ProjectView) => {
    const confirmed = window.confirm(t('prj.deleteConfirm').replace('{name}', item.name))
    if (!confirmed) return
    setProjectError('')
    try {
      const res = await fetch(`/api/projects/${item.id}`, { method: 'DELETE' })
      const data = (await res.json().catch(() => ({}))) as { message?: string }
      if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`)
      setProjects((prev) => prev.filter((row) => row.id !== item.id))
      router.refresh()
    } catch (error) {
      setProjectError(error instanceof Error ? error.message : t('prj.deleteFailed'))
    }
  }

  const openEditPref = (pref: CustomerPreferenceView) => {
    setPrefError('')
    setPrefNotice('')
    setPrefDraft({
      customerId: pref.customerId,
      customerName: pref.customerName,
      preferredExportTemplateId: pref.preferredExportTemplateId,
      preferredMatchingProfileId: pref.preferredMatchingProfileId,
      substitutePolicy: pref.substitutePolicy,
      brandsText: pref.preferredManufacturers.join(', '),
      reviewSlaHours: pref.reviewSlaHours !== null ? String(pref.reviewSlaHours) : '',
      reviewApprovalRequired: pref.reviewApprovalRequired,
    })
  }

  const submitPref = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!prefDraft) return
    setPrefBusy(true)
    setPrefError('')
    setPrefNotice('')
    try {
      const brands = prefDraft.brandsText
        .split(/[,，\n]/)
        .map((item) => item.trim())
        .filter(Boolean)
      const slaTrimmed = prefDraft.reviewSlaHours.trim()
      const reviewSlaHours = slaTrimmed === '' ? null : Number(slaTrimmed)
      const res = await fetch(`/api/customers/${prefDraft.customerId}/preferences`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          preferredExportTemplateId: prefDraft.preferredExportTemplateId || null,
          preferredMatchingProfileId: prefDraft.preferredMatchingProfileId || null,
          substitutePolicy: prefDraft.substitutePolicy,
          preferredManufacturers: brands,
          reviewSlaHours,
          reviewApprovalRequired: prefDraft.reviewApprovalRequired,
        }),
      })
      const data = (await res.json().catch(() => ({}))) as { preferences?: CustomerPreferenceView; message?: string }
      if (!res.ok || !data.preferences) throw new Error(data.message || `HTTP ${res.status}`)
      const saved = data.preferences
      setPreferences((prev) => prev.map((row) => (row.customerId === saved.customerId ? saved : row)))
      setPrefDraft(null)
      setPrefNotice(t('prj.pref.saved'))
      router.refresh()
    } catch (error) {
      setPrefError(error instanceof Error ? error.message : t('prj.saveFailed'))
    } finally {
      setPrefBusy(false)
    }
  }

  const availableExportTemplates = prefDraft
    ? exportTemplates.filter((item) => !item.customerId || item.customerId === prefDraft.customerId)
    : []
  const availableMatchingProfiles = prefDraft
    ? matchingProfiles.filter((item) => !item.customerId || item.customerId === prefDraft.customerId)
    : []

  return (
    <>
      <div className="metric-grid" style={{ marginBottom: 14 }}>
        <div className="card">
          <span className="muted">{t('prj.kpi.total')}</span>
          <div className="metric-value mono-num">{kpi.total}</div>
        </div>
        <div className="card">
          <span className="muted">{t('prj.kpi.active')}</span>
          <div className="metric-value mono-num">{kpi.active}</div>
        </div>
        <div className="card">
          <span className="muted">{t('prj.kpi.boms')}</span>
          <div className="metric-value mono-num">{kpi.boms}</div>
        </div>
        <div className="card">
          <span className="muted">{t('prj.kpi.openReview')}</span>
          <div className="metric-value mono-num">{kpi.openReview}</div>
        </div>
      </div>

      <div className="tab-bar" role="tablist" style={{ alignItems: 'center', display: 'flex', gap: 8, justifyContent: 'space-between', marginBottom: 12 }}>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            aria-selected={tab === 'projects'}
            className={tab === 'projects' ? 'primary' : ''}
            data-testid="prj-tab-projects"
            onClick={() => setTab('projects')}
            role="tab"
            type="button"
          >
            {t('prj.tab.projects')} ({projects.length})
          </button>
          <button
            aria-selected={tab === 'preferences'}
            className={tab === 'preferences' ? 'primary' : ''}
            data-testid="prj-tab-preferences"
            onClick={() => setTab('preferences')}
            role="tab"
            type="button"
          >
            {t('prj.tab.preferences')} ({preferences.length})
          </button>
        </div>
        {tab === 'projects' && canWrite && (
          <button className="primary" data-testid="prj-new" onClick={openNewProject} type="button">
            {t('prj.new')}
          </button>
        )}
      </div>

      {tab === 'projects' && (
        <>
          {projectError && !projectDraft && (
            <p className="status danger" role="alert" style={{ display: 'block', marginBottom: 10 }}>
              {projectError}
            </p>
          )}

          {projectDraft && (
            <form className="panel form-grid" data-testid="prj-form" onSubmit={submitProject} style={{ marginBottom: 14 }}>
              <h3 style={{ gridColumn: '1 / -1', margin: 0 }}>{projectDraft.id ? t('prj.edit') : t('prj.new')}</h3>
              <div className="field">
                <label htmlFor="prj-customer">{t('prj.col.customer')}</label>
                <select
                  disabled={projectBusy}
                  id="prj-customer"
                  onChange={(event) => setProjectDraft({ ...projectDraft, customerId: event.target.value })}
                  required
                  value={projectDraft.customerId}
                >
                  <option value="">{t('run.allCustomers')}</option>
                  {customers.map((customer) => (
                    <option key={customer.id} value={customer.id}>
                      {customer.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="prj-name">{t('prj.col.name')}</label>
                <input
                  disabled={projectBusy}
                  id="prj-name"
                  maxLength={100}
                  onChange={(event) => setProjectDraft({ ...projectDraft, name: event.target.value })}
                  required
                  value={projectDraft.name}
                />
              </div>
              <div className="field">
                <label htmlFor="prj-code">{t('prj.col.code')}</label>
                <input
                  disabled={projectBusy}
                  id="prj-code"
                  maxLength={60}
                  onChange={(event) => setProjectDraft({ ...projectDraft, code: event.target.value })}
                  value={projectDraft.code}
                />
                <span className="muted">{t('prj.codeHint')}</span>
              </div>
              <div className="field">
                <label htmlFor="prj-status">{t('prj.col.status')}</label>
                <select
                  disabled={projectBusy}
                  id="prj-status"
                  onChange={(event) => setProjectDraft({ ...projectDraft, status: event.target.value as ProjectStatus })}
                  value={projectDraft.status}
                >
                  {PROJECT_STATUSES.map((status) => (
                    <option key={status} value={status}>
                      {t(`status.${status}`)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field" style={{ gridColumn: '1 / -1' }}>
                <label htmlFor="prj-notes">{t('prj.col.notes')}</label>
                <textarea
                  disabled={projectBusy}
                  id="prj-notes"
                  maxLength={2000}
                  onChange={(event) => setProjectDraft({ ...projectDraft, notes: event.target.value })}
                  rows={2}
                  value={projectDraft.notes}
                />
              </div>
              {projectError && (
                <p className="status danger" role="alert" style={{ gridColumn: '1 / -1', margin: 0 }}>
                  {projectError}
                </p>
              )}
              <div style={{ display: 'flex', gap: 8, gridColumn: '1 / -1' }}>
                <button className="primary" data-testid="prj-save" disabled={projectBusy} type="submit">
                  {t('common.save')}
                </button>
                <button disabled={projectBusy} onClick={() => setProjectDraft(null)} type="button">
                  {t('common.cancel')}
                </button>
              </div>
            </form>
          )}

          <div className="filter-bar" style={{ marginBottom: 12 }}>
            <div className="field">
              <label htmlFor="prj-filter-customer">{t('prj.col.customer')}</label>
              <select id="prj-filter-customer" onChange={(event) => setFilterCustomer(event.target.value)} value={filterCustomer}>
                <option value="">{t('run.allCustomers')}</option>
                {customers.map((customer) => (
                  <option key={customer.id} value={customer.id}>
                    {customer.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="prj-filter-status">{t('prj.col.status')}</label>
              <select id="prj-filter-status" onChange={(event) => setFilterStatus(event.target.value)} value={filterStatus}>
                <option value="">{t('common.all')}</option>
                {PROJECT_STATUSES.map((status) => (
                  <option key={status} value={status}>
                    {t(`status.${status}`)}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="prj-filter-q">{t('prj.filter.q')}</label>
              <input id="prj-filter-q" onChange={(event) => setFilterQuery(event.target.value)} value={filterQuery} />
            </div>
            {(filterCustomer || filterStatus || filterQuery) && (
              <button
                onClick={() => {
                  setFilterCustomer('')
                  setFilterStatus('')
                  setFilterQuery('')
                }}
                type="button"
              >
                {t('common.reset')}
              </button>
            )}
          </div>

          <ResizableTable storageKey="projects.list">
            <table>
              <thead>
                <tr>
                  <th>{t('prj.col.name')}</th>
                  <th>{t('prj.col.code')}</th>
                  <th>{t('prj.col.customer')}</th>
                  <th>{t('prj.col.status')}</th>
                  <th>{t('prj.col.boms')}</th>
                  <th>{t('prj.col.openReview')}</th>
                  <th>{t('prj.col.completedReview')}</th>
                  <th>{t('prj.col.lastBom')}</th>
                  <th>{t('field.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {filteredProjects.map((item) => (
                  <tr data-testid={`prj-row-${item.id}`} key={item.id}>
                    <td>
                      <Link href={`/projects/${item.id}`}>{item.name}</Link>
                    </td>
                    <td className="mono">{item.code}</td>
                    <td>{item.customerName || '—'}</td>
                    <td>
                      <StatusBadge value={item.status} />
                    </td>
                    <td className="mono-num">{item.bomCount}</td>
                    <td className="mono-num">
                      {item.openReviewCount > 0 ? (
                        <Link href={`/review?projectId=${item.id}`}>{item.openReviewCount}</Link>
                      ) : (
                        0
                      )}
                    </td>
                    <td className="mono-num">{item.completedReviewCount}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>{item.lastBomAt ? formatDateTime(item.lastBomAt, locale) : <span className="muted">—</span>}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      <Link className="button sm" href={`/projects/${item.id}`}>
                        {t('field.detail')}
                      </Link>
                      {canWrite && (
                        <>
                          {' '}
                          <button className="sm" data-testid={`prj-edit-${item.id}`} onClick={() => openEditProject(item)} type="button">
                            {t('common.edit')}
                          </button>{' '}
                          <button className="sm" data-testid={`prj-delete-${item.id}`} onClick={() => removeProject(item)} type="button">
                            {t('prj.delete')}
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
                {filteredProjects.length === 0 && (
                  <tr>
                    <td className="muted" colSpan={9} style={{ padding: 24, textAlign: 'center' }}>
                      {t('prj.empty')}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </ResizableTable>
        </>
      )}

      {tab === 'preferences' && (
        <>
          {prefNotice && (
            <p className="status ok" role="status" style={{ display: 'inline-block', marginBottom: 10 }}>
              {prefNotice}
            </p>
          )}

          {prefDraft && (
            <form className="panel form-grid" data-testid="prj-pref-form" onSubmit={submitPref} style={{ marginBottom: 14 }}>
              <h3 style={{ gridColumn: '1 / -1', margin: 0 }}>
                {t('prj.pref.title')} — {prefDraft.customerName}
              </h3>
              <div className="field">
                <label htmlFor="pref-export">{t('prj.pref.exportTemplate')}</label>
                <select
                  disabled={prefBusy}
                  id="pref-export"
                  onChange={(event) => setPrefDraft({ ...prefDraft, preferredExportTemplateId: event.target.value })}
                  value={prefDraft.preferredExportTemplateId}
                >
                  <option value="">{t('prj.pref.auto')}</option>
                  {availableExportTemplates.map((tpl) => (
                    <option key={tpl.id} value={tpl.id}>
                      {tpl.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="pref-matching">{t('prj.pref.matchingProfile')}</label>
                <select
                  disabled={prefBusy}
                  id="pref-matching"
                  onChange={(event) => setPrefDraft({ ...prefDraft, preferredMatchingProfileId: event.target.value })}
                  value={prefDraft.preferredMatchingProfileId}
                >
                  <option value="">{t('prj.pref.auto')}</option>
                  {availableMatchingProfiles.map((profile) => (
                    <option key={profile.id} value={profile.id}>
                      {profile.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="pref-sub">{t('prj.pref.substitutePolicy')}</label>
                <select
                  disabled={prefBusy}
                  id="pref-sub"
                  onChange={(event) => setPrefDraft({ ...prefDraft, substitutePolicy: event.target.value as SubstitutePolicy })}
                  value={prefDraft.substitutePolicy}
                >
                  {SUBSTITUTE_POLICIES.map((policy) => (
                    <option key={policy} value={policy}>
                      {t(`prj.pref.sub.${policy}`)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="pref-sla">{t('prj.pref.slaHours')}</label>
                <input
                  disabled={prefBusy}
                  id="pref-sla"
                  min="1"
                  onChange={(event) => setPrefDraft({ ...prefDraft, reviewSlaHours: event.target.value })}
                  step="any"
                  type="number"
                  value={prefDraft.reviewSlaHours}
                />
              </div>
              <div className="field" style={{ gridColumn: '1 / -1' }}>
                <label htmlFor="pref-brands">{t('prj.pref.brands')}</label>
                <input
                  disabled={prefBusy}
                  id="pref-brands"
                  onChange={(event) => setPrefDraft({ ...prefDraft, brandsText: event.target.value })}
                  placeholder="YAGEO, MURATA, TDK"
                  value={prefDraft.brandsText}
                />
                <span className="muted">{t('prj.pref.brandsHint')}</span>
              </div>
              <label className="inline-check" style={{ gridColumn: '1 / -1' }}>
                <input
                  checked={prefDraft.reviewApprovalRequired}
                  disabled={prefBusy}
                  onChange={(event) => setPrefDraft({ ...prefDraft, reviewApprovalRequired: event.target.checked })}
                  type="checkbox"
                />
                <span>
                  {t('prj.pref.approval')}：{t('prj.pref.approvalYes')}
                </span>
              </label>
              {prefError && (
                <p className="status danger" role="alert" style={{ gridColumn: '1 / -1', margin: 0 }}>
                  {prefError}
                </p>
              )}
              <div style={{ display: 'flex', gap: 8, gridColumn: '1 / -1' }}>
                <button className="primary" data-testid="prj-pref-save" disabled={prefBusy} type="submit">
                  {t('common.save')}
                </button>
                <button disabled={prefBusy} onClick={() => setPrefDraft(null)} type="button">
                  {t('common.cancel')}
                </button>
              </div>
            </form>
          )}

          <ResizableTable storageKey="projects.detail">
            <table>
              <thead>
                <tr>
                  <th>{t('prj.col.customer')}</th>
                  <th>{t('prj.pref.exportTemplate')}</th>
                  <th>{t('prj.pref.matchingProfile')}</th>
                  <th>{t('prj.pref.substitutePolicy')}</th>
                  <th>{t('prj.pref.brands')}</th>
                  <th>{t('prj.pref.slaHours')}</th>
                  <th>{t('prj.pref.approval')}</th>
                  {canWrite && <th>{t('field.actions')}</th>}
                </tr>
              </thead>
              <tbody>
                {preferences.map((pref) => (
                  <tr data-testid={`pref-row-${pref.customerId}`} key={pref.customerId}>
                    <td>
                      <strong>{pref.customerName}</strong>
                      <span className="muted mono" style={{ display: 'block', fontSize: 11 }}>
                        {pref.customerCode}
                      </span>
                    </td>
                    <td>{pref.preferredExportTemplateName || <span className="muted">{t('prj.pref.auto')}</span>}</td>
                    <td>{pref.preferredMatchingProfileName || <span className="muted">{t('prj.pref.auto')}</span>}</td>
                    <td>{t(`prj.pref.sub.${pref.substitutePolicy}`)}</td>
                    <td>{pref.preferredManufacturers.length > 0 ? pref.preferredManufacturers.join(', ') : <span className="muted">—</span>}</td>
                    <td className="mono-num">{pref.reviewSlaHours !== null ? `${pref.reviewSlaHours}h` : <span className="muted">—</span>}</td>
                    <td>
                      {pref.reviewApprovalRequired ? (
                        <span className="status warn">{t('prj.pref.approvalYes')}</span>
                      ) : (
                        <span className="muted">{t('prj.pref.approvalNo')}</span>
                      )}
                    </td>
                    {canWrite && (
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <button className="sm" data-testid={`prj-pref-edit-${pref.customerId}`} onClick={() => openEditPref(pref)} type="button">
                          {t('prj.pref.edit')}
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
                {preferences.length === 0 && (
                  <tr>
                    <td className="muted" colSpan={canWrite ? 8 : 7} style={{ padding: 24, textAlign: 'center' }}>
                      {t('prj.pref.empty')}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </ResizableTable>
        </>
      )}
    </>
  )
}
