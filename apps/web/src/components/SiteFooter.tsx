import { version } from '../../package.json'
import { Brand } from '@/components/AppShell'
import { DOCS_LINKS } from '@/lib/content/docsLinks'
import { docsHrefFor, repoFile, REPO_URL, sitePages } from '@/lib/site'
import { getT } from '@/i18n/server'

// 官网页脚：产品、文档、社区、法律四组链接。产品一组的前几项与顶栏的子页面取自同一份登记表（lib/site.ts）；
// 指向文档站的地址按当前语言进中文站或英文站
export const SiteFooter = async () => {
  const { locale, t } = await getT()
  const columns: Array<{ items: Array<[label: string, href: string]>; title: string }> = [
    {
      items: [
        ...sitePages().map((page) => [t(page.labelKey), page.href] as [string, string]),
        [t('site.nav.workflow'), '/#how-it-works'],
        // 文档站没有更新日志这一页：更新日志在 GitHub Releases（发布说明同时收在仓库的 docs/releases/）
        [t('site.footer.changelog'), `${REPO_URL}/releases`],
      ],
      title: t('site.footer.product'),
    },
    {
      items: [
        [t('site.footer.quickstart'), DOCS_LINKS.quickstart],
        [t('site.footer.userGuide'), DOCS_LINKS.userGuide],
        [t('site.footer.devGuide'), DOCS_LINKS.devGuide],
        [t('site.footer.api'), DOCS_LINKS.api],
        [t('site.footer.deploy'), DOCS_LINKS.deploy],
      ],
      title: t('site.footer.docs'),
    },
    {
      items: [
        ['GitHub', REPO_URL],
        [t('site.footer.issues'), `${REPO_URL}/issues`],
        [t('site.footer.contribute'), DOCS_LINKS.contribute],
        [t('site.footer.conduct'), repoFile('CODE_OF_CONDUCT.md')],
      ],
      title: t('site.footer.community'),
    },
    {
      items: [
        [t('site.footer.license'), repoFile('LICENSE')],
        [t('site.footer.security'), repoFile('SECURITY.md')],
      ],
      title: t('site.footer.legal'),
    },
  ]

  return (
    <footer className="site-footer">
      <div className="wrap site-footer-top">
        <div className="brand-col">
          <Brand />
          <p className="site-footer-tagline">{t('site.footer.tagline')}</p>
        </div>
        {columns.map((column) => (
          <div key={column.title}>
            <h4>{column.title}</h4>
            <ul>
              {column.items.map(([label, href]) => (
                <li key={href}>
                  <a href={docsHrefFor(href, locale)}>{label}</a>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="wrap site-footer-bottom">
        <span>{t('site.footer.copyright')}</span>
        <span className="mono-num">v{version}</span>
      </div>
    </footer>
  )
}
