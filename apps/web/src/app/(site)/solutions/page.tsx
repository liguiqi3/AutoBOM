import type { Metadata } from 'next'
import Link from 'next/link'

import { AppIcon, type AppIconName } from '@/components/AppIcon'
import { PageHero, SectionHead } from '@/components/site/SectionHead'
import { SiteCTA } from '@/components/site/SiteCTA'
import { SiteShell } from '@/components/site/SiteShell'
import { SolutionCard } from '@/components/site/SolutionCard'
import { compareRows, solutions } from '@/lib/content/solutions'
import { getT } from '@/i18n/server'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getT()
  return { title: t('site.nav.solutions') }
}

const roleCards: Array<[AppIconName, string]> = [
  ['roles', 'admin'],
  ['rules', 'engineer'],
  ['users', 'user'],
  ['audit', 'auditor'],
]

// 解决方案页：典型场景（痛点与做法）→ 手工比对前后对比 → 角色 → 落地方式
export default async function SolutionsPage() {
  const { t } = await getT()
  const stats = [
    [String(solutions.length), t('site.sol.stat.scenarios')],
    [String(roleCards.length), t('site.sol.stat.roles')],
    ['6', t('feat.overview.stat.languages')],
  ] as const

  return (
    <SiteShell active="/solutions">
      <PageHero eyebrow={t('site.sol.eyebrow')} lead={t('site.sol.page.desc')} stats={stats} title={t('site.sol.page.title')} />

      <section className="section" id="scenarios">
        <div className="wrap">
          <div className="sol-grid">
            {solutions.map((solution) => (
              <SolutionCard key={solution.id} solution={solution} variant="full" />
            ))}
          </div>
        </div>
      </section>

      <section className="section alt" id="compare">
        <div className="wrap">
          <SectionHead desc={t('site.sol.compare.desc')} eyebrow={t('site.sol.compare.eyebrow')} title={t('site.sol.compare.title')} />
          {/* 表格放在可以横向滚动的容器里：窄屏时不撑宽页面 */}
          <div className="table-scroll">
            <table className="compare">
              <thead>
                <tr>
                  <th scope="col">{t('site.sol.compare.dimension')}</th>
                  <th scope="col">{t('site.sol.compare.manual')}</th>
                  <th className="is-auto" scope="col">
                    {t('site.sol.compare.auto')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {compareRows.map((row, index) => (
                  <tr key={row}>
                    <th scope="row">{t(`site.sol.compare.r${index + 1}`)}</th>
                    <td>{t(`site.sol.compare.r${index + 1}.m`)}</td>
                    <td className="is-auto">{t(`site.sol.compare.r${index + 1}.a`)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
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

      <section className="section alt" id="deploy">
        <div className="wrap">
          <SectionHead desc={t('site.sol.deploy.desc')} eyebrow={t('site.nav.deploy')} title={t('site.sol.deploy.title')} />
          <div className="deploy-modes">
            <article className="deploy-mode">
              <h3>{t('site.sol.deploy.local.t')}</h3>
              <p>{t('site.sol.deploy.local.d')}</p>
            </article>
            <article className="deploy-mode">
              <h3>{t('site.sol.deploy.prod.t')}</h3>
              <p>{t('site.sol.deploy.prod.d')}</p>
            </article>
          </div>
          <div className="section-foot">
            <Link className="more-link" href="/deploy">
              {t('site.sol.deploy.more')}
              <span aria-hidden="true">→</span>
            </Link>
          </div>
        </div>
      </section>

      <SiteCTA />
    </SiteShell>
  )
}
