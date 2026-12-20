import Link from 'next/link'

import { PageTitle } from '@/components/AppShell'
import { ResizableTable } from '@/components/ResizableTable'
import { can } from '@/lib/access/policy'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { countText } from '@/i18n/dictionaries'
import { getT, type T } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import {
  CHANGE_REQUEST_STATUSES,
  countDuplicateMaterialClusters,
  detectDuplicateMaterials,
  listCategoryTree,
  listMaterialChangeRequests,
  loadChangeRequestAccountNames,
  loadMaterialQualityReport,
  loadMaterialUsageStats,
  type MaterialUsageStats,
} from '@/modules/materials'
import type { MaterialQualityIssue } from '@autobom/core'
import type { Material } from '@/payload-types'

import { type ChangeRequestType, type MaterialOption } from './ChangeRequestDialog'
import { ChangeRequestTable } from './ChangeRequestTable'
import { MergeMaterialButton } from './GovernanceActions'

export const dynamic = 'force-dynamic'

// 完整度检查的固定项在核心包里只有中文叫法：按字段换成词典里的叫法。参数模板里的字段（param:…）与类型不符的提示是数据，原样显示
const QUALITY_FIELD_KEYS: Record<string, string> = {
  materialCode: 'gov.field.materialCode',
  normalizedName: 'gov.field.normalizedName',
  category: 'gov.field.category',
  manufacturer: 'gov.field.manufacturer',
  manufacturerPN: 'gov.field.manufacturerPN',
  defaultPackage: 'gov.field.defaultPackage',
  lifecycleStatus: 'gov.field.lifecycleStatus',
}
const qualityLabel = (t: T, issue: Pick<MaterialQualityIssue, 'field' | 'label' | 'code'>): string => {
  // 标准化参数的两档缺项共用一个字段，靠 code 区分
  if (issue.code === 'params_few') return t('gov.field.paramsFew')
  if (issue.code === 'params_none') return t('matd.parameters')
  const key = QUALITY_FIELD_KEYS[issue.field]
  return key ? t(key) : issue.label
}

const REQUEST_TYPES = ['create', 'update', 'deprecate', 'merge'] as const

const relationId = (value: unknown): string => {
  if (typeof value === 'string') return value
  if (value && typeof value === 'object' && 'id' in (value as object)) return String((value as { id: unknown }).id)
  return ''
}

// 给「新建申请」对话框用的物料：主档上能改的几个字段。关联字段给记录 ID，空串表示没有
const toMaterialOption = (doc: Material): MaterialOption => ({
  id: String(doc.id),
  materialCode: doc.materialCode,
  normalizedName: doc.normalizedName,
  manufacturerPN: doc.manufacturerPN || '',
  category: doc.category || '',
  categoryNode: relationId(doc.categoryNode),
  manufacturer: doc.manufacturer || '',
  manufacturerRef: relationId(doc.manufacturerRef),
  defaultPackage: doc.defaultPackage || '',
  lifecycleStatus: doc.lifecycleStatus || 'unknown',
  isActive: doc.isActive === true,
})

const mergeRequestHref = (primaryId: string, duplicateId: string) =>
  `/materials/governance?tab=requests&new=merge&target=${encodeURIComponent(primaryId)}&duplicate=${encodeURIComponent(duplicateId)}`

