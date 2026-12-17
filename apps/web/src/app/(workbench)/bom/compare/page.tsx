import Link from 'next/link'

import { PageTitle } from '@/components/AppShell'
import { getT } from '@/i18n/server'
import { can } from '@/lib/access/policy'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getPayloadClient } from '@/lib/payload'
import { BOM_COMPARE_MESSAGES, compareBomVersions, getCompareSession, listComparableBoms, openVersionSession } from '@/modules/bom'

import { BomCompareWorkbench } from './BomCompareWorkbench'
import { FileCompareWorkbench } from './FileCompareWorkbench'

// BOM 换版对比与结论沿用（蓝图 4.4、阶段 5 N5-02）：对比同一客户下两份 BOM，并把旧版未变化行的人工结论沿用到新版。
// 清单第 188 节：默认是并排视图（像 Git Diff 的左右对照）；?mode=files 是「上传两个文件」——本地两个 Excel 先校验再对比。
// 清单第 191 节：每一处差异可以定「保留原始 / 确认更改」，存成对比记录（?session=<id> 打开点名的那一条，定稿的也能看；
// ?mode=files&session=<id> 是两个上传文件的记录）。对比记录的列表在 /bom/compare/sessions。看对比不建记录：
// 页面只带着这一对版本进行中的那一条
export const dynamic = 'force-dynamic'

export default async function BomComparePage({ searchParams }: { searchParams: Promise<{ base?: string; target?: string; mode?: string; session?: string }> }) {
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
      <Link className="button" data-testid="cmp-mode-sessions" href="/bom/compare/sessions" style={{ marginLeft: 'auto' }}>
        {t('cs.list.title')}
      </Link>
    </nav>
  )

  if (mode === 'files') {
    // 重新打开一份保存下来的两个文件的记录；取不到（不存在、不是这种记录、无权）就当没有，页面从选文件开始
    const sessionId = typeof params.session === 'string' ? params.session : ''
    const payload = await getPayloadClient()
    const session = sessionId
      ? await getCompareSession(payload, { sessionId, user }).then(
          (item) => (item.kind === 'files' ? item : null),
          () => null,
        )
      : null
    // 记录换了（从列表点开另一条、或回到起点）就按新的记录重新挂载：页面上的取舍状态不留到下一条
    return (
      <>
        <PageTitle title={t('page.bomCompare.title')} description={t('page.bomCompare.desc')} />
        {modes}
        <FileCompareWorkbench canExport={can(user, 'bom.export')} canImport={can(user, 'bom.import')} initialSession={session} key={session?.id ?? 'new'} />
      </>
    )
  }

  const payload = await getPayloadClient()
  const baseId = typeof params.base === 'string' ? params.base : ''
  const targetId = typeof params.target === 'string' ? params.target : ''
  const requestedSessionId = typeof params.session === 'string' ? params.session : ''
  const comparable = baseId && targetId && baseId !== targetId
  const [boms, reportOutcome, session] = await Promise.all([
    listComparableBoms(payload, user, { anchorBomId: targetId || baseId || undefined }),
    comparable
      ? compareBomVersions(payload, { baseBomId: baseId, targetBomId: targetId, user }).then(
          (report) => ({ report, error: '' }),
          (error: unknown) => ({ report: null, error: (error as { message?: string })?.message || BOM_COMPARE_MESSAGES.BOM_NOT_FOUND }),
        )
      : Promise.resolve({ report: null, error: '' }),
    comparable
      ? (async () => {
          // 地址栏点名了一条记录（定稿之后留在地址栏里的，或从对比记录的列表点进来的）：打开的就是这一条；
          // 不是这一对版本的记录、取不到或无权，都当没有，退回这一对版本进行中的那一条
          const requested = requestedSessionId
            ? await getCompareSession(payload, { sessionId: requestedSessionId, user }).then(
                (item) => (item.kind === 'version' && item.baseBomId === baseId && item.targetBomId === targetId ? item : null),
                () => null,
              )
            : null
          // 看对比不建记录：页面只带着这一对版本进行中的那一条，做第一处取舍时才建。取不到按没有处理
          return (
            requested ??
            (await openVersionSession(payload, { baseBomId: baseId, targetBomId: targetId, user, create: false })
              .then((item) => item.session)
              .catch(() => null))
          )
        })()
      : Promise.resolve(null),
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
        initialSession={session}
        initialTargetId={targetId}
      />
    </>
  )
}
