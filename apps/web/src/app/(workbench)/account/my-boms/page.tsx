import Link from 'next/link'

import { PageTitle } from '@/components/AppShell'
import { ListPager } from '@/components/ListPager'
import { ResizableTable } from '@/components/ResizableTable'
import { StatusBadge } from '@/components/StatusBadge'
import { getT } from '@/i18n/server'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getPayloadClient } from '@/lib/payload'
import { formatDateTime } from '@/lib/utils/datetime'
import { parsePagination } from '@/lib/utils/pagination'
import { listMyReviewedBoms, listMyUploadedBoms } from '@/modules/bom'

export const dynamic = 'force-dynamic'

// 我的 BOM（资料这一轮）：两个页签——「我上传的」（bom-files.uploadedBy 是本人）与「我复核过的」
// （本人在 bom-row-reviews 里下过复核结论的 BOM）。两个页签的数据都过集合的访问控制：
// 只能看按自己数据范围能看的（范围之外的不出现）。页签经 ?tab= 切换，筛选保留在翻页链接里
const TABS = ['uploaded', 'reviewed'] as const
type Tab = (typeof TABS)[number]

const tabOf = (value: string | string[] | undefined): Tab => (value === 'reviewed' ? 'reviewed' : 'uploaded')

export default async function AccountMyBomsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const params = await searchParams
  const tab = tabOf(params.tab)
  const { page, limit } = parsePagination(params, 20)
  const user = await requireAuthenticatedUser()
  const { locale, t } = await getT()
  const payload = await getPayloadClient()

  const list =
    tab === 'reviewed'
      ? await listMyReviewedBoms(payload, { userId: String(user.id), user, page, limit }).catch(() => ({ docs: [], totalDocs: 0, page, totalPages: 1 }))
      : await listMyUploadedBoms(payload, { userId: String(user.id), user, page, limit }).catch(() => ({ docs: [], totalDocs: 0, page, totalPages: 1 }))

  return (
    <div data-testid="account-my-boms-page">
      <PageTitle description={t('page.myBoms.desc')} title={t('page.myBoms.title')} />

      <div className="tabs" data-testid="my-boms-tabs" role="tablist">
        {TABS.map((item) => (
          <Link
            aria-current={tab === item ? 'page' : undefined}
            className={`tab${tab === item ? ' active' : ''}`}
            data-testid={`my-boms-tab-${item}`}
            href={item === 'uploaded' ? '/account/my-boms' : '/account/my-boms?tab=reviewed'}
            key={item}
            role="tab"
          >
            {item === 'uploaded' ? t('myboms.tab.uploaded') : t('myboms.tab.reviewed')}
          </Link>
        ))}
      </div>

      {list.docs.length === 0 ? (
        <div className="card" data-testid="my-boms-empty" style={{ marginTop: 12 }}>
          <p className="muted">{tab === 'reviewed' ? t('myboms.emptyReviewed') : t('myboms.emptyUploaded')}</p>
        </div>
      ) : (
        <>
          <ResizableTable storageKey="account.my-boms">
            <table>
              <thead>
                <tr>
                  <th>{t('myboms.col.version')}</th>
                  <th>{t('field.customer')}</th>
                  <th>{t('field.rows')}</th>
                  <th>{t('field.status')}</th>
                  <th>{tab === 'reviewed' ? t('myboms.col.lastReviewedAt') : t('field.updatedAt')}</th>
                </tr>
              </thead>
              <tbody data-testid="my-boms-rows">
                {list.docs.map((row) => (
                  <tr data-testid={`my-bom-row-${row.id}`} key={row.id}>
                    <td>
                      <Link href={`/bom/${row.id}`}>{row.versionLabel}</Link>
                    </td>
                    <td>{row.customer || '—'}</td>
                    <td className="mono-num">{row.rowCount}</td>
                    {/* 状态徽章的词典键是 status.<取值>，没收录的取值按原文显示（与总览页同一组件） */}
                    <td>
                      <StatusBadge value={row.parseStatus} />
                    </td>
                    <td>{formatDateTime(tab === 'reviewed' ? (row.lastReviewedAt ?? row.updatedAt) : row.updatedAt, locale)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ResizableTable>
          <ListPager basePath={tab === 'reviewed' ? '/account/my-boms?tab=reviewed' : '/account/my-boms'} limit={limit} page={list.page} params={params} totalDocs={list.totalDocs} />
        </>
      )}
    </div>
  )
}
