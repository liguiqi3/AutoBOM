import Link from 'next/link'

import { AppIcon, type AppIconName } from '@/components/AppIcon'
import { FeatureIcon } from '@/components/FeatureIcon'
import { ProductMock } from '@/components/site/ProductMock'
import { SectionHead } from '@/components/site/SectionHead'
import { SiteCTA } from '@/components/site/SiteCTA'
import { SiteShell } from '@/components/site/SiteShell'
import { SolutionCard } from '@/components/site/SolutionCard'
import { coCreateCards } from '@/lib/content/coCreate'
import { findFeature } from '@/lib/content/features'
import { homeSolutions } from '@/lib/content/solutions'
import { docsHrefFor, productHref, REPO_URL } from '@/lib/site'
import { publicDemoAccount } from '@/lib/demo/account'
import { getCurrentUser } from '@/lib/auth/currentUser'
import { selfRegistrationOpen } from '@/lib/settings'
import { getT } from '@/i18n/server'

export const dynamic = 'force-dynamic'

const stepIcons: AppIconName[] = ['upload', 'regex', 'target', 'download']
const factKeys = ['match', 'lang', 'queue', 'audit'] as const
const chipKeys = ['c1', 'c2', 'c3'] as const
// 首页卡片的排布：两行「大卡 6 + 大卡 6」，再两行「三张 4」，多语言一张通栏，每行都排满
const homeOrder = ['matching', 'review', 'bom-import', 'export', 'rule-versions', 'truth-tables', 'regex', 'access', 'i18n'] as const
const homeFeatures = homeOrder.map((slug) => findFeature(slug)).filter((feature) => feature !== undefined)
// 「多路候选匹配」与「人工确认」两张占半行
const largeSlugs = new Set(['matching', 'review'])
const traceNodes: Array<[AppIconName, string]> = [
  ['file', 'file'],
  ['archive', 'stored'],
  ['import-jobs', 'job'],
  ['table', 'staging'],
  ['database', 'record'],
  ['target', 'run'],
  ['check', 'review'],
  ['audit', 'audit'],
]
const roleCards: Array<[AppIconName, string]> = [
  ['roles', 'admin'],
  ['rules', 'engineer'],
  ['users', 'user'],
  ['audit', 'auditor'],
]
const openPoints: Array<[AppIconName, string]> = [
  ['lock', 'own'],
  ['layers', 'versioned'],
  ['globe', 'languages'],
]
// 技术栈名称在所有语言下原样显示（与其余几项一样用英文名），不进词典
const stack = ['Next.js', 'Payload CMS 3', 'PostgreSQL', 'Redis · BullMQ', 'S3 Object Storage', 'TypeScript']

