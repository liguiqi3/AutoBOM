import Link from 'next/link'

import { PageTitle } from '@/components/AppShell'
import { FavoriteStar } from '@/components/FavoriteStar'
import { ListPager } from '@/components/ListPager'
import { ResizableTable } from '@/components/ResizableTable'
import { can } from '@/lib/access/policy'
import { getT } from '@/i18n/server'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getPayloadClient } from '@/lib/payload'
import { parsePagination } from '@/lib/utils/pagination'
import { listMaterialIdsByReuse, listUsableLibraries, loadReuseCountsOfMaterials } from '@/modules/materials'
import type { Material } from '@/payload-types'
import type { Where } from 'payload'

export const dynamic = 'force-dynamic'




export default async function MaterialsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const params = await searchParams
  const asString = (key: string) => (typeof params[key] === 'string' ? (params[key] as string).trim() : '')
  const q = asString('q')
  const category = asString('category')
  const manufacturer = asString('manufacturer')
  const pkg = asString('package')
  const lifecycle = asString('lifecycle')
  // 物料库（清单第 205 节）：按库筛选；不给就是这个人看得到的全部库（系统库加自己的私有库）
  const libraryId = asString('library')
  // 排序：sort=reuse 按复用次数倒序（清单第 196 节），其余按物料编码
  const sortByReuse = asString('sort') === 'reuse'
  const { page, limit } = parsePagination(params, 20)

  const user = await requireAuthenticatedUser()
  const { t } = await getT()
  // 物料库要「物料：查看」权限点：普通路径由集合的访问控制挡住（空列表），这里在页面开头做同一道判断，
  // 让无权限的账号在两种排序下都得到同一个读得懂的拒绝面板（清单第 196 节）
  if (!can(user, 'materials.read')) {
    return (
      <div className="card" style={{ padding: 24 }}>
        <h2>{t('mat.deniedTitle')}</h2>
        <p className="muted">{t('mat.deniedDesc')}</p>
      </div>
    )
  }
  const payload = await getPayloadClient()
  // 选单里的库：这个人用得了的。系统库的名字按界面语言取词，私有库用自己的名字
  const libraries = await listUsableLibraries(payload, user).catch(() => [])
  const libraryNameOf = (id: string) => {
    const library = libraries.find((item) => String(item.id) === id)
    return library ? (library.kind === 'system' ? t('lib.systemName') : String(library.name || '')) : ''
  }

  const clauses: Where[] = []
  if (libraryId && libraryNameOf(libraryId)) clauses.push({ library: { equals: libraryId } })
  if (q) {
    clauses.push({
      or: [
        { materialCode: { contains: q } },
        { normalizedName: { contains: q } },
        { manufacturerPN: { contains: q } },
        { manufacturer: { contains: q } },
      ],
    })
  }
  if (category) clauses.push({ category: { contains: category } })
  if (manufacturer) clauses.push({ manufacturer: { contains: manufacturer } })
  if (pkg) clauses.push({ defaultPackage: { contains: pkg } })
  if (lifecycle) clauses.push({ lifecycleStatus: { equals: lifecycle } })
  const where: Where = clauses.length > 0 ? { and: clauses } : {}

  // 按复用次数排：SQL 里排好序号再按 ID 取回；其余走 Payload 自己的排序。两种情况都补上当前页的复用次数。
  // 行的取回不带 overrideAccess，与普通路径走同一道集合访问控制；排序与「复用次数」按调用人的客户范围收窄
  // （services/usage.ts 的 usageCustomerScope，与集合 read 策略同一个判定）
  let materials: { docs: Material[]; totalDocs: number }
  if (sortByReuse) {
    // 这两步出错时照旧显示空列表（与普通路径一致），但把原因记进应用日志：不然查询坏了，看上去只是「没有物料」
    const { totalDocs, ids } = await listMaterialIdsByReuse(payload, { q, category, manufacturer, pkg, lifecycle, libraryId: libraryId && libraryNameOf(libraryId) ? libraryId : undefined }, { page, limit }, user).catch((error: unknown) => {
      console.error('[materials list] reuse-sorted lookup failed', error)
      return { totalDocs: 0, ids: [] as string[] }
    })
    const docs = ids.length > 0
      ? await payload
          .find({ collection: 'materials', user, where: { id: { in: ids } }, limit: ids.length, depth: 1 })
          .catch((error: unknown) => {
            console.error('[materials list] fetching the reuse-sorted page failed', error)
            return { docs: [] as Material[] }
          })
      : { docs: [] as Material[] }
    const order = new Map(ids.map((id, index) => [id, index]))
    materials = { docs: [...docs.docs].sort((a, b) => (order.get(String(a.id)) ?? 0) - (order.get(String(b.id)) ?? 0)), totalDocs }
  } else {
    materials = await payload
      .find({ collection: 'materials', user, where, limit, page, sort: 'materialCode', depth: 1 })
      .catch(() => ({ docs: [] as Material[], totalDocs: 0 }))
  }
  const reuseCounts = await loadReuseCountsOfMaterials(payload, materials.docs.map((item) => String(item.id)), user).catch(() => new Map<string, number>())

  // 「复用次数」表头的链接在两种排序之间切换，其余筛选条件原样保留
  const sortToggleHref = () => {
    const search = new URLSearchParams()
    for (const [key, value] of Object.entries(params)) {
      if (typeof value === 'string' && value !== '' && key !== 'sort' && key !== 'page') search.set(key, value)
    }
    if (!sortByReuse) search.set('sort', 'reuse')
    const qs = search.toString()
    return `/materials${qs ? `?${qs}` : ''}`
  }

  // 行上的收藏星标（资料这一轮）：这一页的物料里，本人收藏了哪些。只查自己的收藏（范围与集合的访问控制一致）
  const favoriteDocs = materials.docs.length
    ? (
        await payload
          .find({
            collection: 'material-favorites',
            where: { and: [{ user: { equals: user.id } }, { material: { in: materials.docs.map((doc) => doc.id) } }] },
            depth: 0,
            limit: 100,
            overrideAccess: true,
          })
          .catch(() => ({ docs: [] as Array<{ material: unknown }> }))
      ).docs
    : []
  const favoritedIds = new Set(favoriteDocs.map((doc) => String(doc.material)))


  return (
    <>
      <PageTitle
        action={
          <Link className="button" href="/materials/governance">
            {t('mat.governanceLink')}
          </Link>
        }
        description={t('page.materials.desc')}
        title={t('page.materials.title')}
      />

      <form className="filter-bar">
        {libraries.length > 1 && (
          <div className="field">
            <label htmlFor="filter-library">{t('mat.library')}</label>
            <select data-testid="materials-library-filter" defaultValue={libraryId} id="filter-library" name="library">
              <option value="">{t('mat.libraryAny')}</option>
              {libraries.map((item) => (
                <option key={String(item.id)} value={String(item.id)}>
                  {item.kind === 'system' ? t('lib.systemName') : String(item.name || '')}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="field">
          <label htmlFor="q">{t('mat.keyword')}</label>
          <input defaultValue={q} id="q" name="q" placeholder={t('mat.keywordPlaceholder')} />
        </div>
        <div className="field">
          <label htmlFor="filter-category">{t('mat.category')}</label>
          <input defaultValue={category} id="filter-category" name="category"  />
        </div>
        <div className="field">
          <label htmlFor="filter-manufacturer">{t('mat.manufacturer')}</label>
          <input defaultValue={manufacturer} id="filter-manufacturer" name="manufacturer"  />
        </div>
        <div className="field">
          <label htmlFor="filter-package">{t('mat.package')}</label>
          <input defaultValue={pkg} id="filter-package" name="package"  />
        </div>
        <div className="field">
          <label htmlFor="filter-lifecycle">{t('mat.lifecycle')}</label>
          <select defaultValue={lifecycle} id="filter-lifecycle" name="lifecycle">
            <option value="">{t('common.all')}</option>
            {['active', 'trial', 'eol', 'unknown'].map((value) => (
              <option key={value} value={value}>{t(`mat.lifecycle.${value}`)}</option>
            ))}
          </select>
        </div>
        <button type="submit">{t('common.filter')}</button>
        <Link className="button" href="/materials">{t('common.reset')}</Link>
      </form>

      <ResizableTable storageKey="materials.list"><table><thead><tr><th style={{ width: 40 }}>{t('fav.starColumn')}</th><th>{t('mat.col.code')}</th><th>{t('mat.col.name')}</th><th>{t('mat.col.mfr')}</th><th>{t('mat.col.pn')}</th><th>{t('mat.col.category')}</th><th>{t('mat.col.package')}</th><th>{t('mat.col.lifecycle')}</th>{libraries.length > 1 && <th>{t('mat.library')}</th>}<th><Link href={sortToggleHref()} title={t('mat.col.reuse')}>{t('mat.col.reuse')}{sortByReuse ? ' ↓' : ''}</Link></th></tr></thead><tbody>
{materials.docs.map((item: Material) => (<tr key={item.id}><td><FavoriteStar initialFavorited={favoritedIds.has(item.id)} materialId={item.id} small /></td><td className="mono"><Link href={`/materials/${item.id}`}>{item.materialCode}</Link></td><td>{item.normalizedName}</td><td>{item.manufacturer || '—'}</td><td className="mono">{item.manufacturerPN || '—'}</td><td>{item.category ? item.category.split(':')[0] : '—'}</td><td>{item.defaultPackage || '—'}</td><td>{t(`mat.lifecycle.${item.lifecycleStatus}`) === `mat.lifecycle.${item.lifecycleStatus}` ? item.lifecycleStatus : t(`mat.lifecycle.${item.lifecycleStatus}`)}</td>{libraries.length > 1 && <td>{libraryNameOf(item.library && typeof item.library === 'object' ? String(item.library.id) : String(item.library ?? ''))}</td>}<td className="mono-num">{reuseCounts.get(String(item.id)) ?? 0}</td></tr>))}
{materials.docs.length === 0 && (<tr><td colSpan={libraries.length > 1 ? 10 : 9} className="muted" style={{ textAlign: 'center', padding: 24 }}>{t('mat.empty')}</td></tr>)}
</tbody></table></ResizableTable>
      <ListPager params={params} page={page} totalDocs={materials.totalDocs} limit={limit} basePath="/materials" />
    </>
  )
}
