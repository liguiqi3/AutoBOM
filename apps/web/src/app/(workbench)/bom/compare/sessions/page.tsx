import Link from 'next/link'

import { ListPager } from '@/components/ListPager'
import { PageTitle } from '@/components/AppShell'
import { ResizableTable } from '@/components/ResizableTable'
import { getT } from '@/i18n/server'
import { can } from '@/lib/access/policy'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getPayloadClient } from '@/lib/payload'
import { formatDateTime } from '@/lib/utils/datetime'
import { COMPARE_SESSIONS_PAGE_SIZE, listCompareSessions } from '@/modules/bom'

// 对比记录（清单第 191 节，蓝图阶段 10）：做过取舍的对比都在这里——两个版本的换版对比、一份 BOM 的转换前后、两个上传的文件。
// 每条记录记着两边的输入、当时的汇总与逐行的取舍，定稿之后不再改动。按当前账号的数据范围列出，可按类型与状态筛
export const dynamic = 'force-dynamic'

type Params = { page?: number; kind?: string; status?: string }

// 打开一份记录：换版对比回到对比页（带 session 时打开的就是这一条，定稿的也能看），转换对比回到它的转换对比页，两个文件回到上传两个文件的页面
const openHref = (item: { kind: string; id: string; baseBomId: string; targetBomId: string; bomFileId: string }): string => {
  if (item.kind === 'version' && item.baseBomId && item.targetBomId) return `/bom/compare?base=${encodeURIComponent(item.baseBomId)}&target=${encodeURIComponent(item.targetBomId)}&session=${encodeURIComponent(item.id)}`
  if (item.kind === 'conversion' && item.bomFileId) return `/bom/${encodeURIComponent(item.bomFileId)}/diff?session=${encodeURIComponent(item.id)}`
  if (item.kind === 'files') return `/bom/compare?mode=files&session=${encodeURIComponent(item.id)}`
  // 引用的 BOM 已经不在：回到对比页的起点
  return '/bom/compare'
}

export default async function CompareSessionsPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams
  const user = await requireAuthenticatedUser()
  const { t, locale } = await getT()
  const page = Math.max(1, Number(params.page || 1) || 1)

  if (!can(user, 'bom.read')) {
    return (
      <>
        <PageTitle title={t('page.bomCompareSessions.title')} description={t('page.bomCompareSessions.desc')} />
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

  const payload = await getPayloadClient()
  const result = await listCompareSessions(payload, { user, page, kind: params.kind, status: params.status })
  // 筛选是整页提交的，选中的值就是提交上去的那个，下拉用 defaultValue 即可
  const option = (value: string, label: string) => (
    <option key={value} value={value}>
      {label}
    </option>
  )

  return (
    <>
      <PageTitle title={t('page.bomCompareSessions.title')} description={t('page.bomCompareSessions.desc')} />
      <form className="filter-bar" data-testid="cs-list-filters" method="get" style={{ marginBottom: 12 }}>
        <label className="inline-check">
          <span>{t('cs.list.filter.kind')}</span>
          <select data-testid="cs-list-kind" defaultValue={result.kind} name="kind">
            {option('', t('cs.list.all'))}
            {option('version', t('cs.kind.version'))}
            {option('conversion', t('cs.kind.conversion'))}
            {option('files', t('cs.kind.files'))}
          </select>
        </label>
        <label className="inline-check">
          <span>{t('cs.list.filter.status')}</span>
          <select data-testid="cs-list-status" defaultValue={result.status} name="status">
            {option('', t('cs.list.all'))}
            {option('open', t('cs.open'))}
            {option('finalized', t('cs.finalized'))}
          </select>
        </label>
        <button type="submit">{t('common.filter')}</button>
        <Link className="button" href="/bom/compare" style={{ marginLeft: 'auto' }}>
          {t('page.bomCompare.title')}
        </Link>
      </form>

      <ResizableTable storageKey="bom.compare.sessions">
        <table data-testid="cs-list-table">
          <thead>
            <tr>
              <th>{t('cs.list.col.title')}</th>
              <th>{t('cs.list.col.kind')}</th>
              <th>{t('cs.list.col.status')}</th>
              <th>{t('cs.list.col.progress')}</th>
              <th>{t('cs.list.col.createdBy')}</th>
              <th>{t('cs.list.col.createdAt')}</th>
              <th>{t('cs.list.col.finalizedAt')}</th>
              <th>{t('cs.list.col.action')}</th>
            </tr>
          </thead>
          <tbody>
            {result.docs.map((item) => (
              <tr data-kind={item.kind} data-status={item.status} data-testid="cs-list-row" key={item.id}>
                <td style={{ maxWidth: 360 }}>
                  <span className="mono" title={item.title}>
                    {item.title}
                  </span>
                  {item.customerName && <span className="muted"> · {item.customerName}</span>}
                </td>
                <td style={{ whiteSpace: 'nowrap' }}>{t(`cs.kind.${item.kind}`)}</td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  <span className={`status ${item.status === 'finalized' ? 'ok' : 'info'}`}>{t(item.status === 'finalized' ? 'cs.finalized' : 'cs.open')}</span>
                </td>
                <td className="mono-num" style={{ whiteSpace: 'nowrap' }}>
                  <span data-testid="cs-list-progress">
                    {item.decided} / {item.toDecide}
                  </span>
                </td>
                <td style={{ whiteSpace: 'nowrap' }}>{item.createdByName}</td>
                <td style={{ whiteSpace: 'nowrap' }}>{item.createdAt ? formatDateTime(item.createdAt, locale) : ''}</td>
                <td style={{ whiteSpace: 'nowrap' }}>{item.finalizedAt ? formatDateTime(item.finalizedAt, locale) : '—'}</td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  <Link className="button sm" data-testid="cs-list-open" href={openHref(item)}>
                    {t('cs.list.open')}
                  </Link>
                </td>
              </tr>
            ))}
            {result.docs.length === 0 && (
              <tr>
                <td className="muted" colSpan={8} style={{ padding: 24, textAlign: 'center' }}>
                  {result.totalDocs === 0 ? t('cs.list.empty') : t('rq.empty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </ResizableTable>
      <ListPager basePath="/bom/compare/sessions" limit={COMPARE_SESSIONS_PAGE_SIZE} page={result.page} params={{ kind: params.kind, status: params.status }} totalDocs={result.totalDocs} />
    </>
  )
}
