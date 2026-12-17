import { notFound } from 'next/navigation'

import { PageTitle } from '@/components/AppShell'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getT } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { listExportTemplates } from '@/modules/bom'
import { loadReviewWorkbench } from '@/modules/review'
import { ReviewWorkbench } from './ReviewWorkbench'

export const dynamic = 'force-dynamic'

// 复核台（平台蓝图 9.4、阶段 3-3）：在一份 BOM 上逐行处理——左边是行列表，右边是选中行的字段与候选，全键盘操作。
// 从复核队列与 BOM 详情页进入。查询参数与列表一致：view=open|all|substitutes（替代料）|tied（并列）、q、page、limit
export default async function ReviewWorkbenchPage({
  params,
  searchParams,
}: {
  params: Promise<{ bomId: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { bomId } = await params
  const query = await searchParams
  const user = await requireAuthenticatedUser()
  const { t } = await getT()
  const text = (value: string | string[] | undefined) => (typeof value === 'string' ? value : '')
  // 客户范围之外的 BOM 与不存在的 BOM 一律返回 404，避免越权探测
  // 通知里的链接带 ?row=<行 ID>：直接选中那一行。那一行多半已经不在待处理里了，没指定视图时按「全部」打开
  const focusRowId = text(query.row).slice(0, 64)
  const data = await loadReviewWorkbench(bomId, user, {
    view: text(query.view) || (focusRowId ? 'all' : ''),
    q: text(query.q).slice(0, 120),
    page: Number(text(query.page)) || 1,
    limit: Number(text(query.limit)) || undefined,
  }).catch(() => null)
  if (!data) notFound()

  const exportTemplates = data.bomFile.customerId
    ? await listExportTemplates(await getPayloadClient(), user, { customerId: data.bomFile.customerId, status: 'active' }).catch(() => [])
    : []

  return (
    <>
      <PageTitle title={t('rw.title')} description={t('rw.desc')} />
      <ReviewWorkbench data={data} exportTemplates={exportTemplates} focusRowId={focusRowId || undefined} params={query} />
    </>
  )
}
