import Link from 'next/link'

import { ListPager } from '@/components/ListPager'
import { PageTitle } from '@/components/AppShell'
import { ResizableTable } from '@/components/ResizableTable'
import { getT } from '@/i18n/server'
import { can } from '@/lib/access/policy'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getPayloadClient } from '@/lib/payload'
import { formatDateTime } from '@/lib/utils/datetime'
import { listBoards, SOLDER_PAGE_SIZE } from '@/modules/solder'

import { SolderBoardActions } from './SolderBoardActions'
import { SolderUploadForm } from './SolderUploadForm'

// BOM焊接（清单第 194 节）：焊接板的列表与上传。上传一张贴装坐标（可顶底各一份）加可选的 BOM 与板框，
// 或者直接传一个 InteractiveHtmlBom 导出的网页；板子打开后左边是 BOM 表、右边是可交互的板子视图。
// 看（列表、详情、视图数据）要「BOM焊接：查看」，建与删要「BOM焊接：上传与删除」
export const dynamic = 'force-dynamic'

type Params = { page?: string }

export default async function SolderPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams
  const user = await requireAuthenticatedUser()
  const { t, locale } = await getT()
  const page = Math.max(1, Number(params.page || 1) || 1)

  if (!can(user, 'solder.read')) {
    return (
      <>
        <PageTitle title={t('page.solder.title')} description={t('page.solder.desc')} />
        <section className="card">
          <p className="muted">{t('solder.noPermission')}</p>
          <p>
            <Link className="button" href="/dashboard">
              {t('common.backWorkbench')}
            </Link>
          </p>
        </section>
      </>
    )
  }

  const payload = await getPayloadClient()
  const result = await listBoards(payload, { user, page })
  // 上传表单的客户下拉：与 BOM 转化页同一个口径（启用状态、按当前账号的客户范围）
  const customers = can(user, 'solder.upload')
    ? await payload.find({ collection: 'customers', user, overrideAccess: false, where: { status: { equals: 'active' } }, limit: 100 })
    : { docs: [] as Array<{ id: string; name: string }> }

  return (
    <>
      <PageTitle title={t('page.solder.title')} description={t('page.solder.desc')} />
      {can(user, 'solder.upload') && (
        <SolderUploadForm
          customers={customers.docs.map((item: { id: string; name: string }) => ({ id: String(item.id), name: item.name }))}
        />
      )}
      <section className="panel">
        <h2>{t('solder.list.title')}</h2>
        {result.docs.length === 0 ? (
          <p className="muted">{t('solder.list.empty')}</p>
        ) : (
          <ResizableTable storageKey="solder.boards" testId="solder-boards-table">
            <table>
              <thead>
                <tr>
                  <th>{t('solder.list.col.title')}</th>
                  <th>{t('solder.list.col.components')}</th>
                  <th>{t('solder.list.col.top')}</th>
                  <th>{t('solder.list.col.bottom')}</th>
                  <th>{t('solder.list.col.source')}</th>
                  <th>{t('solder.list.col.customer')}</th>
                  <th>{t('solder.list.col.createdAt')}</th>
                  <th>{t('solder.list.col.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {result.docs.map((item) => (
                  <tr key={item.id} data-testid={`solder-board-${item.id}`}>
                    <td>
                      <Link href={`/solder/${item.id}`}>{item.title}</Link>
                    </td>
                    <td className="num">{item.components}</td>
                    <td className="num">{item.top}</td>
                    <td className="num">{item.bottom}</td>
                    <td>{t(`solder.source.${item.source}`)}</td>
                    <td>{item.customerName || '—'}</td>
                    <td>{formatDateTime(item.createdAt, locale)}</td>
                    <td>
                      <SolderBoardActions boardId={item.id} title={item.title} canDelete={can(user, 'solder.upload')} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ResizableTable>
        )}
        <ListPager
          basePath="/solder"
          limit={SOLDER_PAGE_SIZE}
          page={result.page}
          params={{}}
          totalDocs={result.totalDocs}
        />
      </section>
    </>
  )
}
