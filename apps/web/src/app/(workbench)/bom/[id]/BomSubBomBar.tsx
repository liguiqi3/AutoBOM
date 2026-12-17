'use client'

import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'

import { ResizableTable } from '@/components/ResizableTable'
import { StatusBadge } from '@/components/StatusBadge'
import { useLocale, useT } from '@/i18n/I18nProvider'
import { countText } from '@/i18n/dictionaries'
import type { Translator } from '@/i18n/language'
import type { BomSubBomRowOption, BomSubBomSearch, BomSubBomView } from '@/modules/bom/client'

// BOM 详情页的「子 BOM」一栏（多级 BOM，清单第 164 节）：这份 BOM 里引用了子 BOM 的行、别的 BOM 里引用了这一份的行；
// 有「数据：维护」权限的账号还能在这里给某一行设置或取消引用（与在后台改 BOM 行是同一个权限点）。
// 核对在服务里（同一个客户、不成环、层数有上限、冻结 / 已交付 / 已归档的不改），不合适的原因显示在这一栏里。
// 设置用的两个下拉各带一个搜索框（清单第 172 节）：不输入关键字时是页面渲染好的选项（当前页上的行、最近上传的子 BOM），
// 输入之后在这份 BOM 的全部行、同一个客户的全部 BOM 里找。
// 没有引用、也不能设置时不渲染，不给页面添噪音

// 下拉里的一个选项；行带着行号（提示里要写「第几行」，搜出来的行不在当前页上，页面渲染好的数据里没有它），
// 子 BOM 带着版本标识（同理：搜出来的子 BOM 不在最近上传的那 200 份里，页面渲染好的数据里也没有它）
type PickerOption = { id: string; label: string; rowNo?: number; versionLabel?: string }

