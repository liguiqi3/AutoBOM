import Link from 'next/link'
import type { Where } from 'payload'

import { PageTitle } from '@/components/AppShell'
import { ListPager } from '@/components/ListPager'
import { ADMIN_ROUTES } from '@/lib/adminRoutes'
import { accessibleCustomerIds, can } from '@/lib/access/policy'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getT } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { parsePagination } from '@/lib/utils/pagination'

import { MyRulesManager, type MyRuleRow } from './MyRulesManager'

export const dynamic = 'force-dynamic'

const text = (value: string | string[] | undefined) => (typeof value === 'string' ? value.trim() : '')

// 「我的正则规则」：登录人自己维护的参数算子，可指定适用客户。
// 管理员与物料工程师可以通过 ?owner= 查看并代为维护其他用户的规则；只读审计员只读
export default async function MyRulesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const params = await searchParams
  const { page, limit } = parsePagination(params, 100)
  const q = text(params.q)

  const user = await requireAuthenticatedUser()
  const staff = can(user, 'rules.write')
  // 管理人员可以查看任意用户的规则；其他人只看自己的
  const ownerId = staff && text(params.owner) ? text(params.owner) : String(user.id)

  const { t } = await getT()
  const payload = await getPayloadClient()

  const clauses: Where[] = [{ owner: { equals: ownerId } }]
  if (q) clauses.push({ or: [{ name: { contains: q } }, { pattern: { contains: q } }] })

  const [customerResult, ruleResult, userResult] = await Promise.all([
    // 可选的适用客户：管理人员是全部启用客户，其他人只有自己客户范围内的客户
    payload.find({
      collection: 'customers',
      where: staff ? { status: { equals: 'active' } } : { id: { in: accessibleCustomerIds(user) } },
      sort: 'name',
      limit: 500,
      depth: 0,
      overrideAccess: true,
    }),
    payload.find({ collection: 'user-regex-rules', where: { and: clauses }, sort: ['priority', 'name'], limit, page, depth: 1 }),
    staff
      ? payload.find({ collection: 'users', sort: 'email', limit: 500, depth: 0, overrideAccess: true })
      : Promise.resolve(null),
  ])

  const rows: MyRuleRow[] = ruleResult.docs.map((doc) => ({
    id: String(doc.id),
    name: doc.name,
    pattern: doc.pattern,
    flags: doc.flags || 'i',
    priority: doc.priority ?? 100,
    enabled: Boolean(doc.enabled),
    customers: (doc.applicableCustomers || []).map((item) =>
      typeof item === 'object' ? { id: String(item.id), name: item.name } : { id: String(item), name: String(item) },
    ),
  }))

  return (
    <>
      <PageTitle
        action={
          <Link className="button" href={ADMIN_ROUTES.regexPatterns}>
            {t('myRules.shared')}
          </Link>
        }
        description={t('page.myRules.desc')}
        title={t('page.myRules.title')}
      />
      <MyRulesManager
        canWrite={!!can(user, 'rules.personal')}
        customers={customerResult.docs.map((customer) => ({ id: String(customer.id), name: customer.name }))}
        ownerId={ownerId}
        rows={rows}
        scopeRestricted={!staff}
        totalDocs={ruleResult.totalDocs}
        users={(userResult?.docs || []).map((account) => ({ id: String(account.id), email: account.email || String(account.id) }))}
      />
      <ListPager basePath="/my-rules" limit={limit} page={page} params={params} totalDocs={ruleResult.totalDocs} />
    </>
  )
}
