import Link from 'next/link'

import { PageTitle } from '@/components/AppShell'
import { ListPager } from '@/components/ListPager'
import { ResizableTable } from '@/components/ResizableTable'
import { ReviewActions } from '@/components/ReviewActions'
import { StatusBadge } from '@/components/StatusBadge'
import { getT } from '@/i18n/server'
import { can } from '@/lib/access/policy'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getPayloadClient } from '@/lib/payload'
import { formatDateTime } from '@/lib/utils/datetime'
import type { PaginationQuery } from '@/lib/utils/pagination'
import { listReviewAssigneesByCustomer, loadReviewQueue, type ReviewPriority, type ReviewState } from '@/modules/review'

// 复核队列（平台蓝图第 9 节、阶段 3-1）：匹配完成的 BOM 在这里按队列推进人工复核。
// 页面在服务端渲染，数据出自 review 模块（数据范围随当前账号生效）；领取 / 分派 / 分诊在行内操作，成功后刷新
export const dynamic = 'force-dynamic'

const dueFilters = ['overdue', 'soon', 'none'] as const
const sortKeys = ['due', 'priority', 'open', 'created'] as const
  const statuses = ['open', 'completed'] as const

export default async function ReviewQueuePage({ searchParams }: { searchParams: Promise<PaginationQuery> }) {
  const params = await searchParams
  const user = await requireAuthenticatedUser()
  const { locale, t } = await getT()

  // 没有查看 BOM 权限点的账号侧边栏里没有这个入口；直接输入地址时说明原因，而不是显示一张空表
  if (!can(user, 'bom.read')) {
    return (
      <>
        <PageTitle title={t('page.reviewQueue.title')} description={t('page.reviewQueue.desc')} />
        <section className="card">
          <h2>{t('rq.noPermissionTitle')}</h2>
          <p className="muted">{t('rq.noPermission')}</p>
          <p>
            <Link className="button" href="/dashboard">
              {t('common.backWorkbench')}
            </Link>
          </p>
        </section>
      </>
    )
  }

  const canClaim = can(user, 'review.claim')
  const canAssign = can(user, 'review.assign')
  const canTriage = can(user, 'review.triage')
  // 「待审批」的筛选只给有「复核：四眼审批」权限点的人（四眼审批，阶段 3-5）
  const canApprove = can(user, 'review.approve')
  const payload = await getPayloadClient()
  // 客户与项目筛选项按当前用户的访问控制过滤：普通用户只有自己客户范围内的客户与项目
  const [queue, customers, projects] = await Promise.all([
    loadReviewQueue(user, params),
    payload
      .find({ collection: 'customers', user, overrideAccess: false, where: { status: { equals: 'active' } }, sort: 'name', limit: 200, depth: 0 })
      .catch(() => ({ docs: [] as { id: string; name: string }[] })),
    payload
      .find({ collection: 'projects', user, overrideAccess: false, sort: 'name', limit: 200, depth: 0 })
      .catch(() => ({ docs: [] as { id: string; name: string; code?: string }[] })),
  ])
  // 分派时的候选人按客户区分（能不能访问某个客户因人而异）：一次取齐当前页涉及的客户
  const assigneesByCustomer = canAssign
    ? await listReviewAssigneesByCustomer(payload, { user, customerIds: queue.items.map((item) => item.customerId) })
    : {}

  const { kpi, filters } = queue
  const danger = { color: 'var(--danger)', fontWeight: 650 } as const
  const kpiCards = [
    { label: t('rq.kpi.open'), value: kpi.open, href: '/review', alert: false },
    { label: t('rq.kpi.overdue'), value: kpi.overdue, href: '/review?due=overdue', alert: kpi.overdue > 0 },
    { label: t('rq.kpi.unclaimed'), value: kpi.unclaimed, href: '/review?assignee=unclaimed', alert: false },
    { label: t('rq.kpi.mine'), value: kpi.mine, href: '/review?assignee=mine', alert: false },
    { label: t('rq.kpi.dueSoon'), value: kpi.dueSoon, href: '/review?due=soon', alert: false },
    { label: t('rq.kpi.completedWeek'), value: kpi.completedThisWeek, href: '/review?status=completed', alert: false },
    // 等我审批的 BOM（四眼审批，阶段 3-5）：只给有「复核：四眼审批」权限点的人看
    ...(canApprove ? [{ label: t('rq.kpi.pendingApproval'), value: kpi.pendingApproval, href: '/review?status=approval', alert: kpi.pendingApproval > 0 }] : []),
  ]
  // 负责人筛选项：工作量看板里的每个人；当前页里出现、但看板上没有的名字也补进来，免得筛选后下拉里显示不出选的是谁
  const assigneeOptions = new Map<string, string>(queue.workload.filter((entry) => entry.assigneeId).map((entry) => [entry.assigneeId, entry.assigneeName]))
  for (const item of queue.items) if (item.assigneeId && !assigneeOptions.has(item.assigneeId)) assigneeOptions.set(item.assigneeId, item.assigneeName)

  return (
    <>
      <PageTitle title={t('page.reviewQueue.title')} description={t('page.reviewQueue.desc')} />

      <div className="metric-grid">
        {kpiCards.map((card) => (
          <div className="card" key={card.label}>
            <span className="muted">{card.label}</span>
            <div className="metric-value" style={card.alert ? danger : undefined}>
              <Link href={card.href}>{card.value}</Link>
            </div>
          </div>
        ))}
      </div>

      {/* 工作量：按负责人汇总当前数据范围内的待处理 BOM。未领取的单列一行 */}
      <section className="panel" style={{ marginBottom: 13 }}>
        <h3>{t('rq.workload.title')}</h3>
        <p className="muted" style={{ fontSize: 12, margin: '0 0 8px' }}>{t('rq.workload.desc')}</p>
        <ResizableTable storageKey="review.queue">
          <table>
            <thead>
              <tr>
                <th>{t('rq.col.assignee')}</th>
                <th>{t('rq.col.open')}</th>
                <th>{t('rq.col.overdue')}</th>
                <th>{t('rq.col.important')}</th>
                <th>{t('rq.col.openRows')}</th>
                <th>{t('rq.col.completedWeek')}</th>
              </tr>
            </thead>
            <tbody>
              {queue.workload.map((entry) => (
                <tr key={entry.assigneeId || 'unclaimed'}>
                  <td>
                    {entry.assigneeId ? (
                      <Link href={`/review?assignee=${entry.assigneeId}`}>{entry.assigneeName}</Link>
                    ) : (
                      <Link href="/review?assignee=unclaimed">{t('rq.unclaimed')}</Link>
                    )}
                  </td>
                  <td className="mono-num">{entry.open}</td>
                  <td className="mono-num" style={entry.overdue > 0 ? danger : undefined}>{entry.overdue}</td>
                  <td className="mono-num">{entry.important}</td>
                  <td className="mono-num">{entry.openRows}</td>
                  <td className="mono-num">{entry.completedThisWeek}</td>
                </tr>
              ))}
              {queue.workload.length === 0 && (
                <tr>
                  <td className="muted" colSpan={6} style={{ padding: 16, textAlign: 'center' }}>{t('rq.workload.empty')}</td>
                </tr>
              )}
            </tbody>
          </table>
        </ResizableTable>
      </section>

      <form className="filter-bar" method="get">
        <div className="field">
          <label htmlFor="rq-filter-status">{t('run.col.status')}</label>
          <select defaultValue={filters.status} id="rq-filter-status" name="status">
            {[...statuses, ...(canApprove ? ['approval' as const] : [])].map((status) => (
              <option key={status} value={status}>{t(`rq.status.${status}`)}</option>
            ))}
            <option value="all">{t('common.all')}</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="rq-filter-customer">{t('run.col.customer')}</label>
          <select defaultValue={filters.customer} id="rq-filter-customer" name="customer">
            <option value="">{t('run.allCustomers')}</option>
            {customers.docs.map((customer) => (
              <option key={customer.id} value={customer.id}>{customer.name}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="rq-filter-priority">{t('regex.col.priority')}</label>
          <select defaultValue={filters.priority} id="rq-filter-priority" name="priority">
            <option value="">{t('common.all')}</option>
            {(['normal', 'high', 'urgent'] satisfies ReviewPriority[]).map((priority) => (
              <option key={priority} value={priority}>{t(`status.${priority}`)}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="rq-filter-assignee">{t('rq.col.assignee')}</label>
          <select defaultValue={filters.assignee} id="rq-filter-assignee" name="assignee">
            <option value="all">{t('common.all')}</option>
            <option value="mine">{t('rq.assignee.mine')}</option>
            <option value="unclaimed">{t('rq.unclaimed')}</option>
            {[...assigneeOptions].map(([id, name]) => (
              <option key={id} value={id}>{name}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="rq-filter-due">{t('rq.col.due')}</label>
          <select defaultValue={filters.due} id="rq-filter-due" name="due">
            <option value="all">{t('common.all')}</option>
            {dueFilters.map((due) => (
              <option key={due} value={due}>{t(`rq.due.${due}`)}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="rq-filter-project-id">{t('rq.col.project')}</label>
          <select defaultValue={filters.projectId} id="rq-filter-project-id" name="projectId">
            <option value="">{t('rq.filter.projectSelect')}</option>
            {projects.docs.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}{project.code ? ` (${project.code})` : ''}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="rq-filter-project">{t('rq.col.project')} ({t('prj.filter.q')})</label>
          <input defaultValue={filters.project} id="rq-filter-project" name="project" />
        </div>
        <div className="field">
          <label htmlFor="rq-filter-q">{t('rq.filter.q')}</label>
          <input defaultValue={filters.q} id="rq-filter-q" name="q" placeholder={t('rq.filter.qPlaceholder')} />
        </div>
        <div className="field">
          <label htmlFor="rq-filter-sort">{t('rq.filter.sort')}</label>
          <select defaultValue={filters.sort} id="rq-filter-sort" name="sort">
            {sortKeys.map((sort) => (
              <option key={sort} value={sort}>{t(`rq.sort.${sort}`)}</option>
            ))}
          </select>
        </div>
        <button type="submit">{t('common.filter')}</button>
        <Link className="button" href="/review">{t('common.reset')}</Link>
      </form>

      <ResizableTable storageKey="review.mine">
        <table>
          <thead>
            <tr>
              <th>{t('run.col.bom')}</th>
              <th>{t('field.customer')}</th>
              <th>{t('rq.col.project')}</th>
              <th>{t('regex.col.priority')}</th>
              <th>{t('rq.col.due')}</th>
              <th>{t('rq.col.assignee')}</th>
              <th>{t('rq.col.progress')}</th>
              <th title={t('rq.openHint')}>{t('rq.col.openRows')}</th>
              <th title={t('rq.approvalHint')}>{t('rq.col.approval')}</th>
              <th>{t('field.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {queue.items.map((item) => {
              // 进度 = 已有结论的行 / 全部行；待处理行是其中还没结论的那部分
              const done = item.totalRows - item.openRows
              const percentDone = item.totalRows > 0 ? Math.round((done / item.totalRows) * 100) : 0
              const review: ReviewState = {
                priority: item.priority,
                dueAt: item.dueAt,
                projectId: item.projectId,
                projectName: item.projectName,
                assigneeId: item.assigneeId,
                assigneeName: item.assigneeName,
                assignedAt: item.assignedAt,
                completedAt: item.completedAt,
              }
              return (
                <tr key={item.id}>
                  <td style={{ maxWidth: 260 }} title={item.versionLabel}>
                    <Link href={`/bom/${item.id}`}>{item.versionLabel}</Link>
                  </td>
                  <td>{item.customerName || '—'}</td>
                  <td title={item.projectName || undefined}>
                    {item.projectId ? (
                      <Link href={`/projects/${item.projectId}`}>{item.projectName || item.projectId}</Link>
                    ) : (
                      item.projectName || <span className="muted">—</span>
                    )}
                  </td>
                  <td><StatusBadge value={item.priority} /></td>
                  <td>
                    {item.completedAt ? (
                      // 已完成的看完成时间；截止时间留在悬停提示里
                      <span className="muted" title={item.dueAt ? `${t('rq.col.due')} ${formatDateTime(item.dueAt, locale)}` : undefined}>
                        {t('rq.completedAt').replace('{time}', formatDateTime(item.completedAt, locale))}
                      </span>
                    ) : item.dueAt ? (
                      <>
                        {item.overdue && <strong style={danger}>{t('rq.overdue')} </strong>}
                        {formatDateTime(item.dueAt, locale)}
                      </>
                    ) : (
                      <span className="muted">{t('rq.noDue')}</span>
                    )}
                  </td>
                  <td>
                    {item.assigneeName || <span className="muted">{t('rq.unclaimed')}</span>}
                    {item.assignedAt && !item.completedAt && (
                      <span className="muted" style={{ display: 'block', fontSize: 11 }}>
                        {t('rq.assignedAt').replace('{time}', formatDateTime(item.assignedAt, locale))}
                      </span>
                    )}
                  </td>
                  <td title={t('rq.progressHint').replace('{done}', String(done)).replace('{total}', String(item.totalRows)).replace('{needs}', String(item.needsReviewRows))}>
                    <span className="rq-progress">
                      <span className="rq-progress-bar">
                        <span style={{ width: `${percentDone}%` }} />
                      </span>
                      <span className="mono-num">{done}/{item.totalRows}</span>
                    </span>
                  </td>
                  <td className="mono-num" style={item.overdue ? danger : undefined}>
                    {item.openRows}
                    {/* 客户要求替代料重点复核：待处理行里首选是替代料的有几行——排优先级时先看这些，点进复核台有「替代料」筛选 */}
                    {item.substitutePolicy === 'require_approval' && item.substituteRows > 0 && (
                      <span style={{ display: 'block', marginTop: 2 }}>
                        <span className="status warn" data-testid={`rq-substitute-${item.id}`} title={t('rq.substituteHint')}>
                          {t('rq.substitute').replace('{n}', String(item.substituteRows))}
                        </span>
                      </span>
                    )}
                  </td>
                  {/* 四眼审批（阶段 3-5）：客户不要求审批的显示「—」；要求的按状态显示，已通过的不作提醒 */}
                  <td>
                    {!item.approvalRequired ? (
                      <span className="muted">—</span>
                    ) : item.approvalStatus === 'approved' ? (
                      <span className="muted" title={t('rq.status.approval_approved')}>{t('rq.status.approval_approved')}</span>
                    ) : (
                      <StatusBadge value={`approval_${item.approvalStatus === 'not_required' ? 'needed' : item.approvalStatus}`} />
                    )}
                  </td>
                  <td style={{ maxWidth: 'none', overflow: 'visible', whiteSpace: 'nowrap' }}>
                    {/* 「打开」进复核台：在这份 BOM 上逐行处理（阶段 3-3）。BOM 名称的链接仍到详情页 */}
                    <Link className="button sm" href={`/review/${item.id}`} title={t('rw.title')}>
                      {t('rq.action.open')}
                    </Link>{' '}
                    <ReviewActions
                      assignees={assigneesByCustomer[item.customerId]}
                      bomFileId={item.id}
                      canAssign={canAssign}
                      canClaim={canClaim}
                      canTriage={canTriage}
                      currentUserId={String(user.id)}
                      state={review}
                    />
                  </td>
                </tr>
              )
            })}
            {queue.items.length === 0 && (
              <tr>
                <td className="muted" colSpan={10} style={{ padding: 24, textAlign: 'center' }}>
                  {filters.status === 'approval' ? t('rq.emptyApproval') : t('rq.empty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </ResizableTable>

      <ListPager basePath="/review" limit={queue.limit} page={queue.page} params={params} totalDocs={queue.total} />
    </>
  )
}
