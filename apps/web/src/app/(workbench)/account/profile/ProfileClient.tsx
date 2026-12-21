'use client'

import { useRouter } from 'next/navigation'
import { useRef, useState } from 'react'

import { useT } from '@/i18n/I18nProvider'

// 个人资料表单（资料这一轮，客户端部分）：资料三字段、头像的上传 / 更换 / 删除、用户 ID 复制。
// 头像先在页内按方形预览（CSS 居中裁切，与服务端裁出来的方形一致），上传后服务端再裁成 384 的正本；
// 地址带版本号（avatarUrl 由服务端算好传入），换头像后浏览器立即换新图
export const ProfileClient = ({
  email,
  initialAvatarUrl,
  initialDisplayName,
  initialJobTitle,
  initialOrganization,
  phone,
  publicId,
  displayNameLimit,
  jobTitleLimit,
  organizationLimit,
}: {
  email: string
  initialAvatarUrl: string | null
  initialDisplayName: string
  initialJobTitle: string
  initialOrganization: string
  phone: string
  publicId: string
  displayNameLimit: number
  jobTitleLimit: number
  organizationLimit: number
}) => {
  const t = useT()
  const router = useRouter()
  const [displayName, setDisplayName] = useState(initialDisplayName)
  const [jobTitle, setJobTitle] = useState(initialJobTitle)
  const [organization, setOrganization] = useState(initialOrganization)
  const [avatarUrl, setAvatarUrl] = useState<string | null>(initialAvatarUrl)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState('')
  const [pendingFile, setPendingFile] = useState<File | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  const readOne = async (response: Response) => (await response.json().catch(() => ({}))) as { success?: boolean; message?: string; avatarUrl?: string }

  // 保存成功后让服务端组件重取一次：页头（账户菜单的显示名与头像）是服务端按会话渲染的，
  // 不刷新的话页头停在旧值上，直到下一次整页跳转
  const refreshHeader = () => {
    router.refresh()
  }

  // 保存资料三字段
  const saveProfile = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setBusy(true)
    setMessage('')
    setError('')
    try {
      const response = await fetch('/api/account/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ displayName, jobTitle, organization }),
      })
      const result = (await response.json().catch(() => ({}))) as { success?: boolean; message?: string }
      if (!response.ok || !result.success) {
        setError(result.message || t('profile.saveFailed'))
        return
      }
      setMessage(t('profile.saved'))
      refreshHeader()
    } catch {
      setError(t('profile.saveFailed'))
    } finally {
      setBusy(false)
    }
  }

  // 选了文件先在本页预览方形裁切的样子（不做真正的像素裁切），点「上传」才发给服务端
  const pickFile = (file: File | null) => {
    setError('')
    setPendingFile(file)
    setPreview(file ? URL.createObjectURL(file) : '')
  }

  const uploadAvatar = async () => {
    if (!pendingFile) return
    setBusy(true)
    setMessage('')
    setError('')
    try {
      const body = new FormData()
      body.append('file', pendingFile)
      const response = await fetch('/api/account/avatar', { method: 'POST', body })
      const result = await readOne(response)
      if (!response.ok || !result.success) {
        setError(result.message || t('profile.avatarFailed'))
        return
      }
      if (result.avatarUrl) setAvatarUrl(result.avatarUrl)
      setPreview('')
      setPendingFile(null)
      if (fileInput.current) fileInput.current.value = ''
      setMessage(t('profile.avatarSaved'))
      refreshHeader()
    } catch {
      setError(t('profile.avatarFailed'))
    } finally {
      setBusy(false)
    }
  }

  const deleteAvatar = async () => {
    setBusy(true)
    setMessage('')
    setError('')
    try {
      const response = await fetch('/api/account/avatar', { method: 'DELETE' })
      const result = await readOne(response)
      if (!response.ok || !result.success) {
        setError(result.message || t('profile.avatarFailed'))
        return
      }
      setAvatarUrl(null)
      setPreview('')
      setMessage(t('profile.avatarDeleted'))
      refreshHeader()
    } catch {
      setError(t('profile.avatarFailed'))
    } finally {
      setBusy(false)
    }
  }

  // 用户 ID 复制：clipboard API 在不支持的浏览器里退回到选中复制
  const copyPublicId = async () => {
    try {
      await navigator.clipboard.writeText(publicId)
      setMessage(t('profile.publicIdCopied'))
    } catch {
      setError(t('profile.copyFailed'))
    }
  }

  const shownAvatar = preview || avatarUrl || ''

  return (
    <>
      <section className="panel" style={{ marginBottom: 14 }}>
        <h3>{t('profile.avatarTitle')}</h3>
        <div className="inline-action" style={{ alignItems: 'flex-start', gap: 16 }}>
          {shownAvatar ? (
            // eslint-disable-next-line @next/next/no-img-element -- 头像走本页预览（本地 blob）与自己的读取接口，不走 next/image
            <img alt={displayName || email} className="profile-avatar-preview" data-testid="profile-avatar-preview" src={shownAvatar} />
          ) : (
            <span aria-hidden="true" className="user-avatar" style={{ borderRadius: 8, fontSize: 28, height: 96, width: 96 }}>
              {email.slice(0, 1).toUpperCase()}
            </span>
          )}
          <div className="form-grid" style={{ gridTemplateColumns: 'auto' }}>
            <div className="field">
              <label htmlFor="profile-avatar-file">{t('profile.avatarPick')}</label>
              <input
                accept="image/png,image/jpeg,image/webp"
                data-testid="profile-avatar-input"
                id="profile-avatar-file"
                onChange={(event) => pickFile(event.target.files?.[0] ?? null)}
                ref={fileInput}
                type="file"
              />
            </div>
            <div className="inline-action" style={{ gap: 8 }}>
              <button data-testid="profile-avatar-upload" disabled={busy || !pendingFile} onClick={uploadAvatar} type="button">
                {t('profile.avatarUpload')}
              </button>
              {avatarUrl && (
                <button data-testid="profile-avatar-delete" disabled={busy} onClick={deleteAvatar} type="button">
                  {t('profile.avatarDelete')}
                </button>
              )}
            </div>
            <p className="muted" style={{ margin: 0 }}>
              {t('profile.avatarHint')}
            </p>
          </div>
        </div>
      </section>

      <form className="panel" onSubmit={saveProfile} style={{ marginBottom: 14 }}>
        <h3>{t('profile.fieldsTitle')}</h3>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="profile-display-name">{t('profile.displayName')}</label>
            <input
              data-testid="profile-display-name"
              id="profile-display-name"
              maxLength={displayNameLimit}
              onChange={(event) => setDisplayName(event.target.value)}
              value={displayName}
            />
          </div>
          <div className="field">
            <label htmlFor="profile-job-title">{t('profile.jobTitle')}</label>
            <input
              data-testid="profile-job-title"
              id="profile-job-title"
              maxLength={jobTitleLimit}
              onChange={(event) => setJobTitle(event.target.value)}
              value={jobTitle}
            />
          </div>
          <div className="field">
            <label htmlFor="profile-organization">{t('profile.organization')}</label>
            <input
              data-testid="profile-organization"
              id="profile-organization"
              maxLength={organizationLimit}
              onChange={(event) => setOrganization(event.target.value)}
              value={organization}
            />
          </div>
        </div>
        <div className="form-actions" style={{ marginTop: 12 }}>
          <button className="primary" data-testid="profile-save" disabled={busy} type="submit">
            {t('common.save')}
          </button>
        </div>
      </form>

      <section className="panel">
        <h3>{t('profile.readonlyTitle')}</h3>
        <div className="form-grid">
          <div className="field">
            <span className="muted">{t('profile.publicId')}</span>
            <div className="inline-action" style={{ gap: 8 }}>
              <code data-testid="profile-public-id" style={{ fontSize: 15 }}>
                {publicId || '—'}
              </code>
              {publicId && (
                <button data-testid="profile-copy-public-id" onClick={copyPublicId} type="button">
                  {t('profile.copy')}
                </button>
              )}
            </div>
          </div>
          <div className="field">
            <span className="muted">{t('profile.email')}</span>
            <strong>{email}</strong>
          </div>
          <div className="field">
            <span className="muted">{t('profile.phone')}</span>
            <strong>{phone || '—'}</strong>
          </div>
        </div>
      </section>

      {message && (
        <p className="muted" data-testid="profile-message" role="status">
          {message}
        </p>
      )}
      {error && (
        <p data-testid="profile-error" role="alert" style={{ color: 'var(--danger)' }}>
          {error}
        </p>
      )}
    </>
  )
}
