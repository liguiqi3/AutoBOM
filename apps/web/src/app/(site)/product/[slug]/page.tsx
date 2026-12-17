import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import { FeatureIcon } from '@/components/FeatureIcon'
import { SiteCTA } from '@/components/site/SiteCTA'
import { SiteShell } from '@/components/site/SiteShell'
import { features, findFeature } from '@/lib/content/features'
import { productHref, docsHrefFor } from '@/lib/site'
import { getT } from '@/i18n/server'

export const dynamic = 'force-dynamic'

const resolve = (params: { slug: string }) => {
  const feature = findFeature(params.slug)
  if (!feature) notFound()
  return feature
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params
  const { t } = await getT()
  return { title: t(`feat.${resolve({ slug }).slug}.title`) }
}

// 能力详情（产品页的二级页面）：是什么、解决什么问题、怎么用三个章节，末尾给出对应的站内入口与上一项 / 下一项。
// 旧地址 /features/<slug> 永久重定向到这里（lib/site.ts 的 MOVED_SITE_PATHS）
export default async function ProductDetailPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const feature = resolve({ slug })
  const { locale, t } = await getT()
  const index = features.findIndex((item) => item.slug === feature.slug)
  const previous = features[index - 1]
  const next = features[index + 1]

  return (
    <SiteShell active="/product">
      <div className="detail-top">
        <div className="wrap">
          <nav aria-label={t('feat.detail.pager')} className="crumbs">
            <Link href="/product">{t('site.nav.product')}</Link>
            <span aria-hidden="true">/</span>
            <span>{t(`feat.category.${feature.category}`)}</span>
          </nav>
        </div>
      </div>

      <section className="detail-hero">
        <div className="wrap detail-hero-inner">
          <span className="icon-tile">
            <FeatureIcon name={feature.icon} />
          </span>
          <div>
            <span className="eyebrow">{t(`feat.category.${feature.category}`)}</span>
            <h1>{t(`feat.${slug}.title`)}</h1>
            <p className="feature-summary">{t(`feat.${slug}.summary`)}</p>
          </div>
        </div>
      </section>

      {/* 章节文案按位置取词（s1–s3）；sections 里的名字只说明该章讲什么 */}
      <div className="detail-sections">
        <div className="wrap detail-sections-inner">
          {feature.sections.map((section, order) => (
            <section className="feature-section" key={section}>
              <span className="feature-section-no mono-num">{String(order + 1).padStart(2, '0')}</span>
              <div>
                <h2>{t(`feat.${slug}.s${order + 1}.title`)}</h2>
                <p>{t(`feat.${slug}.s${order + 1}.text`)}</p>
              </div>
            </section>
          ))}
        </div>
      </div>

      <div className="detail-actions">
        <div className="wrap detail-actions-inner">
          {feature.entry && feature.entry.docs ? (
            // 指向文档站的入口：按界面语言换成英文站，用普通链接（文档站是静态页面）
            <a className="button primary lg" href={docsHrefFor(feature.entry.href, locale)}>
              {t('feat.detail.entry').replace('{label}', t(feature.entry.labelKey))}
            </a>
          ) : feature.entry ? (
            <Link className="button primary lg" href={feature.entry.href}>
              {t('feat.detail.entry').replace('{label}', t(feature.entry.labelKey))}
            </Link>
          ) : null}
          <Link className="button lg" href="/product">
            {t('feat.detail.all')}
          </Link>
        </div>
      </div>

      {(previous || next) && (
        <nav aria-label={t('feat.detail.pager')} className="feature-pager wrap">
          {previous ? (
            <Link href={productHref(previous.slug)}>
              <span>{t('feat.detail.prev')}</span>
              {t(`feat.${previous.slug}.title`)}
            </Link>
          ) : (
            <span />
          )}
          {next && (
            <Link href={productHref(next.slug)}>
              <span>{t('feat.detail.next')}</span>
              {t(`feat.${next.slug}.title`)}
            </Link>
          )}
        </nav>
      )}

      <SiteCTA />
    </SiteShell>
  )
}
