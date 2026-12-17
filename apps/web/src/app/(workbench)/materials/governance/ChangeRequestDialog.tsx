'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'

import { useT } from '@/i18n/I18nProvider'

export type ChangeRequestType = 'create' | 'update' | 'deprecate' | 'merge'
const REQUEST_TYPES: ChangeRequestType[] = ['create', 'update', 'deprecate', 'merge']
const LIFECYCLE_STATUSES = ['active', 'trial', 'eol', 'unknown'] as const

// 物料主档上「修改申请」能改的字段，与 materials 模块服务里的允许清单一致。关联字段（所属类目、制造商主数据）放的是记录 ID，空串表示清空
type MaterialForm = {
  materialCode: string
  normalizedName: string
  category: string
  categoryNode: string
  manufacturer: string
  manufacturerRef: string
  manufacturerPN: string
  defaultPackage: string
  lifecycleStatus: string
  isActive: boolean
}
export type MaterialOption = MaterialForm & { id: string }

const EMPTY_FORM: MaterialForm = {
  materialCode: '',
  normalizedName: '',
  category: '',
  categoryNode: '',
  manufacturer: '',
  manufacturerRef: '',
  manufacturerPN: '',
  defaultPackage: '',
  lifecycleStatus: 'active',
  isActive: true,
}

const formOf = (material: MaterialOption): MaterialForm => {
  const { id: _id, ...form } = material
  return form
}

const JSON_HEADERS = { 'Content-Type': 'application/json' }

const asOptions = (value: unknown): MaterialOption[] =>
  Array.isArray(value)
    ? value
        .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
        .map((item) => ({
          id: String(item.id ?? ''),
          materialCode: String(item.materialCode ?? ''),
          normalizedName: String(item.normalizedName ?? ''),
          manufacturerPN: String(item.manufacturerPN ?? ''),
          category: String(item.category ?? ''),
          categoryNode: String(item.categoryNode ?? ''),
          manufacturer: String(item.manufacturer ?? ''),
          manufacturerRef: String(item.manufacturerRef ?? ''),
          defaultPackage: String(item.defaultPackage ?? ''),
          lifecycleStatus: LIFECYCLE_STATUSES.includes(item.lifecycleStatus as (typeof LIFECYCLE_STATUSES)[number])
            ? String(item.lifecycleStatus)
            : 'unknown',
          isActive: item.isActive === true,
        }))
        .filter((item) => item.id !== '')
    : []

