'use client'

import { useState } from 'react'

import { useT } from '@/i18n/I18nProvider'

// 登出按钮：页头的账户区与侧栏抽屉的底栏各放一个（清单第 190 节起窄屏的页头不再放它，样式表决定哪一个显示）
export const LogoutButton = ({ className = 'button' }: { className?: string }) => {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  // 登出走 Payload 的会话端点：服务端删除会话记录，旧令牌随即作废（只清 cookie 的话令牌在到期前仍可用）；
  // 「登出」审计在用户集合的 afterLogout 钩子里写，与 Payload 后台自带的登出共用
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
    <>
      <button className={className} disabled={busy} onClick={signOut} type="button">
        {busy ? t('common.busy') : t('header.logout')}
      </button>
      {error && (
        <span className="user-menu-error" role="alert">
          {error}
        </span>
      )}
    </>
  )
}
