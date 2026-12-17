import Link from 'next/link'

import { PageTitle } from '@/components/AppShell'
import { ListPager } from '@/components/ListPager'
import { ResizableTable } from '@/components/ResizableTable'
import { StatusBadge } from '@/components/StatusBadge'
import { getT } from '@/i18n/server'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getPayloadClient } from '@/lib/payload'
import { parsePagination } from '@/lib/utils/pagination'
import { formatDateTime } from '@/lib/utils/datetime'
import type { RuleVersion, User } from '@/payload-types'
import type { Where } from 'payload'

export const dynamic = 'force-dynamic'

const statuses = ['completed', 'failed', 'running', 'queued', 'cancelled']

type Named = { id: string; name: string }
// 列表用到的运行字段；关系字段在无权读取时是裸 ID，统一按 unknown 处理
type RunRow = {
  bomFile?: unknown
  createdAt: string
  customer?: unknown
  durationMs?: number | null
  id: string
  ruleVersion?: unknown
  stats?: { pendingRows?: number; successRate?: number } | null
  status: string
  triggeredBy?: unknown
}

// 关系字段展开后是对象；没有读取权限时保持为裸 ID
const asRecord = (value: unknown): Record<string, unknown> | null => (value && typeof value === 'object' ? (value as Record<string, unknown>) : null)