// 下拉里一行怎么写：行号（多工作表时带工作表名）、客户料号、位号、描述，空的不写；已经引用了子 BOM 的在后面标出来，免得不知情地换掉
const rowLabel = (t: Translator, row: BomSubBomRowOption, referencing: string) =>
  `${[`#${row.rowNo}${row.sheet ? ` (${row.sheet})` : ''}`, row.customerPartNumber, row.refdes, row.description].filter(Boolean).join(' · ')}${
    referencing ? ` · ${t('bom.subBom.current').replace('{label}', referencing)}` : ''
  }`

const optionsOf = (t: Translator, body: BomSubBomSearch): PickerOption[] =>
  body.kind === 'rows'
    ? body.rows.map((row) => ({ id: row.id, label: rowLabel(t, row, row.subBom?.versionLabel ?? ''), rowNo: row.rowNo }))
    : body.options.map((option) => ({ id: option.id, label: [option.versionLabel, option.projectName].filter(Boolean).join(' · '), versionLabel: option.versionLabel }))

const fetchSubBomOptions = async (bomFileId: string, kind: 'rows' | 'targets', keyword: string, signal: AbortSignal): Promise<BomSubBomSearch> => {
  const response = await fetch(`/api/bom/${bomFileId}/sub-bom?kind=${kind}&q=${encodeURIComponent(keyword)}`, { signal })
  const body = (await response.json().catch(() => null)) as (BomSubBomSearch & { success?: boolean }) | null
  if (!response.ok || !body?.success || (body.kind !== 'rows' && body.kind !== 'targets')) throw new Error(`searching ${kind} failed: ${response.status}`)
  return body
}

// 一个下拉加它前面的搜索框。输入之后停顿一下再去查，结果换掉下拉里的选项，匹配的总数写在下面；
// 关键字又变了的时候上一次的请求作废。选中的那一项在换了关键字之后仍留在下拉里（否则下拉会显示成没选）
const SubBomPicker = ({
  bomFileId,
  kind,
  label,
  testId,
  placeholder,
  prompt,
  initialOptions,
  value,
  onPick,
  disabled,
}: {
  bomFileId: string
  kind: 'rows' | 'targets'
  label: string
  testId: string
  placeholder: string
  prompt: string
  // 不输入关键字时的选项（页面渲染好的：当前页上的行、最近上传的子 BOM）
  initialOptions: PickerOption[]
  value: string
  // 选中了哪一项（选回「请选择」时是 null）：带着行号，设置之后的提示要用
  onPick: (option: PickerOption | null) => void
  disabled: boolean
}) => {
  const t = useT()
  const locale = useLocale()
  const [keyword, setKeyword] = useState('')
  // 查完的结果：body 为 null 是这一次查失败了
  const [result, setResult] = useState<{ keyword: string; body: BomSubBomSearch | null } | null>(null)
  // 选中的那一项：换了关键字、它不在当前的列表里时还要显示
  const [picked, setPicked] = useState<PickerOption | null>(null)
  const wanted = keyword.trim()
  // 此刻要的是哪个关键字的结果：晚到的旧结果不收
  const latest = useRef(wanted)

  useEffect(() => {
    latest.current = wanted
    if (!wanted) return
    const controller = new AbortController()
    // 输入过程中停顿一下再查，不必每敲一个字符都请求一次
    const timer = setTimeout(() => {
      void fetchSubBomOptions(bomFileId, kind, wanted, controller.signal).then(
        (body) => {
          if (latest.current === wanted) setResult({ keyword: wanted, body })
        },
        () => {
          if (latest.current === wanted) setResult({ keyword: wanted, body: null })
        },
      )
    }, 250)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [bomFileId, kind, wanted])

  const current = result !== null && result.keyword === wanted ? result : null
  const settled = current?.body ?? null
  const failed = current !== null && current.body === null
  const searching = wanted !== '' && settled === null && !failed
  const options = settled ? optionsOf(t, settled) : initialOptions
  const chosen = options.find((option) => option.id === value)
  const visible = value && !chosen && picked?.id === value ? [picked, ...options] : options
  const note = searching
    ? t('bom.subBom.searching')
    : failed
      ? t('bom.subBom.searchFailed')
      : settled && settled.matched === 0
        ? t('bom.subBom.searchNone')
        : settled && settled.matched > settled.limit
          ? countText(locale, 'bom.subBom.searchMore', settled.matched, { max: settled.limit })
          : ''

  return (
    <div style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', fontSize: 13, gap: 8 }}>
      {/* 手机宽度下「叫法、搜索框、下拉」放不进一行：允许在 label 里面折行（清单第 190 节，不改这一条整个页面会被撑宽） */}
      <label style={{ alignItems: 'center', display: 'inline-flex', flexWrap: 'wrap', gap: 8, maxWidth: '100%', minWidth: 0 }}>
        <span>{label}</span>
        <input
          aria-label={label}
          data-testid={`${testId}-search`}
          disabled={disabled}
          onChange={(event) => setKeyword(event.target.value)}
          // 回车只用来找，不触发「引用」
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.preventDefault()
          }}
          placeholder={placeholder}
          style={{ maxWidth: 260, minWidth: 200 }}
          type="search"
          value={keyword}
        />
        <select
          aria-label={label}
          data-testid={testId}
          disabled={disabled}
          onChange={(event) => {
            const option = visible.find((entry) => entry.id === event.target.value) ?? null
            setPicked(option)
            onPick(option)
          }}
          style={{ maxWidth: '100%' }}
          value={value}
        >
          <option value="">{prompt}</option>
          {visible.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      {note && (
        <span aria-live="polite" className="muted" data-testid={`${testId}-status`} style={{ fontSize: 12, width: '100%' }}>
          {note}
        </span>
      )}
    </div>
  )
}

export const BomSubBomBar = ({
  bomFileId,
  subBoms,
  rowOptions,
}: {
  bomFileId: string
  subBoms: BomSubBomView
  // 当前页上的行：不输入关键字时下拉里就是它们，别的行在搜索框里按关键字找
  rowOptions: BomSubBomRowOption[]
}) => {
  const router = useRouter()
  const t = useT()
  // 选中的行与子 BOM：行带着行号
  const [rowChoice, setRowChoice] = useState<PickerOption | null>(null)
  const [targetChoice, setTargetChoice] = useState<PickerOption | null>(null)
  const rowId = rowChoice?.id ?? ''
  const targetId = targetChoice?.id ?? ''
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  // 设置成功之后加一：两个下拉（连着搜索框里的关键字与结果）从头开始，不留过时的「已引用」标记
  const [formVersion, setFormVersion] = useState(0)

  if (subBoms.rows.length === 0 && subBoms.usages.length === 0 && !subBoms.canMaintain) return null

  // 提示里写的是「第 {row} 行」：这里只给行号。搜出来的行不在当前页上、可能还没出现在引用清单里，行号取选中时记下的
  const labelOfRow = (id: string) => {
    const row = subBoms.rows.find((entry) => entry.rowId === id) ?? rowOptions.find((entry) => entry.id === id)
    if (row) return String(row.rowNo)
    return rowChoice?.id === id && rowChoice.rowNo !== undefined ? String(rowChoice.rowNo) : ''
  }
  // 被引用的那一份的名字：这一栏里已经引用着它的行、不输入关键字时下拉里的选项，或者刚从搜索结果里选中的那一份
  // （不在最近上传的 200 份里时前两处都没有它；名字取选中时记下的，不然提示里写出来的是一串编号）
  const labelOfSubBom = (id: string | null) => {
    if (!id) return ''
    const known = subBoms.rows.find((entry) => entry.subBom?.id === id)?.subBom
    const searched = targetChoice?.id === id ? targetChoice.versionLabel : undefined
    return known?.versionLabel || subBoms.options.find((option) => option.id === id)?.versionLabel || searched || id
  }

  const save = async (id: string, subBomId: string | null, done: string) => {
    setBusy(true)
    setNotice('')
    setError('')
    try {
      const response = await fetch(`/api/bom/${bomFileId}/sub-bom`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rowId: id, subBomId }),
      })
      const body = (await response.json().catch(() => ({}))) as { success?: boolean; message?: string }
      if (!response.ok || !body.success) throw new Error(body.message || t('bom.subBom.failed'))
      setNotice(done.replace('{row}', labelOfRow(id)).replace('{label}', labelOfSubBom(subBomId)))
      setRowChoice(null)
      setTargetChoice(null)
      setFormVersion((version) => version + 1)
      router.refresh()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('bom.subBom.failed'))
    } finally {
      setBusy(false)
    }
  }

  // 不输入关键字时的选项：当前页上的行（已经引用了的标出来）、最近上传的子 BOM
  const initialRows = rowOptions.map((row) => ({ id: row.id, label: rowLabel(t, row, row.subBom?.versionLabel ?? ''), rowNo: row.rowNo }))
  const initialTargets = subBoms.options.map((option) => ({ id: option.id, label: [option.versionLabel, option.projectName].filter(Boolean).join(' · '), versionLabel: option.versionLabel }))

  return (
    <section className="card" data-testid="bom-sub-bom-bar" style={{ marginBottom: 14, padding: '10px 14px' }}>
      <div style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', fontSize: 13, gap: 10, marginBottom: 8 }}>
        <strong style={{ fontSize: 13 }}>{t('bom.subBom.title')}</strong>
        <span className="muted">{t('bom.subBom.desc')}</span>
      </div>

      {subBoms.usages.length > 0 && (
        <p style={{ fontSize: 13, margin: '0 0 8px' }}>
          <span className="muted">{t('bom.subBom.usedBy')}</span>{' '}
          {subBoms.usages.map((usage) => (
            <span key={usage.rowId} style={{ marginRight: 12 }}>
              <Link href={`/bom/${usage.bomFileId}?row=${usage.rowId}`}>{usage.versionLabel}</Link> <span className="mono-num muted">#{usage.rowNo}</span>
            </span>
          ))}
        </p>
      )}

      {subBoms.rows.length > 0 ? (
        <ResizableTable storageKey="bom.detail.sub-bom" style={{ marginBottom: subBoms.canMaintain ? 10 : 0 }}>
          <table data-testid="bom-sub-bom-rows">
            <thead>
              <tr>
                <th>#</th>
                <th>{t('bom.col.customerCode')}</th>
                <th>{t('field.refdes')}</th>
                <th>{t('field.qty')}</th>
                <th>{t('bom.subBom.title')}</th>
                <th>{t('field.status')}</th>
                {subBoms.canMaintain && <th>{t('field.action')}</th>}
              </tr>
            </thead>
            <tbody>
              {subBoms.rows.map((row) => (
                <tr key={row.rowId}>
                  <td className="mono-num">{row.rowNo}</td>
                  <td className="mono">{row.customerPartNumber || '—'}</td>
                  <td className="mono">{row.refdes || '—'}</td>
                  <td className="mono-num">{row.qty ?? '—'}</td>
                  <td>{row.subBom ? <Link href={`/bom/${row.subBom.id}`}>{row.subBom.versionLabel}</Link> : '—'}</td>
                  <td>{row.subBom ? <StatusBadge value={row.subBom.parseStatus} /> : '—'}</td>
                  {subBoms.canMaintain && (
                    <td>
                      <button className="button" data-testid="bom-sub-bom-clear" disabled={busy} onClick={() => void save(row.rowId, null, t('bom.subBom.clearDone'))} type="button">
                        {t('bom.subBom.clear')}
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </ResizableTable>
      ) : (
        subBoms.canMaintain ? <p className="muted" style={{ fontSize: 12, margin: '0 0 8px' }}>{t('bom.subBom.none')}</p> : null
      )}

      {subBoms.canMaintain && (
        <>
          <div style={{ display: 'flex', flexDirection: 'column', fontSize: 13, gap: 8 }}>
            <SubBomPicker
              bomFileId={bomFileId}
              disabled={busy}
              initialOptions={initialRows}
              kind="rows"
              key={`rows-${formVersion}`}
              label={t('bom.subBom.row')}
              onPick={setRowChoice}
              placeholder={t('bom.subBom.searchRow')}
              prompt={t('bom.subBom.pickRow')}
              testId="bom-sub-bom-row"
              value={rowId}
            />
            <SubBomPicker
              bomFileId={bomFileId}
              disabled={busy}
              initialOptions={initialTargets}
              kind="targets"
              key={`targets-${formVersion}`}
              label={t('bom.subBom.pick')}
              onPick={setTargetChoice}
              placeholder={t('bom.subBom.searchTarget')}
              prompt={t('bom.subBom.pickTarget')}
              testId="bom-sub-bom-target"
              value={targetId}
            />
            <div>
              <button
                className="button"
                data-testid="bom-sub-bom-set"
                disabled={busy || !rowId || !targetId}
                onClick={() => {
                  if (rowId && targetId) void save(rowId, targetId, t('bom.subBom.setDone'))
                }}
                type="button"
              >
                {busy ? t('common.busy') : t('bom.subBom.set')}
              </button>
            </div>
          </div>
          <p className="muted" style={{ fontSize: 12, margin: '6px 0 0' }}>{t('bom.subBom.hint')}</p>
        </>
      )}

      {notice && (
        <span role="status" style={{ color: 'var(--ok)', fontSize: 12, width: '100%' }}>
          {notice}
        </span>
      )}
      {error && (
        <span role="alert" style={{ color: 'var(--danger)', fontSize: 13, width: '100%' }}>
          {error}
        </span>
      )}
    </section>
  )
}
