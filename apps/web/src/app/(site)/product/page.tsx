import type { Metadata } from 'next'
import Link from 'next/link'

import { AppIcon, type AppIconName } from '@/components/AppIcon'
import { FeatureIcon } from '@/components/FeatureIcon'
import { PageHero, SectionHead } from '@/components/site/SectionHead'
import { SiteCTA } from '@/components/site/SiteCTA'
import { SiteShell } from '@/components/site/SiteShell'
import { featureCategories, features } from '@/lib/content/features'
import { countText } from '@/i18n/dictionaries'
import { getT } from '@/i18n/server'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getT()
  return { title: t('site.nav.product') }
}

// 一条链路的六个环节：图标与词典键（site.product.flow.n<n> / d<n>）
const flow: AppIconName[] = ['upload', 'regex', 'table', 'target', 'check', 'download']
// 产品页里占两列的卡片（首页各有专节介绍的那三项）
const featuredSlugs = new Set(['bom-compare', 'solder', 'open-api'])

// 产品页：一条链路 → 按三组列出全部能力（每项可点进详情页）→ 指向解决方案。
// 顶部的锚点导航可直达某一组；#workflow、#rules、#platform 这三个锚点与旧的特色说明页保持一致
export default async function ProductPage() {
  const { locale, t } = await getT()
  const stats = [
    [String(features.length), t('feat.overview.stat.features')],
    [String(featureCategories.length), t('feat.overview.stat.categories')],
    ['6', t('feat.overview.stat.languages')],
  ] as const

  return (
    <SiteShell active="/product">
      <PageHero eyebrow={t('site.nav.features')} lead={t('feat.overview.desc')} stats={stats} title={t('feat.overview.title')} />

      <section className="section flow-band">
        <div className="wrap">
          <SectionHead desc={t('site.product.flow.desc')} eyebrow={t('site.product.flow.eyebrow')} title={t('site.product.flow.title')} />
          <ol className="flow">
            {flow.map((icon, index) => (
              <li key={icon}>
                <span className="icon-tile">
                  <AppIcon name={icon} />
                </span>
                <b>{t(`site.product.flow.n${index + 1}`)}</b>
                <span>{t(`site.product.flow.d${index + 1}`)}</span>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <nav aria-label={t('feat.overview.categories')} className="anchor-nav">
        {featureCategories.map((category) => (
          <a href={`#${category}`} key={category}>
            {t(`feat.category.${category}`)}
          </a>
        ))}
      </nav>

      {featureCategories.map((category, index) => {
        const items = features.filter((feature) => feature.category === category)
        // 占两列的那几张也算格：六张的一组加两张主推共八格排三列（3 + 3 + 2），三张的一组加一张主推共四格排一行（1 + 1 + 2）
        const cells = items.length + items.filter((feature) => featuredSlugs.has(feature.slug)).length
        return (
          <section className="section cat-section" id={category} key={category}>
            <div className="wrap">
              {/* 每组按张数定列数，一行排满：四张、三张各占整行，两张的两组把卡片排成横向的一条（见样式里的 cols-*）；
                  主推的三张（BOM 对比、BOM焊接、开放 API）占两列，摘要写得长一点也放得下 */}
              <div className="cat-head">
                <span className="cat-index mono-num">{String(index + 1).padStart(2, '0')}</span>
                <h2>{t(`feat.category.${category}`)}</h2>
                <span className="count">{countText(locale, 'feat.overview.count', items.length)}</span>
              </div>
              <div className={`feature-grid cols-${cells > 4 ? 3 : cells}`}>
                {items.map((feature) => (
                  <Link className={`feature-card${featuredSlugs.has(feature.slug) ? ' featured' : ''}`} href={`/product/${feature.slug}`} key={feature.slug}>
                    <span className="icon-tile">
                      <FeatureIcon name={feature.icon} />
                    </span>
                    <h3>{t(`feat.${feature.slug}.title`)}</h3>
                    <p>{t(`feat.${feature.slug}.summary`)}</p>
                    {/* 详情页的三个章节标题当作要点，先让读者知道点进去会讲什么 */}
                    <ul className="chips">
                      {feature.sections.map((section, order) => (
                        <li key={section}>{t(`feat.${feature.slug}.s${order + 1}.title`)}</li>
                      ))}
                    </ul>
                    <span className="more">
                      {t('site.features.more')}
                      <span aria-hidden="true">→</span>
                    </span>
                  </Link>
                ))}
              </div>
            </div>
          </section>
        )
      })}

      <section className="section alt cross-link">
        <div className="wrap cross-link-inner">
          <div>
            <h2>{t('site.product.solutions.title')}</h2>
            <p>{t('site.product.solutions.desc')}</p>
          </div>
          <Link className="button lg" href="/solutions">
            {t('site.nav.solutions')}
            <span aria-hidden="true">→</span>
          </Link>
        </div>
      </section>

      <SiteCTA />
    </SiteShell>
  )
}
