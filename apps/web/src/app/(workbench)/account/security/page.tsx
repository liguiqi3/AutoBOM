import Link from 'next/link'

import { PageTitle } from '@/components/AppShell'
import { getT } from '@/i18n/server'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getPayloadClient } from '@/lib/payload'
import { getOidcConfig } from '@/lib/security/oidc'
import { listActiveSessions, listPublicSsoProviders, listSsoIdentitiesForUser } from '@/modules/identity'

import { SecurityClient } from './SecurityClient'
import { SsoAccountsCard } from './SsoAccountsCard'

export const dynamic = 'force-dynamic'

// 账号安全中心（阶段 8 N8-03 前端闭环）：
// 双因素认证（TOTP 2FA）自助配置/启用/停用、一次性备用恢复码展示、在线会话查看与单条/全端下线；
// 企业账号（2026-12-19 起）：已关联的外部身份（解除关联）与可关联的提供方。
export default async function AccountSecurityPage() {
  const user = await requireAuthenticatedUser()
  const payload = await getPayloadClient()
  const { t } = await getT()
  const [freshUser, sessions, identities, linkable] = await Promise.all([
    payload.findByID({ collection: 'users', id: String(user.id), depth: 0, overrideAccess: true }),
    listActiveSessions(payload, { targetUserId: String(user.id), actor: user }),
    listSsoIdentitiesForUser(payload, String(user.id)),
    listPublicSsoProviders(payload),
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
      {/* 企业账号：可序列化的清单传给客户端组件（函数传不过去）。内置的那一家（oidc）不进可关联清单——
          它的绑定发生在用它登录的时候，上面的 SSO 卡片显示它的绑定状态 */}
      <SsoAccountsCard
        identities={identities.map((identity) => ({
          id: identity.id,
          providerSlug: identity.providerSlug,
          providerName: identity.providerName,
          linkedAt: identity.linkedAt,
          lastLoginAt: identity.lastLoginAt,
        }))}
        linkable={linkable
          .filter((provider) => provider.slug !== 'oidc')
          .map((provider) => ({ slug: provider.slug, name: provider.name, nameEn: provider.nameEn }))}
      />
    </div>
  )
}
