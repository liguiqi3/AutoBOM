'use client'
import { useEffect, useRef, useState, type ReactNode } from 'react'

import { diffCellText, type TextDiffSegment } from '@autobom/core'
import { isActivatable, isTypingTarget } from '@/lib/utils/keyboard'


// 并排差异表（清单第 188 节）：像 Git Diff 的左右对照——左边一行号与各列、右边一行号与各列，中间一条竖线分开，
// 换了值的格子上底色。三种对比共用：换版对比（旧版 ↔ 新版）、转换对比（原始 BOM ↔ 转换后的物料）、
// 两个上传文件的对比（左文件 ↔ 右文件）。只管怎么画，差异怎么算、格子里放什么由调用处决定。
// 表头只有一行、没有跨列的单元格，所以列宽可以拖（ResizableTable 只认第一行表头）：调用处用 ResizableTable（storageKey 写死）把它包起来。
// 格子上带着 data-col（列的键），行上带着 data-kind（差异类型），用例按它们找格子、数行
// 第 189 节多三样：格子里变了的那几个词单独标出来（diffCellNodes）、当前行（currentKey，画上下两条线并滚到眼前）、
// 以及给调用处用的「上一处 / 下一处」与键盘操作的几个小件（DiffNav、useDiffNav、useDiffKeys、isTypingTarget）
export type DiffTone = 'added' | 'removed' | 'changed' | 'pending' | 'kept' | 'muted'

export type DiffColumn = {
  key: string
  label: string
  // 料号、编码这类等宽显示
  mono?: boolean
  // 数量这类右对齐的数字
  num?: boolean
  // 最宽多少像素：描述这类长文字超出的用省略号收尾，鼠标停上去看全文（并排的两张表很宽，靠它收进一屏）
  clamp?: number
}

// 格子里的内容：一段文字，或者「文字 + 带标记的画法」（标出了变了的那几个词；鼠标停上去的全文还是原来的文字）
export type DiffCellValue = ReactNode | { text: string; node: ReactNode }

export type DiffSide = {
  // 行号那一格；不给时留空
  line?: ReactNode
  // 行号旁的标记：新增行右侧的 +、删除行左侧的 −
  mark?: '+' | '-'
  cells: Record<string, DiffCellValue>
  tones?: Record<string, DiffTone>
  // 这一侧没有内容：added = 右侧新增（左侧留空），removed = 左侧被删（右侧留空）；只管留空那一侧的底色
  empty?: 'added' | 'removed'
}

export type DiffRow = {
  key: string
  // 差异类型，标在行上（data-kind），用例按它数行
  kind?: string
  left: DiffSide
  right: DiffSide
  // 勾选框；不需要批量操作的行不给
  select?: { checked: boolean; toggle: () => void; label: string } | null
  // 这一行的操作按钮
  actions?: ReactNode
}

type Props = {
  // 行的测试标记用它做前缀（<testId>-row-<键>）
  testId?: string
  // 两侧行号那一列的表头（例如「旧版」「新版」）
  leftTitle: string
  rightTitle: string
  columns: DiffColumn[]
  // 右侧的列与左侧不同时单独给（转换对比：左边是原始字段、右边是物料）；不给时两侧一样
  rightColumns?: DiffColumn[]
  // 操作列表头的名字；给了才有操作列
  actionsTitle?: string
  rows: DiffRow[]
  emptyText?: string
  // 当前行的键（用键盘或「上一处 / 下一处」走到的那一行）：画上下两条线，换行时滚到眼前
  currentKey?: string | null
  // 点一行：交给调用处（通常是把这一行设成当前行）。点在按钮、勾选框、链接上不算
  onRowClick?: (key: string) => void
}

const TONE_CLASS: Record<DiffTone, string> = {
  added: 'diff-tone-added',
  removed: 'diff-tone-removed',
  changed: 'diff-tone-changed',
  pending: 'diff-tone-pending',
  kept: 'diff-tone-kept',
  muted: 'diff-tone-muted',
}

