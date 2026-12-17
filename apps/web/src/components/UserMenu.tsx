'use client'

import Link from 'next/link'
import { useState } from 'react'

import { useT } from '@/i18n/I18nProvider'

// 页头账户区：显示当前登录人并提供登出。
// 登出走 Payload 的会话端点：服务端删除会话记录，旧令牌随即作废（只清 cookie 的话令牌在到期前仍可用）；
// 「登出」审计在用户集合的 afterLogout 钩子里写，与 Payload 后台自带的登出共用
export const UserMenu = ({ email, roleLabel }: { email: string; roleLabel: string }) => {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const signOut = async () => {
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/users/logout', { method: 'POST' })
      if (!response.ok) throw new Error(`logout failed: ${response.status}`)
      // 整页跳转以清空客户端状态（缓存与内存里上一个会话的数据）；规则建议的 router.push 做不到这一点
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign('/login')
    } catch {
      // 登出失败时会话仍然有效：留在当前页并提示重试，而不是跳到登录页再被守卫弹回来
      setError(t('header.logoutFailed'))
      setBusy(false)
    }
  }

  return (
    <div className="user-menu">
      <Link className="user-chip" href="/account/security" title={`${email} · ${roleLabel}`}>
        <span aria-hidden="true" className="user-avatar">{email.slice(0, 1).toUpperCase()}</span>
        <span className="user-email">{email}</span>
      </Link>
      <button className="button" disabled={busy} onClick={signOut} type="button">
        {busy ? t('common.busy') : t('header.logout')}
      </button>
      {error && (
        <span className="user-menu-error" role="alert">
          {error}
        </span>
      )}
    </div>
  )
}
