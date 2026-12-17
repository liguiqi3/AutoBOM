import { PageTitle } from '@/components/AppShell'
import { getT } from '@/i18n/server'
import { can } from '@/lib/access/policy'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getPayloadClient } from '@/lib/payload'
import { listProjects } from '@/modules/customers'
import type { BomFile, Customer } from '@/payload-types'
import { BomMergeWorkbench, type MergeBomOption } from './BomMergeWorkbench'

export const dynamic = 'force-dynamic'

const relationId = (value: unknown) => {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object' && 'id' in value) return String(value.id)
  return ''
}

export default async function BomMergePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const user = await requireAuthenticatedUser()
  const { t } = await getT()
  const query = await searchParams
  const text = (value: string | string[] | undefined) => (typeof value === 'string' ? value.trim() : '')

  if (!can(user, 'bom.import')) {
    return (
      <>
        <PageTitle title={t('page.bomMerge.title')} description={t('page.bomMerge.desc')} />
        <div className="panel empty-state">{t('merge.failed')}</div>
      </>
    )
  }

  const payload = await getPayloadClient()
  const [customersRes, bomsRes, projects] = await Promise.all([
    payload.find({ collection: 'customers', user, overrideAccess: false, sort: 'name', limit: 200, depth: 0 }),
    payload.find({
      collection: 'bom-files',
      user,
      overrideAccess: false,
      where: { parseStatus: { in: ['parsed', 'completed'] } },
      sort: '-createdAt',
      limit: 200,
      depth: 1,
    }),
    listProjects(payload, user).catch(() => []),
  ])

  const customers = (customersRes.docs as Customer[]).map((c) => ({ id: c.id, name: c.name }))
  const boms: MergeBomOption[] = (bomsRes.docs as BomFile[]).map((b) => ({
    id: b.id,
    versionLabel: b.versionLabel,
    customerId: relationId(b.customer),
    customerName:
      b.customer && typeof b.customer === 'object' && 'name' in b.customer ? String(b.customer.name || '') : relationId(b.customer),
    projectName: b.projectName || '',
    rowCount: Number(b.rowCount || 0),
    parseStatus: b.parseStatus,
    lifecycleStatus: (b.lifecycleStatus as 'active' | 'delivered' | 'archived') || 'active',
    frozen: Boolean(b.frozen),
    createdAt: b.createdAt,
  }))

  return (
    <>
      <PageTitle title={t('page.bomMerge.title')} description={t('page.bomMerge.desc')} />
      <BomMergeWorkbench
        boms={boms}
        customers={customers}
        initialBomId={text(query.bomId)}
        initialCustomerId={text(query.customerId)}
        projects={projects.map((p) => ({ id: p.id, name: p.name, customerId: p.customerId }))}
      />
    </>
  )
}
