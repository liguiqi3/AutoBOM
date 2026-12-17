import { can, seesEverything } from '@/lib/access/policy'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { translateOr } from '@/i18n/bilingual'
import { getT } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { MATCHING_POLICY_PRESETS, type MatchingPolicy } from '@/modules/matching'

import { MatchingProfileEditor } from '../MatchingProfileEditor'

export const dynamic = 'force-dynamic'

export default async function NewMatchingProfilePage({ searchParams }: { searchParams: Promise<{ preset?: string }> }) {
  const user = await requireAuthenticatedUser()
  const { locale, t } = await getT()
  if (!can(user, 'rules.write')) {
    return (
      <div className="panel">
        <h1>{t('mp.title')}</h1>
        <p className="muted">{t('mp.readOnlyHint')}</p>
      </div>
    )
  }

  const params = await searchParams
  const preset = MATCHING_POLICY_PRESETS.find((item) => item.id === params.preset)
  const payload = await getPayloadClient()
  const [customersRes, bomsRes] = await Promise.all([
    payload.find({ collection: 'customers', user, sort: 'name', limit: 200, depth: 0, overrideAccess: false }),
    payload.find({ collection: 'bom-files', user, where: { parseStatus: { equals: 'completed' } }, sort: '-createdAt', limit: 20, depth: 1, overrideAccess: false }),
  ])
  const canWriteGlobal = seesEverything(user)
  const customers = customersRes.docs.map((c) => ({ id: String(c.id), name: String(c.name) }))

  return (
    <MatchingProfileEditor
      boms={bomsRes.docs.map((b) => ({
        id: String(b.id),
        label: b.versionLabel || String(b.id),
        customerName: b.customer && typeof b.customer === 'object' ? (b.customer as { name?: string }).name || '' : '',
      }))}
      canWrite
      canWriteGlobal={canWriteGlobal}
      customers={customers}
      initial={{
        // 从预设建出来的方案：名称与说明跟随界面语言（词典 mp.preset.<id>.*），与列表卡片上看到的一致
        name: preset ? translateOr(locale, `mp.preset.${preset.id}.name`, preset.nameZh, preset.nameEn) : '',
        customerId: canWriteGlobal ? null : customers[0]?.id ?? null,
        description: preset ? translateOr(locale, `mp.preset.${preset.id}.description`, preset.descriptionZh, preset.descriptionEn) : '',
        isDefault: false,
        status: 'active',
        policy: (preset?.policy ?? { version: 1 }) as MatchingPolicy,
      }}
      mode="create"
    />
  )
}
