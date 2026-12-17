'use client'

import { useRouter } from 'next/navigation'
import { Fragment, useState } from 'react'

import { inferParamType } from '@autobom/importers/shared/param-extract'

import { ResizableTable } from '@/components/ResizableTable'
import { StatusBadge } from '@/components/StatusBadge'
import { RegexPreview } from '@/components/regex/RegexPreview'
import { useT } from '@/i18n/I18nProvider'
import { PERSONAL_RULE_LIMIT } from '@/modules/rules/client'

type CustomerOption = { id: string; name: string }
type UserOption = { id: string; email: string }

export type MyRuleRow = {
  id: string
  name: string
  pattern: string
  flags: string
  priority: number
  enabled: boolean
  customers: CustomerOption[]
}

type RuleForm = { name: string; pattern: string; flags: string; priority: number; enabled: boolean; applicableCustomerIds: string[] }

const emptyForm = (): RuleForm => ({ name: '', pattern: '', flags: 'i', priority: 100, enabled: true, applicableCustomerIds: [] })

// 新建与编辑共用的字段区：名称、正则、flags、优先级、适用客户，下方是实时预览
const RuleFields = ({
  id,
  form,
  customers,
  canPickCustomers,
  onChange,
}: {
  // 字段 id 的前缀：新建面板与每条编辑面板各不相同，供 label、测试与样式定位
  id: string
  form: RuleForm
  customers: CustomerOption[]
  canPickCustomers: boolean
  onChange: (next: RuleForm) => void
}) => {
  const t = useT()
  return (
    <>
      <div className="my-rule-fields">
        <label className="field" style={{ flex: '1 1 220px' }}>
          <span>{t('myRules.formName')}</span>
          <input id={`${id}-name`} onChange={(event) => onChange({ ...form, name: event.target.value })} value={form.name} />
          <span className="muted my-rule-hint">{t('regex.preview.nameHint')}</span>
        </label>
        <label className="field" style={{ flex: '0 0 90px' }}>
          <span>Flags</span>
          <input id={`${id}-flags`} maxLength={8} onChange={(event) => onChange({ ...form, flags: event.target.value })} value={form.flags} />
        </label>
        <label className="field" style={{ flex: '0 0 110px' }}>
          <span>{t('regex.col.priority')}</span>
          <input
            id={`${id}-priority`}
            max={9999}
            min={0}
            onChange={(event) => onChange({ ...form, priority: Number(event.target.value) || 0 })}
            type="number"
            value={form.priority}
          />
        </label>
      </div>
      <label className="field">
        <span>{t('myRules.formPattern')}</span>
        <input className="mono" id={`${id}-pattern`} onChange={(event) => onChange({ ...form, pattern: event.target.value })} value={form.pattern} />
      </label>
      <details className="my-rule-customers">
        <summary>{t('myRules.customersLabel')}</summary>
        {customers.length === 0 ? (
          <p className="muted my-rule-hint">{t('myRules.allCustomers')}</p>
        ) : (
          <div className="table-edit-scope">
            {customers.map((customer) => (
              <label key={customer.id} style={{ display: 'block' }}>
                <input
                  checked={form.applicableCustomerIds.includes(customer.id)}
                  onChange={(event) =>
                    onChange({
                      ...form,
                      applicableCustomerIds: event.target.checked
                        ? [...form.applicableCustomerIds, customer.id]
                        : form.applicableCustomerIds.filter((id) => id !== customer.id),
                    })
                  }
                  type="checkbox"
                />
                {customer.name}
              </label>
            ))}
          </div>
        )}
        {!canPickCustomers && <p className="muted my-rule-hint">{t('myRules.scopeHint')}</p>}
      </details>
      <RegexPreview flags={form.flags} name={form.name} pattern={form.pattern} />
    </>
  )
}

const CustomerCell = ({ row, allLabel }: { row: MyRuleRow; allLabel: string }) => {
  const names = row.customers.map((customer) => customer.name)
  return (
    <td className="my-rule-customers-cell" title={names.join('、')}>
      {row.customers.length === 0 ? (
        <span className="muted">{allLabel}</span>
      ) : (
        row.customers.map((customer) => (
          <span className="my-rule-chip" key={customer.id}>
            {customer.name}
          </span>
        ))
      )}
    </td>
  )
}

