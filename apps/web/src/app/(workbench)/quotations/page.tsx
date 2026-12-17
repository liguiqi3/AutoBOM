import Link from 'next/link'

import { PageTitle } from '@/components/AppShell'
import { ListPager } from '@/components/ListPager'
import { ResizableTable } from '@/components/ResizableTable'
import { StatusBadge } from '@/components/StatusBadge'
import { can } from '@/lib/access/policy'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getT } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { formatDateTime } from '@/lib/utils/datetime'
import type { PaginationQuery } from '@/lib/utils/pagination'
import { ADMIN_ROUTES } from '@/lib/adminRoutes'
import { formatMoney, QUOTE_STATUSES } from '@/modules/quotation/client'
import { listQuotableBoms, listQuotations, quotationKpi } from '@/modules/quotation'

import { QuotationBatchPanel } from './QuotationBatchPanel'

// 报价单列表（平台蓝图 4.11、阶段 9）：从匹配完成的 BOM 生成报价单——按价格表与汇率算成本、加价与税，
// 汇总毛利与降本空间；一份 BOM 一份草稿，支持批量。页面在服务端渲染，数据出自 quotation 模块（数据范围随当前账号生效）
export const dynamic = 'force-dynamic'

export default async function QuotationsPage({ searchParams }: { searchParams: Promise<PaginationQuery> }) {
  const params = await searchParams
  const user = await requireAuthenticatedUser()
  const { locale, t } = await getT()

  // 成本与毛利是敏感数据：没有「报价单：查看」权限点的账号侧边栏里没有这个入口；直接输入地址时说明原因
  if (!can(user, 'quotes.read')) {
    return (
      <>
        <PageTitle title={t('page.quotations.title')} description={t('page.quotations.desc')} />
        <section className="card">
          <h2>{t('qt.noPermissionTitle')}</h2>
          <p className="muted">{t('qt.noPermission')}</p>
          <p>
            <Link className="button" href="/dashboard">
              {t('common.backWorkbench')}
            </Link>
          </p>
        </section>
      </>
    )
  }

  const canCreate = can(user, 'quotes.create')
  const payload = await getPayloadClient()
  const runId = typeof params.run === 'string' ? params.run : ''
  const [list, kpi, customers, candidates] = await Promise.all([
    listQuotations(payload, { user, params }),
    quotationKpi(payload, user),
    payload
      .find({ collection: 'customers', user, overrideAccess: false, where: { status: { equals: 'active' } }, sort: 'name', limit: 200, depth: 0 })
      .catch(() => ({ docs: [] as { id: string; name: string }[] })),
    canCreate && !runId ? listQuotableBoms(payload, { user, limit: 60 }) : [],
  ])

  const money = (amount: number, currency: string) => `${currency} ${formatMoney(amount)}`
  const monthTotals = Object.entries(kpi.monthTotals)
    .map(([currency, amount]) => money(amount ?? 0, currency))
    .join(' · ')

  return (
    <>
      <PageTitle
        action={
          can(user, 'prices.read') ? (
            <Link className="button" href={ADMIN_ROUTES.exchangeRates}>
              {t('qt.exchangeRates')} →
            </Link>
          ) : undefined
        }
        description={t('page.quotations.desc')}
        title={t('page.quotations.title')}
      />

      <div className="metric-grid">
        <div className="card">
          <span className="muted">{t('qt.kpi.drafts')}</span>
          <div className="metric-value">
            <Link href="/quotations?status=draft">{kpi.drafts}</Link>
          </div>
        </div>
        <div className="card">
          <span className="muted">{t('qt.kpi.issued')}</span>
          <div className="metric-value">
            <Link href="/quotations?status=issued">{kpi.issued}</Link>
          </div>
        </div>
        <div className="card">
          <span className="muted">{t('qt.kpi.month')}</span>
          <div className="metric-value" style={{ fontSize: 20 }}>{monthTotals || '—'}</div>
        </div>
        <div className="card">
          <span className="muted">{t('qt.kpi.savings')}</span>
          <div className="metric-value" style={{ fontSize: 20 }}>{formatMoney(kpi.monthSavings)}</div>
        </div>
      </div>

      {canCreate && <QuotationBatchPanel candidates={candidates} initialRunId={runId} />}

      <form className="filter-bar" method="get">
        <div className="field">
          <label htmlFor="qt-filter-status">{t('run.col.status')}</label>
          <select defaultValue={list.filters.status} id="qt-filter-status" name="status">
            <option value="">{t('common.all')}</option>
            {QUOTE_STATUSES.map((status) => (
              <option key={status} value={status}>{t(`status.${status}`)}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="qt-filter-customer">{t('run.col.customer')}</label>
          <select defaultValue={list.filters.customer} id="qt-filter-customer" name="customer">
            <option value="">{t('run.allCustomers')}</option>
            {customers.docs.map((customer) => (
              <option key={customer.id} value={customer.id}>{customer.name}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="qt-filter-q">{t('qt.filter.q')}</label>
          <input defaultValue={list.filters.q} id="qt-filter-q" name="q" placeholder={t('qt.filter.qPlaceholder')} />
        </div>
        <div className="field">
          <label htmlFor="qt-filter-from">{t('qt.filter.from')}</label>
          <input defaultValue={list.filters.from} id="qt-filter-from" name="from" type="date" />
        </div>
        <div className="field">
          <label htmlFor="qt-filter-to">{t('qt.filter.to')}</label>
          <input defaultValue={list.filters.to} id="qt-filter-to" name="to" type="date" />
        </div>
        <button type="submit">{t('common.filter')}</button>
        <Link className="button" href="/quotations">{t('common.reset')}</Link>
      </form>

      <ResizableTable storageKey="quotations.list">
        <table>
          <thead>
            <tr>
              <th>{t('qt.col.quoteNo')}</th>
              <th>{t('field.customer')}</th>
              <th>{t('qt.col.bom')}</th>
              <th>{t('run.col.status')}</th>
              <th>{t('qt.col.items')}</th>
              <th title={t('qt.col.noPriceHint')}>{t('qt.col.noPrice')}</th>
              <th>{t('qt.col.total')}</th>
              <th>{t('qt.col.margin')}</th>
              <th>{t('qt.col.validUntil')}</th>
              <th>{t('qt.col.createdAt')}</th>
            </tr>
          </thead>
          <tbody>
            {list.items.map((item) => (
              <tr key={item.id}>
                <td style={{ whiteSpace: 'nowrap' }}>
                  <Link href={`/quotations/${item.id}`}>{item.quoteNo}</Link>
                </td>
                <td>{item.customerName}</td>
                <td style={{ maxWidth: 280 }} title={`${item.bomLabel}${item.project ? ` · ${item.project}` : ''}`}>
                  <Link href={`/bom/${item.bomFileId}`}>{item.bomLabel}</Link>
                  {item.project && <span className="muted" style={{ display: 'block', fontSize: 11 }}>{item.project}</span>}
                </td>
                <td><StatusBadge value={item.status} /></td>
                <td className="mono-num">{item.itemCount}</td>
                <td className="mono-num" style={item.noPriceCount > 0 ? { color: 'var(--warn)', fontWeight: 650 } : undefined}>{item.noPriceCount || '—'}</td>
                <td className="mono-num" style={{ textAlign: 'right' }}>{money(item.totalAmount, item.currency)}</td>
                <td className="mono-num">{formatMoney(item.marginPct)}%</td>
                <td className="mono-num">{item.validUntil || '—'}</td>
                <td className="mono-num">{formatDateTime(item.createdAt, locale)}</td>
              </tr>
            ))}
            {list.items.length === 0 && (
              <tr>
                <td className="muted" colSpan={10} style={{ padding: 24, textAlign: 'center' }}>{t('qt.empty')}</td>
              </tr>
            )}
          </tbody>
        </table>
      </ResizableTable>

      <ListPager basePath="/quotations" limit={list.limit} page={list.page} params={params} totalDocs={list.totalDocs} />
    </>
  )
}
