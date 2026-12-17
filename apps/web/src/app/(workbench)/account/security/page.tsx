import Link from 'next/link'

import { PageTitle } from '@/components/AppShell'
import { getT } from '@/i18n/server'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getPayloadClient } from '@/lib/payload'
import { getOidcConfig } from '@/lib/security/oidc'
import { listActiveSessions } from '@/modules/identity'

import { SecurityClient } from './SecurityClient'

export const dynamic = 'force-dynamic'

// 账号安全中心（阶段 8 N8-03 前端闭环）：
// 双因素认证（TOTP 2FA）自助配置/启用/停用、一次性备用恢复码展示、在线会话查看与单条/全端下线。
export default async function AccountSecurityPage() {
  const user = await requireAuthenticatedUser()
  const payload = await getPayloadClient()
  const { t } = await getT()
  const [freshUser, sessions] = await Promise.all([
    payload.findByID({ collection: 'users', id: String(user.id), depth: 0, overrideAccess: true }),
    listActiveSessions(payload, { targetUserId: String(user.id), actor: user }),
  ])
  const oidc = getOidcConfig()

  return (
    <div data-testid="account-security-page">
      <PageTitle description={t('page.accountSecurity.desc')} title={t('page.accountSecurity.title')} />
      {/* 账号相关的另一页：名下 API 密钥的用量与额度（v0.42.0）。页头的账号胶囊只进这一页，所以从这里过去 */}
      <div className="inline-action" style={{ marginBottom: 12, gap: 6 }}>
        <Link className="button" data-testid="account-api-usage-link" href="/account/api-usage">
          {t('nav.apiUsage')}
        </Link>
      </div>
      <SecurityClient
        email={freshUser.email}
        initialNotificationLocale={freshUser.notificationLocale ?? ''}
        initialSessions={sessions}
        initialTotpEnabled={Boolean(freshUser.totpEnabled)}
        initialTotpVerifiedAt={freshUser.totpVerifiedAt || null}
        oidcEnabled={oidc.enabled}
        oidcLinked={Boolean(freshUser.oidcSubject)}
      />
    </div>
  )
}