// 「我的正则规则」管理：新建 / 编辑 / 启停 / 删除，带实时预览。
// 只读审计员整体只读；管理员与物料工程师可以切换查看并代为维护其他用户的规则
export const MyRulesManager = ({
  rows,
  customers,
  users,
  ownerId,
  canWrite,
  totalDocs,
  scopeRestricted,
}: {
  rows: MyRuleRow[]
  customers: CustomerOption[]
  // 仅管理员与物料工程师传入：切换查看谁的规则
  users: UserOption[]
  ownerId: string
  canWrite: boolean
  totalDocs: number
  // 当前查看的人是否受客户范围限制（非管理人员）：决定能否勾选客户与是否显示范围提示
  scopeRestricted: boolean
}) => {
  const router = useRouter()
  const t = useT()
  const [keyword, setKeyword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [creating, setCreating] = useState(false)
  const [createForm, setCreateForm] = useState<RuleForm>(emptyForm)
  const [editingId, setEditingId] = useState('')
  const [editForm, setEditForm] = useState<RuleForm>(emptyForm)
  const atLimit = totalDocs >= PERSONAL_RULE_LIMIT
  const columns = canWrite ? 7 : 6

  const request = async (url: string, init: RequestInit) => {
    const response = await fetch(url, init)
    const result = (await response.json().catch(() => ({}))) as { success?: boolean; message?: string }
    if (!response.ok || !result.success) throw new Error(result.message || t('myRules.failed'))
  }

  const run = async (action: () => Promise<void>, successKey: 'myRules.created' | 'myRules.updated' | 'myRules.deleted') => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await action()
      setNotice(t(successKey))
      router.refresh()
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : t('myRules.failed'))
    } finally {
      setBusy(false)
    }
  }

  const submitCreate = () =>
    run(async () => {
      await request('/api/user-regex-rules', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // 查看别人的规则时，新建的规则归到那个人名下（接口只对管理人员认这个字段）
        body: JSON.stringify({ ...createForm, ...(users.length > 0 ? { owner: ownerId } : {}) }),
      })
      setCreating(false)
      setCreateForm(emptyForm())
    }, 'myRules.created')

  const submitEdit = (id: string) =>
    run(async () => {
      await request(`/api/user-regex-rules/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(editForm),
      })
      setEditingId('')
    }, 'myRules.updated')

  const toggleEnabled = (row: MyRuleRow) =>
    run(async () => {
      await request(`/api/user-regex-rules/${row.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !row.enabled }),
      })
    }, 'myRules.updated')

  const remove = (row: MyRuleRow) => {
    if (!window.confirm(t('myRules.confirmDelete'))) return
    void run(async () => {
      await request(`/api/user-regex-rules/${row.id}`, { method: 'DELETE' })
    }, 'myRules.deleted')
  }

  const search = () => {
    const params = new URLSearchParams()
    if (users.length > 0) params.set('owner', ownerId)
    if (keyword.trim()) params.set('q', keyword.trim())
    router.push(`/my-rules${params.toString() ? `?${params.toString()}` : ''}`)
  }

  const typeLabel = (key: string) => t(`regex.type.${key}`)

  return (
    <>
      <div className="filter-bar">
        {users.length > 0 && (
          <div className="field">
            <label htmlFor="my-rules-owner">{t('myRules.owner')}</label>
            <select
              defaultValue={ownerId}
              id="my-rules-owner"
              onChange={(event) => router.push(`/my-rules?owner=${event.target.value}`)}
            >
              {users.map((user) => (
                <option key={user.id} value={user.id}>
                  {user.email}
                </option>
              ))}
            </select>
          </div>
        )}
        {/* 搜索框按内容定宽，不跟着筛选条铺开 */}
        <div className="field" style={{ flex: '0 1 320px' }}>
          <label htmlFor="my-rules-q">{t('common.search')}</label>
          <input
            id="my-rules-q"
            onChange={(event) => setKeyword(event.target.value)}
            onKeyDown={(event) => event.key === 'Enter' && search()}
            placeholder={t('myRules.searchPlaceholder')}
            value={keyword}
          />
        </div>
        <button onClick={search} type="button">{t('common.filter')}</button>
        <button
          className="button primary"
          disabled={!canWrite || busy || atLimit}
          onClick={() => setCreating((value) => !value)}
          title={atLimit ? t('myRules.limit').replace('{n}', String(PERSONAL_RULE_LIMIT)) : undefined}
          type="button"
        >
          {creating ? t('common.cancel') : t('myRules.add')}
        </button>
      </div>

      <p className="muted" style={{ fontSize: 12, margin: '0 0 12px' }}>
        {t('myRules.personalFirst')}
        {atLimit ? ` ${t('myRules.limit').replace('{n}', String(PERSONAL_RULE_LIMIT))}` : ''}
        {!canWrite ? ` ${t('myRules.readOnly')}` : ''}
      </p>
      {error && (
        <p className="my-rule-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="muted" role="status">
          {notice}
        </p>
      )}

      {creating && canWrite && !atLimit && (
        <div className="card my-rule-panel">
          <RuleFields canPickCustomers={!scopeRestricted} customers={customers} form={createForm} id="rule-new" onChange={setCreateForm} />
          <div className="my-rule-actions">
            <button className="button primary" disabled={busy || !createForm.name || !createForm.pattern} onClick={submitCreate} type="button">
              {busy ? t('common.busy') : t('myRules.add')}
            </button>
          </div>
        </div>
      )}

      <ResizableTable storageKey="my-rules.list">
        <table>
          <thead>
            <tr>
              <th>{t('myRules.col.name')}</th>
              <th>{t('myRules.col.type')}</th>
              <th>{t('myRules.col.pattern')}</th>
              <th>{t('myRules.col.customers')}</th>
              <th>{t('regex.col.priority')}</th>
              <th>{t('myRules.col.status')}</th>
              {canWrite && <th>{t('truth.col.actions')}</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) =>
              editingId === row.id ? (
                <Fragment key={row.id}>
                  <tr>
                    <td>{row.name}</td>
                    <td>{typeLabel(inferParamType(row.name))}</td>
                    <td className="my-rule-pattern mono" title={row.pattern}>{row.pattern}</td>
                    <CustomerCell allLabel={t('myRules.allCustomers')} row={row} />
                    <td className="mono-num">{row.priority}</td>
                    <td>
                      <StatusBadge value={row.enabled ? 'active' : 'disabled'} />
                    </td>
                    {canWrite && <td />}
                  </tr>
                  {/* 编辑面板在行下方通栏展开：字段多，挤在操作列里会把行撑得很高 */}
                  <tr className="table-edit-panel">
                    <td colSpan={columns}>
                      <RuleFields canPickCustomers={!scopeRestricted} customers={customers} form={editForm} id={`rule-${row.id}`} onChange={setEditForm} />
                      <div className="my-rule-actions">
                        <button
                          className="button primary"
                          disabled={busy || !editForm.name || !editForm.pattern}
                          onClick={() => submitEdit(row.id)}
                          type="button"
                        >
                          {busy ? t('common.busy') : t('common.save')}
                        </button>
                        <button className="button" disabled={busy} onClick={() => setEditingId('')} type="button">
                          {t('common.cancel')}
                        </button>
                      </div>
                    </td>
                  </tr>
                </Fragment>
              ) : (
                <tr key={row.id}>
                  <td>{row.name}</td>
                  <td>{typeLabel(inferParamType(row.name))}</td>
                  <td className="my-rule-pattern mono" title={row.pattern}>{row.pattern}</td>
                  <CustomerCell allLabel={t('myRules.allCustomers')} row={row} />
                  <td className="mono-num">{row.priority}</td>
                  <td>
                    <StatusBadge value={row.enabled ? 'active' : 'disabled'} />
                  </td>
                  {canWrite && (
                    <td>
                      <div className="my-rule-row-actions">
                        <button className="button" disabled={busy} onClick={() => toggleEnabled(row)} type="button">
                          {row.enabled ? t('common.disable') : t('common.enable')}
                        </button>
                        <button
                          className="button"
                          disabled={busy}
                          onClick={() => {
                            setEditingId(row.id)
                            setError('')
                            setNotice('')
                            setEditForm({
                              name: row.name,
                              pattern: row.pattern,
                              flags: row.flags,
                              priority: row.priority,
                              enabled: row.enabled,
                              applicableCustomerIds: row.customers.map((customer) => customer.id),
                            })
                          }}
                          type="button"
                        >
                          {t('common.edit')}
                        </button>
                        <button className="button danger" disabled={busy} onClick={() => remove(row)} type="button">
                          {t('common.delete')}
                        </button>
                      </div>
                    </td>
                  )}
                </tr>
              ),
            )}
            {rows.length === 0 && (
              <tr>
                <td className="muted" colSpan={columns} style={{ padding: 24, textAlign: 'center' }}>
                  {t('myRules.empty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </ResizableTable>
    </>
  )
}
