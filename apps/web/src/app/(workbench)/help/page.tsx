import { PageTitle } from '@/components/AppShell'
import { getT } from '@/i18n/server'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { docsHref } from '@/lib/site'

import { HelpBrowser } from './HelpBrowser'

export const dynamic = 'force-dynamic'

// 应用内帮助：常用功能的速查（板块 → 一级章 → 二级节 三级结构），用户指南六种语言各一份（HelpBrowser）。
// 完整文档（安装部署、逐页面的用户手册、开发者文档、API 参考与协作指南）在独立的文档站，页面顶部给出入口；
// 文档站只有中文与英文两种文字，中文界面进中文站，其余界面进英文站。文档站是静态站点，用普通 a 标签整页跳转
export default async function HelpPage() {
  await requireAuthenticatedUser()
  const { locale, t } = await getT()
  const docsLanguage = locale === 'zh' ? 'zh' : 'en'

  return (
    <>
      <PageTitle
        title={t('page.help.title')}
        description={t('page.help.desc')}
      />
      <section className="panel help-docs-banner">
        <div>
          <h3>{t('help.docsSite.title')}</h3>
          <p className="muted">{t('help.docsSite.desc')}</p>
          <p className="muted">{t('help.docsSite.langNote')}</p>
        </div>
        <a className="button primary" href={docsHref('', locale)} hrefLang={docsLanguage}>
          {t('help.docsSite.action')}
        </a>
      </section>
      <HelpBrowser />
    </>
  )
}
