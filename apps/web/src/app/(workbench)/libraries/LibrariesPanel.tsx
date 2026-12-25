'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'

import { ResizableTable } from '@/components/ResizableTable'
import { StatusBadge } from '@/components/StatusBadge'
import { useLocale, useT } from '@/i18n/I18nProvider'
import { translate } from '@/i18n/dictionaries'
import { importJobRoute } from '@/lib/adminRoutes'
import { formatDateTime } from '@/lib/utils/datetime'

// 「我的物料库」的面板（清单第 205 节，第 207 节加上成员共享、修订历史/回滚、导入预览与导出）。
// 清单的数据由服务端页面取（物料模块的服务），这里只有表单与操作：新建走 POST /api/material-libraries，
// 导入走 POST /api/admin/imports，预览走 /api/material-libraries/[id]/preview，改名、删除、成员与修订走 /api/material-libraries/[id]；
// 失败时把接口回的原因显示出来，不先改界面
export type LibraryMemberRole = 'viewer' | 'importer' | 'manager'
export type LibraryRow = {
  id: string
  name: string
  kind: 'system' | 'private'
  description: string
  revision: number
  materialCount: number
  role: 'system' | 'owner' | 'maintainer' | LibraryMemberRole
  sharedWithMe: boolean
  ownerLabel: string
  canImport: boolean
  canManage: boolean
  canDelete: boolean
  canManageMembers: boolean
  canRestore: boolean
  updatedAt: string
  lastImport: { id: string; status: string; createdAt: string } | null
}

type MemberRow = { userId: string; email: string; username: string; role: LibraryMemberRole; addedAt: string }
type RevisionSummary = {
  total: number
  added: number
  changed: number
  unchanged: number
  removed: number
  deactivated?: number
  changes: {
    added: string[]
    changed: Array<{ code: string; fields: string[] }>
    removed: string[]
    deactivated?: string[]
  }
  baseline?: boolean
  truncated?: boolean
}
type RevisionRow = {
  revision: number
  kind: 'import' | 'restore'
  restoredFrom: number | null
  sourceHash: string
  sourceFilename: string
  summary: RevisionSummary | null
  createdBy: string
  createdByLabel: string
  createdAt: string
}
type PreviewResult = {
  total: number
  valid: number
  invalid: number
  skipped: number
  added: number
  changed: number
  unchanged: number
  changes: {
    added: string[]
    changed: Array<{ code: string; fields: string[] }>
    invalid: Array<{ rowNo: number; messages: string[] }>
  }
  truncated: boolean
}
type UsageTopMaterial = {
  materialId: string
  materialCode: string
  legacyCode: string | null
  normalizedName: string
  manufacturerPN: string | null
  bomCount: number
  projectCount: number
  usageRows: number
  lastUsedAt: string | null
}
type UsageReport = {
  generatedAt: string
  library: { id: string; name: string; kind: 'system' | 'private'; description: string }
  customerScoped: boolean
  totals: {
    materials: number
    usedMaterials: number
    usageRatePct: number
    usageRows: number
    bomCount: number
    projectCount: number
    firstUsedAt: string | null
    lastUsedAt: string | null
  }
  topMaterials: UsageTopMaterial[]
  unusedMaterials: {
    total: number
    sample: Array<{ materialId: string; materialCode: string; normalizedName: string }>
  }
}

const readMessage = async (response: Response, fallback: string) => {
  const data = (await response.json().catch(() => ({}))) as { message?: string }
  return response.ok ? '' : data.message || fallback
}

const ROLE_VALUES: LibraryMemberRole[] = ['viewer', 'importer', 'manager']

