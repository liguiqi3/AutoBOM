import Link from 'next/link'

import { can, seesEverything } from '@/lib/access/policy'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { translateOr } from '@/i18n/bilingual'
import { getT } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { listMatchingProfiles, MATCHING_POLICY_PRESETS } from '@/modules/matching'

import { MatchingProfileList } from './MatchingProfileList'

export const dynamic = 'force-dynamic'

// 匹配方案（v0.19.0）：决定每行 BOM 推荐哪些候选料。可视化设计与试跑在 /matching-profiles/[id]
export default async function MatchingProfilesPage() {
  const user = await requireAuthenticatedUser()
  const { locale, t } = await getT()
  if (!can(user, 'bom.read')) {
    return (
      <div className="panel">
        <h1>{t('mp.title')}</h1>
        <p className="muted">{t('mp.readOnlyHint')}</p>
      </div>
    )
  }

  const payload = await getPayloadClient()
  const profiles = await listMatchingProfiles(payload, user, { status: 'all' })
  const canWrite = can(user, 'rules.write')
  const canWriteGlobal = canWrite && seesEverything(user)

  return (
    <div className="page-stack">
      <div className="page-head">
        <div>
          <h1>{t('mp.title')}</h1>
          <p className="muted">{t('mp.subtitle')}</p>
        </div>
        {canWrite && (
          <div className="inline-actions">
            <Link className="button primary" data-testid="mp-new-blank" href="/matching-profiles/new">
              {t('mp.new')}
            </Link>
          </div>
        )}
      </div>

      {!canWrite && <p className="muted">{t('mp.readOnlyHint')}</p>}

      {canWrite && (
        <section className="panel">
          <h3>{t('mp.fromPreset')}</h3>
          <div className="et-preset-grid">
            {MATCHING_POLICY_PRESETS.map((preset) => (
              <div className="et-preset-card" key={preset.id}>
                <div className="et-preset-head">
                  {/* 预设的名称与说明在词典里（mp.preset.<id>.*），词典里没有时退回模块自带的中英叫法 */}
                  <strong>{translateOr(locale, `mp.preset.${preset.id}.name`, preset.nameZh, preset.nameEn)}</strong>
                </div>
                <p className="muted">{translateOr(locale, `mp.preset.${preset.id}.description`, preset.descriptionZh, preset.descriptionEn)}</p>
                <Link className="button sm" data-testid={`mp-preset-${preset.id}`} href={`/matching-profiles/new?preset=${preset.id}`}>
                  {t('mp.fromPreset')} →
                </Link>
              </div>
            ))}
          </div>
        </section>
      )}

      <MatchingProfileList canWrite={canWrite} canWriteGlobal={canWriteGlobal} initialProfiles={profiles} />
    </div>
  )
}
