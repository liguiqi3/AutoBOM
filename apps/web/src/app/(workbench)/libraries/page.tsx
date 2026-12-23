import Link from 'next/link'

import { PageTitle } from '@/components/AppShell'
import { can } from '@/lib/access/policy'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getT } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { listLibraryViews } from '@/modules/materials'

import { LibrariesPanel } from './LibrariesPanel'

// 我的物料库（清单第 205 节）：物料主数据按库归属之后，账号在这里建自己的物料库、导入自己的物料数据。
// 系统库也列在这里（平台自带、所有人可用，只读）。列表在服务端取（物料模块的服务按数据范围给出用得了的库），
// 新建、导入、改名与删除是客户端组件里的表单，都走 /api/material-libraries 与 /api/admin/imports
export const dynamic = 'force-dynamic'

export default async function LibrariesPage() {
  const user = await requireAuthenticatedUser()
  const { t } = await getT()

  if (!can(user, 'libraries.own') && !can(user, 'materials.read')) {
    return (
      <>
        <PageTitle title={t('page.libraries.title')} />
        <section className="card">
          <p className="muted">{t('lib.noPermission')}</p>
          <p>
            <Link className="button" href="/dashboard">
              {t('common.backWorkbench')}
            </Link>
          </p>
        </section>
      </>
    )
  }

  const payload = await getPayloadClient()
  const libraries = await listLibraryViews(payload, user).catch(() => [])

  return (
    <>
      <PageTitle description={t('page.libraries.desc')} title={t('page.libraries.title')} />
      <LibrariesPanel canCreate={can(user, 'libraries.own')} libraries={libraries} templateHref="/api/material-libraries/template" />
    </>
  )
}