// 官网首页：首屏 → 数字带 → 工作流程 → 能力 → 可追溯性 → 角色 → 解决方案 → 开源与部署 → 一起共建 → 行动号召
export default async function HomePage() {
  const { locale, t } = await getT()
  const loggedIn = Boolean(await getCurrentUser())
  // 自助注册在系统设置里关闭时，首屏的行动号召改为去登录
  const selfRegistration = await selfRegistrationOpen()
  // 部署方公开了试用账号时，首屏多一个「在线试用」的去处（在线演示页）
  const demo = publicDemoAccount()

  return (
    <SiteShell>
      <section className="hero">
        <div className="hero-inner wrap">
          <div className="hero-copy">
            <span className="pill">
              <i aria-hidden="true" />
              {t('site.hero.badge')}
            </span>
            <h1>
              {t('site.hero.title.a')}
              <span className="grad">{t('site.hero.title.b')}</span>
            </h1>
            <p className="hero-lead">{t('site.hero.lead')}</p>
            <div className="hero-actions">
              <Link className="button primary lg" href={loggedIn ? '/dashboard' : selfRegistration ? '/register' : '/login'}>
                {t('site.hero.cta.primary')}
                <span aria-hidden="true">→</span>
              </Link>
              <Link className="button lg" href="/product">
                {t('site.hero.cta.secondary')}
              </Link>
            </div>
            {demo && (
              <p className="hero-demo">
                <Link data-testid="hero-demo-link" href="/demo">
                  {t('site.hero.cta.demo')}
                  <span aria-hidden="true">→</span>
                </Link>
              </p>
            )}
            <ul className="hero-chips">
              {chipKeys.map((key) => (
                <li key={key}>
                  <AppIcon name="check" />
                  {t(`site.hero.${key}`)}
                </li>
              ))}
            </ul>
          </div>
          <ProductMock />
        </div>
      </section>

      <div className="facts">
        <dl className="wrap">
          {factKeys.map((key) => (
            <div className="fact" key={key}>
              <dt>{t(`site.fact.${key}.l`)}</dt>
              <dd className="mono-num">{t(`site.fact.${key}.n`)}</dd>
            </div>
          ))}
        </dl>
      </div>

      <section className="section" id="how-it-works">
        <div className="wrap">
          <SectionHead desc={t('site.flow.desc')} eyebrow={t('site.flow.eyebrow')} title={t('site.flow.title')} />
          <ol className="steps">
            {stepIcons.map((icon, index) => (
              <li className="step" key={icon}>
                <span className="step-top">
                  <span className="icon-tile">
                    <AppIcon name={icon} />
                  </span>
                  <span className="step-no mono-num">{String(index + 1).padStart(2, '0')}</span>
                </span>
                <h3>{t(`site.flow.s${index + 1}.t`)}</h3>
                <p>{t(`site.flow.s${index + 1}.d`)}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="section alt" id="features">
        <div className="wrap">
          <SectionHead desc={t('feat.section.desc')} eyebrow={t('feat.section.eyebrow')} title={t('feat.section.title')}>
            <Link className="more-link" href="/product">
              {t('site.features.all')}
              <span aria-hidden="true">→</span>
            </Link>
          </SectionHead>
          <div className="bento">
            {homeFeatures.map((feature) => (
              <Link
                className={`bento-card ${feature.slug === 'i18n' ? 'wide' : largeSlugs.has(feature.slug) ? 'lg' : ''}`}
                href={productHref(feature.slug)}
                key={feature.slug}
              >
                <span className="icon-tile">
                  <FeatureIcon name={feature.icon} />
                </span>
                <h3>{t(`feat.${feature.slug}.title`)}</h3>
                <p>{t(`feat.${feature.slug}.summary`)}</p>
                <span className="more">
                  {t('site.features.more')}
                  <span aria-hidden="true">→</span>
                </span>
              </Link>
            ))}
          </div>
        </div>
      </section>

      <section className="section trace">
        <div className="wrap">
          <SectionHead desc={t('site.trace.desc')} eyebrow={t('site.trace.eyebrow')} title={t('site.trace.title')} />
          <ol className="chain">
            {traceNodes.map(([icon, key], index) => (
              <li className="node" key={key}>
                <span className="node-no mono-num">{String(index + 1).padStart(2, '0')}</span>
                <span className="node-icon">
                  <AppIcon name={icon} />
                </span>
                <b>{t(`site.trace.n.${key}`)}</b>
                <span className="node-desc">{t(`site.trace.d.${key}`)}</span>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="section" id="roles">
        <div className="wrap">
          <SectionHead desc={t('site.roles.desc')} eyebrow={t('site.roles.eyebrow')} title={t('site.roles.title')} />
          <div className="roles">
            {roleCards.map(([icon, key]) => (
              <article className="role" key={key}>
                <h3>
                  <span className="icon-tile">
                    <AppIcon name={icon} />
                  </span>
                  {t(`site.roles.r.${key}`)}
                </h3>
                <p>{t(`site.roles.d.${key}`)}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="section alt" id="solutions">
        <div className="wrap">
          <SectionHead desc={t('site.sol.desc')} eyebrow={t('site.sol.eyebrow')} title={t('site.sol.title')} />
          <div className="sol-teaser">
            {homeSolutions.map((solution) => (
              <SolutionCard key={solution.id} solution={solution} variant="teaser" />
            ))}
          </div>
          <div className="section-foot">
            <Link className="more-link" href="/solutions">
              {t('site.sol.more')}
              <span aria-hidden="true">→</span>
            </Link>
          </div>
        </div>
      </section>

      <section className="section" id="open-source">
        <div className="wrap split">
          <div>
            <span className="eyebrow">{t('site.os.eyebrow')}</span>
            <h2>{t('site.os.title')}</h2>
            <p className="lead">{t('site.os.desc')}</p>
            <div className="split-actions">
              <a className="button primary lg" href={REPO_URL} rel="noopener noreferrer" target="_blank">
                {t('site.os.github')}
              </a>
              <Link className="button lg" href="/deploy">
                {t('site.os.more')}
              </Link>
            </div>
          </div>
          <div className="stack-card">
            <h3>{t('site.os.stack')}</h3>
            <ul className="chips">
              {stack.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
            <ul className="points">
              {openPoints.map(([icon, key]) => (
                <li key={key}>
                  <span className="point-icon">
                    <AppIcon name={icon} />
                  </span>
                  <div>
                    <b>{t(`site.os.p.${key}.t`)}</b>
                    <span>{t(`site.os.p.${key}.d`)}</span>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      <section className="section alt" id="co-create">
        <div className="wrap">
          <SectionHead desc={t('site.co.desc')} eyebrow={t('site.co.eyebrow')} title={t('site.co.title')} />
          <div className="roles co-cards">
            {coCreateCards.map((card) => {
              const body = (
                <>
                  <h3>
                    <span className="icon-tile">
                      <AppIcon name={card.icon} />
                    </span>
                    {t(`site.co.c.${card.id}.t`)}
                  </h3>
                  <p>{t(`site.co.c.${card.id}.d`)}</p>
                  <span className="more">
                    {t(`site.co.c.${card.id}.a`)}
                    <span aria-hidden="true">→</span>
                  </span>
                </>
              )
              // 站内页面用 Link；文档站是静态站点、站外地址用普通 a 标签（站外的在新标签页打开）；
              // 文档站的地址按当前语言换成中文站或英文站
              if (card.target === 'internal') {
                return (
                  <Link className="role co-card" href={docsHrefFor(card.href, locale)} key={card.id}>
                    {body}
                  </Link>
                )
              }
              return (
                <a
                  className="role co-card"
                  href={docsHrefFor(card.href, locale)}
                  key={card.id}
                  {...(card.target === 'external' ? { rel: 'noopener noreferrer', target: '_blank' } : {})}
                >
                  {body}
                </a>
              )
            })}
          </div>
        </div>
      </section>

      <SiteCTA />
    </SiteShell>
  )
}
