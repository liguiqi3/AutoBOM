'use client'
import type { ReactNode } from 'react'


// 并排差异表（清单第 188 节）：像 Git Diff 的左右对照——左边一行号与各列、右边一行号与各列，中间一条竖线分开，
// 换了值的格子上底色。三种对比共用：换版对比（旧版 ↔ 新版）、转换对比（原始 BOM ↔ 转换后的物料）、
// 两个上传文件的对比（左文件 ↔ 右文件）。只管怎么画，差异怎么算、格子里放什么由调用处决定。
// 表头只有一行、没有跨列的单元格，所以列宽可以拖（ResizableTable 只认第一行表头）：调用处用 ResizableTable（storageKey 写死）把它包起来。
// 格子上带着 data-col（列的键），行上带着 data-kind（差异类型），用例按它们找格子、数行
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

export type DiffSide = {
  // 行号那一格；不给时留空
  line?: ReactNode
  // 行号旁的标记：新增行右侧的 +、删除行左侧的 −
  mark?: '+' | '-'
  cells: Record<string, ReactNode>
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
}

const TONE_CLASS: Record<DiffTone, string> = {
  added: 'diff-tone-added',
  removed: 'diff-tone-removed',
  changed: 'diff-tone-changed',
  pending: 'diff-tone-pending',
  kept: 'diff-tone-kept',
  muted: 'diff-tone-muted',
}

export const DiffSplitTable = ({ testId, leftTitle, rightTitle, columns, rightColumns, actionsTitle = '', rows, emptyText = '' }: Props) => {
  const right = rightColumns ?? columns
  const selectable = rows.some((row) => row.select)
  const hasActions = actionsTitle !== '' || rows.some((row) => row.actions)
  const prefix = testId ? `${testId}-` : ''
  const cellClass = (column: DiffColumn, tone: DiffTone | undefined) =>
    [column.mono ? 'diff-mono' : '', column.num ? 'diff-num' : '', column.clamp ? 'diff-clamp' : '', tone ? TONE_CLASS[tone] : ''].filter(Boolean).join(' ')

  const renderSide = (side: 'left' | 'right', row: DiffRow) => {
    const value = row[side]
    const sideColumns = side === 'left' ? columns : right
    const blankTone = value.empty === 'added' ? 'diff-blank-added' : value.empty === 'removed' ? 'diff-blank-removed' : ''
    return (
      <>
        <td className={side === 'right' ? `diff-gutter diff-divider` : 'diff-gutter'}>
          {value.line ?? ''}
          {value.mark === '+' && <span className="diff-mark-added">+</span>}
          {value.mark === '-' && <span className="diff-mark-removed">−</span>}
        </td>
        {sideColumns.map((column) => {
          const content = value.cells[column.key] ?? ''
          return (
            <td
              className={`${cellClass(column, value.tones?.[column.key])} ${value.empty ? blankTone : ''}`}
              data-col={column.key}
              key={column.key}
              style={column.clamp ? { maxWidth: column.clamp } : undefined}
              title={column.clamp && typeof content === 'string' ? content : undefined}
            >
              {content}
            </td>
          )
        })}
      </>
    )
  }

  return (
    <table className="diff-table">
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
            <tr data-kind={row.kind} data-testid={`${prefix}row-${row.key}`} key={row.key}>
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
