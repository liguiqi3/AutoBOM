'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'

import { ResizableTable } from '@/components/ResizableTable'
import { StatusBadge } from '@/components/StatusBadge'
import { useT } from '@/i18n/I18nProvider'
import { importJobRoute } from '@/lib/adminRoutes'

// 「我的物料库」的面板：新建物料库的表单与库的清单。清单的数据由服务端页面取（物料模块的服务），
// 这里只有表单与操作：新建走 POST /api/material-libraries，导入走 POST /api/admin/imports（与后台的数据导入同一个接口，
// 带上目标库），改名与删除走 /api/material-libraries/[id]。失败时把接口回的原因显示出来，不先改界面
export type LibraryRow = {
  id: string
  name: string
  kind: 'system' | 'private'
  description: string
  revision: number
  materialCount: number
  canImport: boolean
  canManage: boolean
  updatedAt: string
  lastImport: { id: string; status: string; createdAt: string } | null
}

const readMessage = async (response: Response, fallback: string) => {
  const data = (await response.json().catch(() => ({}))) as { message?: string }
  return response.ok ? '' : data.message || fallback
}

// 一个库的导入表单：选一个工作簿提交。受理之后页面会刷新列表，列表里的「最近导入」跟着任务状态更新
const LibraryImportForm = ({ libraryId, disabled }: { libraryId: string; disabled: boolean }) => {
  const router = useRouter()
  const t = useT()
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [jobId, setJobId] = useState('')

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
      router.refresh()
    } catch {
      setError(t('lib.importFailed'))
    } finally {
      setBusy(false)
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
          disabled={disabled || busy}
          onChange={(event) => setFile(event.target.files?.[0] ?? null)}
          type="file"
        />
        <span className="button">{file ? file.name : t('import.file.pick')}</span>
      </span>
      <button className="button sm" data-testid={`library-import-submit-${libraryId}`} disabled={disabled || busy || !file} onClick={submit} type="button">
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

  return (
    <div className="library-manage">
      {editing ? (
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
      )}
      <button className="button sm danger" data-testid={`library-delete-${library.id}`} disabled={busy} onClick={remove} type="button">
        {t('lib.delete')}
      </button>
      {error && (
        <span className="error" role="alert">
          {error}
        </span>
      )}
    </div>
  )
}

export const LibrariesPanel = ({ libraries, canCreate, templateHref }: { libraries: LibraryRow[]; canCreate: boolean; templateHref: string }) => {
  const router = useRouter()
  const t = useT()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState('')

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
                const displayName = library.kind === 'system' ? t('lib.systemName') : library.name
                return (
                  <tr data-testid={`library-row-${library.id}`} key={library.id}>
                    <td>
                      <strong>{displayName}</strong>
                      <div className="muted">{library.kind === 'system' ? t('lib.systemDesc') : library.description}</div>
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
                        {library.canManage && library.kind === 'private' && <LibraryManageActions displayName={displayName} library={library} />}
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
      </section>
    </>
  )
}
