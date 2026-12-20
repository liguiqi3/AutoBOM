import Link from 'next/link'

import { PageTitle } from '@/components/AppShell'
import { getT } from '@/i18n/server'
import { can } from '@/lib/access/policy'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getPayloadClient } from '@/lib/payload'
import { getBoardDetail } from '@/modules/solder'

import { SolderBoardWorkbench } from './SolderBoardWorkbench'

// 焊接板工作台（清单第 194 节）：服务端取好明细（BOM 行、进度、统计——不含 pcbdata 本体）交给客户端组件；
// 界面文字由客户端组件经词典取（它在 I18nProvider 里）。pcbdata 只在查看器路由按需读
export const dynamic = 'force-dynamic'

export default async function SolderBoardPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const user = await requireAuthenticatedUser()
  const { t } = await getT()

  if (!can(user, 'solder.read')) {
    return (
      <>
        <PageTitle title={t('page.solder.title')} description={t('page.solder.desc')} />
        <section className="card">
          <p className="muted">{t('solder.noPermission')}</p>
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
  const detail = await getBoardDetail(payload, { user, boardId: id }).catch(() => null)
  if (!detail) {
    return (
      <>
        <PageTitle title={t('page.solder.title')} description={t('page.solder.desc')} />
        <section className="card">
          <p className="muted">{t('solder.board.notFound')}</p>
          <p>
            <Link className="button" href="/solder">
              {t('solder.board.back')}
            </Link>
          </p>
        </section>
      </>
    )
  }

  return <SolderBoardWorkbench board={detail} canDelete={can(user, 'solder.upload')} />
}
