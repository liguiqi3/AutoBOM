'use client'

import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'

import { AppIcon } from '@/components/AppIcon'
import { useT } from '@/i18n/I18nProvider'
import type { SessionUser } from '@/lib/auth/session'
import { LogoutButton } from './LogoutButton'
import { UserChip } from './UserChip'

// 页头账户区（资料这一轮起是菜单）：头像与账号点开一个下拉——个人资料、我的收藏、我的 BOM、账号安全、我的 API 用量、登出。
// 头像与显示名是 UserChip（官网页头用同一个组件链到工作台）；菜单里的显示名没有就退回邮箱。
// 登出保持现成的 LogoutButton（会话端点 + 整页跳转 + 失败提示都在它里面）
export const UserMenu = ({ user }: { user: SessionUser }) => {
  const t = useT()
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  // 点外面、按 Esc 关掉；菜单开着的时候点别的页面元素不该留着它
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const name = user.displayName || user.email

  return (
    <div className="user-menu" ref={rootRef}>
      <UserChip
        avatarUrl={user.avatarUrl}
        displayName={user.displayName}
        email={user.email}
        href="/account/security"
        title={`${user.email} · ${user.roleLabel}`}
      />
      {/* 小箭头按钮开菜单：头像胶囊保持原样（点它仍进账号安全页，端到端与老习惯都不变） */}
      <button
        aria-expanded={open}
        aria-haspopup="true"
        aria-label={t('header.accountMenu')}
        className="button user-menu-toggle"
        data-testid="user-menu-toggle"
        onClick={() => setOpen((value) => !value)}
        type="button"
      >
        <AppIcon height={12} name="chevron-down" width={12} />
      </button>
      {open && (
        <div className="user-menu-panel" data-testid="user-menu-panel" role="menu">
          <div className="user-menu-head">
            {user.avatarUrl ? (
              // eslint-disable-next-line @next/next/no-img-element -- 头像走自己的读取接口，不走 next/image 的优化器
              <img alt={name} className="user-avatar user-avatar--img" src={user.avatarUrl} />
            ) : (
              <span aria-hidden="true" className="user-avatar">{user.email.slice(0, 1).toUpperCase()}</span>
            )}
            <div className="user-menu-head-text">
              <div className="user-menu-name">{name}</div>
              <div className="user-menu-mail">{user.email}</div>
              {user.publicId && <code className="user-menu-publicid">{user.publicId}</code>}
            </div>
          </div>
          <Link href="/account/profile" onClick={() => setOpen(false)} role="menuitem">
            {t('nav.profile')}
          </Link>
          <Link href="/account/favorites" onClick={() => setOpen(false)} role="menuitem">
            {t('nav.myFavorites')}
          </Link>
          <Link href="/account/my-boms" onClick={() => setOpen(false)} role="menuitem">
            {t('nav.myBoms')}
          </Link>
          <Link href="/account/security" onClick={() => setOpen(false)} role="menuitem">
            {t('nav.accountSecurity')}
          </Link>
          <Link href="/account/api-usage" onClick={() => setOpen(false)} role="menuitem">
            {t('nav.apiUsage')}
          </Link>
          <LogoutButton className="" />
        </div>
      )}
    </div>
  )
}
