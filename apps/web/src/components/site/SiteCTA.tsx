import Link from 'next/link'

import { getCurrentUser } from '@/lib/auth/currentUser'
import { DOCS_LINKS } from '@/lib/content/docsLinks'
import { docsHrefFor } from '@/lib/site'
import { selfRegistrationOpen } from '@/lib/settings'
import { getT } from '@/i18n/server'

// 页尾行动号召：官网三个页面共用
export const SiteCTA = async () => {
  const { locale, t } = await getT()
  const loggedIn = Boolean(await getCurrentUser())
  // 自助注册在系统设置里关闭、或者邮件服务没配置时，行动号召改为去登录
  const selfRegistration = await selfRegistrationOpen()

  return (
    <section className="section">
      <div className="wrap">
        <div className="cta">
          <h2>{t('site.cta.title')}</h2>
          <p>{t('site.cta.desc')}</p>
          <div className="cta-actions">
            <Link className="button primary" href={loggedIn ? '/dashboard' : selfRegistration ? '/register' : '/login'}>
              {t('site.cta.primary')}
            </Link>
            <a className="button" href={docsHrefFor(DOCS_LINKS.quickstart, locale)}>
              {t('site.cta.secondary')}
            </a>
          </div>
        </div>
      </div>
    </section>
  )
}
