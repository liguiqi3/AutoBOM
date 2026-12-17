import { can } from '@/lib/access/policy'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getT } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'

import { ImportProfileEditor } from '../ImportProfileEditor'

export const dynamic = 'force-dynamic'

export default async function NewImportProfilePage() {
  const user = await requireAuthenticatedUser()
  const { t } = await getT()
  if (!can(user, 'rules.write')) {
    return (
      <div className="panel">
        <h1>{t('ip.title')}</h1>
        <p className="muted">{t('ip.readOnlyHint')}</p>
      </div>
    )
  }

  const payload = await getPayloadClient()
  const customers = await payload.find({ collection: 'customers', user, sort: 'name', limit: 300, depth: 0, overrideAccess: false }).catch(() => ({ docs: [] }))

  return (
    <ImportProfileEditor
      canWrite
      customers={customers.docs.map((customer) => ({ id: String(customer.id), name: String(customer.name) }))}
      initial={{ profileName: '', customerId: '', description: '', isDefault: false, spec: { version: 1 } }}
      mode="create"
    />
  )
}
