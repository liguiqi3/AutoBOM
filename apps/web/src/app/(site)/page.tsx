import Link from 'next/link'

import { AppIcon, type AppIconName } from '@/components/AppIcon'
import { FeatureIcon } from '@/components/FeatureIcon'
import { DiffMock } from '@/components/site/DiffMock'
import { LibraryMock } from '@/components/site/LibraryMock'
import { ProductMock } from '@/components/site/ProductMock'
import { SectionHead } from '@/components/site/SectionHead'
import { SolderMock } from '@/components/site/SolderMock'
import { SiteCTA } from '@/components/site/SiteCTA'
import { SiteShell } from '@/components/site/SiteShell'
import { SolutionCard } from '@/components/site/SolutionCard'
import { coCreateCards } from '@/lib/content/coCreate'
import { DOCS_LINKS } from '@/lib/content/docsLinks'
import { findFeature } from '@/lib/content/features'
import { homeSolutions } from '@/lib/content/solutions'
import { docsHrefFor, productHref, REPO_URL } from '@/lib/site'
import { publicDemoAccount } from '@/lib/demo/account'
import { getCurrentUser } from '@/lib/auth/currentUser'
import { selfRegistrationOpen } from '@/lib/settings'
import { getT } from '@/i18n/server'

export const dynamic = 'force-dynamic'

const stepIcons: AppIconName[] = ['upload', 'regex', 'target', 'download']
const libraryPoints: Array<[AppIconName, string]> = [
  ['database', 'b1'],
  ['users', 'b2'],
  ['layers', 'b3'],
]
const factKeys = ['match', 'lang', 'queue', 'audit'] as const
const chipKeys = ['c1', 'c2', 'c3'] as const
// 首页卡片的排布：两行「大卡 6 + 大卡 6」，再两行「三张 4」，BOM焊接与多语言各一张通栏，每行都排满。
// BOM 对比与开放 API 在首页各有专节，卡片里只留对比这一张（正则算子在产品页里）
const homeOrder = ['matching', 'review', 'bom-import', 'bom-compare', 'export', 'rule-versions', 'truth-tables', 'access', 'material-libraries', 'solder', 'i18n'] as const
const homeFeatures = homeOrder.map((slug) => findFeature(slug)).filter((feature) => feature !== undefined)
// 「多路候选匹配」与「人工确认」两张占半行；「BOM焊接」与「多语言」两张是通栏
const largeSlugs = new Set(['matching', 'review'])
const wideSlugs = new Set(['material-libraries', 'solder', 'i18n'])
// 「BOM 对比」专节的三条要点、「BOM焊接」专节的三条要点与「开放 API」专节的四条要点：
// 图标与词典键（site.cmp.<键>.t / .d、site.solder.<键>.t / .d、site.api.<键>.t / .d）
const comparePoints: Array<[AppIconName, string]> = [
  ['compare', 'b1'],
  ['table', 'b2'],
  ['file', 'b3'],
]
const solderPoints: Array<[AppIconName, string]> = [
  ['upload', 'b1'],
  ['target', 'b2'],
  ['check', 'b3'],
]
const apiPoints: Array<[AppIconName, string]> = [
  ['api', 'b1'],
  ['globe', 'b2'],
  ['external', 'b3'],
  ['database', 'b4'],
]
// 开放 API 专节的代码片段：仓库自带的 Python SDK（与文档站「公共 API 与企业系统集成」里的例子同一种写法）。
// 两行注释各自单独占一行、按界面语言取词，其余各语言相同（注释放在行尾时窄屏下会被截掉）
const apiCode: Array<{ line: string; commentKey?: string }> = [
  { line: 'from autobom import AutoBOMClient' },
  { line: '' },
  { line: '', commentKey: 'site.api.code.c1' },
  { line: 'client = AutoBOMClient("https://autobom.example.com")' },
  { line: 'result = client.convert(customer_code="ACME", rows=[' },
  { line: '    {"refdes": "C1", "manufacturerPN": "GRM188R71C104KAALD"},' },
  { line: '])' },
  { line: '' },
  { line: '', commentKey: 'site.api.code.c2' },
  { line: 'persisted = client.convert(' },
  { line: '    customer_code="ACME", persist=True,' },
  { line: '    idempotency_key="order-2026-0001", rows=rows)' },
  { line: 'client.sync_all(persisted["bomFileId"])' },
]
const apiChips = ['/api/v1', 'OpenAPI 3.1', 'API Key · Scope', 'Idempotency-Key', 'HMAC-SHA256', 'Python SDK', 'Node SDK', 'Odoo 17 / 18']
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