// 一个库的导入表单：选一个工作簿，可以先预览（不写库）再导入。受理之后页面会刷新列表，列表里的「最近导入」跟着任务状态更新
const LibraryImportForm = ({ libraryId, disabled }: { libraryId: string; disabled: boolean }) => {
  const router = useRouter()
  const t = useT()
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [previewing, setPreviewing] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [jobId, setJobId] = useState('')
  const [preview, setPreview] = useState<PreviewResult | null>(null)

  const submit = async () => {
    if (!file || busy) return
    setBusy(true)
    setError('')
    setMessage('')
    setJobId('')
    try {
      const form = new FormData()
      form.set('jobType', 'material_import')
      form.set('materialLibraryId', libraryId)
      form.set('file', file)
      const response = await fetch('/api/admin/imports', { method: 'POST', body: form })
      const data = (await response.json().catch(() => ({}))) as { message?: string; importJobId?: string }
      if (!response.ok) {
        setError(data.message || t('lib.importFailed'))
        return
      }
      setJobId(String(data.importJobId || ''))
      setMessage(t('lib.importStarted'))
      setFile(null)
      setPreview(null)
      router.refresh()
    } catch {
      setError(t('lib.importFailed'))
    } finally {
      setBusy(false)
    }
  }

  const runPreview = async () => {
    if (!file || previewing || busy) return
    setPreviewing(true)
    setError('')
    setPreview(null)
    try {
      const form = new FormData()
      form.set('file', file)
      const response = await fetch(`/api/material-libraries/${libraryId}/preview`, { method: 'POST', body: form })
      const data = (await response.json().catch(() => ({}))) as Partial<PreviewResult> & { message?: string }
      if (!response.ok) {
        setError(data.message || t('lib.preview.failed'))
        return
      }
      setPreview({
        total: Number(data.total ?? 0),
        valid: Number(data.valid ?? 0),
        invalid: Number(data.invalid ?? 0),
        skipped: Number(data.skipped ?? 0),
        added: Number(data.added ?? 0),
        changed: Number(data.changed ?? 0),
        unchanged: Number(data.unchanged ?? 0),
        changes: {
          added: Array.isArray(data.changes?.added) ? data.changes.added : [],
          changed: Array.isArray(data.changes?.changed) ? data.changes.changed : [],
          invalid: Array.isArray(data.changes?.invalid) ? data.changes.invalid : [],
        },
        truncated: Boolean(data.truncated),
      })
    } catch {
      setError(t('lib.preview.failed'))
    } finally {
      setPreviewing(false)
    }
  }

  return (
    <div className="library-import">
      {/* 选文件：与上传表单同一个做法（词典里的按钮盖在原生文件框上），选中后按钮上显示文件名 */}
      <span className="file-pick" title={file?.name}>
        <input
          accept=".xlsx,.xlsm"
          className="file-pick-input"
          data-testid={`library-import-file-${libraryId}`}
          disabled={disabled || busy || previewing}
          onChange={(event) => {
            setFile(event.target.files?.[0] ?? null)
            setPreview(null)
            setError('')
            setMessage('')
            setJobId('')
          }}
          type="file"
        />
        <span className="button">{file ? file.name : t('import.file.pick')}</span>
      </span>
      <button
        className="button sm"
        data-testid={`library-import-preview-${libraryId}`}
        disabled={disabled || busy || previewing || !file}
        onClick={() => void runPreview()}
        type="button"
      >
        {previewing ? t('lib.preview.loading') : t('lib.preview.button')}
      </button>
      <button className="button sm" data-testid={`library-import-submit-${libraryId}`} disabled={disabled || busy || previewing || !file} onClick={submit} type="button">
        {busy ? t('lib.importing') : t('lib.importButton')}
      </button>
      {message && <span className="muted">{message}</span>}
      {jobId && (
        <Link href={importJobRoute(jobId)}>
          {t('lib.importJob')}
        </Link>
      )}
      {error && (
        <span className="error" role="alert">
          {error}
        </span>
      )}
      {preview && (
        <div className="library-preview" data-testid={`library-preview-result-${libraryId}`}>
          <strong>{t('lib.preview.title')}</strong>
          <div className="library-preview-counts">
            <span>{t('lib.preview.total')}: {preview.total}</span>
            <span>{t('lib.preview.valid')}: {preview.valid}</span>
            <span>{t('lib.preview.invalid')}: {preview.invalid}</span>
            <span>{t('lib.preview.skipped')}: {preview.skipped}</span>
            <span>{t('lib.preview.added')}: {preview.added}</span>
            <span>{t('lib.preview.changed')}: {preview.changed}</span>
            <span>{t('lib.preview.unchanged')}: {preview.unchanged}</span>
          </div>
          {preview.added === 0 && preview.changed === 0 && preview.invalid === 0 && <div className="muted">{t('lib.preview.noChanges')}</div>}
          {preview.changes.added.length > 0 && (
            <div>
              {t('lib.preview.addedSample')}: <span className="mono">{preview.changes.added.join(', ')}</span>
            </div>
          )}
          {preview.changes.changed.length > 0 && (
            <div>
              {t('lib.preview.changedSample')}:{' '}
              <span className="mono">{preview.changes.changed.map((item) => `${item.code} (${item.fields.join(', ')})`).join('; ')}</span>
            </div>
          )}
          {preview.changes.invalid.length > 0 && (
            <div>
              {t('lib.preview.invalidRows')}:
              <ul>
                {preview.changes.invalid.map((item) => (
                  <li key={item.rowNo}>
                    {t('lib.preview.row').replace('{row}', String(item.rowNo))} {item.messages.join('; ')}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {preview.truncated && <div className="muted">{t('lib.preview.truncated')}</div>}
        </div>
      )}
    </div>
  )
}

// 一个库的改名与删除：改名在这里展开一个小表单，删除要确认。库里的物料被匹配候选、复核结论引用时接口会拒绝并说明
const LibraryManageActions = ({ library, displayName }: { library: LibraryRow; displayName: string }) => {
  const router = useRouter()
  const t = useT()
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(library.name)
  const [description, setDescription] = useState(library.description)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const rename = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const response = await fetch(`/api/material-libraries/${library.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, description }),
      })
      const failure = await readMessage(response, t('lib.renameFailed'))
      if (failure) {
        setError(failure)
        return
      }
      setEditing(false)
      router.refresh()
    } catch {
      setError(t('lib.renameFailed'))
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    if (busy) return
    if (!window.confirm(t('lib.deleteConfirm').replace('{name}', displayName))) return
    setBusy(true)
    setError('')
    try {
      const response = await fetch(`/api/material-libraries/${library.id}`, { method: 'DELETE' })
      const failure = await readMessage(response, t('lib.deleteFailed'))
      if (failure) {
        setError(failure)
        return
      }
      router.refresh()
    } catch {
      setError(t('lib.deleteFailed'))
    } finally {
      setBusy(false)
    }
  }

  if (!library.canManage && !library.canDelete) return null

  return (
    <div className="library-manage">
      {library.canManage &&
        (editing ? (
          <div className="library-rename">
            <input aria-label={t('lib.nameLabel')} data-testid={`library-rename-name-${library.id}`} maxLength={60} onChange={(event) => setName(event.target.value)} value={name} />
            <input aria-label={t('lib.descLabel')} maxLength={500} onChange={(event) => setDescription(event.target.value)} placeholder={t('lib.descLabel')} value={description} />
            <button className="button sm" data-testid={`library-rename-save-${library.id}`} disabled={busy || !name.trim()} onClick={rename} type="button">
              {t('common.save')}
            </button>
            <button className="button sm" disabled={busy} onClick={() => setEditing(false)} type="button">
              {t('common.cancel')}
            </button>
          </div>
        ) : (
          <button className="button sm" data-testid={`library-rename-${library.id}`} disabled={busy} onClick={() => setEditing(true)} type="button">
            {t('lib.rename')}
          </button>
        ))}
      {library.canDelete && (
        <button className="button sm danger" data-testid={`library-delete-${library.id}`} disabled={busy} onClick={remove} type="button">
          {t('lib.delete')}
        </button>
      )}
      {error && (
        <span className="error" role="alert">
          {error}
        </span>
      )}
    </div>
  )
}

// 导出物料库为 Excel：取附件再触发下载，失败时把原因显示出来
const LibraryExportButton = ({ libraryId }: { libraryId: string }) => {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const download = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const response = await fetch(`/api/material-libraries/${libraryId}/export`)
      if (!response.ok) {
        setError(await readMessage(response, t('lib.exportFailed')))
        return
      }
      const blob = await response.blob()
      const disposition = response.headers.get('Content-Disposition') || ''
      const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1]
      const filename = encoded ? decodeURIComponent(encoded) : 'material-library.xlsx'
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = filename
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      URL.revokeObjectURL(url)
    } catch {
      setError(t('lib.exportFailed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <span className="library-export">
      <button className="button sm" data-testid={`library-export-${libraryId}`} disabled={busy} onClick={() => void download()} type="button">
        {t('lib.export')}
      </button>
      {error && (
        <span className="error" role="alert">
          {error}
        </span>
      )}
    </span>
  )
}

// 成员清单与共享：能读这个库的人都能看；建立人、manager 成员或范围是全部的物料维护能添加、改角色与移除
const LibraryMembersPanel = ({ library, displayName, canManage }: { library: LibraryRow; displayName: string; canManage: boolean }) => {
  const t = useT()
  const [members, setMembers] = useState<MemberRow[]>([])
  const [loading, setLoading] = useState(true)
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<LibraryMemberRole>('viewer')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  const load = async () => {
    try {
      const response = await fetch(`/api/material-libraries/${library.id}/members`)
      const data = (await response.json().catch(() => ({}))) as { members?: MemberRow[]; message?: string }
      if (!response.ok) {
        setError(data.message || t('lib.members.loadFailed'))
        return
      }
      setMembers(Array.isArray(data.members) ? data.members : [])
      setError('')
    } catch {
      setError(t('lib.members.loadFailed'))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const response = await fetch(`/api/material-libraries/${library.id}/members`)
        const data = (await response.json().catch(() => ({}))) as { members?: MemberRow[]; message?: string }
        if (cancelled) return
        if (!response.ok) {
          setError(data.message || t('lib.members.loadFailed'))
          return
        }
        setMembers(Array.isArray(data.members) ? data.members : [])
        setError('')
      } catch {
        if (!cancelled) setError(t('lib.members.loadFailed'))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [library.id])

  const saveMember = async () => {
    if (!email.trim() || busy) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const response = await fetch(`/api/material-libraries/${library.id}/members`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), role }),
      })
      const failure = await readMessage(response, t('lib.members.addFailed'))
      if (failure) {
        setError(failure)
        return
      }
      setEmail('')
      setMessage(t('lib.members.added'))
      await load()
    } catch {
      setError(t('lib.members.addFailed'))
    } finally {
      setBusy(false)
    }
  }

  const removeMember = async (member: MemberRow) => {
    if (busy) return
    const who = member.email || member.username || member.userId
    if (!window.confirm(t('lib.members.removeConfirm').replace('{name}', who).replace('{library}', displayName))) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const response = await fetch(`/api/material-libraries/${library.id}/members`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: member.userId }),
      })
      const failure = await readMessage(response, t('lib.members.removeFailed'))
      if (failure) {
        setError(failure)
        return
      }
      await load()
    } catch {
      setError(t('lib.members.removeFailed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="library-members" data-testid={`library-members-${library.id}`}>
      <p className="muted">{t('lib.members.hint')}</p>
      {canManage && (
        <form
          className="filter-bar"
          onSubmit={(event) => {
            event.preventDefault()
            void saveMember()
          }}
        >
          <div className="field">
            <label htmlFor={`library-member-email-${library.id}`}>{t('lib.members.emailLabel')}</label>
            <input
              data-testid={`library-member-email-${library.id}`}
              id={`library-member-email-${library.id}`}
              maxLength={254}
              onChange={(event) => setEmail(event.target.value)}
              placeholder={t('lib.members.emailPlaceholder')}
              value={email}
            />
          </div>
          <div className="field">
            <label htmlFor={`library-member-role-${library.id}`}>{t('lib.members.roleLabel')}</label>
            <select id={`library-member-role-${library.id}`} onChange={(event) => setRole(event.target.value as LibraryMemberRole)} value={role}>
              {ROLE_VALUES.map((value) => (
                <option key={value} value={value}>
                  {t(`lib.role.${value}`)}
                </option>
              ))}
            </select>
          </div>
          <button data-testid={`library-member-add-${library.id}`} disabled={busy || !email.trim()} type="submit">
            {busy ? t('lib.members.adding') : t('lib.members.add')}
          </button>
        </form>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {message && <p className="muted">{message}</p>}
      {loading ? (
        <p className="muted">…</p>
      ) : members.length === 0 ? (
        <p className="muted">{t('lib.members.empty')}</p>
      ) : (
        <ResizableTable storageKey="libraries.members">
          <table>
            <thead>
              <tr>
                <th>{t('lib.members.emailLabel')}</th>
                <th>{t('lib.members.roleLabel')}</th>
                <th>{t('lib.col.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {members.map((member) => (
                <tr key={member.userId}>
                  <td>
                    <strong>{member.email || member.username || member.userId}</strong>
                    {member.email && member.username && member.username !== member.email && <div className="muted">{member.username}</div>}
                  </td>
                  <td>{t(`lib.role.${member.role}`)}</td>
                  <td>
                    {canManage && (
                      <button className="button sm danger" disabled={busy} onClick={() => void removeMember(member)} type="button">
                        {t('lib.members.remove')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ResizableTable>
      )}
    </div>
  )
}

// 修订历史：每次导入与每次回滚各一条，带差异摘要；能回滚的人可以把库恢复成某一版（写成新的修订）
const LibraryRevisionsPanel = ({ library, displayName, canRestore }: { library: LibraryRow; displayName: string; canRestore: boolean }) => {
  const router = useRouter()
  const t = useT()
  const [revisions, setRevisions] = useState<RevisionRow[]>([])
  const [loading, setLoading] = useState(true)
  const [busyRevision, setBusyRevision] = useState<number | null>(null)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  const load = async () => {
    try {
      const response = await fetch(`/api/material-libraries/${library.id}/revisions`)
      const data = (await response.json().catch(() => ({}))) as { revisions?: RevisionRow[]; message?: string }
      if (!response.ok) {
        setError(data.message || t('lib.revisions.loadFailed'))
        return
      }
      setRevisions(Array.isArray(data.revisions) ? data.revisions : [])
      setError('')
    } catch {
      setError(t('lib.revisions.loadFailed'))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const response = await fetch(`/api/material-libraries/${library.id}/revisions`)
        const data = (await response.json().catch(() => ({}))) as { revisions?: RevisionRow[]; message?: string }
        if (cancelled) return
        if (!response.ok) {
          setError(data.message || t('lib.revisions.loadFailed'))
          return
        }
        setRevisions(Array.isArray(data.revisions) ? data.revisions : [])
        setError('')
      } catch {
        if (!cancelled) setError(t('lib.revisions.loadFailed'))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [library.id])

  const restore = async (revision: number) => {
    if (busyRevision !== null) return
    if (!window.confirm(t('lib.revisions.restoreConfirm').replace('{name}', displayName).replace('{revision}', String(revision)))) return
    setBusyRevision(revision)
    setError('')
    setMessage('')
    try {
      const response = await fetch(`/api/material-libraries/${library.id}/revisions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision }),
      })
      const data = (await response.json().catch(() => ({}))) as { message?: string; revision?: number; restoredFrom?: number }
      if (!response.ok) {
        setError(data.message || t('lib.revisions.restoreFailed'))
        return
      }
      setMessage(
        t('lib.revisions.restored')
          .replace('{revision}', String(data.revision ?? ''))
          .replace('{from}', String(data.restoredFrom ?? revision)),
      )
      await load()
      router.refresh()
    } catch {
      setError(t('lib.revisions.restoreFailed'))
    } finally {
      setBusyRevision(null)
    }
  }

  return (
    <div className="library-revisions" data-testid={`library-revisions-${library.id}`}>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {message && <p className="muted">{message}</p>}
      {loading ? (
        <p className="muted">…</p>
      ) : revisions.length === 0 ? (
        <p className="muted">{t('lib.revisions.empty')}</p>
      ) : (
        <ResizableTable storageKey="libraries.revisions">
          <table>
            <thead>
              <tr>
                <th>{t('lib.col.revision')}</th>
                <th>{t('lib.revisions.col.when')}</th>
                <th>{t('lib.revisions.col.detail')}</th>
                <th>{t('lib.col.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {revisions.map((revision) => {
                const summary = revision.summary
                const isCurrent = revision.revision === library.revision
                return (
                  <tr key={revision.revision}>
                    <td className="mono-num">
                      <strong>{revision.revision}</strong>
                      <div className="inline-actions">
                        <span>{revision.kind === 'restore' ? t('lib.revisions.kind.restore') : t('lib.revisions.kind.import')}</span>
                        {isCurrent && <span>{t('lib.revisions.current')}</span>}
                        {summary?.baseline && <span>{t('lib.revisions.baseline')}</span>}
                      </div>
                    </td>
                    <td>
                      <span>{revision.createdAt}</span>
                      {revision.createdByLabel && <div className="muted">{t('lib.revisions.by').replace('{name}', revision.createdByLabel)}</div>}
                      {revision.restoredFrom !== null && <div className="muted">{t('lib.revisions.restoredFrom').replace('{revision}', String(revision.restoredFrom))}</div>}
                      {revision.sourceFilename && <div className="muted">{t('lib.revisions.source').replace('{name}', revision.sourceFilename)}</div>}
                    </td>
                    <td>
                      {summary ? (
                        <>
                          <div className="inline-actions">
                            <span>{t('lib.revisions.total').replace('{n}', String(summary.total))}</span>
                            <span>{t('lib.revisions.added').replace('{n}', String(summary.added))}</span>
                            <span>{t('lib.revisions.changed').replace('{n}', String(summary.changed))}</span>
                            <span>{t('lib.revisions.unchanged').replace('{n}', String(summary.unchanged))}</span>
                            <span>{t('lib.revisions.removed').replace('{n}', String(summary.removed))}</span>
                            {typeof summary.deactivated === 'number' && summary.deactivated > 0 && (
                              <span>{t('lib.revisions.deactivated').replace('{n}', String(summary.deactivated))}</span>
                            )}
                          </div>
                          {summary.changes.added.length > 0 && (
                            <div className="muted">
                              {t('lib.revisions.addedList').replace('{list}', summary.changes.added.join(', '))}
                            </div>
                          )}
                          {summary.changes.changed.length > 0 && (
                            <div className="muted">
                              {t('lib.revisions.changedList').replace(
                                '{list}',
                                summary.changes.changed.map((item) => `${item.code} (${item.fields.join(', ')})`).join('; '),
                              )}
                            </div>
                          )}
                          {summary.changes.removed.length > 0 && (
                            <div className="muted">
                              {t('lib.revisions.removedList').replace('{list}', summary.changes.removed.join(', '))}
                            </div>
                          )}
                          {summary.changes.deactivated && summary.changes.deactivated.length > 0 && (
                            <div className="muted">
                              {t('lib.revisions.deactivatedList').replace('{list}', summary.changes.deactivated.join(', '))}
                            </div>
                          )}
                        </>
                      ) : (
                        <span className="muted">{t('lib.revisions.noSummary')}</span>
                      )}
                    </td>
                    <td>
                      {canRestore && !isCurrent && (
                        <button
                          className="button sm"
                          data-testid={`library-restore-${library.id}-${revision.revision}`}
                          disabled={busyRevision !== null}
                          onClick={() => void restore(revision.revision)}
                          type="button"
                        >
                          {busyRevision === revision.revision ? t('lib.revisions.restoring') : t('lib.revisions.restore')}
                        </button>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </ResizableTable>
      )}
    </div>
  )
}

// 私有库复用报告（清单第 209 节）：这个库里的物料被 BOM 确认使用的情况——用上的比例、涉及 BOM 与项目、最常复用的物料与还没用上的物料
const LibraryUsagePanel = ({ library }: { library: LibraryRow }) => {
  const t = useT()
  const locale = useLocale()
  const [report, setReport] = useState<UsageReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    const failedText = translate(locale, 'lib.usage.failed')
    fetch(`/api/material-libraries/${library.id}/usage`)
      .then(async (response) => {
        const data = (await response.json().catch(() => ({}))) as { message?: string; report?: UsageReport }
        if (cancelled) return
        if (!response.ok || !data.report) {
          setError(data.message || failedText)
          return
        }
        setReport(data.report)
      })
      .catch(() => {
        if (!cancelled) setError(failedText)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [library.id, locale])

  if (loading) {
    return (
      <div data-testid={`library-usage-panel-${library.id}`}>
        <p className="muted">{t('lib.usage.loading')}</p>
      </div>
    )
  }
  if (error || !report) {
    return (
      <div data-testid={`library-usage-panel-${library.id}`}>
        <p className="error" data-testid={`library-usage-error-${library.id}`} role="alert">
          {error || t('lib.usage.failed')}
        </p>
      </div>
    )
  }

  const totals = report.totals
  return (
    <div data-testid={`library-usage-panel-${library.id}`}>
      <p className="muted" data-testid={`library-usage-scope-${library.id}`}>
        {t('lib.usage.scopeNote')}
      </p>
      <div className="kpi-grid" data-testid={`library-usage-kpis-${library.id}`} style={{ marginBottom: 12 }}>
        <div className="card kpi-card">
          <div className="kpi-label">{t('lib.usage.used')}</div>
          <div className="kpi-value mono">
            {totals.usedMaterials} / {totals.materials}
          </div>
        </div>
        <div className="card kpi-card">
          <div className="kpi-label">{t('lib.usage.rate')}</div>
          <div className="kpi-value mono">{totals.usageRatePct}%</div>
        </div>
        <div className="card kpi-card">
          <div className="kpi-label">{t('lib.usage.boms')}</div>
          <div className="kpi-value mono">{totals.bomCount}</div>
        </div>
        <div className="card kpi-card">
          <div className="kpi-label">{t('lib.usage.projects')}</div>
          <div className="kpi-value mono">{totals.projectCount}</div>
        </div>
        <div className="card kpi-card">
          <div className="kpi-label">{t('lib.usage.rows')}</div>
          <div className="kpi-value mono">{totals.usageRows}</div>
        </div>
      </div>

      {totals.usedMaterials === 0 ? (
        <p className="muted" data-testid={`library-usage-empty-${library.id}`}>
          {t('lib.usage.empty')}
        </p>
      ) : (
        <>
          <h5>{t('lib.usage.topTitle')}</h5>
          <ResizableTable storageKey="libraries.usage-top">
            <table className="table">
              <thead>
                <tr>
                  <th>{t('lib.usage.col.code')}</th>
                  <th>{t('lib.usage.col.name')}</th>
                  <th>{t('lib.usage.col.boms')}</th>
                  <th>{t('lib.usage.col.projects')}</th>
                  <th>{t('lib.usage.col.rows')}</th>
                  <th>{t('lib.usage.col.lastUsed')}</th>
                </tr>
              </thead>
              <tbody data-testid={`library-usage-top-${library.id}`}>
                {report.topMaterials.map((item) => (
                  <tr key={item.materialId}>
                    <td className="mono">
                      <Link href={`/materials/${item.materialId}`}>{item.materialCode}</Link>
                    </td>
                    <td>{item.normalizedName}</td>
                    <td className="mono">{item.bomCount}</td>
                    <td className="mono">{item.projectCount}</td>
                    <td className="mono">{item.usageRows}</td>
                    <td className="mono">{item.lastUsedAt ? formatDateTime(item.lastUsedAt, locale) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ResizableTable>
        </>
      )}

      <h5 style={{ marginTop: 12 }}>{t('lib.usage.unusedTitle')}</h5>
      {report.unusedMaterials.total === 0 ? (
        <p className="muted" data-testid={`library-usage-unused-empty-${library.id}`}>
          {t('lib.usage.unusedEmpty')}
        </p>
      ) : (
        <div data-testid={`library-usage-unused-${library.id}`}>
          <ul>
            {report.unusedMaterials.sample.map((item) => (
              <li key={item.materialId}>
                <Link className="mono" href={`/materials/${item.materialId}`}>
                  {item.materialCode}
                </Link>
                {' · '}
                {item.normalizedName}
              </li>
            ))}
          </ul>
          {report.unusedMaterials.total > report.unusedMaterials.sample.length && (
            <p className="muted">
              {t('lib.usage.unusedMore').replace('{n}', String(report.unusedMaterials.total - report.unusedMaterials.sample.length))}
            </p>
          )}
        </div>
      )}
    </div>
  )
}

// 备份与恢复（清单第 208 节）：把自己建立的私有物料库整体导出成 JSON 备份，或选一份备份恢复成新的私有库
type BackupItem = { name: string; originalName: string; action: 'restored' | 'skipped' | 'failed'; materialCount?: number; message?: string }
const LibraryBackupPanel = () => {
  const router = useRouter()
  const t = useT()
  const [exporting, setExporting] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [error, setError] = useState('')
  const [result, setResult] = useState<{ restored: number; skipped: number; failed: number; libraries: BackupItem[] } | null>(null)

  const downloadBackup = async () => {
    if (exporting) return
    setExporting(true)
    setError('')
    try {
      const response = await fetch('/api/material-libraries/backup')
      if (!response.ok) {
        setError(await readMessage(response, t('lib.backup.exportFailed')))
        return
      }
      const blob = await response.blob()
      const disposition = response.headers.get('Content-Disposition') || ''
      const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1]
      const filename = encoded ? decodeURIComponent(encoded) : 'material-libraries-backup.json'
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = filename
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      URL.revokeObjectURL(url)
    } catch {
      setError(t('lib.backup.exportFailed'))
    } finally {
      setExporting(false)
    }
  }

  const restoreBackup = async () => {
    if (!file || restoring) return
    if (!window.confirm(t('lib.backup.restoreConfirm'))) return
    setRestoring(true)
    setError('')
    setResult(null)
    try {
      const text = await file.text()
      const response = await fetch('/api/material-libraries/backup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: text,
      })
      const data = (await response.json().catch(() => ({}))) as {
        message?: string
        restored?: number
        skipped?: number
        failed?: number
        libraries?: BackupItem[]
      }
      if (!response.ok) {
        setError(data.message || t('lib.backup.restoreFailed'))
        return
      }
      setResult({
        restored: Number(data.restored ?? 0),
        skipped: Number(data.skipped ?? 0),
        failed: Number(data.failed ?? 0),
        libraries: Array.isArray(data.libraries) ? data.libraries : [],
      })
      setFile(null)
      router.refresh()
    } catch {
      setError(t('lib.backup.restoreFailed'))
    } finally {
      setRestoring(false)
    }
  }

  return (
    <section className="panel" data-testid="library-backup-panel">
      <h3>{t('lib.backup.title')}</h3>
      <p className="muted">{t('lib.backup.desc')}</p>
      <div className="inline-actions" style={{ alignItems: 'center' }}>
        <button className="button sm" data-testid="library-backup-export" disabled={exporting} onClick={() => void downloadBackup()} type="button">
          {exporting ? t('lib.backup.exporting') : t('lib.backup.export')}
        </button>
        <span className="file-pick" title={file?.name}>
          <input
            accept=".json,application/json"
            className="file-pick-input"
            data-testid="library-backup-file"
            disabled={restoring}
            onChange={(event) => setFile(event.target.files?.[0] ?? null)}
            type="file"
          />
          <span className="button sm">{file ? file.name : t('lib.backup.file')}</span>
        </span>
        <button className="button sm" data-testid="library-backup-restore" disabled={restoring || !file} onClick={() => void restoreBackup()} type="button">
          {restoring ? t('lib.backup.restoring') : t('lib.backup.restore')}
        </button>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {result && (
        <div data-testid="library-backup-result" style={{ marginTop: 8 }}>
          <p className="muted">
            {t('lib.backup.result')
              .replace('{restored}', String(result.restored))
              .replace('{skipped}', String(result.skipped))
              .replace('{failed}', String(result.failed))}
          </p>
          <ul>
            {result.libraries.map((item, index) => (
              <li key={`${item.originalName}-${index}`}>
                <strong>{item.name}</strong> ·{' '}
                {item.action === 'restored' ? t('lib.backup.item.restored') : item.action === 'skipped' ? t('lib.backup.item.skipped') : t('lib.backup.item.failed')}
                {item.message ? ` — ${item.message}` : ''}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}

export const LibrariesPanel = ({ libraries, canCreate, templateHref }: { libraries: LibraryRow[]; canCreate: boolean; templateHref: string }) => {
  const router = useRouter()
  const t = useT()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState('')
  const [panel, setPanel] = useState<{ libraryId: string; tab: 'members' | 'revisions' | 'usage' } | null>(null)

  // 有导入任务在排队或运行时每 4 秒刷新一次列表（服务端重新取物料数与任务状态），任务到终态就停
  const importing = libraries.some((library) => library.lastImport && ['queued', 'running'].includes(library.lastImport.status))
  useEffect(() => {
    if (!importing) return
    const timer = setInterval(() => router.refresh(), 4000)
    return () => clearInterval(timer)
  }, [importing, router])

  const create = async () => {
    if (creating) return
    setCreating(true)
    setCreateError('')
    try {
      const response = await fetch('/api/material-libraries', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, description }),
      })
      const failure = await readMessage(response, t('lib.createFailed'))
      if (failure) {
        setCreateError(failure)
        return
      }
      setName('')
      setDescription('')
      router.refresh()
    } catch {
      setCreateError(t('lib.createFailed'))
    } finally {
      setCreating(false)
    }
  }

  const selected = panel ? libraries.find((library) => library.id === panel.libraryId) : undefined
  const displayNameOf = (library: LibraryRow) => (library.kind === 'system' ? t('lib.systemName') : library.name)
  const togglePanel = (libraryId: string, tab: 'members' | 'revisions' | 'usage') => {
    setPanel((current) => (current && current.libraryId === libraryId && current.tab === tab ? null : { libraryId, tab }))
  }

  return (
    <>
      {canCreate && (
        <section className="panel">
          <h3>{t('lib.newTitle')}</h3>
          <form
            className="filter-bar"
            onSubmit={(event) => {
              event.preventDefault()
              void create()
            }}
          >
            <div className="field">
              <label htmlFor="library-name">{t('lib.nameLabel')}</label>
              <input data-testid="library-name" id="library-name" maxLength={60} onChange={(event) => setName(event.target.value)} placeholder={t('lib.namePlaceholder')} value={name} />
            </div>
            <div className="field">
              <label htmlFor="library-description">{t('lib.descLabel')}</label>
              <input data-testid="library-description" id="library-description" maxLength={500} onChange={(event) => setDescription(event.target.value)} value={description} />
            </div>
            <button data-testid="library-create" disabled={creating || !name.trim()} type="submit">
              {creating ? t('lib.creating') : t('lib.create')}
            </button>
          </form>
          {createError && (
            <p className="error" role="alert">
              {createError}
            </p>
          )}
        </section>
      )}

      {canCreate && <LibraryBackupPanel />}

      <section className="panel">
        <h3>{t('lib.listTitle')}</h3>
        <p className="muted">
          {t('lib.importHint')}{' '}
          <a href={templateHref} rel="noopener" target="_blank">
            {t('lib.templateLink')}
          </a>
        </p>
        <ResizableTable storageKey="libraries.list">
          <table>
            <thead>
              <tr>
                <th>{t('lib.col.name')}</th>
                <th>{t('lib.col.kind')}</th>
                <th>{t('lib.col.materials')}</th>
                <th title={t('lib.revisionHint')}>{t('lib.col.revision')}</th>
                <th>{t('lib.col.lastImport')}</th>
                <th>{t('lib.col.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {libraries.map((library) => {
                const displayName = displayNameOf(library)
                return (
                  <tr data-testid={`library-row-${library.id}`} key={library.id}>
                    <td>
                      <strong>{displayName}</strong>
                      <div className="inline-actions">
                        <span>{t(`lib.role.${library.role}`)}</span>
                        {library.sharedWithMe && <span>{t('lib.sharedBadge')}</span>}
                      </div>
                      {library.kind === 'system' ? (
                        <div className="muted">{t('lib.systemDesc')}</div>
                      ) : (
                        <>
                          {library.sharedWithMe && library.ownerLabel && (
                            <div className="muted">{t('lib.ownerLabel').replace('{name}', library.ownerLabel)}</div>
                          )}
                          {library.description && <div className="muted">{library.description}</div>}
                        </>
                      )}
                    </td>
                    <td>{library.kind === 'system' ? t('lib.kind.system') : t('lib.kind.private')}</td>
                    <td className="mono-num" data-testid={`library-count-${library.id}`}>{library.materialCount}</td>
                    <td className="mono-num">{library.revision}</td>
                    <td>{library.lastImport ? <StatusBadge value={library.lastImport.status} /> : <span className="muted">—</span>}</td>
                    <td>
                      {library.canImport && <LibraryImportForm disabled={false} libraryId={library.id} />}
                      <div className="inline-actions">
                        <Link className="button sm" href={`/materials?library=${library.id}`}>
                          {t('lib.viewMaterials')}
                        </Link>
                        <LibraryExportButton libraryId={library.id} />
                        {library.kind === 'private' && (
                          <button className="button sm" data-testid={`library-members-open-${library.id}`} onClick={() => togglePanel(library.id, 'members')} type="button">
                            {t('lib.members')}
                          </button>
                        )}
                        <button className="button sm" data-testid={`library-usage-open-${library.id}`} onClick={() => togglePanel(library.id, 'usage')} type="button">
                          {t('lib.usage')}
                        </button>
                        <button className="button sm" data-testid={`library-revisions-open-${library.id}`} onClick={() => togglePanel(library.id, 'revisions')} type="button">
                          {t('lib.revisions')}
                        </button>
                        {library.kind === 'private' && <LibraryManageActions displayName={displayName} library={library} />}
                      </div>
                    </td>
                  </tr>
                )
              })}
              {libraries.length === 0 && (
                <tr>
                  <td className="muted" colSpan={6} style={{ textAlign: 'center', padding: 24 }}>
                    {t('lib.empty')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </ResizableTable>

        {panel && selected && (
          <div className="library-detail" data-testid={`library-detail-${selected.id}`} style={{ marginTop: 16 }}>
            <div className="inline-actions" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
              <h4>
                {(panel.tab === 'members' ? t('lib.members.title') : panel.tab === 'usage' ? t('lib.usage.title') : t('lib.revisions.title')).replace('{name}', displayNameOf(selected))}
              </h4>
              <button className="button sm" onClick={() => setPanel(null)} type="button">
                {t('common.close')}
              </button>
            </div>
            {panel.tab === 'members' ? (
              <LibraryMembersPanel canManage={selected.canManageMembers} displayName={displayNameOf(selected)} key={`${selected.id}-members`} library={selected} />
            ) : panel.tab === 'usage' ? (
              <LibraryUsagePanel key={`${selected.id}-usage`} library={selected} />
            ) : (
              <LibraryRevisionsPanel canRestore={selected.canRestore} displayName={displayNameOf(selected)} key={`${selected.id}-revisions`} library={selected} />
            )}
          </div>
        )}
      </section>
    </>
  )
}
