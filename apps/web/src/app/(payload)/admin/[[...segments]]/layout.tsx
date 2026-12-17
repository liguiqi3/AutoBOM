import Link from 'next/link'
import React from 'react'

import { BrandMark } from '@/components/BrandMark'
import { can } from '@/lib/access/policy'
import { getCurrentUser } from '@/lib/auth/currentUser'
import { translate } from '@/i18n/dictionaries'
import { getAdminAwareLocale } from '@/i18n/server'

// Payload 后台的门禁：已经登录、但角色里没有「进入后台」权限点的账号，后台的任何页面都显示「没有权限」。
// 没登录的交给 Payload 自己跳到登录页；接口（/api/…）不在这里拦，各集合的访问控制各管各的。
// 文字随后台界面的语言取（adm.denied.*；六种语言）。这是自己加的一层布局；同目录下 Payload 生成的那份 page.tsx 不要改
export default async function PayloadAdminLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser()
  if (user && !can(user, 'admin.access')) {
    const locale = await getAdminAwareLocale().catch(() => 'zh' as const)
    const text = (key: string) => translate(locale, key)
    return (
      <main className="ab-denied">
        <div className="ab-denied__brand">
          <BrandMark size={34} />
          <span>AutoBOM</span>
        </div>
        <h1>{text('adm.denied.title')}</h1>
        <p>{text('adm.denied.body')}</p>
        <p className="ab-denied__actions">
          <Link href="/dashboard">{text('common.backWorkbench')}</Link>
          <Link href="/admin/logout">{text('header.logout')}</Link>
        </p>
      </main>
    )
  }
  return children
}
