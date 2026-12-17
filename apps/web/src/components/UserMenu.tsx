'use client'

import Link from 'next/link'

import { LogoutButton } from './LogoutButton'

// 页头账户区：显示当前登录人并提供登出。
// 登出的做法见 LogoutButton（侧栏抽屉的底栏也放了一个）
export const UserMenu = ({ email, roleLabel }: { email: string; roleLabel: string }) => (
  <div className="user-menu">
    <Link className="user-chip" href="/account/security" title={`${email} · ${roleLabel}`}>
      <span aria-hidden="true" className="user-avatar">{email.slice(0, 1).toUpperCase()}</span>
      <span className="user-email">{email}</span>
    </Link>
    <LogoutButton />
  </div>
)
