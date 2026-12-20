import { notFound } from 'next/navigation'

import { PageTitle } from '@/components/AppShell'
import { can } from '@/lib/access/policy'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getT } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { listExportTemplates, loadBomDetail, loadBomLifecycle, loadBomSubBoms } from '@/modules/bom'
import { loadApprovalView, listReviewAssignees, type ReviewAssignee } from '@/modules/review'
import { listMatchingProfiles } from '@/modules/matching'
import { loadBomReuseSummary, type BomReuseSummary } from '@/modules/materials'
import { BomDetailWorkbench } from './BomDetailWorkbench'
import { BomExternalSyncBar, type ExternalConnectionOption, type ExternalLinkBadge } from './BomExternalSyncBar'
import { BomSubBomBar } from './BomSubBomBar'

export const dynamic = 'force-dynamic'

export default async function BomDetailPage({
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
  // 客户范围之外的 BOM 与不存在的 BOM 一律返回 404，避免越权探测
  const detail = await loadBomDetail(id, user, {
    page: Number(text(query.page)) || 1,
    limit: Number(text(query.limit)) || undefined,
    status: text(query.status),
    q: text(query.q).slice(0, 120),
    // 定位到某一行（真值表核对、仿真差异点过来时带的 ?row=）；这一行不属于这份 BOM 时按没给处理
    focusRowId: text(query.row).slice(0, 80) || undefined,
    // 按贴装层筛选与分组（清单第 193 节）：认不出的层号按没给处理
    layer: text(query.layer).slice(0, 8) || undefined,
    group: text(query.group) === 'layer' ? 'layer' : undefined,
  }).catch(() => null)
  if (!detail) notFound()

  // 复核队列里对这份 BOM 能做的操作按登录人的权限点显示。分派时的候选人按这份 BOM 的客户取；
  // 取不到（例如刚好没有这个权限点了）时只是不给分派入口，不影响页面
  const canAssign = can(user, 'review.assign')
  const payload = await getPayloadClient()
  const assignees: ReviewAssignee[] =
    canAssign && detail.bomFile.parseStatus === 'completed'
      ? await listReviewAssignees(payload, { user, customerId: detail.bomFile.customerId }).catch(() => [])
      : []
  // 四眼审批（阶段 3-5）：匹配完成的 BOM 才有审批；取不到时按「不要求审批」处理（不出审批条，导出入口照常）
  const approval =
    detail.bomFile.parseStatus === 'completed' ? await loadApprovalView(payload, id, user).catch(() => undefined) : undefined
  // 可用的自定义导出模板（该客户专属 + 全局启用模板）
  const exportTemplates =
    detail.bomFile.customerId
      ? await listExportTemplates(payload, user, { customerId: detail.bomFile.customerId, status: 'active' }).catch(() => [])
      : []
  // 生命周期与冻结（阶段 5 N5-03）
  const lifecycle = await loadBomLifecycle(payload, { bomFileId: id, user }).catch(() => undefined)
  // 多级 BOM（清单第 164 节）：引用了子 BOM 的行与设置的入口；取不到时只是不出这一栏
  const subBoms = await loadBomSubBoms(payload, { bomFileId: id, user }).catch(() => null)
  // 可用的匹配方案（该客户专属 + 全局启用方案）：重跑匹配时可以指定
  // 复用率（清单第 196 节，需求 R3）：服务端算好整句数字传下去；没有已确认物料的行时 reuseRate 为 null，指标条里不显示
  const reuse: BomReuseSummary | null = await loadBomReuseSummary(payload, id).catch(() => null)
  const [matchingProfiles, extConnectionsRes, extLinksRes] = await Promise.all([
    detail.bomFile.customerId
      ? listMatchingProfiles(payload, user, { customerId: detail.bomFile.customerId, status: 'active' }).catch(() => [])
      : Promise.resolve([]),
    payload
      .find({
        collection: 'integration-connections',
        where: { isActive: { equals: true } },
        limit: 20,
        depth: 0,
        overrideAccess: true,
      })
      .catch(() => ({ docs: [] })),
    payload
      .find({
        collection: 'external-links',
        where: { and: [{ localCollection: { equals: 'bom-files' } }, { localId: { equals: String(detail.bomFile.id) } }] },
        limit: 20,
        depth: 0,
        overrideAccess: true,
      })
      .catch(() => ({ docs: [] })),
  ])

  const externalConnections: ExternalConnectionOption[] = extConnectionsRes.docs
    .filter((c) => {
      const cid = typeof c.customer === 'object' && c.customer ? String(c.customer.id) : String(c.customer || '')
      return !cid || cid === detail.bomFile.customerId
    })
    .map((c) => ({
      id: String(c.id),
      name: c.name,
      type: c.type,
      mode: c.mode,
    }))

  const externalLinks: ExternalLinkBadge[] = extLinksRes.docs.map((l) => {
    const meta = l.metadata && typeof l.metadata === 'object' ? (l.metadata as { trigger?: unknown }) : null
    return {
      id: String(l.id),
      provider: l.provider,
      externalType: l.externalType,
      externalKey: l.externalKey,
      externalUrl: l.externalUrl || null,
      syncStatus: l.syncStatus,
      auto: meta?.trigger === 'auto',
    }
  })

  return (
    <>
      <PageTitle title={detail.bomFile.versionLabel || t('breadcrumb.bomDetail')} description={t('bom.detailDesc')} />
      {subBoms && (
        <BomSubBomBar
          bomFileId={String(detail.bomFile.id)}
          // 当前页上的行（已经引用了子 BOM 的标出来）：不输入关键字时下拉里就是它们，别的行在搜索框里按关键字找
          rowOptions={detail.rows.map((row) => ({
            id: row.id,
            rowNo: row.rowNo,
            sheet: typeof row.normalizedData.sourceSheet === 'string' ? row.normalizedData.sourceSheet : '',
            customerPartNumber: row.customerPartNumber,
            refdes: row.refdes,
            description: row.description,
            subBom: subBoms.rows.find((entry) => entry.rowId === row.id)?.subBom ?? null,
          }))}
          subBoms={subBoms}
        />
      )}
      <BomExternalSyncBar
        bomFileId={String(detail.bomFile.id)}
        canExport={can(user, 'bom.export')}
        connections={externalConnections}
        links={externalLinks}
      />
      <BomDetailWorkbench
        detail={detail}
        params={query}
        approval={approval}
        lifecycle={lifecycle}
        exportTemplates={exportTemplates}
        matchingProfiles={matchingProfiles}
        canExport={can(user, 'bom.export')}
        reuse={reuse}
        reviewControls={{
          canClaim: can(user, 'review.claim'),
          canAssign,
          canTriage: can(user, 'review.triage'),
          currentUserId: String(user.id),
          assignees,
        }}
        canImport={can(user, 'bom.import')}
        canQuote={can(user, 'quotes.create')}
      />
    </>
  )
}
