import type { Metadata } from 'next'

import { AppIcon, type AppIconName } from '@/components/AppIcon'
import { PageHero, SectionHead } from '@/components/site/SectionHead'
import { SiteCTA } from '@/components/site/SiteCTA'
import { SiteShell } from '@/components/site/SiteShell'
import {
  KIND_LABELS,
  inProgressEntries,
  plannedEntries,
  releasedEntries,
  releaseTagUrl,
  releasesUrl,
  todoEntries,
  type DevplanEntry,
  type DevplanKind,
} from '@/lib/content/devplan'
import { version } from '../../../../package.json'
import { getT } from '@/i18n/server'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getT()
  return { title: t('site.nav.devplan') }
}

const markerIcon = (entry: DevplanEntry): AppIconName => {
  if (entry.status === 'released') return 'check'
  const icon: Record<DevplanKind, AppIconName> = { web: 'globe', android: 'smartphone', windows: 'monitor' }
  return icon[entry.kind]
}

const statusLabelKey = (status: DevplanEntry['status']) =>
  status === 'released' ? 'site.devplan.status.released' : status === 'todo' ? 'site.devplan.status.todo' : 'site.devplan.status.planned'

// 发版计划页：后续计划（Web 下一迭代、Android APP、Windows 桌面客户端）与已发布的版本里程碑。
// 时间线从上到下：先列规划项，再按发布时间倒序列已发布版本；已发布版本的版本号链接到公开仓库对应的 Release 标签
export default async function DevplanPage() {
  const { t } = await getT()
  const plannedCount = plannedEntries.length + inProgressEntries.length
  const releasedCount = releasedEntries.length
  const renderEntry = (entry: DevplanEntry) => {
    const planned = entry.status === 'planned' || entry.status === 'todo'
    const tagUrl = entry.version ? releaseTagUrl(entry.version) : null
    return (
      <li className={`devplan-item is-${entry.status}`} data-testid={`devplan-item-${entry.id}`} key={entry.id}>
        <span className="devplan-marker" aria-hidden="true">
          <AppIcon name={markerIcon(entry)} />
        </span>
        <article className="devplan-card">
          <div className="devplan-meta">
            <span className={`devplan-badge is-${entry.status}`}>{t(statusLabelKey(entry.status))}</span>
            <span className="devplan-kind">{KIND_LABELS[entry.kind]}</span>
            {entry.date && <span className="devplan-date">{entry.date}</span>}
            {entry.version && tagUrl && (
              <a
                className="devplan-tag"
                data-testid={`devplan-tag-${entry.version}`}
                href={tagUrl}
                rel="noopener noreferrer"
                target="_blank"
                title={t('site.devplan.releaseLink')}
              >
                {entry.version}
                <AppIcon name="external" />
              </a>
            )}
          </div>
          <h3>{t(`site.devplan.${entry.id}.t`)}</h3>
          <p>{t(`site.devplan.${entry.id}.d`)}</p>
          {planned && (
            <ul className="devplan-points">
              {(['p1', 'p2', 'p3'] as const).map((suffix) => (
                <li key={suffix}>{t(`site.devplan.${entry.id}.${suffix}`)}</li>
              ))}
            </ul>
          )}
          {entry.status === 'todo' && entry.noteKey && (
            <p className="devplan-note" data-testid={`devplan-todo-note-${entry.id}`}>
              {t(entry.noteKey)}
            </p>
          )}
          {entry.repoUrl && (
            <div className="devplan-links">
              <a className="devplan-tag" data-testid={`devplan-repo-${entry.id}`} href={entry.repoUrl} rel="noopener noreferrer" target="_blank">
                {t('site.devplan.repoLink')}
                <AppIcon name="external" />
              </a>
              {entry.downloadsUrl && (
                <a className="devplan-tag" data-testid={`devplan-downloads-${entry.id}`} href={entry.downloadsUrl} rel="noopener noreferrer" target="_blank">
                  {t('site.devplan.downloadsLink')}
                  <AppIcon name="external" />
                </a>
              )}
            </div>
          )}
        </article>
      </li>
    )
  }

  return (
    <SiteShell active="/devplan">
      <div data-testid="devplan-page">
        <PageHero
          aside={
            <a className="more-link" href={releasesUrl} rel="noopener noreferrer" target="_blank">
              {t('site.devplan.allReleases')}
              <span aria-hidden="true">→</span>
            </a>
          }
          eyebrow={t('site.nav.devplan')}
          lead={t('site.devplan.page.desc')}
          stats={[
            [`v${version}`, t('site.devplan.stat.version')],
            [String(releasedCount), t('site.devplan.stat.released')],
            [String(plannedCount), t('site.devplan.stat.planned')],
          ]}
          title={t('site.devplan.page.title')}
        />

        <section className="section" id="planned">
          <div className="wrap">
            <SectionHead
              desc={t('site.devplan.planned.desc')}
              eyebrow={t('site.devplan.planned.eyebrow')}
              title={t('site.devplan.planned.title')}
            />
            <ol className="devplan-timeline" data-testid="devplan-planned">
              {[...inProgressEntries, ...plannedEntries].map(renderEntry)}
            </ol>
            <p className="devplan-note" data-testid="devplan-planned-note">
              {t('site.devplan.planned.note')}
            </p>
          </div>
        </section>

        <section className="section" id="todo">
          <div className="wrap">
            <SectionHead
              desc={t('site.devplan.todo.desc')}
              eyebrow={t('site.devplan.todo.eyebrow')}
              title={t('site.devplan.todo.title')}
            />
            <ol className="devplan-timeline" data-testid="devplan-todo">
              {todoEntries.map(renderEntry)}
            </ol>
          </div>
        </section>

        <section className="section alt" id="released">
          <div className="wrap">
            <SectionHead
              desc={t('site.devplan.released.desc')}
              eyebrow={t('site.devplan.released.eyebrow')}
              title={t('site.devplan.released.title')}
            />
            <ol className="devplan-timeline" data-testid="devplan-released">
              {releasedEntries.map(renderEntry)}
            </ol>
          </div>
        </section>

        <SiteCTA />
      </div>
    </SiteShell>
  )
}
