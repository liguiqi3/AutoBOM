import Link from 'next/link'

import { can } from '@/lib/access/policy'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getT } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { listImportProfiles } from '@/modules/bom'

import { ImportProfileList } from './ImportProfileList'

export const dynamic = 'force-dynamic'

export default async function ImportProfilesPage() {
  const user = await requireAuthenticatedUser()
  const { t } = await getT()
  if (!can(user, 'customers.read')) {
    return (
      <div className="panel">
        <h1>{t('ip.title')}</h1>
        <p className="muted">{t('ip.readOnlyHint')}</p>
      </div>
    )
  }

  const payload = await getPayloadClient()
  const profiles = await listImportProfiles(payload, user).catch(() => [])
  const canWrite = can(user, 'rules.write')

  return (
    <div className="page-stack">
      <div className="page-head">
        <div>
          <h1>{t('ip.title')}</h1>
          <p className="muted">{t('ip.subtitle')}</p>
        </div>
        {canWrite && (
          <div className="inline-actions">
            <Link className="button primary" data-testid="ip-new" href="/import-profiles/new">
              {t('ip.new')}
            </Link>
          </div>
        )}
      </div>

      {!canWrite && <p className="muted">{t('ip.readOnlyHint')}</p>}
      <ImportProfileList canWrite={canWrite} initialProfiles={profiles} />
    </div>
  )
}
