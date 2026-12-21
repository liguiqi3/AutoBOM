'use client'

import { useState } from 'react'

import { useT } from '@/i18n/I18nProvider'

// 收藏星标（资料这一轮）：物料详情页头与检索的行上各一个。实心是已收藏、空心是未收藏；
// 点击调 POST /api/materials/[id]/favorite（不带 favorite 参数 = 按现状切换）。
// 状态等请求回来再更新：不先翻面——请求失败时星标保持原样、给一句可读的提示（乐观更新先翻面这种写法在这里踩过坑）
const StarIcon = ({ filled }: { filled: boolean }) => (
  <svg aria-hidden="true" fill={filled ? 'currentColor' : 'none'} height="18" stroke="currentColor" strokeLinejoin="round" strokeWidth="1.75" viewBox="0 0 24 24" width="18">
    <path d="m12 3.5 2.7 5.6 6.1.8-4.5 4.2 1.1 6-5.4-3-5.4 3 1.1-6L3.2 9.9l6.1-.8z" />
  </svg>
)

export const FavoriteStar = ({
  materialId,
  initialFavorited,
  small = false,
}: {
  materialId: string
  initialFavorited: boolean
  small?: boolean
}) => {
  const t = useT()
  const [favorited, setFavorited] = useState(initialFavorited)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  const toggle = async () => {
    if (pending) return
    setPending(true)
    setError('')
    try {
      const response = await fetch(`/api/materials/${materialId}/favorite`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
      const result = (await response.json().catch(() => ({}))) as { success?: boolean; favorited?: boolean; message?: string }
      if (!response.ok || !result.success) {
        setError(result.message || t('fav.failed'))
        return
      }
      // 请求确认成功之后才改状态（上面的注释）
      setFavorited(Boolean(result.favorited))
    } catch {
      setError(t('fav.failed'))
    } finally {
      setPending(false)
    }
  }

  return (
    <span className="favorite-star-wrap">
      <button
        aria-label={favorited ? t('fav.remove') : t('fav.add')}
        aria-pressed={favorited}
        className={`favorite-star${favorited ? ' is-on' : ''}${small ? ' favorite-star--sm' : ''}`}
        data-testid={`favorite-star-${materialId}`}
        disabled={pending}
        onClick={toggle}
        title={favorited ? t('fav.remove') : t('fav.add')}
        type="button"
      >
        <StarIcon filled={favorited} />
      </button>
      {error && (
        <span role="alert" style={{ color: 'var(--danger)', fontSize: 11 }}>
          {error}
        </span>
      )}
    </span>
  )
}
