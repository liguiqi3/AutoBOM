import Link from 'next/link'

import { can } from '@/lib/access/policy'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getT } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { listConversionProfiles } from '@/modules/conversion'

import { ConversionProfileList } from './ConversionProfileList'

export const dynamic = 'force-dynamic'

// 转化方案（v0.20.0）：把导入配置 + 匹配方案 + 导出模板组合成一套，上传时一键套用
export default async function ConversionProfilesPage() {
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

  const payload = await getPayloadClient()
  const profiles = await listConversionProfiles(payload, user).catch(() => [])
  const canWrite = can(user, 'rules.write')

  return (
    <div className="page-stack">
      <div className="page-head">
        <div>
          <h1>{t('cp.title')}</h1>
          <p className="muted">{t('cp.subtitle')}</p>
        </div>
        {canWrite && (
          <div className="inline-actions">
            <Link className="button primary" data-testid="cp-new" href="/conversion-profiles/new">
              {t('cp.new')}
            </Link>
          </div>
        )}
      </div>
      {!canWrite && <p className="muted">{t('cp.readOnlyHint')}</p>}
      <ConversionProfileList canWrite={canWrite} initialProfiles={profiles} />
    </div>
  )
}
