import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import { AppIcon, type AppIconName } from '@/components/AppIcon'
import { PageHero, SectionHead } from '@/components/site/SectionHead'
import { SiteShell } from '@/components/site/SiteShell'
import { DOCS_LINKS } from '@/lib/content/docsLinks'
import { publicDemoAccount } from '@/lib/demo/account'
import { bomSampleNote, listBomSamples } from '@/lib/samples/bomSamples'
import { docsHrefFor } from '@/lib/site'
import { countText } from '@/i18n/dictionaries'
import { getT } from '@/i18n/server'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getT()
  return { title: t('site.nav.demo') }
}

const stepIcons: AppIconName[] = ['dashboard', 'upload', 'table', 'check', 'download']
// 「看一次 BOM 对比」的四步：进总览的面板、看差异、沿用结论、再打开转换对比
const compareIcons: AppIconName[] = ['compare', 'target', 'check', 'table']
// 「试一次 BOM焊接」的三步：打开列表里的演示板、点行看高亮、空格勾已焊
const solderIcons: AppIconName[] = ['table', 'target', 'check']
// 「看一看自己的物料库」的四步：打开我的物料库、看两个自建库、上传页选库、匹配记录看修订号
const libraryIcons: AppIconName[] = ['layers', 'upload', 'target', 'check']
// 登录页支持 ?email= 预填账号（只预填，不自动提交）：从这一页过去少敲一次
const loginHref = (email: string) => `/login?email=${encodeURIComponent(email)}`

// 在线演示页：只在部署方公开了试用账号时存在（AUTOBOM_DEMO_PUBLIC=true，见 lib/demo/account.ts），其余部署里是 404。
// 页面上写明试用账号与密码——它是只看得到演示客户的普通用户账号；示例清单与上传页取自同一处（lib/samples/bomSamples.ts）
export default async function DemoPage() {
  const { t, locale } = await getT()
  const account = publicDemoAccount()
  if (!account) notFound()

  const samples = await listBomSamples()
  const recommended = samples.filter((sample) => sample.recommended)

  return (
    <SiteShell active="/demo">
      <PageHero
        aside={
          <Link className="button primary lg" data-testid="demo-enter" href={loginHref(account.email)}>
            {t('site.demo.enter')}
            <span aria-hidden="true">→</span>
          </Link>
        }
        eyebrow={t('site.nav.demo')}
        lead={t('site.demo.page.desc')}
        stats={[
          [String(recommended.length), t('site.demo.stat.recommended')],
          [String(samples.length), t('site.demo.stat.all')],
        ]}
        title={t('site.demo.page.title')}
      />

      <section className="section" id="account">
        <div className="wrap">
          <SectionHead desc={t('site.demo.account.desc')} eyebrow={t('site.demo.account.eyebrow')} title={t('site.demo.account.title')} />
          <dl className="demo-creds" data-testid="demo-credentials">
            <div className="demo-cred">
              <dt>{t('site.demo.account.email')}</dt>
              <dd>
                <code>{account.email}</code>
              </dd>
            </div>
            <div className="demo-cred">
              <dt>{t('site.demo.account.password')}</dt>
              <dd>
                <code data-testid="demo-password">{account.password}</code>
              </dd>
            </div>
          </dl>
        </div>
      </section>

      <section className="section alt" id="tour">
        <div className="wrap">
          <SectionHead eyebrow={t('site.demo.steps.eyebrow')} title={t('site.demo.steps.title')} />
          <ol className="demo-steps">
            {stepIcons.map((icon, index) => (
              <li className="demo-step" key={icon}>
                <span className="step-top">
                  <span className="icon-tile">
                    <AppIcon name={icon} />
                  </span>
                  <span className="step-no mono-num">{String(index + 1).padStart(2, '0')}</span>
                </span>
                <p>{t(`site.demo.steps.${index + 1}`)}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* BOM 对比（清单第 190 节）：演示库里预置了控制板的第三版与第四版，这一节写明从哪里进、进去看什么 */}
      <section className="section" id="compare">
        <div className="wrap">
          <SectionHead eyebrow={t('site.demo.compare.eyebrow')} title={t('site.demo.compare.title')} />
          <ol className="demo-steps">
            {compareIcons.map((icon, index) => (
              <li className="demo-step" key={icon}>
                <span className="step-top">
                  <span className="icon-tile">
                    <AppIcon name={icon} />
                  </span>
                  <span className="step-no mono-num">{String(index + 1).padStart(2, '0')}</span>
                </span>
                <p>{t(`site.demo.compare.${index + 1}`)}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* BOM焊接（清单第 194 节）：演示库里有一块 seed:demo 建的虚构演示板，这一节写明从哪里进、进去看什么 */}
      <section className="section alt" id="solder">
        <div className="wrap">
          <SectionHead eyebrow={t('site.demo.solder.eyebrow')} title={t('site.demo.solder.title')} />
          <ol className="demo-steps">
            {solderIcons.map((icon, index) => (
              <li className="demo-step" key={icon}>
                <span className="step-top">
                  <span className="icon-tile">
                    <AppIcon name={icon} />
                  </span>
                  <span className="step-no mono-num">{String(index + 1).padStart(2, '0')}</span>
                </span>
                <p>{t(`site.demo.solder.${index + 1}`)}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* 自己的物料库（清单第 206 节）：演示账号里由 seed:demo 建了两个自建物料库，这一节写明从哪里进、试什么 */}
      <section className="section" id="libraries">
        <div className="wrap">
          <SectionHead eyebrow={t('site.demo.lib.eyebrow')} title={t('site.demo.lib.title')} />
          <ol className="demo-steps">
            {libraryIcons.map((icon, index) => (
              <li className="demo-step" key={icon}>
                <span className="step-top">
                  <span className="icon-tile">
                    <AppIcon name={icon} />
                  </span>
                  <span className="step-no mono-num">{String(index + 1).padStart(2, '0')}</span>
                </span>
                <p>{t(`site.demo.lib.${index + 1}`)}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="section alt" id="samples">
        <div className="wrap">
          <SectionHead desc={t('site.demo.samples.desc')} eyebrow={t('site.demo.samples.eyebrow')} title={t('site.demo.samples.title')} />
          {recommended.length === 0 ? (
            <p className="lead">{t('site.demo.samples.none')}</p>
          ) : (
            <ul className="demo-samples">
              {recommended.map((sample) => (
                <li key={sample.id}>
                  <span className="demo-sample-name">{sample.file}</span>
                  <span className="demo-sample-meta">
                    {sample.rows !== null && <span className="demo-rows">{countText(locale, 'site.demo.samples.rows', sample.rows)}</span>}
                    {bomSampleNote(sample, locale) && <span className="demo-sample-note">{bomSampleNote(sample, locale)}</span>}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section className="section" id="good-to-know">
        <div className="wrap split">
          <div className="demo-notice">
            <span className="eyebrow">{t('site.demo.notice.title')}</span>
            <p className="lead">{t('site.demo.notice.desc')}</p>
          </div>
          <div>
            <h2>{t('site.demo.local.title')}</h2>
            <p className="lead">{t('site.demo.local.desc')}</p>
            <a className="more-link" href={docsHrefFor(DOCS_LINKS.quickstart, locale)}>
              {t('site.cta.secondary')}
              <span aria-hidden="true">→</span>
            </a>
          </div>
        </div>
      </section>
    </SiteShell>
  )
}