// 物料主数据治理工作台（平台蓝图 4.3 / N7-01 + N7-02）：
// 类目树与参数模板、制造商主数据、完整度评分与缺失字段清单、重复物料检测与合并、变更申请与审批。
// 「变更申请」页签的列表、筛选、新建入口与审批在 ChangeRequestTable 里；这里按地址参数取数
export default async function MaterialGovernancePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const user = await requireAuthenticatedUser()
  const { locale, t } = await getT()
  const params = await searchParams
  const rawTab = typeof params.tab === 'string' ? params.tab : 'quality'
  const tab = ['quality', 'duplicates', 'taxonomy', 'requests', 'reuse'].includes(rawTab) ? rawTab : 'quality'

  if (!can(user, 'materials.read')) {
    return (
      <div className="card" style={{ padding: 24 }}>
        <h2>{t('gov.deniedTitle')}</h2>
        <p className="muted">{t('gov.deniedDesc')}</p>
      </div>
    )
  }

  const canWrite = can(user, 'materials.write')
  const payload = await getPayloadClient()

  // 重复物料页签按制造商 PN 的一部分检索：库里的重复簇常有上千个，按数量排的前几十个里未必有要处理的那一簇
  const duplicateQuery = typeof params.q === 'string' ? params.q.trim().slice(0, 120) : ''
  const duplicateFilter = duplicateQuery ? { query: duplicateQuery } : {}

  const [quality, duplicates, duplicateTotal, categories, manufacturersRes, pendingRequests] = await Promise.all([
    loadMaterialQualityReport(payload, { limit: 40 }),
    detectDuplicateMaterials({ limit: 30, ...(duplicateQuery ? { query: duplicateQuery } : {}) }),
    // 重复簇的总数跟着检索词走：汇总卡片与页签上的数字是全量，列表只列最大的若干簇
    countDuplicateMaterialClusters(duplicateFilter),
    listCategoryTree(payload),
    payload.find({ collection: 'manufacturers', limit: 100, sort: 'name', user, overrideAccess: false }),
    // 待审批的条数要全量的（汇总卡片与页签上的数字），不能从某一页的列表里数
    payload.count({ collection: 'material-change-requests', where: { status: { equals: 'pending' } }, user, overrideAccess: false }),
  ])

  const pendingReqCount = pendingRequests.totalDocs
  // 枚举代码的叫法按「前缀.代码」取词；词典里没有这个代码的叫法时原样显示代码
  const codeLabel = (prefix: string, code: string): string => {
    const label = t(`${prefix}.${code}`)
    return label === `${prefix}.${code}` ? code : label
  }
  // 并列项之间的分隔：中文与日文用顿号，其余语言用逗号
  const listSeparator = locale === 'zh' || locale === 'ja' ? '、' : ', '

  // 「变更申请」页签：地址参数——status 筛选、page 页码、focus 定位到某一条（通知里的链接、刚提交的那一条）、
  // new / target / duplicate 是从物料详情页或重复物料页签进来时带的预填参数（带上就打开「新建申请」的对话框）
  const status = typeof params.status === 'string' && (CHANGE_REQUEST_STATUSES as readonly string[]).includes(params.status) ? params.status : ''
  const page = Math.max(1, Number(params.page) || 1)
  const focusId = typeof params.focus === 'string' ? params.focus : ''
  const newType = typeof params.new === 'string' && (REQUEST_TYPES as readonly string[]).includes(params.new) ? (params.new as ChangeRequestType) : ''
  const targetId = typeof params.target === 'string' ? params.target : ''
  const duplicateId = typeof params.duplicate === 'string' ? params.duplicate : ''

  const onRequestTab = tab === 'requests'
  const requests = onRequestTab ? await listMaterialChangeRequests(payload, user, { status, page }) : null
  // 复用率页签（清单第 196 节，需求 R3）：复用最多的 20 只、只用过一次的只数、按客户的复用率。数据由定时同步按复核结论推导；
  // 统计按调用人的客户范围收窄（与集合 read 策略同一个判定），客户范围受限的账号看不到别的客户的使用数据
  const onReuseTab = tab === 'reuse'
  const reuseStats: MaterialUsageStats | null = onReuseTab ? await loadMaterialUsageStats(payload, { limit: 20 }, user).catch(() => null) : null
  // 定位到的那一条按当前账号的读取权限取；取不到（不存在、没权限、格式不对）就不定位，列表照常
  const focused = onRequestTab && focusId ? await loadChangeRequest(payload, focusId, user) : null
  // 拟变更内容里的关联只记了记录 ID，显示时要换成名称
  const emptyNames: Awaited<ReturnType<typeof loadRequestNames>> = { categories: {}, manufacturers: {}, manufacturerOptions: [] }
  const requestNames = onRequestTab
    ? await loadRequestNames(payload, user, categories.map((item) => ({ id: String(item.id), name: item.name })))
    : emptyNames
  // 申请人、审批人的叫法：这一页里的申请加上定位到的那一条
  const accounts = onRequestTab
    ? await loadChangeRequestAccountNames(payload, [
        ...[...(requests?.docs ?? []), ...(focused ? [focused] : [])].flatMap((request) => [
          relationId(request.requestedBy),
          relationId(request.decidedBy),
        ]),
      ])
    : {}

  let initialTarget: MaterialOption | null = null
  let initialDuplicate: MaterialOption | null = null
  let targetMissing = false
  if (onRequestTab && newType !== '' && targetId !== '') {
    const doc = await loadMaterialOption(payload, targetId, user)
    if (doc) initialTarget = doc
    else targetMissing = true
  }
  if (onRequestTab && newType === 'merge' && duplicateId !== '') initialDuplicate = await loadMaterialOption(payload, duplicateId, user)

  const dialog = {
    initialOpen: newType !== '',
    initialType: newType || ('create' as ChangeRequestType),
    initialTarget,
    initialDuplicate,
    targetMissing,
    categories: categories.map((item) => ({ id: String(item.id), name: item.name })),
    manufacturers: requestNames.manufacturerOptions,
    closeHref: `/materials/governance?tab=requests${status ? `&status=${status}` : ''}`,
  }

  return (
    <div data-testid="material-governance-page">
      <PageTitle
        action={
          <div className="page-actions">
            <Link className="button" href="/materials">
              {t('gov.backToSearch')}
            </Link>
            {can(user, 'admin.access') && (
              <Link className="button" href="/admin/collections/material-categories">
                {t('gov.manageCategories')}
              </Link>
            )}
          </div>
        }
        description={t('page.materialGovernance.desc')}
        title={t('page.materialGovernance.title')}
      />

      {/* 汇总 KPI */}
      <div className="kpi-grid" style={{ marginBottom: 16 }}>
        <div className="card kpi-card">
          <div className="kpi-label">{t('gov.kpi.completeness')}</div>
          <div className="kpi-value mono">{quality.averageScore} / 100</div>
          <div className="muted" style={{ fontSize: 12 }}>
            A:{quality.gradeCounts.A} · B:{quality.gradeCounts.B} · C:{quality.gradeCounts.C} · D:{quality.gradeCounts.D}
          </div>
        </div>
        <div className="card kpi-card">
          <div className="kpi-label">{t('gov.kpi.duplicates')}</div>
          <div className="kpi-value mono">{duplicateTotal}</div>
          {/* 库里的重复簇比列表里放得下的多时说明一句：数字是全量，下面列的是最大的那些 */}
          {duplicateTotal > duplicates.length && <div className="muted">{t('gov.duplicatesListed').replace('{n}', String(duplicates.length))}</div>}
        </div>
        <div className="card kpi-card">
          <div className="kpi-label">{t('gov.kpi.taxonomy')}</div>
          <div className="kpi-value mono">
            {categories.length} / {manufacturersRes.totalDocs}
          </div>
        </div>
        <div className="card kpi-card">
          <div className="kpi-label">{t('gov.kpi.pendingRequests')}</div>
          <div className="kpi-value mono">{pendingReqCount}</div>
        </div>
      </div>

      {/* 页签切换 */}
      <div className="tabs" style={{ marginBottom: 16 }}>
        <Link className={`tab${tab === 'quality' ? ' active' : ''}`} href="/materials/governance?tab=quality">
          {t('gov.tab.quality')}
        </Link>
        <Link className={`tab${tab === 'duplicates' ? ' active' : ''}`} href="/materials/governance?tab=duplicates">
          {t('gov.tab.duplicates').replace('{n}', String(duplicateTotal))}
        </Link>
        <Link className={`tab${tab === 'taxonomy' ? ' active' : ''}`} href="/materials/governance?tab=taxonomy">
          {t('gov.tab.taxonomy')}
        </Link>
        <Link className={`tab${tab === 'requests' ? ' active' : ''}`} href="/materials/governance?tab=requests">
          {t('gov.tab.requests').replace('{n}', String(pendingReqCount))}
        </Link>
        <Link className={`tab${tab === 'reuse' ? ' active' : ''}`} href="/materials/governance?tab=reuse">
          {t('gov.tab.reuse')}
        </Link>
      </div>

      {tab === 'quality' && (
        <div style={{ display: 'grid', gap: 16, gridTemplateColumns: 'minmax(0, 1fr)' }}>
          {quality.missingFieldCounts.length > 0 && (
            <div className="card" style={{ padding: 16 }}>
              <h3 style={{ marginBottom: 10 }}>{t('gov.missingTitle')}</h3>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {quality.missingFieldCounts.slice(0, 12).map((item) => (
                  <span className="badge" key={item.field}>
                    {qualityLabel(t, item)}: <strong className="mono">{item.count}</strong>
                  </span>
                ))}
              </div>
            </div>
          )}

          <div className="card" style={{ padding: 16 }}>
            <h3 style={{ marginBottom: 10 }}>{t('gov.itemsTitle').replace('{n}', String(quality.items.length))}</h3>
            <ResizableTable storageKey="governance.items">
              <table className="table">
                <thead>
                  <tr>
                    <th>{t('gov.col.code')}</th>
                    <th>{t('gov.col.name')}</th>
                    <th>{t('gov.col.category')}</th>
                    <th>{t('gov.col.manufacturerPN')}</th>
                    <th>{t('gov.col.score')}</th>
                    <th>{t('gov.col.missing')}</th>
                  </tr>
                </thead>
                <tbody>
                  {quality.items.map((item) => (
                    <tr key={item.id}>
                      <td className="mono">
                        <Link href={`/materials/${item.id}`}>{item.materialCode}</Link>
                      </td>
                      <td>{item.normalizedName}</td>
                      <td>{item.category || '—'}</td>
                      <td className="mono">
                        {item.manufacturer || '—'} / {item.manufacturerPN || '—'}
                      </td>
                      <td className="mono">
                        <span className={`badge ${item.grade === 'A' ? 'badge-success' : item.grade === 'D' ? 'badge-danger' : 'badge-warning'}`}>
                          {item.score} ({item.grade})
                        </span>
                      </td>
                      <td>{item.missingFields.map((m) => qualityLabel(t, m)).join(listSeparator) || t('gov.complete')}</td>
                    </tr>
                  ))}
                  {quality.items.length === 0 && (
                    <tr>
                      <td className="muted" colSpan={6}>
                        {t('gov.itemsEmpty')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </ResizableTable>
          </div>
        </div>
      )}

      {tab === 'duplicates' && (
        <div className="card" style={{ padding: 16 }}>
          <div className="rq-panel-head">
            <h3>{t('gov.duplicatesTitle')}</h3>
            <form action="/materials/governance" className="cr-dup-search" data-testid="gov-dup-search" method="get">
              <input name="tab" type="hidden" value="duplicates" />
              <div className="field">
                <label htmlFor="gov-dup-q">{t('gov.duplicatesSearchLabel')}</label>
                {/* key 跟着地址里的检索词：换了检索词重新打开这一页时，输入框里的字跟着换 */}
                <input
                  autoComplete="off"
                  data-testid="gov-dup-q"
                  defaultValue={duplicateQuery}
                  id="gov-dup-q"
                  key={duplicateQuery}
                  name="q"
                  placeholder={t('gov.duplicatesSearchPlaceholder')}
                />
              </div>
              <button type="submit">{t('common.filter')}</button>
              {duplicateQuery !== '' && (
                <Link className="button" href="/materials/governance?tab=duplicates">
                  {t('common.reset')}
                </Link>
              )}
            </form>
          </div>
          {duplicates.length === 0 ? (
            <p className="muted">{duplicateQuery !== '' ? t('gov.duplicatesSearchNone') : t('gov.duplicatesEmpty')}</p>
          ) : (
            <div style={{ display: 'grid', gap: 14, gridTemplateColumns: 'minmax(0, 1fr)' }}>
              {duplicates.map((cluster) => {
                const primary = cluster.members[0]
                return (
                  <div className="card" key={cluster.normalizedKey} style={{ padding: 12 }}>
                    <div style={{ marginBottom: 8 }}>
                      <strong className="mono">{cluster.normalizedKey}</strong>{' '}
                      <span className="muted">{countText(locale, 'gov.clusterCount', cluster.count)}</span>
                    </div>
                    <div className="table-wrap">
                      <table className="table">
                        <thead>
                          <tr>
                            <th>{t('gov.col.role')}</th>
                            <th>{t('gov.col.code')}</th>
                            <th>{t('gov.col.name')}</th>
                            <th>{t('gov.col.manufacturer')}</th>
                            <th>{t('gov.col.pn')}</th>
                            <th>{t('gov.col.package')}</th>
                            <th>{t('gov.col.actions')}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {cluster.members.map((m, idx) => (
                            <tr key={m.id}>
                              <td>{idx === 0 ? <span className="badge badge-success">{t('gov.primary')}</span> : <span className="badge">{t('gov.duplicate')}</span>}</td>
                              <td className="mono">
                                <Link href={`/materials/${m.id}`}>{m.materialCode}</Link>
                              </td>
                              <td>{m.normalizedName}</td>
                              <td>{m.manufacturer || '—'}</td>
                              <td className="mono">{m.manufacturerPN}</td>
                              <td className="mono">{m.defaultPackage || '—'}</td>
                              <td>
                                <div className="cr-row-actions">
                                  {/* 有「物料：维护」的直接合并（先弹确认框）；要留审批痕迹的、或者没有维护权限的，走变更申请 */}
                                  {idx > 0 && canWrite && (
                                    <MergeMaterialButton
                                      duplicateCode={m.materialCode}
                                      duplicateId={m.id}
                                      label={t('gov.mergeInto').replace('{code}', primary.materialCode)}
                                      primaryCode={primary.materialCode}
                                      primaryId={primary.id}
                                    />
                                  )}
                                  {idx > 0 && (
                                    <Link className="button sm" data-testid="gov-request-merge" href={mergeRequestHref(primary.id, m.id)}>
                                      {t('gov.requestMerge')}
                                    </Link>
                                  )}
                                  {idx === 0 && '—'}
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      {tab === 'taxonomy' && (
        <div style={{ display: 'grid', gap: 16, gridTemplateColumns: 'minmax(0, 1fr)' }}>
          <div className="card" style={{ padding: 16 }}>
            <h3 style={{ marginBottom: 10 }}>{t('gov.taxonomyTitle').replace('{n}', String(categories.length))}</h3>
            <ResizableTable storageKey="governance.taxonomy">
              <table className="table">
                <thead>
                  <tr>
                    <th>{t('gov.col.codeShort')}</th>
                    <th>{t('gov.col.nameShort')}</th>
                    <th>{t('gov.col.template')}</th>
                    <th>{t('gov.col.status')}</th>
                  </tr>
                </thead>
                <tbody>
                  {categories.map((cat) => (
                    <tr key={cat.id}>
                      <td className="mono">{cat.code}</td>
                      <td>{cat.name}</td>
                      <td>
                        {cat.effectiveTemplate.length === 0
                          ? '—'
                          : cat.effectiveTemplate
                              .map((s) => `${s.label}(${s.dataType}${s.unit ? `/${s.unit}` : ''}${s.required ? '*' : ''})`)
                              .join(' · ')}
                      </td>
                      <td>{cat.isActive ? t('gov.enabled') : t('gov.disabled')}</td>
                    </tr>
                  ))}
                  {categories.length === 0 && (
                    <tr>
                      <td className="muted" colSpan={4}>
                        {t('gov.taxonomyEmpty')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </ResizableTable>
          </div>

          <div className="card" style={{ padding: 16 }}>
            <h3 style={{ marginBottom: 10 }}>{t('gov.manufacturersTitle').replace('{n}', String(manufacturersRes.totalDocs))}</h3>
            <ResizableTable storageKey="governance.manufacturers">
              <table className="table">
                <thead>
                  <tr>
                    <th>{t('gov.col.codeShort')}</th>
                    <th>{t('gov.col.nameShort')}</th>
                    <th>{t('gov.col.tier')}</th>
                    <th>{t('gov.col.country')}</th>
                    <th>{t('gov.col.aliases')}</th>
                  </tr>
                </thead>
                <tbody>
                  {manufacturersRes.docs.map((m) => (
                    <tr key={m.id}>
                      <td className="mono">{m.code}</td>
                      <td>{m.name}</td>
                      <td>{codeLabel('gov.tier', m.tier)}</td>
                      <td>{m.country || '—'}</td>
                      <td>{Array.isArray(m.aliases) ? m.aliases.join(listSeparator) : '—'}</td>
                    </tr>
                  ))}
                  {manufacturersRes.docs.length === 0 && (
                    <tr>
                      <td className="muted" colSpan={5}>
                        {t('gov.manufacturersEmpty')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </ResizableTable>
          </div>
        </div>
      )}

      {onReuseTab && reuseStats && (
        <div style={{ display: 'grid', gap: 16, gridTemplateColumns: 'minmax(0, 1fr)' }}>
          {/* 只用过一次的物料只数：复用率口径的对照面（次数 = 1 说明还没有第二份 BOM 用过它） */}
          <div className="card" style={{ padding: 16 }}>
            <h3 style={{ marginBottom: 10 }}>{t('gov.reuse.singleUse')}</h3>
            <div className="kpi-value mono" data-testid="gov-reuse-single">{reuseStats.singleUseCount}</div>
          </div>

          <div className="card" style={{ padding: 16 }}>
            <h3 style={{ marginBottom: 10 }}>{t('gov.reuse.title')}</h3>
            <ResizableTable storageKey="governance.reuse">
              <table className="table">
                <thead>
                  <tr>
                    <th>{t('gov.col.code')}</th>
                    <th>{t('gov.col.name')}</th>
                    <th>{t('gov.reuse.col.reuse')}</th>
                    <th>{t('gov.reuse.col.projects')}</th>
                  </tr>
                </thead>
                <tbody>
                  {reuseStats.top.map((item) => (
                    <tr key={item.materialId}>
                      <td className="mono">
                        <Link href={`/materials/${item.materialId}`}>{item.materialCode}</Link>
                      </td>
                      <td>{item.normalizedName}</td>
                      <td className="mono-num">{item.reuseCount}</td>
                      <td className="mono-num">{item.projectCount}</td>
                    </tr>
                  ))}
                  {reuseStats.top.length === 0 && (
                    <tr>
                      <td className="muted" colSpan={4}>
                        {t('gov.reuse.empty')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </ResizableTable>
          </div>

          <div className="card" style={{ padding: 16 }}>
            <h3 style={{ marginBottom: 10 }}>{t('gov.reuse.customers')}</h3>
            <ResizableTable storageKey="governance.reuse.customers">
              <table className="table">
                <thead>
                  <tr>
                    <th>{t('matd.reuse.col.customer')}</th>
                    <th>{t('gov.reuse.col.confirmed')}</th>
                    <th>{t('gov.reuse.col.reused')}</th>
                    <th>{t('gov.reuse.col.rate')}</th>
                  </tr>
                </thead>
                <tbody>
                  {reuseStats.customers.map((item) => (
                    <tr key={item.customerId}>
                      <td>{item.customerName || '—'}</td>
                      <td className="mono-num">{item.confirmedRows}</td>
                      <td className="mono-num">{item.reusedRows}</td>
                      <td className="mono-num">{item.reuseRate}%</td>
                    </tr>
                  ))}
                  {reuseStats.customers.length === 0 && (
                    <tr>
                      <td className="muted" colSpan={4}>
                        {t('gov.reuse.empty')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </ResizableTable>
          </div>
        </div>
      )}

      {onRequestTab && requests && (
        <ChangeRequestTable
          dialog={dialog}
          focused={focused}
          names={{ ...requestNames, accounts }}
          requests={requests}
          status={status}
          viewer={{ id: String(user.id), canWrite, canManageRoles: can(user, 'roles.manage') }}
        />
      )}
    </div>
  )
}

// 按当前账号的读取权限取一条变更申请；取不到时返回 null（不存在的 ID、不是合法的 ID 格式都走这里）
const loadChangeRequest = async (payload: Awaited<ReturnType<typeof getPayloadClient>>, id: string, user: Awaited<ReturnType<typeof requireAuthenticatedUser>>) =>
  (await payload
    .findByID({ collection: 'material-change-requests', id, depth: 1, user, overrideAccess: false, disableErrors: true })
    .catch(() => null)) || null

const loadMaterialOption = async (
  payload: Awaited<ReturnType<typeof getPayloadClient>>,
  id: string,
  user: Awaited<ReturnType<typeof requireAuthenticatedUser>>,
): Promise<MaterialOption | null> => {
  const doc = await payload
    .findByID({ collection: 'materials', id, depth: 1, user, overrideAccess: false, disableErrors: true })
    .catch(() => null)
  return doc ? toMaterialOption(doc as Material) : null
}

// 拟变更内容里的所属类目、制造商主数据只记了记录 ID：列表上显示名称，「新建申请」的两个下拉也要选项
const loadRequestNames = async (
  payload: Awaited<ReturnType<typeof getPayloadClient>>,
  user: Awaited<ReturnType<typeof requireAuthenticatedUser>>,
  categories: Array<{ id: string; name: string }>,
) => {
  const res = await payload.find({ collection: 'manufacturers', limit: 500, sort: 'name', depth: 0, user, overrideAccess: false })
  const manufacturerOptions = res.docs.map((item) => ({ id: String(item.id), name: item.name }))
  return {
    categories: Object.fromEntries(categories.map((item) => [item.id, item.name])),
    manufacturers: Object.fromEntries(manufacturerOptions.map((item) => [item.id, item.name])),
    manufacturerOptions,
  }
}
