import { notFound } from 'next/navigation'

import { PageTitle } from '@/components/AppShell'
import { can } from '@/lib/access/policy'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getT } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { loadQuotationCompare, loadQuotationFor } from '@/modules/quotation'

import { QuotationDetail } from './QuotationDetail'

// 报价单详情（阶段 9）：表头信息与合计、明细、成本汇总、缺价与降本建议、汇率与价格来源、计价记录、操作记录。
// 数据按当前账号的访问控制读：没有权限点 403（页面入口处已拦），范围外或不存在的 404。
// 操作栏按权限点给：重新计价要「创建与计价」，发布与结论要「发布」；导出只要能看这份报价单。
// 地址栏上的 tab=compare 打开「计价记录」页签，from 与 to 是对比的两次（第几次）；其它的页签不在地址栏上
export const dynamic = 'force-dynamic'

const runNoOf = (value: unknown): number | undefined => {
  const parsed = Number(value)
  return value !== undefined && value !== '' && Number.isInteger(parsed) && parsed > 0 ? parsed : undefined
}

export default async function QuotationDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ tab?: string; from?: string; to?: string }>
}) {
  const { id } = await params
  const query = await searchParams
  const user = await requireAuthenticatedUser()
  const { t } = await getT()
  const payload = await getPayloadClient()
  const quotation = await loadQuotationFor(payload, id, user).catch(() => null)
  if (!quotation) notFound()

  // 这份报价单的操作记录：生成、重新计价、发布、结果、导出。能看报价单的人就能看它的来龙去脉
  const logs = await payload.find({
    collection: 'audit-logs',
    where: { and: [{ targetType: { equals: 'quotations' } }, { targetId: { equals: id } }] },
    sort: '-createdAt',
    limit: 100,
    depth: 1,
    overrideAccess: true,
  })

  // 计价记录：只在这个页签上读（两份明细快照不小）。地址栏上的两端给错了（没有这一次、或就是同一次）时退回默认的对比：最近的一次对它上一次
  const loadCompare = (from?: number, to?: number) => loadQuotationCompare(payload, { id, user, from, to })
  const compare = query.tab === 'compare' ? await loadCompare(runNoOf(query.from), runNoOf(query.to)).catch(() => loadCompare()) : null

  return (
    <>
      <PageTitle title={quotation.quoteNo} description={t('page.quotations.title')} />
      <QuotationDetail
        canCreate={can(user, 'quotes.create')}
        canIssue={can(user, 'quotes.issue')}
        compare={compare}
        initialTab={query.tab ?? ''}
        logs={logs.docs.map((log) => ({
          id: String(log.id),
          action: log.action,
          actorName: (log.actor as { username?: string; email?: string } | undefined)?.username || (log.actor as { email?: string } | undefined)?.email || '',
          createdAt: log.createdAt,
          afterData: (log.afterData && typeof log.afterData === 'object' ? log.afterData : null) as Record<string, unknown> | null,
        }))}
        quotation={JSON.parse(JSON.stringify(quotation))}
      />
    </>
  )
}
