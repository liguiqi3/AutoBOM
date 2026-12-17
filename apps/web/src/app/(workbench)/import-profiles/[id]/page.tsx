import { notFound } from 'next/navigation'

import { can } from '@/lib/access/policy'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getT } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { getImportProfile } from '@/modules/bom'
import { importSpecSchema } from '@autobom/importers/shared'

import { ImportProfileEditor } from '../ImportProfileEditor'

export const dynamic = 'force-dynamic'

export default async function EditImportProfilePage({ params }: { params: Promise<{ id: string }> }) {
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

  const { id } = await params
  const payload = await getPayloadClient()
  const profile = await getImportProfile(payload, id, user).catch(() => null)
  if (!profile) notFound()

  const [customers, specParsed] = await Promise.all([
    payload.find({ collection: 'customers', user, sort: 'name', limit: 300, depth: 0, overrideAccess: false }).catch(() => ({ docs: [] })),
    // 库里存的规格重新过一遍校验：旧数据或手改过的 JSON 不合法时按空规格打开（保存时会再校验一次）
    Promise.resolve(importSpecSchema.safeParse(profile.spec)),
  ])

  return (
    <ImportProfileEditor
      canWrite={can(user, 'rules.write')}
      customers={customers.docs.map((customer) => ({ id: String(customer.id), name: String(customer.name) }))}
      initial={{
        profileName: profile.profileName,
        customerId: profile.customerId,
        description: profile.description,
        isDefault: profile.isDefault,
        spec: specParsed.success ? specParsed.data : { version: 1 },
      }}
      mode="edit"
      profileId={profile.id}
    />
  )
}
