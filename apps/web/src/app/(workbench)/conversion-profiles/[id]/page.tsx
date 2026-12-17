import { notFound } from 'next/navigation'

import { can } from '@/lib/access/policy'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getT } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { getConversionProfile } from '@/modules/conversion'

import { ConversionProfileEditor } from '../ConversionProfileEditor'

export const dynamic = 'force-dynamic'

export default async function EditConversionProfilePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireAuthenticatedUser()
  const { t } = await getT()
  if (!can(user, 'customers.read')) {
    return (
      <div className="panel">
        <h1>{t('cp.title')}</h1>
        <p className="muted">{t('cp.readOnlyHint')}</p>
      </div>
    )
  }

  const { id } = await params
  const payload = await getPayloadClient()
  const profile = await getConversionProfile(payload, id, user).catch(() => null)
  if (!profile) notFound()

  const [customers, importProfiles, matchingProfiles, exportTemplates] = await Promise.all([
    payload.find({ collection: 'customers', user, sort: 'name', limit: 300, depth: 0, overrideAccess: false }),
    payload.find({ collection: 'bom-import-profiles', user, sort: 'profileName', limit: 300, depth: 0, overrideAccess: false }).catch(() => ({ docs: [] })),
    payload.find({ collection: 'matching-profiles', user, where: { status: { equals: 'active' } }, sort: 'name', limit: 300, depth: 0, overrideAccess: false }).catch(() => ({ docs: [] })),
    payload.find({ collection: 'bom-export-templates', user, where: { status: { equals: 'active' } }, sort: 'name', limit: 300, depth: 0, overrideAccess: false }).catch(() => ({ docs: [] })),
  ])
  const relationId = (value: unknown) => (value && typeof value === 'object' && 'id' in value ? String(value.id) : String(value || ''))

  return (
    <ConversionProfileEditor
      customers={customers.docs.map((customer) => ({ id: String(customer.id), name: String(customer.name) }))}
      exportTemplates={exportTemplates.docs.map((item) => ({ id: String(item.id), name: String(item.name), customerId: relationId(item.customer) }))}
      importProfiles={importProfiles.docs.map((item) => ({ id: String(item.id), name: String(item.profileName), customerId: relationId(item.customer) }))}
      initial={{
        name: profile.name,
        customerId: profile.customerId,
        description: profile.description,
        isDefault: profile.isDefault,
        importProfileId: profile.importProfileId,
        matchingProfileId: profile.matchingProfileId,
        exportTemplateId: profile.exportTemplateId,
      }}
      matchingProfiles={matchingProfiles.docs.map((item) => ({ id: String(item.id), name: String(item.name), customerId: relationId(item.customer) }))}
      mode="edit"
      profileId={profile.id}
    />
  )
}
