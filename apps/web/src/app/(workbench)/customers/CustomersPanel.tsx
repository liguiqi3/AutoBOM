'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState } from 'react'

import { ResizableTable } from '@/components/ResizableTable'
import { StatusBadge } from '@/components/StatusBadge'
import { useLocale, useT } from '@/i18n/I18nProvider'
import { importJobRoute } from '@/lib/adminRoutes'
import { formatDateTime } from '@/lib/utils/datetime'
import { CUSTOMER_STATUSES, type CustomerListResult, type CustomerStatus, type CustomerView } from '@/modules/customers/client'

type CustomerDraft = {
  id: string | null
  name: string
  code: string
  status: CustomerStatus
  aliases: string
  contact: string
  phone: string
  email: string
  notes: string
}

type Props = {
  initial: CustomerListResult
  canWrite: boolean
  canImport: boolean
  templateHref: string
}

const emptyDraft = (): CustomerDraft => ({
  id: null,
  name: '',
  code: '',
  status: 'active',
  aliases: '',
  contact: '',
  phone: '',
  email: '',
  notes: '',
})

const splitAliases = (value: string): string[] =>
  value
    .split(/[,，;；、\n]/)
    .map((item) => item.trim())
    .filter(Boolean)

// 客户列表的工作台面板（清单第 208 节）：筛选 / 分页走 /api/customers/manage，新建与编辑、删除、导入、导出都在这里。
// 失败把接口回的原因显示出来；所有文案走词典
export const CustomersPanel = ({ initial, canWrite, canImport, templateHref }: Props) => {
  const locale = useLocale()
  const t = useT()
  const router = useRouter()
  const [data, setData] = useState<CustomerListResult>(initial)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const [qInput, setQInput] = useState('')
  const [statusInput, setStatusInput] = useState('')
  const [activeFilters, setActiveFilters] = useState({ q: '', status: '', page: initial.pagination.page })
  const [draft, setDraft] = useState<CustomerDraft | null>(null)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState('')
  const [busyId, setBusyId] = useState('')
  const [exporting, setExporting] = useState(false)
  const [importFile, setImportFile] = useState<File | null>(null)
  const [importing, setImporting] = useState(false)
  const [importJobId, setImportJobId] = useState('')

  const load = async (filters: { q: string; status: string; page: number }) => {
    setLoading(true)
    setError('')
    try {
      const params = new URLSearchParams()
      if (filters.q.trim()) params.set('q', filters.q.trim())
      if (filters.status) params.set('status', filters.status)
      params.set('page', String(filters.page))
      params.set('limit', String(initial.pagination.limit || 20))
      const response = await fetch(`/api/customers/manage?${params.toString()}`)
      const payload = (await response.json().catch(() => ({}))) as Partial<CustomerListResult> & { message?: string }
      if (!response.ok || !Array.isArray(payload.customers)) {
        setError(payload.message || t('cust.saveFailed'))
        return
      }
      setData({
        customers: payload.customers,
        pagination: payload.pagination ?? data.pagination,
      })
      setActiveFilters(filters)
    } catch {
      setError(t('cust.saveFailed'))
    } finally {
      setLoading(false)
    }
  }

  const search = (event: React.FormEvent) => {
    event.preventDefault()
    void load({ q: qInput, status: statusInput, page: 1 })
  }

  const resetFilters = () => {
    setQInput('')
    setStatusInput('')
    void load({ q: '', status: '', page: 1 })
  }

  const openNew = () => {
    setFormError('')
    setNotice('')
    setDraft(emptyDraft())
  }

  const openEdit = (customer: CustomerView) => {
    setFormError('')
    setNotice('')
    setDraft({
      id: customer.id,
      name: customer.name,
      code: customer.code,
      status: customer.status,
      aliases: customer.aliases.join(', '),
      contact: customer.contact,
      phone: customer.phone,
      email: customer.email,
      notes: customer.notes,
    })
  }

  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!draft || saving) return
    if (!draft.name.trim()) {
      setFormError(t('cust.nameLabel'))
      return
    }
    setSaving(true)
    setFormError('')
    setNotice('')
    try {
      const body = {
        name: draft.name.trim(),
        ...(draft.id ? {} : { code: draft.code.trim() || undefined }),
        ...(draft.id && draft.code.trim() ? { code: draft.code.trim() } : {}),
        status: draft.status,
        aliases: splitAliases(draft.aliases),
        contact: draft.contact.trim(),
        phone: draft.phone.trim(),
        email: draft.email.trim(),
        notes: draft.notes.trim(),
      }
      const response = await fetch(draft.id ? `/api/customers/manage/${draft.id}` : '/api/customers/manage', {
        method: draft.id ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const payload = (await response.json().catch(() => ({}))) as { message?: string }
      if (!response.ok) {
        setFormError(payload.message || t('cust.saveFailed'))
        return
      }
      setDraft(null)
      setNotice('')
      await load(activeFilters)
      router.refresh()
    } catch {
      setFormError(t('cust.saveFailed'))
    } finally {
      setSaving(false)
    }
  }

  const remove = async (customer: CustomerView) => {
    if (busyId) return
    if (!window.confirm(t('cust.deleteConfirm').replace('{name}', customer.name))) return
    setBusyId(customer.id)
    setError('')
    setNotice('')
    try {
      const response = await fetch(`/api/customers/manage/${customer.id}`, { method: 'DELETE' })
      const payload = (await response.json().catch(() => ({}))) as { message?: string }
      if (!response.ok) {
        setError(payload.message || t('cust.deleteFailed'))
        return
      }
      await load(activeFilters)
      router.refresh()
    } catch {
      setError(t('cust.deleteFailed'))
    } finally {
      setBusyId('')
    }
  }

  const exportExcel = async () => {
    if (exporting) return
    setExporting(true)
    setError('')
    try {
      const params = new URLSearchParams()
      if (activeFilters.q.trim()) params.set('q', activeFilters.q.trim())
      if (activeFilters.status) params.set('status', activeFilters.status)
      const query = params.toString()
      const response = await fetch(`/api/customers/export${query ? `?${query}` : ''}`)
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { message?: string }
        setError(payload.message || t('cust.exportFailed'))
        return
      }
      const blob = await response.blob()
      const disposition = response.headers.get('Content-Disposition') || ''
      const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1]
      const filename = encoded ? decodeURIComponent(encoded) : 'customers.xlsx'
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = filename
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      URL.revokeObjectURL(url)
    } catch {
      setError(t('cust.exportFailed'))
    } finally {
      setExporting(false)
    }
  }

  const importCustomers = async () => {
    if (!importFile || importing) return
    if (!/\.(xlsx|xlsm)$/i.test(importFile.name)) {
      setError(t('cust.invalidFile'))
      return
    }
    setImporting(true)
    setError('')
    setNotice('')
    setImportJobId('')
    try {
      const form = new FormData()
      form.set('file', importFile)
      const response = await fetch('/api/customers/import', { method: 'POST', body: form })
      const payload = (await response.json().catch(() => ({}))) as { message?: string; importJobId?: string }
      if (!response.ok || !payload.importJobId) {
        setError(payload.message || t('cust.importFailed'))
        return
      }
      setImportJobId(payload.importJobId)
      setNotice(t('cust.importStarted'))
      setImportFile(null)
    } catch {
      setError(t('cust.importFailed'))
    } finally {
      setImporting(false)
    }
  }

  const activeCount = data.customers.filter((item) => item.status === 'active').length
  const inactiveCount = data.customers.length - activeCount
  const projectTotal = data.customers.reduce((sum, item) => sum + item.projectCount, 0)
  const page = data.pagination.page
  const totalPages = Math.max(1, data.pagination.totalPages)

  return (
    <>
      <section className="panel">
        <h3>{t('cust.dataTitle')}</h3>
        <p className="muted">{t('cust.dataHint')}</p>
        <div className="inline-actions" style={{ alignItems: 'center' }}>
          <button className="button sm" data-testid="customers-export" disabled={exporting} onClick={() => void exportExcel()} type="button">
            {exporting ? t('common.submitting') : t('cust.export')}
          </button>
          {canImport && (
            <>
              <a className="button sm" href={templateHref} rel="noopener" target="_blank">
                {t('cust.importTemplate')}
              </a>
              <span className="file-pick" title={importFile?.name}>
                <input
                  accept=".xlsx,.xlsm"
                  className="file-pick-input"
                  data-testid="customers-import-file"
                  disabled={importing}
                  onChange={(event) => setImportFile(event.target.files?.[0] ?? null)}
                  type="file"
                />
                <span className="button sm">{importFile ? importFile.name : t('import.file.pick')}</span>
              </span>
              <button className="button sm" data-testid="customers-import-submit" disabled={importing || !importFile} onClick={() => void importCustomers()} type="button">
                {importing ? t('cust.importing') : t('cust.import')}
              </button>
            </>
          )}
          {importJobId && (
            <Link href={importJobRoute(importJobId)}>
              {t('cust.importJob')}
            </Link>
          )}
          <button className="button sm" data-testid="customers-refresh" onClick={() => void load(activeFilters)} type="button">
            {t('cust.refresh')}
          </button>
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {notice && <p className="muted">{notice}</p>}
      </section>

      <section className="panel">
        <div className="filter-bar">
          <div className="field">
            <label htmlFor="customers-q">{t('cust.filter.q')}</label>
            <input data-testid="customers-q" id="customers-q" maxLength={200} onChange={(event) => setQInput(event.target.value)} value={qInput} />
          </div>
          <div className="field">
            <label htmlFor="customers-status">{t('cust.filter.status')}</label>
            <select
              data-testid="customers-status"
              id="customers-status"
              onChange={(event) => setStatusInput(event.target.value)}
              value={statusInput}
            >
              <option value="">{t('cust.filter.all')}</option>
              {CUSTOMER_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {status === 'active' ? t('cust.status.active') : t('cust.status.inactive')}
                </option>
              ))}
            </select>
          </div>
          <form className="inline-actions" onSubmit={search}>
            <button data-testid="customers-search" disabled={loading} type="submit">
              {loading ? t('common.submitting') : t('common.search')}
            </button>
            <button className="button sm" disabled={loading} onClick={resetFilters} type="button">
              {t('cust.filter.reset')}
            </button>
          </form>
          {canWrite && (
            <button data-testid="customers-new" onClick={openNew} type="button">
              {t('cust.new')}
            </button>
          )}
        </div>

        <div className="metric-grid">
          <div className="card">
            <span className="muted">{t('cust.kpi.total')}</span>
            <div className="metric-value">{data.pagination.totalDocs}</div>
          </div>
          <div className="card">
            <span className="muted">{t('cust.kpi.active')}</span>
            <div className="metric-value">{activeCount}</div>
          </div>
          <div className="card">
            <span className="muted">{t('cust.kpi.inactive')}</span>
            <div className="metric-value">{inactiveCount}</div>
          </div>
          <div className="card">
            <span className="muted">{t('cust.kpi.projects')}</span>
            <div className="metric-value">{projectTotal}</div>
          </div>
        </div>
      </section>

      {draft && (
        <section className="panel" data-testid="customers-form-panel">
          <h3>{draft.id ? t('cust.edit') : t('cust.new')}</h3>
          <form onSubmit={save}>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="customer-name">{t('cust.nameLabel')}</label>
                <input
                  data-testid="customer-name"
                  id="customer-name"
                  maxLength={200}
                  onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                  required
                  value={draft.name}
                />
              </div>
              <div className="field">
                <label htmlFor="customer-code">{t('cust.codeLabel')}</label>
                <input
                  data-testid="customer-code"
                  id="customer-code"
                  maxLength={60}
                  onChange={(event) => setDraft({ ...draft, code: event.target.value })}
                  placeholder={t('cust.codeHint')}
                  value={draft.code}
                />
              </div>
              <div className="field">
                <label htmlFor="customer-status">{t('cust.statusLabel')}</label>
                <select
                  data-testid="customer-status-input"
                  id="customer-status"
                  onChange={(event) => setDraft({ ...draft, status: event.target.value as CustomerStatus })}
                  value={draft.status}
                >
                  <option value="active">{t('cust.status.active')}</option>
                  <option value="inactive">{t('cust.status.inactive')}</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="customer-aliases">{t('cust.aliasesLabel')}</label>
                <input
                  data-testid="customer-aliases"
                  id="customer-aliases"
                  onChange={(event) => setDraft({ ...draft, aliases: event.target.value })}
                  value={draft.aliases}
                />
              </div>
              <div className="field">
                <label htmlFor="customer-contact">{t('cust.contactLabel')}</label>
                <input
                  data-testid="customer-contact"
                  id="customer-contact"
                  maxLength={200}
                  onChange={(event) => setDraft({ ...draft, contact: event.target.value })}
                  value={draft.contact}
                />
              </div>
              <div className="field">
                <label htmlFor="customer-phone">{t('cust.phoneLabel')}</label>
                <input
                  data-testid="customer-phone"
                  id="customer-phone"
                  maxLength={60}
                  onChange={(event) => setDraft({ ...draft, phone: event.target.value })}
                  value={draft.phone}
                />
              </div>
              <div className="field">
                <label htmlFor="customer-email">{t('cust.emailLabel')}</label>
                <input
                  data-testid="customer-email"
                  id="customer-email"
                  maxLength={200}
                  onChange={(event) => setDraft({ ...draft, email: event.target.value })}
                  type="email"
                  value={draft.email}
                />
              </div>
            </div>
            <div className="field">
              <label htmlFor="customer-notes">{t('cust.notesLabel')}</label>
              <textarea
                data-testid="customer-notes"
                id="customer-notes"
                maxLength={2000}
                onChange={(event) => setDraft({ ...draft, notes: event.target.value })}
                rows={3}
                value={draft.notes}
              />
            </div>
            {formError && (
              <p className="error" role="alert">
                {formError}
              </p>
            )}
            <div className="inline-actions" style={{ marginTop: 10 }}>
              <button data-testid="customer-save" disabled={saving || !draft.name.trim()} type="submit">
                {saving ? t('cust.saving') : t('common.save')}
              </button>
              <button className="button sm" disabled={saving} onClick={() => setDraft(null)} type="button">
                {t('common.cancel')}
              </button>
            </div>
          </form>
        </section>
      )}

      <section className="panel">
        <ResizableTable storageKey="customers.list">
          <table>
            <thead>
              <tr>
                <th>{t('cust.col.name')}</th>
                <th>{t('cust.col.code')}</th>
                <th>{t('cust.col.status')}</th>
                <th>{t('cust.col.contact')}</th>
                <th>{t('cust.col.projects')}</th>
                <th>{t('cust.col.boms')}</th>
                <th>{t('cust.col.updated')}</th>
                <th>{t('cust.col.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {data.customers.map((customer) => (
                <tr data-testid={`customer-row-${customer.id}`} key={customer.id}>
                  <td>
                    <strong>{customer.name}</strong>
                    {customer.aliases.length > 0 && <div className="muted">{customer.aliases.join('、')}</div>}
                    {customer.notes && <div className="muted">{customer.notes}</div>}
                  </td>
                  <td className="mono">{customer.code}</td>
                  <td>
                    <StatusBadge value={customer.status} />
                  </td>
                  <td>
                    {customer.contact && <div>{customer.contact}</div>}
                    {customer.phone && <div className="muted">{customer.phone}</div>}
                    {customer.email && <div className="muted">{customer.email}</div>}
                    {!customer.contact && !customer.phone && !customer.email && <span className="muted">—</span>}
                  </td>
                  <td className="mono-num">{customer.projectCount}</td>
                  <td className="mono-num">{customer.bomCount}</td>
                  <td>{customer.updatedAt ? formatDateTime(customer.updatedAt, locale) : '—'}</td>
                  <td>
                    <div className="inline-actions">
                      {canWrite && (
                        <>
                          <button className="button sm" data-testid={`customer-edit-${customer.id}`} onClick={() => openEdit(customer)} type="button">
                            {t('cust.edit')}
                          </button>
                          <button
                            className="button sm danger"
                            data-testid={`customer-delete-${customer.id}`}
                            disabled={busyId === customer.id}
                            onClick={() => void remove(customer)}
                            type="button"
                          >
                            {t('cust.delete')}
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              {data.customers.length === 0 && (
                <tr>
                  <td className="muted" colSpan={8} style={{ textAlign: 'center', padding: 24 }}>
                    {t('cust.empty')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </ResizableTable>
        <div className="inline-actions" style={{ marginTop: 10, alignItems: 'center', justifyContent: 'space-between' }}>
          <span className="muted">
            {t('cust.pageInfo')
              .replace('{page}', String(Math.min(page, totalPages)))
              .replace('{total}', String(totalPages))
              .replace('{totalDocs}', String(data.pagination.totalDocs))}
          </span>
          <span className="inline-actions">
            <button className="button sm" data-testid="customers-prev" disabled={loading || page <= 1} onClick={() => void load({ ...activeFilters, page: Math.max(1, page - 1) })} type="button">
              {t('cust.prev')}
            </button>
            <button className="button sm" data-testid="customers-next" disabled={loading || page >= totalPages} onClick={() => void load({ ...activeFilters, page: page + 1 })} type="button">
              {t('cust.next')}
            </button>
          </span>
        </div>
      </section>
    </>
  )
}
