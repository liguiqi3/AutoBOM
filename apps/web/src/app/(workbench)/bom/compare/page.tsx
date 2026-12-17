import Link from 'next/link'

import { PageTitle } from '@/components/AppShell'
import { getT } from '@/i18n/server'
import { can } from '@/lib/access/policy'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getPayloadClient } from '@/lib/payload'
import { BOM_COMPARE_MESSAGES, compareBomVersions, listComparableBoms } from '@/modules/bom'

import { BomCompareWorkbench } from './BomCompareWorkbench'
import { FileCompareWorkbench } from './FileCompareWorkbench'

// BOM 换版对比与结论沿用（蓝图 4.4、阶段 5 N5-02）：对比同一客户下两份 BOM，并把旧版未变化行的人工结论沿用到新版。
// 清单第 188 节：默认是并排视图（像 Git Diff 的左右对照）；?mode=files 是「上传两个文件」——本地两个 Excel 先校验再对比
export const dynamic = 'force-dynamic'

export default async function BomComparePage({ searchParams }: { searchParams: Promise<{ base?: string; target?: string; mode?: string }> }) {
  const params = await searchParams
  const user = await requireAuthenticatedUser()
  const { t } = await getT()
  const mode = params.mode === 'files' ? 'files' : 'saved'

  if (!can(user, 'bom.read')) {
    return (
      <>
        <PageTitle title={t('page.bomCompare.title')} description={t('page.bomCompare.desc')} />
        <section className="card">
          <p className="muted">{t('rq.noPermission')}</p>
          <p>
            <a className="button" href="/dashboard">
              {t('common.backWorkbench')}
            </a>
          </p>
        </section>
      </>
    )
  }

  const modes = (
    <nav aria-label={t('cmp.mode.label')} className="filter-bar" style={{ marginBottom: 12 }}>
      <Link className={mode === 'saved' ? 'button primary' : 'button'} data-testid="cmp-mode-saved" href="/bom/compare">
        {t('cmp.mode.saved')}
      </Link>
      <Link className={mode === 'files' ? 'button primary' : 'button'} data-testid="cmp-mode-files" href="/bom/compare?mode=files">
        {t('cmp.mode.files')}
      </Link>
    </nav>
  )

  if (mode === 'files') {
    return (
      <>
        <PageTitle title={t('page.bomCompare.title')} description={t('page.bomCompare.desc')} />
        {modes}
        <FileCompareWorkbench canExport={can(user, 'bom.export')} canImport={can(user, 'bom.import')} />
      </>
    )
  }

  const payload = await getPayloadClient()
  const baseId = typeof params.base === 'string' ? params.base : ''
  const targetId = typeof params.target === 'string' ? params.target : ''
  const [boms, reportOutcome] = await Promise.all([
    listComparableBoms(payload, user, { anchorBomId: targetId || baseId || undefined }),
    baseId && targetId && baseId !== targetId
      ? compareBomVersions(payload, { baseBomId: baseId, targetBomId: targetId, user }).then(
          (report) => ({ report, error: '' }),
          (error: unknown) => ({ report: null, error: (error as { message?: string })?.message || BOM_COMPARE_MESSAGES.BOM_NOT_FOUND }),
        )
      : Promise.resolve({ report: null, error: '' }),
  ])

  return (
    <>
      <PageTitle title={t('page.bomCompare.title')} description={t('page.bomCompare.desc')} />
      {modes}
      <BomCompareWorkbench
        boms={boms}
        canReview={can(user, 'bom.review')}
        canExport={can(user, 'bom.export')}
        initialBaseId={baseId}
        initialError={reportOutcome.error}
        initialReport={reportOutcome.report}
        initialTargetId={targetId}
      />
    </>
  )
}
