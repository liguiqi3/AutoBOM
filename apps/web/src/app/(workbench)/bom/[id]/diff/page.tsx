import { notFound } from 'next/navigation'

import { PageTitle } from '@/components/AppShell'
import { can } from '@/lib/access/policy'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getT } from '@/i18n/server'
import { loadConversionDiff } from '@/modules/bom'

import { ConversionDiffWorkbench } from './ConversionDiffWorkbench'

// 转换对比（清单第 188 节）：一份 BOM 的原始行与转换后的物料左右并排、逐格高亮，每一行由人定「替代」还是「保留原厂」。
// 取数与权限在这一页完成（客户范围之外的 BOM 与不存在的 BOM 一律 404），写结论走复核模块现有的接口
export const dynamic = 'force-dynamic'

export default async function BomConversionDiffPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { id } = await params
  const query = await searchParams
  const user = await requireAuthenticatedUser()
  const { t } = await getT()
  const text = (value: string | string[] | undefined) => (typeof value === 'string' ? value : '')
  const title = t('page.bomConversionDiff.title')

  if (!can(user, 'bom.read')) {
    return (
      <>
        <PageTitle title={title} description={t('page.bomConversionDiff.desc')} />
        <section className="card">
          <p className="muted">{t('rq.noPermission')}</p>
          <p>
            <a className="button" href="/dashboard">
              {t('common.backWorkbench')}
            </a>
          </p>
        </section>
      </>
    )
  }

  const data = await loadConversionDiff(id, user, {
    page: Number(text(query.page)) || 1,
    q: text(query.q).slice(0, 120),
    state: text(query.state),
    onlyDiff: text(query.diff) !== '0',
  }).catch(() => null)
  if (!data) notFound()

  return (
    <>
      <PageTitle title={`${title} · ${data.bomFile.versionLabel || t('breadcrumb.bomDetail')}`} description={t('page.bomConversionDiff.desc')} />
      <ConversionDiffWorkbench data={data} />
    </>
  )
}
