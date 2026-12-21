import Link from 'next/link'

import { PageTitle } from '@/components/AppShell'
import { ListPager } from '@/components/ListPager'
import { ResizableTable } from '@/components/ResizableTable'
import { getT } from '@/i18n/server'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getPayloadClient } from '@/lib/payload'
import { formatDateTime } from '@/lib/utils/datetime'
import { parsePagination } from '@/lib/utils/pagination'
import { listFavorites } from '@/modules/materials'

export const dynamic = 'force-dynamic'

// 我的收藏（资料这一轮）：本人收藏的物料一张表——AB 编号、名称、制造商、料号、收藏时间，行链到物料详情。
// 读只有本人（集合的访问控制与列表服务都是这个口径）；收藏 / 取消在物料详情页头与检索行的星标上
export default async function AccountFavoritesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const params = await searchParams
  const { page, limit } = parsePagination(params, 20)
  const user = await requireAuthenticatedUser()
  const { locale, t } = await getT()
  const payload = await getPayloadClient()

  const favorites = await listFavorites(payload, { userId: String(user.id), page, limit }).catch(() => ({
    docs: [],
    totalDocs: 0,
    page,
    totalPages: 1,
  }))

  return (
    <div data-testid="account-favorites-page">
      <PageTitle description={t('page.favorites.desc')} title={t('page.favorites.title')} />

      {favorites.docs.length === 0 ? (
        <div className="card" data-testid="favorites-empty" style={{ marginTop: 12 }}>
          <h3>{t('fav.emptyTitle')}</h3>
          <p className="muted">{t('fav.emptyDesc')}</p>
          <p>
            <Link className="button" href="/materials">
              {t('fav.goMaterials')}
            </Link>
          </p>
        </div>
      ) : (
        <>
          <ResizableTable storageKey="account.favorites">
            <table>
              <thead>
                <tr>
                  <th>{t('mat.col.code')}</th>
                  <th>{t('mat.col.name')}</th>
                  <th>{t('mat.col.mfr')}</th>
                  <th>{t('mat.col.pn')}</th>
                  <th>{t('fav.col.favoritedAt')}</th>
                </tr>
              </thead>
              <tbody data-testid="favorites-rows">
                {favorites.docs.map((row) => (
                  <tr data-testid={`favorite-row-${row.material.materialCode}`} key={row.id}>
                    <td className="mono">
                      <Link href={`/materials/${row.material.id}`}>{row.material.materialCode}</Link>
                    </td>
                    <td>{row.material.normalizedName}</td>
                    <td>{row.material.manufacturer || '—'}</td>
                    <td className="mono">{row.material.manufacturerPN || '—'}</td>
                    <td>{formatDateTime(row.favoritedAt, locale)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ResizableTable>
          <ListPager basePath="/account/favorites" limit={limit} page={favorites.page} params={params} totalDocs={favorites.totalDocs} />
        </>
      )}
    </div>
  )
}
