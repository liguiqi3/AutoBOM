import { notFound } from 'next/navigation'

import { can, seesEverything } from '@/lib/access/policy'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getT } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { getMatchingProfile } from '@/modules/matching'

import { MatchingProfileEditor } from '../MatchingProfileEditor'

export const dynamic = 'force-dynamic'

export default async function EditMatchingProfilePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireAuthenticatedUser()
  const { t } = await getT()
  if (!can(user, 'bom.read')) {
    return (
      <div className="panel">
        <h1>{t('mp.title')}</h1>
        <p className="muted">{t('mp.readOnlyHint')}</p>
      </div>
    )
  }

  const { id } = await params
  const payload = await getPayloadClient()
  const profile = await getMatchingProfile(payload, id, user).catch(() => null)
  if (!profile) notFound()

  const [customersRes, bomsRes] = await Promise.all([
    payload.find({ collection: 'customers', user, sort: 'name', limit: 200, depth: 0, overrideAccess: false }),
    payload.find({ collection: 'bom-files', user, where: { parseStatus: { equals: 'completed' } }, sort: '-createdAt', limit: 20, depth: 1, overrideAccess: false }),
  ])

  return (
    <MatchingProfileEditor
      boms={bomsRes.docs.map((b) => ({
        id: String(b.id),
        label: b.versionLabel || String(b.id),
        customerName: b.customer && typeof b.customer === 'object' ? (b.customer as { name?: string }).name || '' : '',
      }))}
      canWrite={can(user, 'rules.write')}
      canWriteGlobal={can(user, 'rules.write') && seesEverything(user)}
      customers={customersRes.docs.map((c) => ({ id: String(c.id), name: String(c.name) }))}
      initial={{ name: profile.name, customerId: profile.customerId, description: profile.description, isDefault: profile.isDefault, status: profile.status, policy: profile.policy }}
      mode="edit"
      profileId={profile.id}
    />
  )
}
