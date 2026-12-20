import Link from 'next/link'

import { PageTitle } from '@/components/AppShell'
import { can } from '@/lib/access/policy'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getT } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { getActiveFeeList, listFeeCodeMaps, listFeeLists } from '@/modules/processingFee'

import { ProcessingFeeWorkbench } from './ProcessingFeeWorkbench'

// 加工费规则库（清单第 197 节）：版本化的规则（草稿 / 现行 / 归档）与「加工费用代码」的人工映射。
// 页面在服务端读数据（加工费模块的服务），操作走 Server Actions（actions.ts）。
// 没有「加工费：查看」权限点的账号侧边栏里没有入口；直接输入地址时说明原因
export const dynamic = 'force-dynamic'

export default async function ProcessingFeesPage() {
  const user = await requireAuthenticatedUser()
  const { t } = await getT()
  const payload = await getPayloadClient()

  if (!can(user, 'fees.read')) {
    return (
      <>
        <PageTitle title={t('page.processingFees.title')} description={t('page.processingFees.desc')} />
        <section className="card">
          <h2>{t('fee.noPermissionTitle')}</h2>
          <p className="muted">{t('fee.noPermission')}</p>
          <p>
            <Link className="button" href="/dashboard">
              {t('common.backWorkbench')}
            </Link>
          </p>
        </section>
      </>
    )
  }

  const canManage = can(user, 'fees.manage')
  const [lists, active, maps] = await Promise.all([
    listFeeLists(payload).catch(() => []),
    getActiveFeeList(payload).catch(() => null),
    listFeeCodeMaps(payload).catch(() => []),
  ])

  return (
    <>
      <PageTitle title={t('page.processingFees.title')} description={t('page.processingFees.desc')} />
      <ProcessingFeeWorkbench
        activeId={active?.id ?? null}
        activeRules={(active?.list.baseFees ?? []).map((rule) => ({ id: rule.id, processCategory: rule.processCategory, packageFamily: rule.packageFamily, feeCNY: rule.feeCNY }))}
        activeVersion={active?.list.version ?? null}
        canManage={canManage}
        lists={lists}
        maps={maps}
      />
    </>
  )
}
