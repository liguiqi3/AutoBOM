import Link from 'next/link'

import { can, seesEverything } from '@/lib/access/policy'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { translateOr } from '@/i18n/bilingual'
import { countText } from '@/i18n/dictionaries'
import { getT } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { EXPORT_TEMPLATE_PRESETS, listExportTemplates } from '@/modules/bom'

import { ExportTemplateList } from './ExportTemplateList'

export const dynamic = 'force-dynamic'

export default async function ExportTemplatesPage() {
  const user = await requireAuthenticatedUser()
  const { locale, t } = await getT()
  if (!can(user, 'bom.read')) {
    return (
      <div className="panel">
        <h1>{t('et.title')}</h1>
        <p className="muted">{t('et.readOnlyHint')}</p>
      </div>
    )
  }

  const payload = await getPayloadClient()
  const templates = await listExportTemplates(payload, user, { status: 'all' })
  const canWrite = can(user, 'rules.write')
  const canWriteGlobal = canWrite && seesEverything(user)

  return (
    <div className="page-stack">
      <div className="page-head">
        <div>
          <h1>{t('et.title')}</h1>
          <p className="muted">{t('et.subtitle')}</p>
        </div>
        {canWrite && (
          <div className="inline-actions">
            <Link className="button primary" data-testid="et-new-blank" href="/export-templates/new">
              {t('et.newBlank')}
            </Link>
          </div>
        )}
      </div>

      {!canWrite && <p className="muted">{t('et.readOnlyHint')}</p>}

      {canWrite && (
        <section className="panel">
          <h3>{t('et.fromPreset')}</h3>
          <div className="et-preset-grid">
            {EXPORT_TEMPLATE_PRESETS.map((preset) => (
              <div className="et-preset-card" key={preset.id}>
                <div className="et-preset-head">
                  {/* 预设的名称与说明在词典里（et.preset.<id>.*），词典里没有时退回模块自带的中英叫法 */}
                  <strong>{translateOr(locale, `et.preset.${preset.id}.name`, preset.nameZh, preset.nameEn)}</strong>
                  <span className="badge info">{countText(locale, 'et.sheetCount', preset.sheets.length)}</span>
                </div>
                <p className="muted">{translateOr(locale, `et.preset.${preset.id}.description`, preset.descriptionZh, preset.descriptionEn)}</p>
                <Link
                  className="button sm"
                  data-testid={`et-preset-${preset.id}`}
                  href={`/export-templates/new?preset=${preset.id}`}
                >
                  {t('et.fromPreset')} →
                </Link>
              </div>
            ))}
          </div>
        </section>
      )}

      <ExportTemplateList canWrite={canWrite} canWriteGlobal={canWriteGlobal} initialTemplates={templates} />
    </div>
  )
}