export default async function MatchingRunsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const params = await searchParams
  const { page, limit } = parsePagination(params, 20)
  const status = typeof params.status === 'string' && params.status ? params.status : ''
  const ruleVersion = typeof params.ruleVersion === 'string' ? params.ruleVersion.trim() : ''
  const customerId = typeof params.customer === 'string' && params.customer ? params.customer : ''

  const user = await requireAuthenticatedUser()
  const { t, locale } = await getT()
  const payload = await getPayloadClient()

  let ruleVersionIds: string[] | null = null
  if (ruleVersion) {
    const versions = await payload
      .find({
        collection: 'rule-versions',
        user,
        where: { versionCode: { contains: ruleVersion } },
        limit: 20,
        overrideAccess: true,
      })
      .catch(() => ({ docs: [] as { id: string }[] }))
    ruleVersionIds = versions.docs.map((v) => v.id)
  }

  const clauses: Where[] = []
  if (status) clauses.push({ status: { equals: status } })
  if (ruleVersionIds) clauses.push({ ruleVersion: { in: ruleVersionIds } })
  if (customerId) clauses.push({ customer: { equals: customerId } })
  const where: Where = clauses.length > 0 ? { and: clauses } : {}
  const [runs, customers] = await Promise.all([
    // 必须显式 overrideAccess: false：Local API 默认绕过访问控制，此前普通用户在列表里能看到所有客户的运行
    payload
      .find({ collection: 'matching-runs', user, overrideAccess: false, where, sort: '-createdAt', depth: 1, limit, page })
      .catch(() => ({ docs: [] as RunRow[], totalDocs: 0, totalPages: 1 })),
    // 客户筛选项按当前用户的访问控制过滤：普通用户只有自己客户范围内的客户
    payload
      .find({ collection: 'customers', user, overrideAccess: false, where: { status: { equals: 'active' } }, sort: 'name', limit: 200 })
      .catch(() => ({ docs: [] as Named[] })),
  ])
  const runRows = runs.docs as RunRow[]
  const customerNameById = new Map<string, string>((customers.docs as Named[]).map((customer) => [String(customer.id), customer.name]))

  // 规则版本与触发人：普通用户无权读这两个集合，运行按权限展开后这两列是裸 ID。
  // 列表上的运行已经过授权，这里只补展示用的版本号与邮箱
  const relationIdOf = (value: unknown) => (value && typeof value === 'object' ? String((value as { id: unknown }).id) : value ? String(value) : '')
  const unique = (values: string[]) => [...new Set(values.filter(Boolean))]
  const ruleIds = unique(runRows.map((run) => relationIdOf(run.ruleVersion)))
  const userIds = unique(runRows.map((run) => relationIdOf(run.triggeredBy)))
  const [rules, accounts] = await Promise.all([
    ruleIds.length > 0
      ? payload.find({ collection: 'rule-versions', where: { id: { in: ruleIds } }, limit: 100, depth: 0, overrideAccess: true, select: { versionCode: true } }).catch(() => ({ docs: [] as RuleVersion[] }))
      : Promise.resolve({ docs: [] as RuleVersion[] }),
    userIds.length > 0
      ? payload.find({ collection: 'users', where: { id: { in: userIds } }, limit: 100, depth: 0, overrideAccess: true, select: { email: true } }).catch(() => ({ docs: [] as User[] }))
      : Promise.resolve({ docs: [] as User[] }),
  ])
  const ruleCodeById = new Map<string, string>(rules.docs.map((rule) => [String(rule.id), rule.versionCode]))
  const emailById = new Map<string, string>(accounts.docs.map((account) => [String(account.id), account.email || '']))


  return (
    <>
      <PageTitle title={t('page.matchingRuns.title')} description={t('run.desc')} />

      <form className="filter-bar">
        <div className="field">
          <label htmlFor="filter-status">{t('run.col.status')}</label>
          <select defaultValue={status} id="filter-status" name="status">
            <option value="">{t('run.allStatus')}</option>
            {statuses.map((item) => (
              <option key={item} value={item}>{t(`status.${item}`)}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="filter-rule">{t('run.col.rule')}</label>
          <input defaultValue={ruleVersion} id="filter-rule" name="ruleVersion" placeholder={t('run.rulePlaceholder')} />
        </div>
        <div className="field">
          <label htmlFor="filter-customer">{t('run.col.customer')}</label>
          <select defaultValue={customerId} id="filter-customer" name="customer">
            <option value="">{t('run.allCustomers')}</option>
            {(customers.docs as Named[]).map((customer) => (
              <option key={customer.id} value={customer.id}>{customer.name}</option>
            ))}
          </select>
        </div>
        <button type="submit">{t('common.filter')}</button>
      </form>

      <ResizableTable storageKey="matching-runs.list">
        <table>
          <thead><tr><th>{t('run.col.id')}</th><th className="run-bom-col">{t('run.col.bom')}</th><th className="run-optional-col">{t('run.col.customer')}</th><th>{t('run.col.rule')}</th><th>{t('run.col.status')}</th><th>{t('run.col.duration')}</th><th>{t('run.col.rate')}</th><th>{t('run.col.pending')}</th><th className="run-trigger-col">{t('run.col.trigger')}</th><th>{t('run.col.time')}</th></tr></thead>
          <tbody>
            {runRows.map((run) => {
              const bom = asRecord(run.bomFile)
              const bomId = bom ? String(bom.id) : ''
              const bomLabel = bom ? String(bom.versionLabel || '') : ''
              // 客户：运行上可读时已展开，否则用客户筛选项里的名称
              const runCustomer = asRecord(run.customer)
              const customer = runCustomer?.name ? String(runCustomer.name) : customerNameById.get(relationIdOf(run.customer))
              const trigger = emailById.get(relationIdOf(run.triggeredBy)) || '-'
              const rate = typeof run.stats?.successRate === 'number' ? Math.round(run.stats.successRate * 100) + '%' : '—'
              return (
                <tr key={run.id}>
                  <td className="mono"><Link href={`/matching-runs/${run.id}`}>{run.id.slice(0, 8)}…</Link></td>
                  <td className="run-bom-col" title={bomLabel}>{bomLabel ? <Link href={`/bom/${bomId}`}>{bomLabel}</Link> : '—'}</td>
                  <td className="run-optional-col">{customer || '—'}</td>
                  <td className="mono">{ruleCodeById.get(relationIdOf(run.ruleVersion)) || '—'}</td>
                  <td><StatusBadge value={run.status} /></td>
                  <td className="num">{run.durationMs ? (run.durationMs / 1000).toFixed(1) + 's' : '—'}</td>
                  <td className="num">{rate}</td>
                  <td className="num">{typeof run.stats?.pendingRows === 'number' ? run.stats.pendingRows : '—'}</td>
                  <td className="run-trigger-col" title={trigger}>{trigger}</td>
                  <td>{formatDateTime(run.createdAt, locale)}</td>
                </tr>
              )
            })}
            {runs.docs.length === 0 && <tr><td colSpan={10} className="muted" style={{ textAlign: 'center', padding: 24 }}>{t('run.empty')}</td></tr>}
          </tbody>
        </table>
      </ResizableTable>

      
      <ListPager params={params} page={page} totalDocs={runs.totalDocs} limit={limit} basePath="/matching-runs" />
    </>
  )
}
