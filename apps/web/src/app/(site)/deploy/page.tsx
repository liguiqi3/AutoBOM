import type { Metadata } from 'next'

import { AppIcon } from '@/components/AppIcon'
import { CodeBlock } from '@/components/site/CodeBlock'
import { PageHero, SectionHead } from '@/components/site/SectionHead'
import { SiteCTA } from '@/components/site/SiteCTA'
import { SiteShell } from '@/components/site/SiteShell'
import { deployWays, faq, requirements, roadmapOf, roadmapStatuses, securityPoints, supportChannels } from '@/lib/content/deploy'
import { DOCS_LINKS } from '@/lib/content/docsLinks'
import { docsHrefFor } from '@/lib/site'
import { getT } from '@/i18n/server'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getT()
  return { title: t('site.nav.deploy') }
}

// 部署与支持页：三种部署方式 → 环境要求 → 安全与合规 → 支持渠道 → 常见问题 → 路线图。
// 命令与文档（apps/docs/docs/deploy）保持一致，改了部署步骤要同步改这里
export default async function DeployPage() {
  const { locale, t } = await getT()

  return (
    <SiteShell active="/deploy">
      <PageHero
        aside={
          <a className="more-link" href={docsHrefFor(DOCS_LINKS.deployProduction, locale)}>
            {t('site.footer.deploy')}
            <span aria-hidden="true">→</span>
          </a>
        }
        eyebrow={t('site.nav.deploy')}
        lead={t('site.deploy.page.desc')}
        title={t('site.deploy.page.title')}
      />

      <section className="section" id="ways">
        <div className="wrap">
          <SectionHead eyebrow={t('site.deploy.way.eyebrow')} title={t('site.deploy.way.title')} />
          <div className="ways">
            {deployWays.map((way) => (
              <article className="way-card" key={way.id}>
                <div className="way-head">
                  <span className="icon-tile">
                    <AppIcon name={way.icon} />
                  </span>
                  <h3>{t(`site.deploy.way.${way.id}.t`)}</h3>
                </div>
                <p>{t(`site.deploy.way.${way.id}.d`)}</p>
                <CodeBlock lines={way.code} />
                <p className="way-note">
                  <AppIcon name="console" />
                  {t(`site.deploy.way.${way.id}.note`)}
                </p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="section alt" id="requirements">
        <div className="wrap">
          <SectionHead eyebrow={t('site.deploy.req.eyebrow')} title={t('site.deploy.req.title')} />
          <div className="req-grid">
            {requirements.map((requirement) => (
              <div className="req" key={requirement.id}>
                <span className="icon-tile">
                  <AppIcon name={requirement.icon} />
                </span>
                <h3>{t(`site.deploy.req.${requirement.id}.t`)}</h3>
                <p>{t(`site.deploy.req.${requirement.id}.d`)}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="section" id="security">
        <div className="wrap">
          <SectionHead eyebrow={t('site.deploy.sec.eyebrow')} title={t('site.deploy.sec.title')} />
          <div className="sec-grid">
            {securityPoints.map((point) => (
              <div className="sec" key={point.id}>
                <span className="point-icon">
                  <AppIcon name={point.icon} />
                </span>
                <div>
                  <h3>{t(`site.deploy.sec.${point.id}.t`)}</h3>
                  <p>{t(`site.deploy.sec.${point.id}.d`)}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="section alt" id="support">
        <div className="wrap">
          <SectionHead eyebrow={t('site.deploy.support.eyebrow')} title={t('site.deploy.support.title')} />
          <div className="support-grid">
            {supportChannels.map((channel) => (
              <a className="support" href={docsHrefFor(channel.href, locale)} key={channel.id} rel={channel.href.startsWith('http') ? 'noopener noreferrer' : undefined} target={channel.href.startsWith('http') ? '_blank' : undefined}>
                <span className="icon-tile">
                  <AppIcon name={channel.icon} />
                </span>
                <h3>{t(channel.labelKey)}</h3>
                <p>{t(`site.deploy.support.${channel.id}.d`)}</p>
              </a>
            ))}
          </div>
        </div>
      </section>

      <section className="section" id="faq">
        <div className="wrap faq-layout">
          <SectionHead eyebrow={t('site.deploy.faq.eyebrow')} title={t('site.deploy.faq.title')} />
          {/* 原生的 details / summary 做折叠，不依赖客户端脚本 */}
          <div className="faq">
            {faq.map((id, index) => (
              <details key={id}>
                <summary>
                  {t(`site.deploy.faq.q${index + 1}`)}
                  <span aria-hidden="true" className="faq-mark" />
                </summary>
                <p>{t(`site.deploy.faq.a${index + 1}`)}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      <section className="section alt" id="roadmap">
        <div className="wrap">
          <SectionHead desc={t('site.roadmap.desc')} eyebrow={t('site.roadmap.eyebrow')} title={t('site.roadmap.title')} />
          <div className="roadmap">
            {roadmapStatuses
              .filter((status) => roadmapOf(status).length > 0)
              .map((status) => (
                <div className={`roadmap-col is-${status}`} key={status}>
                <h3>
                  <i aria-hidden="true" />
                  {t(`site.roadmap.${status}`)}
                  <span className="count mono-num">{roadmapOf(status).length}</span>
                </h3>
                <ul>
                  {roadmapOf(status).map((item) => (
                    <li key={item.id}>
                      <b>{t(`site.roadmap.${item.id}`)}</b>
                      <span>{t(`site.roadmap.${item.id}.d`)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      </section>

      <SiteCTA />
    </SiteShell>
  )
}
