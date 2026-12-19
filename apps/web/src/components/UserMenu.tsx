'use client'

import { LogoutButton } from './LogoutButton'
import { UserChip } from './UserChip'

// 页头账户区：当前登录人 + 登出。头像与账号是 UserChip（官网页头用同一个组件链到工作台）。
// 登出的做法见 LogoutButton（侧栏抽屉的底栏也放了一个）
export const UserMenu = ({ email, roleLabel }: { email: string; roleLabel: string }) => (
  <div className="user-menu">
    <UserChip email={email} href="/account/security" title={`${email} · ${roleLabel}`} />
    <LogoutButton />
  </div>
)
