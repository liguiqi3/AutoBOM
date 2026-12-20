'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'

import { useT } from '@/i18n/I18nProvider'

// 列表里一行板子的操作：打开在标题的链接上，这里只有删除。删除要确认（板子与所有人的进度一起删，
// 存储里的原始文件保留），失败把接口回的原因显示出来
export const SolderBoardActions = ({ boardId, title, canDelete }: { boardId: string; title: string; canDelete: boolean }) => {
  const router = useRouter()
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  if (!canDelete) return <span className="muted">—</span>

  const remove = async () => {
    if (!window.confirm(t('solder.list.deleteConfirm').replace('{name}', title))) return
    setBusy(true)
    setError('')
    try {
      const response = await fetch(`/api/solder/boards/${boardId}`, { method: 'DELETE' })
      const data = (await response.json().catch(() => ({}))) as { message?: string }
      if (!response.ok) throw new Error(data.message || `HTTP ${response.status}`)
      router.refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('solder.list.deleteFailed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <span className="inline-actions">
      <button className="button sm danger" disabled={busy} data-testid={`solder-delete-${boardId}`} onClick={remove} type="button">
        {t('common.delete')}
      </button>
      {error && (
        <span className="error" role="alert">
          {error}
        </span>
      )}
    </span>
  )
}
