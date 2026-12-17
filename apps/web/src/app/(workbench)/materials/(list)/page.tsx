import Link from 'next/link'

import { PageTitle } from '@/components/AppShell'
import { ListPager } from '@/components/ListPager'
import { ResizableTable } from '@/components/ResizableTable'
import { getT } from '@/i18n/server'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getPayloadClient } from '@/lib/payload'
import { parsePagination } from '@/lib/utils/pagination'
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
  const { page, limit } = parsePagination(params, 20)

  const user = await requireAuthenticatedUser()
  const { t } = await getT()
  const payload = await getPayloadClient()

  const clauses: Where[] = []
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

  const materials = await payload
    .find({ collection: 'materials', user, where, limit, page, sort: 'materialCode' })
    .catch(() => ({ docs: [] as Material[], totalDocs: 0 }))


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

      <ResizableTable storageKey="materials.list"><table><thead><tr><th>{t('mat.col.code')}</th><th>{t('mat.col.name')}</th><th>{t('mat.col.mfr')}</th><th>{t('mat.col.pn')}</th><th>{t('mat.col.category')}</th><th>{t('mat.col.package')}</th><th>{t('mat.col.lifecycle')}</th></tr></thead><tbody>
{materials.docs.map((item: Material) => (<tr key={item.id}><td className="mono"><Link href={`/materials/${item.id}`}>{item.materialCode}</Link></td><td>{item.normalizedName}</td><td>{item.manufacturer || '—'}</td><td className="mono">{item.manufacturerPN || '—'}</td><td>{item.category ? item.category.split(':')[0] : '—'}</td><td>{item.defaultPackage || '—'}</td><td>{t(`mat.lifecycle.${item.lifecycleStatus}`) === `mat.lifecycle.${item.lifecycleStatus}` ? item.lifecycleStatus : t(`mat.lifecycle.${item.lifecycleStatus}`)}</td></tr>))}
{materials.docs.length === 0 && (<tr><td colSpan={7} className="muted" style={{ textAlign: 'center', padding: 24 }}>{t('mat.empty')}</td></tr>)}
</tbody></table></ResizableTable>
      <ListPager params={params} page={page} totalDocs={materials.totalDocs} limit={limit} basePath="/materials" />
    </>
  )
}
