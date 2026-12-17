import Link from 'next/link'

import { ListPager } from '@/components/ListPager'
import { ResizableTable } from '@/components/ResizableTable'
import { getT } from '@/i18n/server'
import { changeRequestFieldRows } from '@/modules/materials'
import type { Material, MaterialChangeRequest } from '@/payload-types'
import { formatDateTime } from '@/lib/utils/datetime'

import { NewChangeRequestButton, type ChangeRequestType, type MaterialOption } from './ChangeRequestDialog'
import { DecideChangeRequestButtons } from './GovernanceActions'

// 「变更申请」页签（物料主数据变更申请与审批，N7-02）。
// 每一行让审批人看清楚四件事：改的是哪一条物料、要改成什么、为什么改、谁什么时候提的；处理过的另带审批人与审批意见。
// 列表按状态筛选、分页；带 focus 参数进来时（通知里的链接、刚提交完的那一条），那一条申请固定排在最前面并高亮
export const ChangeRequestTable = async ({
  requests,
  status,
  focused,
  viewer,
  names,
  dialog,
}: {
  requests: { docs: MaterialChangeRequest[]; totalDocs: number; page: number; limit: number }
  status: string
  focused: MaterialChangeRequest | null
  viewer: { id: string; canWrite: boolean; canManageRoles: boolean }
  names: { categories: Record<string, string>; manufacturers: Record<string, string>; accounts: Record<string, string> }
  dialog: {
    initialOpen: boolean
    initialType: ChangeRequestType
    initialTarget: MaterialOption | null
    initialDuplicate: MaterialOption | null
    targetMissing: boolean
    categories: Array<{ id: string; name: string }>
    manufacturers: Array<{ id: string; name: string }>
    closeHref: string
  }
}) => {
  const { locale, t } = await getT()
  // 枚举代码的叫法按「前缀.代码」取词；词典里没有这个代码的叫法时原样显示代码
  const codeLabel = (prefix: string, code: string): string => {
    const label = t(`${prefix}.${code}`)
    return label === `${prefix}.${code}` ? code : label
  }
  const material = (value: string | Material | null | undefined): Material | null =>
    value && typeof value === 'object' ? (value as Material) : null
  const relationId = (value: unknown): string => {
    if (typeof value === 'string') return value
    if (value && typeof value === 'object' && 'id' in (value as object)) return String((value as { id: unknown }).id)
    return ''
  }
  // 叫法来自页面另查的那份（关系字段按当前账号的读取权限展开，多数账号拿到的只有 ID）；账号已经删掉时显示「—」
  const accountName = (value: unknown): string => {
    const id = relationId(value)
    if (!id) return '—'
    return names.accounts[id] ?? id
  }

  // 一个字段值显示成什么：空串表示这一项要清空；生命周期、是否有效、两个关联按叫法显示
  const showValue = (field: string, value: unknown): string => {
    if (value === undefined) return ''
    if (value === '' || value === null) return t('gov.cr.clear')
    if (field === 'lifecycleStatus') return codeLabel('mat.lifecycle', String(value))
    if (field === 'isActive') return value === true ? t('common.yes') : t('common.no')
    if (field === 'categoryNode') return names.categories[String(value)] ?? String(value)
    if (field === 'manufacturerRef') return names.manufacturers[String(value)] ?? String(value)
    return String(value)
  }
  // 「当前 / 改之前」一侧的空值是「这一项原来是空的」，不是「要清空」：显示成「—」（列表里没有值的格子都这么写）。
  // 曾经由 showValue 一并显示成「（清空）」，读起来像「从清空改成 X」
  const showBefore = (field: string, value: unknown): string => (value === '' || value === null ? '—' : showValue(field, value))

  const statusTone = (value: string): string => (value === 'approved' ? 'badge-success' : value === 'rejected' ? 'badge-danger' : 'badge-warning')

  const proposed = (request: MaterialChangeRequest): Record<string, unknown> =>
    request.proposedChanges && typeof request.proposedChanges === 'object' && !Array.isArray(request.proposedChanges)
      ? (request.proposedChanges as Record<string, unknown>)
      : {}

  // 拟变更内容：逐字段的「当前 → 拟改为」（待审批，新建申请只有拟改为）或「改之前 → 改之后」（已通过，旧值是审批时记在申请上的）；
  // 合并申请没有逐字段的变化，说明合并之后会发生什么
  const changeCell = (request: MaterialChangeRequest) => {
    if (request.requestType === 'merge') return <p className="muted">{t('gov.cr.mergeHint')}</p>
    return (
      <div className="cr-change-list">
        {changeRequestFieldRows(request, material(request.targetMaterial) as Record<string, unknown> | null).map((row) => {
          const from = showBefore(row.field, row.from)
          const to = showValue(row.field, row.to)
          return (
            <div className="cr-change" key={row.field}>
              <span className="muted">{codeLabel('gov.field', row.field)}</span>{' '}
              {from !== '' && (
                <>
                  <span className="mono">{from}</span> <span aria-hidden="true">→</span>{' '}
                </>
              )}
              <span className="mono">{to}</span>
            </div>
          )
        })}
      </div>
    )
  }

  // 目标：新建申请是拟新建的编码与名称（通过之后指向建出来的那条物料），其余指向目标物料；合并申请另带重复物料
  const targetCell = (request: MaterialChangeRequest) => {
    const target = material(request.targetMaterial)
    const duplicate = material(request.duplicateMaterial)
    if (request.requestType === 'create' && !target) {
      return (
        <>
          <span className="badge">{t('gov.cr.newBadge')}</span> <span className="mono">{String(proposed(request).materialCode ?? '')}</span>
          <div className="muted">{String(proposed(request).normalizedName ?? '')}</div>
        </>
      )
    }
    if (!target) return '—'
    return (
      <>
        <Link className="mono" href={`/materials/${target.id}`}>
          {target.materialCode}
        </Link>
        <div className="muted">{target.normalizedName}</div>
        {request.requestType === 'merge' && duplicate && (
          <div>
            <span aria-hidden="true">←</span>{' '}
            <Link className="mono" href={`/materials/${duplicate.id}`}>
              {duplicate.materialCode}
            </Link>{' '}
            <span className="badge">{t('gov.duplicate')}</span>
          </div>
        )}
      </>
    )
  }

  const renderRow = (request: MaterialChangeRequest, pinned: boolean) => {
    const requesterId = relationId(request.requestedBy)
    // 能不能批：有「物料：维护」、并且不是申请人自己（系统管理员不受这一条限制，与服务里的口径一致）
    const decidable = viewer.canWrite && (requesterId !== viewer.id || viewer.canManageRoles)
    return (
      <tr
        className={pinned ? 'cr-focused' : undefined}
        data-request-id={request.id}
        data-status={request.status}
        data-testid={pinned ? 'cr-focus-row' : undefined}
        key={request.id}
      >
        <td>
          <div>{codeLabel('gov.requestType', request.requestType)}</div>
          <span className={`badge ${statusTone(request.status)}`}>{codeLabel('gov.requestStatus', request.status)}</span>
        </td>
        <td>{targetCell(request)}</td>
        <td className="cr-wrap">{changeCell(request)}</td>
        <td className="cr-wrap">
          {request.reason}
          {request.decisionNote && <div className="muted">{request.decisionNote}</div>}
        </td>
        <td className="cr-wrap">
          {accountName(request.requestedBy)}
          <div className="muted">{formatDateTime(request.createdAt, locale)}</div>
          {request.status !== 'pending' && request.decidedAt && (
            <div className="muted">
              {t('gov.cr.decidedBy')} {accountName(request.decidedBy)} · {formatDateTime(request.decidedAt, locale)}
            </div>
          )}
        </td>
        <td>
          {request.status === 'pending' && decidable && <DecideChangeRequestButtons requestId={String(request.id)} />}
          {request.status === 'pending' && !decidable && viewer.canWrite && (
            <span className="cr-wrap cr-self-note muted">{t('gov.cr.selfNote')}</span>
          )}
          {request.status === 'pending' && !viewer.canWrite && '—'}
          {request.status !== 'pending' && '—'}
        </td>
      </tr>
    )
  }

  // 定位到的那一条如果也在这一页里，只渲染固定在最前面的那一份
  const rows = focused ? requests.docs.filter((request) => request.id !== focused.id) : requests.docs
  const filterHref = (value: string) => `/materials/governance?tab=requests${value ? `&status=${value}` : ''}`
  const pagerParams = { tab: 'requests', ...(status ? { status } : {}) }

  return (
    <div className="card" data-testid="cr-panel" style={{ padding: 16 }}>
      <div className="rq-panel-head">
        <h3>{t('gov.requestsTitle').replace('{n}', String(requests.totalDocs))}</h3>
        <NewChangeRequestButton {...dialog} />
      </div>
      <div className="tabs cr-tabs">
        {(['', 'pending', 'approved', 'rejected'] as const).map((value) => (
          <Link className={`tab${status === value ? ' active' : ''}`} href={filterHref(value)} key={value || 'all'}>
            {value ? codeLabel('gov.requestStatus', value) : t('gov.filter.all')}
          </Link>
        ))}
      </div>
      <ResizableTable storageKey="governance.change-requests">
        <table className="table cr-table" data-testid="cr-table">
          <thead>
            <tr>
              <th>{t('gov.col.type')}</th>
              <th>{t('gov.col.target')}</th>
              <th>{t('gov.col.changes')}</th>
              <th>{t('gov.col.reason')}</th>
              <th>{t('gov.col.requester')}</th>
              <th>{t('gov.col.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {focused && renderRow(focused, true)}
            {rows.map((request) => renderRow(request, false))}
            {rows.length === 0 && !focused && (
              <tr>
                <td className="muted" colSpan={6}>
                  {t('gov.requestsEmpty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </ResizableTable>
      <ListPager basePath="/materials/governance" limit={requests.limit} page={requests.page} params={pagerParams} totalDocs={requests.totalDocs} />
    </div>
  )
}
