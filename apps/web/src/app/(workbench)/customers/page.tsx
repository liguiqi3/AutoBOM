import Link from 'next/link'

import { PageTitle } from '@/components/AppShell'
import { can } from '@/lib/access/policy'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getT } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { listCustomers, type CustomerListResult } from '@/modules/customers'

import { CustomersPanel } from './CustomersPanel'

// 客户列表（清单第 208 节，数据自服务）：在工作台维护客户主档——搜索、筛选、新建、修改、删除，导入与导出 Excel。
// 列表在服务端取（按客户范围收窄），表单与导入导出走 /api/customers/manage、/api/customers/export、/api/customers/import；
// 客户的偏好（导出模板、匹配方案、替代料策略等）仍在「项目与客户偏好」里维护
export const dynamic = 'force-dynamic'

export default async function CustomersPage() {
  const user = await requireAuthenticatedUser()
  const { t } = await getT()

  if (!can(user, 'customers.read')) {
    return (
      <>
        <PageTitle title={t('page.customers.title')} />
        <section className="card">
          <p className="muted">{t('cust.noPermission')}</p>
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
  const initial: CustomerListResult = await listCustomers(payload, user, { page: 1, limit: 20 }).catch(() => ({
    customers: [],
    pagination: { page: 1, limit: 20, totalDocs: 0, totalPages: 0 },
  }))
  const canWrite = can(user, 'customers.write')

  return (
    <>
      <PageTitle description={t('page.customers.desc')} title={t('page.customers.title')} />
      <CustomersPanel canImport={canWrite && can(user, 'jobs.import')} canWrite={canWrite} initial={initial} templateHref="/api/admin/imports/template?type=customer_import" />
    </>
  )
}