// 官网首页：首屏 → 数字带 → 工作流程 → BOM 对比 → BOM焊接 → 能力 → 可追溯性 → 角色 → 开放 API → 解决方案 → 开源与部署 → 一起共建 → 行动号召
// 深浅两色的节交替：工作流程（浅）、BOM 对比（深）、BOM焊接（浅）、能力（深）、可追溯性（墨色带）、角色（浅）、开放 API（深）、解决方案（浅）、开源与部署（深）、共建（浅）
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

      {/* 自己的物料库与客户列表（清单第 206 节）：在线、本地与团队私有化部署都适用——数据随用随积累，越用越顺手 */}
      <section className="section alt" id="libraries">
        <div className="wrap split">
          <div>
            <span className="eyebrow">{t('site.lib.eyebrow')}</span>
            <h2>{t('site.lib.title')}</h2>
            <p className="lead">{t('site.lib.lead')}</p>
            <ul className="points">
              {libraryPoints.map(([icon, key]) => (
                <li key={key}>
                  <span className="point-icon">
                    <AppIcon name={icon} />
                  </span>
                  <div>
                    <b>{t(`site.lib.${key}.t`)}</b>
                    <span>{t(`site.lib.${key}.d`)}</span>
                  </div>
                </li>
              ))}
            </ul>
            <div className="split-actions">
              <Link className="button primary lg" data-testid="home-libraries-cta" href={loggedIn ? '/libraries' : demo ? '/demo#libraries' : '/login'}>
                {loggedIn || !demo ? t('site.lib.cta') : t('site.lib.demo')}
                <span aria-hidden="true">→</span>
              </Link>
              <Link className="button lg" href="/product/material-libraries">
                {t('site.features.more')}
                <span aria-hidden="true">→</span>
              </Link>
            </div>
          </div>
          <LibraryMock />
        </div>
      </section>

      {/* 类 Git Diff 的 BOM 对比（清单第 190 节）：左边讲它解决什么，右边是拼出来的对比窗口；登录了直接进对比页，没登录的去在线演示 */}
      <section className="section" id="compare">
        <div className="wrap split">
          <div>
            <span className="eyebrow">{t('site.cmp.eyebrow')}</span>
            <h2>{t('site.cmp.title')}</h2>
            <p className="lead">{t('site.cmp.lead')}</p>
            <ul className="points">
              {comparePoints.map(([icon, key]) => (
                <li key={key}>
                  <span className="point-icon">
                    <AppIcon name={icon} />
                  </span>
                  <div>
                    <b>{t(`site.cmp.${key}.t`)}</b>
                    <span>{t(`site.cmp.${key}.d`)}</span>
                  </div>
                </li>
              ))}
            </ul>
            <div className="split-actions">
              <Link className="button primary lg" data-testid="home-compare-cta" href={loggedIn ? '/bom/compare' : demo ? '/demo#compare' : '/login'}>
                {t('site.cmp.cta')}
                <span aria-hidden="true">→</span>
              </Link>
              <Link className="button lg" href="/product/bom-compare">
                {t('site.features.more')}
                <span aria-hidden="true">→</span>
              </Link>
            </div>
          </div>
          <DiffMock />
        </div>
      </section>

      {/* BOM焊接（清单第 194 节）：左边讲它解决什么，右边是拼出来的左表右板示意；登录了直接进焊接页，没登录的去在线演示 */}
      <section className="section alt" id="solder">
        <div className="wrap split">
          <div>
            <span className="eyebrow">{t('site.solder.eyebrow')}</span>
            <h2>{t('site.solder.title')}</h2>
            <p className="lead">{t('site.solder.lead')}</p>
            <ul className="points">
              {solderPoints.map(([icon, key]) => (
                <li key={key}>
                  <span className="point-icon">
                    <AppIcon name={icon} />
                  </span>
                  <div>
                    <b>{t(`site.solder.${key}.t`)}</b>
                    <span>{t(`site.solder.${key}.d`)}</span>
                  </div>
                </li>
              ))}
            </ul>
            <div className="split-actions">
              <Link className="button primary lg" data-testid="home-solder-cta" href={loggedIn ? '/solder' : demo ? '/demo#solder' : '/login'}>
                {t('site.solder.cta')}
                <span aria-hidden="true">→</span>
              </Link>
              <Link className="button lg" href="/product/solder">
                {t('site.features.more')}
                <span aria-hidden="true">→</span>
              </Link>
            </div>
          </div>
          <SolderMock />
        </div>
      </section>

      <section className="section" id="features">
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
                className={`bento-card ${wideSlugs.has(feature.slug) ? 'wide' : largeSlugs.has(feature.slug) ? 'lg' : ''}`}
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

      {/* 开放 API 与企业系统嵌入（清单第 190 节）：左边四条要点，右边是 SDK 的调用片段 */}
      <section className="section alt" id="api">
        <div className="wrap split">
          <div>
            <span className="eyebrow">{t('site.api.eyebrow')}</span>
            <h2>{t('site.api.title')}</h2>
            <p className="lead">{t('site.api.lead')}</p>
            <ul className="points">
              {apiPoints.map(([icon, key]) => (
                <li key={key}>
                  <span className="point-icon">
                    <AppIcon name={icon} />
                  </span>
                  <div>
                    <b>{t(`site.api.${key}.t`)}</b>
                    <span>{t(`site.api.${key}.d`)}</span>
                  </div>
                </li>
              ))}
            </ul>
            <div className="split-actions">
              <a className="button primary lg" data-testid="home-api-docs" href={docsHrefFor(DOCS_LINKS.openApi, locale)}>
                {t('site.api.docs')}
                <span aria-hidden="true">→</span>
              </a>
              <Link className="button lg" href="/product/open-api">
                {t('site.features.more')}
                <span aria-hidden="true">→</span>
              </Link>
            </div>
          </div>
          <div className="api-visual" aria-hidden="true">
            <pre className="code-block api-code">
              <code>
                {apiCode.map((item, index) => (
                  <span className="code-line" key={index}>
                    {/* 空行也要占一行高：格子里是 pre 空白，写一个空格进去 */}
                    {item.line || ' '}
                    {item.commentKey ? <span className="api-comment">{'# '}{t(item.commentKey)}</span> : null}
                  </span>
                ))}
              </code>
            </pre>
            <ul className="chips api-chips">
              {apiChips.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      <section className="section" id="solutions">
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

      <section className="section alt" id="open-source">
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

      <section className="section" id="co-create">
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