// 带标记的一段文字：没变的词照常显示，这一侧多出来的词用 mark 标出来（左侧标红、右侧标绿，样式在全局样式表里）
export const DiffMarkedText = ({ segments }: { segments: TextDiffSegment[] }) => (
  <>
    {segments.map((segment, index) =>
      segment.type === 'same' ? (
        segment.text
      ) : (
        <mark className={`diff-seg diff-seg-${segment.type}`} key={index}>
          {segment.text}
        </mark>
      ),
    )}
  </>
)

// 一个换了值的格子两侧怎么画：两段文字差得不远时，把变了的那几个词单独标出来（左侧多出来的、右侧多出来的）；
// 差得太远、有一边是空的、或者只差大小写与空白时，照常显示原文（整格的底色已经说明它变了）
export const diffCellNodes = (before: string, after: string): { left: DiffCellValue; right: DiffCellValue } => {
  const diff = diffCellText(before, after)
  if (!diff) return { left: before, right: after }
  return {
    left: { text: before, node: <DiffMarkedText segments={diff.left} /> },
    right: { text: after, node: <DiffMarkedText segments={diff.right} /> },
  }
}

// 全局快捷键：按下去时交给 onKey。下面几种情况不交：焦点在能打字的地方、有弹窗开着、带着 Ctrl / Alt / Meta，
// 或者焦点在按钮、勾选框、链接上而按的是空格 / 回车（那是点它，交给浏览器）。按字母比较时不分大小写
export const useDiffKeys = (onKey: (key: string, event: KeyboardEvent) => void) => {
  const handler = useRef(onKey)
  useEffect(() => {
    handler.current = onKey
  }, [onKey])
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return
      if (isTypingTarget(event.target)) return
      if ((event.key === ' ' || event.key === 'Enter') && isActivatable(event.target)) return
      if (document.querySelector('dialog[open]')) return
      handler.current(event.key.length === 1 ? event.key.toLowerCase() : event.key, event)
    }
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [])
}

// 当前行（「上一处 / 下一处」与键盘走到的那一行）：没走过之前是 null（表里不画当前行）；到了头再走就绕回另一头。
// 按行的键记、不按第几行记：定完一行、服务端重新出数之后行会挪动甚至消失（按状态筛的时候定完的行就没了），按键找还能落在同一行上
export const useDiffNav = (keys: readonly string[]) => {
  const [currentKey, setCurrentKey] = useState<string | null>(null)
  const at = currentKey === null ? -1 : keys.indexOf(currentKey)
  // 往前 (+1) / 往后 (-1) 走一处；没有当前行时，往前从第一处开始、往后从最后一处开始
  const move = (delta: number) => {
    if (keys.length === 0) return
    const from = at < 0 ? (delta > 0 ? -1 : 0) : at
    setCurrentKey(keys[(from + delta + keys.length) % keys.length])
  }
  return { index: at < 0 ? null : at, key: at < 0 ? null : currentKey, setKey: setCurrentKey, move }
}

// 「上一处 / 下一处」与「第几 / 共几处」。文案由调用处按界面语言给；位置那一格只写数字（各语言读法一样）
export const DiffNav = ({ index, count, onMove, prev, next, position, start }: { index: number | null; count: number; onMove: (delta: number) => void; prev: string; next: string; position: string; start: string }) => (
  <div className="diff-nav" data-testid="diff-nav">
    <button className="button sm" data-testid="diff-nav-prev" disabled={count === 0} onClick={() => onMove(-1)} title={prev} type="button">
      ↑ {prev}
    </button>
    <span className="diff-nav-pos" data-testid="diff-nav-pos" title={position}>
      {index === null ? start : `${index + 1} / ${count}`}
    </span>
    <button className="button sm" data-testid="diff-nav-next" disabled={count === 0} onClick={() => onMove(1)} title={next} type="button">
      ↓ {next}
    </button>
  </div>
)