// 选物料的检索框：输入之后 250 毫秒去查一次（/api/materials/search，按编码、名称、制造商 PN），从结果里点一条。
// 输入为空时不查；晚回来的旧结果丢掉（按请求的先后序号认）
const MaterialPicker = ({
  label,
  picked,
  onPick,
  testId,
}: {
  label: string
  picked: MaterialOption | null
  onPick: (material: MaterialOption | null) => void
  testId: string
}) => {
  const t = useT()
  const [keyword, setKeyword] = useState('')
  const [results, setResults] = useState<MaterialOption[]>([])
  const [searched, setSearched] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const sequence = useRef(0)

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current)
    },
    [],
  )

  const search = (value: string) => {
    const current = ++sequence.current
    fetch(`/api/materials/search?q=${encodeURIComponent(value)}`)
      .then(async (response) => (response.ok ? asOptions(((await response.json()) as { docs?: unknown }).docs) : []))
      .then((docs) => {
        if (current !== sequence.current) return
        setResults(docs)
        setSearched(true)
      })
      .catch(() => {
        if (current !== sequence.current) return
        setResults([])
        setSearched(true)
      })
  }

  const reset = () => {
    if (timer.current) clearTimeout(timer.current)
    sequence.current += 1
    setKeyword('')
    setResults([])
    setSearched(false)
  }

  return (
    <div className="field">
      <label htmlFor={`${testId}-search`}>{label}</label>
      {picked ? (
        <div className="cr-picked" data-testid={`${testId}-picked`}>
          <span className="mono">{picked.materialCode}</span>
          <span className="cr-picked-name">
            {picked.normalizedName}
            {picked.manufacturerPN ? ` · ${picked.manufacturerPN}` : ''}
          </span>
          <button className="button sm" onClick={() => onPick(null)} type="button">
            {t('gov.cr.repick')}
          </button>
        </div>
      ) : (
        <div className="cr-picker">
          <input
            autoComplete="off"
            data-testid={`${testId}-search`}
            id={`${testId}-search`}
            onChange={(event) => {
              const value = event.target.value
              setKeyword(value)
              setResults([])
              setSearched(false)
              if (timer.current) clearTimeout(timer.current)
              const query = value.trim()
              if (!query) return
              timer.current = setTimeout(() => search(query), 250)
            }}
            placeholder={t('gov.cr.searchPlaceholder')}
            value={keyword}
          />
          {keyword.trim() !== '' && searched && results.length === 0 && <p className="muted cr-picker-note">{t('gov.cr.searchEmpty')}</p>}
          {/* 结果是一列按钮，按列表读出来即可；不套 listbox / option 的角色，那套角色对键盘与选中状态另有要求 */}
          {results.length > 0 && (
            <ul className="cr-picker-options" data-testid={`${testId}-options`}>
              {results.map((item) => (
                <li key={item.id}>
                  <button
                    onClick={() => {
                      onPick(item)
                      reset()
                    }}
                    type="button"
                  >
                    <span className="mono">{item.materialCode}</span>
                    <span>{item.normalizedName}</span>
                    {item.manufacturerPN && <span className="muted">{item.manufacturerPN}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}

// 新建物料变更申请的对话框（原生 <dialog>，showModal() 渲染在顶层）。四种类型各自要填的内容不同：
//   新建——物料的各个字段；修改——选目标物料，表单按它当前的值预填，只提交改动的字段；
//   停用——只选目标物料；合并——选主物料与重复物料。原因必填。
// 权限、取值、编码是否被占用这些在服务里核对；这里只做不必发请求就能知道的那几项，免得白跑一趟
export const ChangeRequestDialog = ({
  open,
  onClose,
  initialType,
  initialTarget,
  initialDuplicate,
  targetMissing,
  categories,
  manufacturers,
  closeHref,
}: {
  open: boolean
  onClose: () => void
  initialType: ChangeRequestType
  initialTarget: MaterialOption | null
  initialDuplicate: MaterialOption | null
  targetMissing: boolean
  categories: Array<{ id: string; name: string }>
  manufacturers: Array<{ id: string; name: string }>
  // 关闭时回到的地址：从物料详情页带着参数进来时，地址里留着「新建」的参数，去掉它们，刷新之后对话框不会再弹出来
  closeHref: string
}) => {
  const router = useRouter()
  const t = useT()
  const [type, setType] = useState<ChangeRequestType>(initialType)
  const [target, setTarget] = useState<MaterialOption | null>(initialTarget)
  const [duplicate, setDuplicate] = useState<MaterialOption | null>(initialDuplicate)
  const [form, setForm] = useState<MaterialForm>(initialTarget ? formOf(initialTarget) : { ...EMPTY_FORM })
  const [reason, setReason] = useState('')
  const [error, setError] = useState(targetMissing ? t('gov.cr.targetMissing') : '')
  const [busy, setBusy] = useState(false)
  const dialogRef = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open && !dialog.open) dialog.showModal()
    else if (!open && dialog.open) dialog.close()
  }, [open])

  const close = () => {
    onClose()
    // 地址里带着预填参数时（从物料详情页、重复物料页签进来），去掉它们
    if (window.location.search.includes('new=')) router.replace(closeHref, { scroll: false })
  }

  const setField = <K extends keyof MaterialForm>(key: K, value: MaterialForm[K]) => setForm((current) => ({ ...current, [key]: value }))

  const pickTarget = (material: MaterialOption | null) => {
    setTarget(material)
    // 「修改」的表单跟着目标物料走：换了物料，预填的值也换
    if (type === 'update') setForm(material ? formOf(material) : { ...EMPTY_FORM })
  }

  const switchType = (next: ChangeRequestType) => {
    setType(next)
    // 改成「修改」时，已经选好的目标物料的当前值预填进表单
    if (next === 'update') setForm(target ? formOf(target) : { ...EMPTY_FORM })
  }

  const validate = (): string => {
    if (type !== 'create' && !target) return t('gov.cr.err.target')
    if (type === 'create' && (!form.materialCode.trim() || !form.normalizedName.trim())) return t('gov.cr.err.codeName')
    if (type === 'merge') {
      if (!duplicate) return t('gov.cr.err.duplicate')
      if (target && duplicate.id === target.id) return t('gov.cr.err.same')
    }
    if (type === 'update' && target && changedFields(target).length === 0) return t('gov.cr.err.noChange')
    if (!reason.trim()) return t('gov.cr.err.reason')
    return ''
  }

  // 「修改」只提交与目标物料当前值不同的字段
  const changedFields = (current: MaterialOption): Array<[keyof MaterialForm, MaterialForm[keyof MaterialForm]]> => {
    const currentForm = formOf(current)
    return (Object.keys(form) as Array<keyof MaterialForm>)
      .filter((key) => form[key] !== currentForm[key])
      .map((key) => [key, form[key]])
  }

  const submit = async () => {
    const problem = validate()
    if (problem) {
      setError(problem)
      return
    }
    let proposedChanges: Record<string, unknown> = {}
    if (type === 'create') {
      // 没填的可选字段不提交
      proposedChanges = Object.fromEntries(
        (Object.keys(form) as Array<keyof MaterialForm>)
          .filter((key) => key === 'lifecycleStatus' || key === 'isActive' || String(form[key]).trim() !== '')
          .map((key) => [key, typeof form[key] === 'string' ? form[key].trim() : form[key]]),
      )
    } else if (type === 'update' && target) {
      proposedChanges = Object.fromEntries(changedFields(target).map(([key, value]) => [key, value]))
    }
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/materials/change-requests', {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({
          requestType: type,
          targetMaterialId: type === 'create' ? null : target?.id ?? null,
          duplicateMaterialId: type === 'merge' ? duplicate?.id ?? null : null,
          proposedChanges,
          reason: reason.trim(),
        }),
      })
      const result = (await response.json().catch(() => ({}))) as { success?: boolean; message?: string; request?: { id?: string } }
      if (!response.ok || !result.success) throw new Error(result.message || t('gov.cr.err.submit'))
      const id = String(result.request?.id ?? '')
      onClose()
      // 回到列表并定位到刚提交的那一条（地址里不再带预填参数）
      router.push(`/materials/governance?tab=requests&focus=${encodeURIComponent(id)}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('gov.cr.err.submit'))
    } finally {
      setBusy(false)
    }
  }

  const showFields = type === 'create' || type === 'update'

  return (
    <dialog
      className="rw-dialog cr-dialog"
      data-testid="cr-dialog"
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
      onClose={onClose}
      ref={dialogRef}
    >
      <form
        className="rw-dialog-form"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <h3>{t('gov.cr.dialogTitle')}</h3>
        <div className="field">
          <label htmlFor="cr-type">{t('gov.cr.type')}</label>
          <select data-testid="cr-type" id="cr-type" onChange={(event) => switchType(event.target.value as ChangeRequestType)} value={type}>
            {REQUEST_TYPES.map((item) => (
              <option key={item} value={item}>
                {t(`gov.requestType.${item}`)}
              </option>
            ))}
          </select>
        </div>

        {type !== 'create' && <MaterialPicker label={type === 'merge' ? t('gov.cr.primary') : t('gov.cr.target')} onPick={pickTarget} picked={target} testId="cr-target" />}
        {type === 'merge' && <MaterialPicker label={t('gov.cr.duplicate')} onPick={setDuplicate} picked={duplicate} testId="cr-duplicate" />}

        {type === 'create' && <p className="muted">{t('gov.cr.createHint')}</p>}
        {type === 'update' && <p className="muted">{t('gov.cr.updateHint')}</p>}
        {type === 'deprecate' && <p className="muted">{t('gov.cr.deprecateHint')}</p>}
        {type === 'merge' && <p className="muted">{t('gov.cr.mergeHint')}</p>}

        {showFields && (
          <div className="cr-fields">
            <div className="field">
              <label htmlFor="cr-materialCode">{t('gov.cr.newCode')}</label>
              <input data-testid="cr-materialCode" id="cr-materialCode" onChange={(event) => setField('materialCode', event.target.value)} value={form.materialCode} />
            </div>
            <div className="field">
              <label htmlFor="cr-normalizedName">{t('gov.cr.newName')}</label>
              <input data-testid="cr-normalizedName" id="cr-normalizedName" onChange={(event) => setField('normalizedName', event.target.value)} value={form.normalizedName} />
            </div>
            <div className="field">
              <label htmlFor="cr-category">{t('gov.cr.category')}</label>
              <input data-testid="cr-category" id="cr-category" onChange={(event) => setField('category', event.target.value)} value={form.category} />
            </div>
            <div className="field">
              <label htmlFor="cr-categoryNode">{t('gov.cr.categoryNode')}</label>
              <select data-testid="cr-categoryNode" id="cr-categoryNode" onChange={(event) => setField('categoryNode', event.target.value)} value={form.categoryNode}>
                <option value="">{t('gov.cr.noCategoryNode')}</option>
                {categories.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="cr-manufacturer">{t('gov.cr.manufacturer')}</label>
              <input data-testid="cr-manufacturer" id="cr-manufacturer" onChange={(event) => setField('manufacturer', event.target.value)} value={form.manufacturer} />
            </div>
            <div className="field">
              <label htmlFor="cr-manufacturerRef">{t('gov.cr.manufacturerRef')}</label>
              <select
                data-testid="cr-manufacturerRef"
                id="cr-manufacturerRef"
                onChange={(event) => setField('manufacturerRef', event.target.value)}
                value={form.manufacturerRef}
              >
                <option value="">{t('gov.cr.noManufacturerRef')}</option>
                {manufacturers.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="cr-manufacturerPN">{t('gov.cr.manufacturerPN')}</label>
              <input data-testid="cr-manufacturerPN" id="cr-manufacturerPN" onChange={(event) => setField('manufacturerPN', event.target.value)} value={form.manufacturerPN} />
            </div>
            <div className="field">
              <label htmlFor="cr-defaultPackage">{t('gov.cr.package')}</label>
              <input data-testid="cr-defaultPackage" id="cr-defaultPackage" onChange={(event) => setField('defaultPackage', event.target.value)} value={form.defaultPackage} />
            </div>
            <div className="field">
              <label htmlFor="cr-lifecycleStatus">{t('gov.cr.lifecycle')}</label>
              <select
                data-testid="cr-lifecycleStatus"
                id="cr-lifecycleStatus"
                onChange={(event) => setField('lifecycleStatus', event.target.value)}
                value={form.lifecycleStatus}
              >
                {LIFECYCLE_STATUSES.map((item) => (
                  <option key={item} value={item}>
                    {t(`mat.lifecycle.${item}`)}
                  </option>
                ))}
              </select>
            </div>
            <div className="field cr-check">
              <label className="inline-check" htmlFor="cr-isActive">
                <input checked={form.isActive} data-testid="cr-isActive" id="cr-isActive" onChange={(event) => setField('isActive', event.target.checked)} type="checkbox" />
                {t('gov.cr.active')}
              </label>
            </div>
          </div>
        )}

        <div className="field">
          <label htmlFor="cr-reason">{t('gov.cr.reason')}</label>
          <textarea
            data-testid="cr-reason"
            id="cr-reason"
            maxLength={2000}
            onChange={(event) => setReason(event.target.value)}
            placeholder={t('gov.cr.reasonPlaceholder')}
            rows={3}
            value={reason}
          />
        </div>

        {error && (
          <p className="notif-error notif-error-bar" data-testid="cr-error" role="alert">
            {error}
          </p>
        )}

        <div className="rq-dialog-actions">
          <button className="button" onClick={close} type="button">
            {t('common.cancel')}
          </button>
          <button className="button primary" data-testid="cr-submit" disabled={busy} type="submit">
            {busy ? t('common.submitting') : t('gov.cr.submit')}
          </button>
        </div>
      </form>
    </dialog>
  )
}

// 「新建申请」按钮和它的对话框。open 由这里管：点按钮打开；从物料详情页、重复物料页签带着参数进来时
// （tab=requests&new=…&target=…）页面一打开就弹出对话框。关掉之后对话框留在页面里，再点按钮打开时刚才填的内容还在
export const NewChangeRequestButton = ({
  initialOpen,
  ...rest
}: {
  initialOpen: boolean
  initialType: ChangeRequestType
  initialTarget: MaterialOption | null
  initialDuplicate: MaterialOption | null
  targetMissing: boolean
  categories: Array<{ id: string; name: string }>
  manufacturers: Array<{ id: string; name: string }>
  closeHref: string
}) => {
  const t = useT()
  const [open, setOpen] = useState(initialOpen)
  return (
    <>
      <button className="button sm primary" data-testid="cr-new" onClick={() => setOpen(true)} type="button">
        {t('gov.newRequest')}
      </button>
      <ChangeRequestDialog {...rest} onClose={() => setOpen(false)} open={open} />
    </>
  )
}
