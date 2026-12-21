import Link from 'next/link'

import { PageTitle } from '@/components/AppShell'
import { getT } from '@/i18n/server'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { avatarUrlOf } from '@/lib/auth/session'
import { getPayloadClient } from '@/lib/payload'
import { PROFILE_LIMITS } from '@/modules/identity'

import { ProfileClient } from './ProfileClient'

export const dynamic = 'force-dynamic'

// 个人资料（资料这一轮）：改显示名、职位、单位；上传 / 更换 / 删除头像；显示用户 ID（可复制）与只读的邮箱、手机号。
// 邮箱与手机号不改在这里：账号安全页另有验证流程（页面上给过去那里的链接）
export default async function AccountProfilePage() {
  const user = await requireAuthenticatedUser()
  const payload = await getPayloadClient()
  const { t } = await getT()
  const fresh = await payload.findByID({ collection: 'users', id: String(user.id), depth: 0, overrideAccess: true })

  return (
    <div data-testid="account-profile-page">
      <PageTitle description={t('page.profile.desc')} title={t('page.profile.title')} />
      <ProfileClient
        email={fresh.email}
        initialAvatarUrl={avatarUrlOf(fresh)}
        initialDisplayName={fresh.displayName ?? ''}
        initialJobTitle={fresh.jobTitle ?? ''}
        initialOrganization={fresh.organization ?? ''}
        jobTitleLimit={PROFILE_LIMITS.jobTitle}
        organizationLimit={PROFILE_LIMITS.organization}
        phone={fresh.phone ?? ''}
        publicId={fresh.publicId ?? ''}
        displayNameLimit={PROFILE_LIMITS.displayName}
      />
      <p className="muted" style={{ marginTop: 10 }}>
        {t('profile.securityHintPrefix')}
        <Link href="/account/security">{t('nav.accountSecurity')}</Link>
        {t('profile.securityHintSuffix')}
      </p>
    </div>
  )
}
