import Link from 'next/link'

import { PageTitle } from '@/components/AppShell'
import { getT } from '@/i18n/server'
import { can } from '@/lib/access/policy'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getPayloadClient } from '@/lib/payload'
import { listCustomerPreferences, listProjects } from '@/modules/customers'

import { ProjectsWorkbench } from './ProjectsWorkbench'

// 项目与客户偏好（蓝图 4.2 / 4.4、阶段 5 N5-01）：按当前账号的客户范围列出项目与客户偏好配置
export const dynamic = 'force-dynamic'

const relationId = (value: unknown): string => {
  if (!value) return ''
  if (typeof value === 'object' && 'id' in (value as object)) return String((value as { id: unknown }).id)
  return String(value)
}

export default async function ProjectsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams
  const user = await requireAuthenticatedUser()
  const { t } = await getT()

  if (!can(user, 'customers.read')) {
    return (
      <>
        <PageTitle title={t('page.projects.title')} description={t('page.projects.desc')} />
        <section className="card">
          <p className="muted">{t('prj.noPermission')}</p>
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
  const [projects, preferences, customersRes, templatesRes, matchingRes] = await Promise.all([
    listProjects(payload, user),
    listCustomerPreferences(payload, user),
    payload
      .find({ collection: 'customers', user, overrideAccess: false, where: { status: { equals: 'active' } }, sort: 'name', limit: 200, depth: 0 })
      .catch(() => ({ docs: [] })),
    payload
      .find({ collection: 'bom-export-templates', user, overrideAccess: false, where: { status: { equals: 'active' } }, sort: 'name', limit: 200, depth: 0 })
      .catch(() => ({ docs: [] })),
    payload
      .find({ collection: 'matching-profiles', user, overrideAccess: false, where: { status: { equals: 'active' } }, sort: 'name', limit: 200, depth: 0 })
      .catch(() => ({ docs: [] })),
  ])

  const initialTab = params.tab === 'preferences' ? 'preferences' : 'projects'

  return (
    <>
      <PageTitle title={t('page.projects.title')} description={t('page.projects.desc')} />
      <ProjectsWorkbench
        canWrite={can(user, 'customers.write')}
        customers={customersRes.docs.map((item) => ({ id: String(item.id), name: String(item.name ?? '') }))}
        exportTemplates={templatesRes.docs.map((item) => ({
          id: String(item.id),
          name: String((item as { name?: unknown }).name ?? ''),
          customerId: relationId((item as { customer?: unknown }).customer),
        }))}
        initialPreferences={preferences}
        initialProjects={projects}
        initialTab={initialTab}
        matchingProfiles={matchingRes.docs.map((item) => ({
          id: String(item.id),
          name: String((item as { name?: unknown }).name ?? ''),
          customerId: relationId((item as { customer?: unknown }).customer),
        }))}
      />
    </>
  )
}