export const DiffSplitTable = ({ testId, leftTitle, rightTitle, columns, rightColumns, actionsTitle = '', rows, emptyText = '', currentKey = null, onRowClick }: Props) => {
  const right = rightColumns ?? columns
  const selectable = rows.some((row) => row.select)
  const hasActions = actionsTitle !== '' || rows.some((row) => row.actions)
  const prefix = testId ? `${testId}-` : ''
  const tableRef = useRef<HTMLTableElement>(null)
  const cellClass = (column: DiffColumn, tone: DiffTone | undefined) =>
    [column.mono ? 'diff-mono' : '', column.num ? 'diff-num' : '', column.clamp ? 'diff-clamp' : '', tone ? TONE_CLASS[tone] : ''].filter(Boolean).join(' ')
  // 当前行换了就滚到眼前（上下都留一点，看得见它的前后）
  useEffect(() => {
    if (!currentKey || !tableRef.current) return
    const row = tableRef.current.querySelector(`[data-testid="${prefix}row-${CSS.escape(currentKey)}"]`)
    row?.scrollIntoView({ block: 'center' })
  }, [currentKey, prefix])

  // data-side / data-label：手机宽度下样式表把每一行改成左右两列的格子（列名写在格子上），见 styles.css 里 .diff-table 的 media 段
  const renderSide = (side: 'left' | 'right', row: DiffRow) => {
    const value = row[side]
    const sideColumns = side === 'left' ? columns : right
    const blankTone = value.empty === 'added' ? 'diff-blank-added' : value.empty === 'removed' ? 'diff-blank-removed' : ''
    return (
      <>
        <td className={side === 'right' ? `diff-gutter diff-divider` : 'diff-gutter'} data-side={side}>
          {value.line ?? ''}
          {value.mark === '+' && <span className="diff-mark-added">+</span>}
          {value.mark === '-' && <span className="diff-mark-removed">−</span>}
        </td>
        {sideColumns.map((column) => {
          const raw = value.cells[column.key] ?? ''
          const marked = typeof raw === 'object' && raw !== null && 'node' in raw
          const content = marked ? raw.node : raw
          const text = typeof raw === 'string' ? raw : marked ? raw.text : ''
          return (
            <td
              className={`${cellClass(column, value.tones?.[column.key])} ${value.empty ? blankTone : ''}`}
              data-col={column.key}
              data-label={column.label}
              data-side={side}
              key={column.key}
              style={column.clamp ? { maxWidth: column.clamp } : undefined}
              title={column.clamp && text ? text : undefined}
            >
              {content}
            </td>
          )
        })}
      </>
    )
  }

  return (
    <table className="diff-table" ref={tableRef}>
      <thead>
        <tr>
          {selectable && <th className="diff-select" />}
          <th className="diff-gutter diff-side-left">{leftTitle}</th>
          {columns.map((column) => (
            <th className="diff-side-left" key={column.key}>
              {column.label}
            </th>
          ))}
          <th className="diff-gutter diff-divider diff-side-right">{rightTitle}</th>
          {right.map((column) => (
            <th className="diff-side-right" key={column.key}>
              {column.label}
            </th>
          ))}
          {hasActions && <th className="diff-actions">{actionsTitle}</th>}
        </tr>
      </thead>
      <tbody>
        {rows.length === 0 ? (
          <tr>
            <td className="diff-empty" colSpan={2 + columns.length + right.length}>
              {emptyText}
            </td>
          </tr>
        ) : (
          rows.map((row) => (
            <tr
              className={row.key === currentKey ? 'diff-current' : undefined}
              data-current={row.key === currentKey ? 'true' : undefined}
              data-kind={row.kind}
              data-testid={`${prefix}row-${row.key}`}
              key={row.key}
              onClick={
                onRowClick
                  ? (event) => {
                      // 点在按钮、勾选框、链接上不算点行
                      if (!(event.target as HTMLElement).closest('button, a, input, select, textarea, label, summary')) onRowClick(row.key)
                    }
                  : undefined
              }
            >
              {selectable && (
                <td className="diff-select">
                  {row.select && <input aria-label={row.select.label} checked={row.select.checked} onChange={row.select.toggle} type="checkbox" />}
                </td>
              )}
              {renderSide('left', row)}
              {renderSide('right', row)}
              {hasActions && (
                <td className="diff-actions">
                  <div className="diff-actions-inner">{row.actions ?? ''}</div>
                </td>
              )}
            </tr>
          ))
        )}
      </tbody>
    </table>
  )
}
