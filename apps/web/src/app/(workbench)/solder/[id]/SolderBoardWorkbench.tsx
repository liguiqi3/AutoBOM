'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'

import { PageTitle } from '@/components/AppShell'
import { useDiffKeys, useDiffNav } from '@/components/DiffSplitTable'
import { ResizableTable } from '@/components/ResizableTable'
import { useT } from '@/i18n/I18nProvider'
import { isActivatable } from '@/lib/utils/keyboard'
import { EMPTY_SOLDER_FILTER, filterSolderRows, rowFullyDone, type SolderBoardDetail, type SolderRowFilter } from '@/modules/solder/client'

// 焊接板工作台（清单第 194 节）：左表（BOM 行 + 进度）+ 右侧查看器（同源 iframe /solder/[id]/viewer）。
//   点一行 → 把这一行全部位号的 footprints 下标发给查看器（postMessage solder:highlight），板上整组高亮，
//   另一面的也高亮、只是被板子挡住时看得到轮廓；
//   点板上的元件 → 上游在自己的 BOM 行处理器里发 HIGHLIGHT_EVENT，桥接脚本转发（solder:ibom-highlight），
//   这里按位号找到对应行，选中并滚到可见；
//   空格把当前行整行标已焊 / 取消（焦点在能打字的控件里时 useDiffKeys 不交、焦点在按钮 / 勾选框 / 链接上时
//   isActivatable 不接管——「焦点在勾选框上按空格把勾去掉」的坑踩过）；↑ ↓ 移动当前行（useDiffNav：
//   按行的键记，筛选后行序变了也落得回去）。
//   进度勾完立即保存（PUT 全量），失败回滚并提示。
//   主题：iframe 地址带 ?theme=dark|light；页头的主题切换事件来了就换地址重新加载。
//   左右分隔（第 203 节）：左表与查看器之间是一条可拖动的竖向分隔栏（双击恢复默认、方向键微调，宽度按比例记在本机，
//   跨标签页与存储事件同步）；页头的「全屏查看」让整页进入浏览器的全屏（Esc 或再点退出），左表与查看器铺满窗口。
//   存储与全屏状态都经 useSyncExternalStore 读取（服务端快照是默认值，不在 effect 里 setState，水合不闪）。
const SPLIT_STORAGE_KEY = 'autobom-solder-split'
const SPLIT_CHANGE_EVENT = 'autobom-solder-split-change'
const DEFAULT_SPLIT = 46
const MIN_SPLIT = 25
const MAX_SPLIT = 75

const clampSplit = (value: number): number => Math.min(MAX_SPLIT, Math.max(MIN_SPLIT, value))

const readStoredSplit = (): number | null => {
  try {
    const stored = Number.parseFloat(window.localStorage.getItem(SPLIT_STORAGE_KEY) ?? '')
    return Number.isFinite(stored) ? clampSplit(stored) : null
  } catch {
    return null
  }
}

const subscribeSplit = (listener: () => void): (() => void) => {
  window.addEventListener(SPLIT_CHANGE_EVENT, listener)
  window.addEventListener('storage', listener)
  return () => {
    window.removeEventListener(SPLIT_CHANGE_EVENT, listener)
    window.removeEventListener('storage', listener)
  }
}

const readSplitSnapshot = (): number => readStoredSplit() ?? DEFAULT_SPLIT
const serverSplitSnapshot = (): number => DEFAULT_SPLIT

const writeStoredSplit = (value: number) => {
  const next = clampSplit(value)
  try {
    window.localStorage.setItem(SPLIT_STORAGE_KEY, String(Math.round(next * 10) / 10))
  } catch {
    // 存储不可用：本页照样生效（下面的事件仍会让组件重读）
  }
  window.dispatchEvent(new Event(SPLIT_CHANGE_EVENT))
}

const subscribeFullscreen = (listener: () => void): (() => void) => {
  document.addEventListener('fullscreenchange', listener)
  return () => document.removeEventListener('fullscreenchange', listener)
}
const readFullscreenSnapshot = (): boolean => document.fullscreenElement?.classList.contains('solder-page') ?? false
const emptySubscribe = (): (() => void) => () => undefined
const readCanFullscreenSnapshot = (): boolean => typeof document.documentElement.requestFullscreen === 'function'
const falseSnapshot = (): boolean => false

export const SolderBoardWorkbench = ({ board, canDelete }: { board: SolderBoardDetail; canDelete: boolean }) => {
  const router = useRouter()
  const t = useT()
  const [filter, setFilter] = useState<SolderRowFilter>(EMPTY_SOLDER_FILTER)
  // 进度：勾选是乐观更新，保存失败回滚到保存前的整份清单
  const [doneRefs, setDoneRefs] = useState<Set<string>>(() => new Set(board.doneRefs))
  const [saveError, setSaveError] = useState('')
  const [saving, setSaving] = useState(false)
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const tableRef = useRef<HTMLTableElement>(null)
  // 左右分栏：左栏占工作台宽度的百分比（默认 46%），拖动分隔栏或方向键改，记在本机
  const pageRef = useRef<HTMLDivElement>(null)
  const workbenchRef = useRef<HTMLDivElement>(null)
  const dragPointerRef = useRef<number | null>(null)
  const [dragging, setDragging] = useState(false)
  const split = useSyncExternalStore(subscribeSplit, readSplitSnapshot, serverSplitSnapshot)
  const isFullscreen = useSyncExternalStore(subscribeFullscreen, readFullscreenSnapshot, falseSnapshot)
  const canFullscreen = useSyncExternalStore(emptySubscribe, readCanFullscreenSnapshot, falseSnapshot)

  const ratioFromPointer = (clientX: number): number => {
    const box = workbenchRef.current?.getBoundingClientRect()
    if (!box || box.width <= 0) return split
    return clampSplit(((clientX - box.left) / box.width) * 100)
  }

  const startDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    event.preventDefault()
    dragPointerRef.current = event.pointerId
    setDragging(true)
    event.currentTarget.setPointerCapture?.(event.pointerId)
    writeStoredSplit(ratioFromPointer(event.clientX))
  }

  const moveDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (dragPointerRef.current !== event.pointerId) return
    writeStoredSplit(ratioFromPointer(event.clientX))
  }

  const endDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (dragPointerRef.current !== event.pointerId) return
    dragPointerRef.current = null
    setDragging(false)
    try {
      event.currentTarget.releasePointerCapture?.(event.pointerId)
    } catch {
      // 指针已经不在捕获里：不用管
    }
  }

  const onSplitterKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 5 : 2
    let next: number | null = null
    if (event.key === 'ArrowLeft') next = split - step
    else if (event.key === 'ArrowRight') next = split + step
    else if (event.key === 'Home') next = MIN_SPLIT
    else if (event.key === 'End') next = MAX_SPLIT
    else if (event.key === 'Enter') next = DEFAULT_SPLIT
    if (next === null) return
    event.preventDefault()
    writeStoredSplit(next)
  }

  const resetSplit = () => writeStoredSplit(DEFAULT_SPLIT)

  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else await pageRef.current?.requestFullscreen()
    } catch {
      setSaveError(t('solder.board.fullscreenFailed'))
    }
  }

  // 主题跟随页头（ThemeToggle 会发 autobom-theme-change；别的标签页改了会发 storage）：换地址重新加载 iframe。
  // 订阅与取值跟 ThemeToggle 是同一套（useSyncExternalStore，不在 effect 里 setState）
  const readTheme = useCallback((): 'dark' | 'light' => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'), [])
  const subscribeTheme = useCallback((callback: () => void) => {
    window.addEventListener('autobom-theme-change', callback)
    window.addEventListener('storage', callback)
    return () => {
      window.removeEventListener('autobom-theme-change', callback)
      window.removeEventListener('storage', callback)
    }
  }, [])
  const theme = useSyncExternalStore(subscribeTheme, readTheme, () => 'light' as const)

  const rows = board.rows
  const visibleRows = useMemo(() => filterSolderRows(rows, doneRefs, filter), [rows, doneRefs, filter])
  // 键盘导航按可见行的键走（useDiffNav 的 keys）；筛过的表里 ↑↓ 只在看得见的行之间走
  const nav = useDiffNav(visibleRows.map((row) => row.key))
  const navKey = nav.key

  const highlightInViewer = useCallback((ids: number[]) => {
    iframeRef.current?.contentWindow?.postMessage({ type: 'solder:highlight', ids }, window.location.origin)
  }, [])

  // 当前行变化时滚到眼前，并让查看器高亮这一行
  useEffect(() => {
    if (!navKey) return
    const row = visibleRows.find((item) => item.key === navKey)
    if (!row) return
    tableRef.current?.querySelector(`[data-rowkey="${CSS.escape(navKey)}"]`)?.scrollIntoView({ block: 'nearest' })
    highlightInViewer(row.ids)
  }, [navKey, visibleRows, highlightInViewer])

  // 查看器 → 左表：点板上的元件（或在上游里用键盘走隐藏的 BOM 行）时，按位号找行选中并滚到可见
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return
      const data = event.data as { type?: string; refs?: unknown } | null
      if (!data || data.type !== 'solder:ibom-highlight' || !Array.isArray(data.refs)) return
      const wanted = new Set(data.refs.map((item) => String(item)))
      const row = visibleRows.find((item) => item.refs.some((ref) => wanted.has(ref)))
      if (row) nav.setKey(row.key)
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [visibleRows, nav])

  const saveProgress = useCallback(
    async (next: Set<string>, previous: Set<string>) => {
      setSaving(true)
      setSaveError('')
      try {
        const response = await fetch(`/api/solder/boards/${board.id}/progress`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ done: [...next] }),
        })
        if (!response.ok) {
          const data = (await response.json().catch(() => ({}))) as { message?: string }
          throw new Error(data.message || `HTTP ${response.status}`)
        }
      } catch {
        // 保存失败：回滚到勾选前的样子，并给出读得懂的提示
        setDoneRefs(previous)
        setSaveError(t('solder.board.saveFailed'))
      } finally {
        setSaving(false)
      }
    },
    [board.id, t],
  )

  const toggleRow = useCallback(
    (rowKey: string) => {
      const row = rows.find((item) => item.key === rowKey)
      // BOM 独有位号的那一行没有位置可焊，不给勾
      if (!row || row.virtual) return
      const previous = new Set(doneRefs)
      const next = new Set(doneRefs)
      const allDone = rowFullyDone(row, previous)
      for (const ref of row.refs) {
        if (allDone) next.delete(ref)
        else next.add(ref)
      }
      setDoneRefs(next)
      void saveProgress(next, previous)
    },
    [rows, doneRefs, saveProgress],
  )

  // 全局键盘：↑ ↓ 移动当前行；空格把当前行整行标已焊 / 取消
  useDiffKeys((key, event) => {
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      event.preventDefault()
      nav.move(key === 'ArrowDown' ? 1 : -1)
      return
    }
    if (key === ' ') {
      // 焦点在按钮、勾选框、链接上时空格是「点它」，不抢
      if (isActivatable(event.target)) return
      if (!navKey) {
        nav.move(1)
        return
      }
      event.preventDefault()
      toggleRow(navKey)
    }
  })

  const remove = async () => {
    if (!window.confirm(t('solder.list.deleteConfirm').replace('{name}', board.title))) return
    const response = await fetch(`/api/solder/boards/${board.id}`, { method: 'DELETE' })
    if (response.ok) {
      router.push('/solder')
      return
    }
    const data = (await response.json().catch(() => ({}))) as { message?: string }
    setSaveError(data.message || t('solder.list.deleteFailed'))
  }

  const refSet = useMemo(() => new Set(board.refs), [board.refs])
  let doneCount = 0
  for (const ref of doneRefs) if (refSet.has(ref)) doneCount += 1
  const filtered = visibleRows.length !== rows.length

  return (
    <div className="solder-page" ref={pageRef}>
      <PageTitle
        title={board.title}
        description={t('solder.board.stats').replace('{components}', String(board.stats.components)).replace('{top}', String(board.stats.top)).replace('{bottom}', String(board.stats.bottom))}
        action={
          <span className="inline-actions">
            <Link className="button sm" href="/solder">
              {t('solder.board.back')}
            </Link>
            {canDelete && (
              <button className="button sm danger" data-testid="solder-board-delete" onClick={remove} type="button">
                {t('common.delete')}
              </button>
            )}
            {canFullscreen && (
              <button className="button sm" data-testid="solder-fullscreen" onClick={() => void toggleFullscreen()} type="button">
                {isFullscreen ? t('solder.board.exitFullscreen') : t('solder.board.fullscreen')}
              </button>
            )}
          </span>
        }
      />
      {board.warnings.length > 0 && (
        <details className="solder-warnings">
          <summary className="muted" data-testid="solder-board-warnings">
            {t('solder.board.warnings')}（{board.warnings.length}）
          </summary>
          <ul className="solder-warning-list">
            {board.warnings.map((warning, index) => (
              <li key={index}>{warning}</li>
            ))}
          </ul>
        </details>
      )}
      <div
        className="solder-workbench"
        data-testid="solder-workbench"
        ref={workbenchRef}
        style={{ '--solder-split': split } as React.CSSProperties}
      >
        <div className="solder-workbench-table">
          <div className="solder-toolbar">
            <input
              className="solder-search"
              data-testid="solder-search"
              onChange={(event) => setFilter((prev) => ({ ...prev, query: event.target.value }))}
              placeholder={t('solder.board.search')}
              type="text"
              value={filter.query}
            />
            <select data-testid="solder-layer-filter" onChange={(event) => setFilter((prev) => ({ ...prev, layer: event.target.value as SolderRowFilter['layer'] }))} value={filter.layer}>
              <option value="all">{t('solder.board.layer.all')}</option>
              <option value="F">{t('solder.board.layer.top')}</option>
              <option value="B">{t('solder.board.layer.bottom')}</option>
            </select>
            <select data-testid="solder-done-filter" onChange={(event) => setFilter((prev) => ({ ...prev, done: event.target.value as SolderRowFilter['done'] }))} value={filter.done}>
              <option value="all">{t('solder.board.done.all')}</option>
              <option value="todo">{t('solder.board.done.todo')}</option>
              <option value="done">{t('solder.board.done.done')}</option>
            </select>
            <span className="muted" data-testid="solder-progress">
              {t('solder.board.progress').replace('{done}', String(doneCount)).replace('{total}', String(board.refs.length))}
              {saving ? '…' : ''}
            </span>
          </div>
          {saveError && (
            <p className="error" data-testid="solder-progress-error" role="alert">
              {saveError}
            </p>
          )}
          {rows.length === 0 ? (
            <p className="muted">{t('solder.board.empty')}</p>
          ) : visibleRows.length === 0 ? (
            <p className="muted">{t('solder.board.noRowsFiltered')}</p>
          ) : (
            <ResizableTable className="solder-table-wrap" storageKey="solder.board.rows" testId="solder-rows-table">
              <table ref={tableRef}>
                <thead>
                  <tr>
                    <th>{t('solder.board.col.done')}</th>
                    <th>{t('solder.board.col.value')}</th>
                    <th>{t('solder.board.col.footprint')}</th>
                    <th>{t('solder.board.col.refs')}</th>
                    <th>{t('solder.board.col.qty')}</th>
                    <th>{t('solder.board.col.layer')}</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.map((row) => {
                    const done = rowFullyDone(row, doneRefs)
                    const current = row.key === navKey
                    return (
                      <tr
                        className={current ? 'current' : ''}
                        data-rowkey={row.key}
                        data-testid={`solder-row-${row.key}`}
                        key={row.key}
                        onClick={() => nav.setKey(row.key)}
                      >
                        <td>
                          {row.virtual ? (
                            <span className="muted" title={t('solder.board.skippedNote')}>
                              —
                            </span>
                          ) : (
                            <input
                              aria-label={`${t('solder.board.col.done')}: ${row.value}`}
                              checked={done}
                              data-testid={`solder-check-${row.key}`}
                              onChange={() => toggleRow(row.key)}
                              onClick={(event) => event.stopPropagation()}
                              type="checkbox"
                            />
                          )}
                        </td>
                        <td>{row.value}</td>
                        <td>{row.virtual ? t('solder.board.skippedNote') : row.footprint}</td>
                        <td className="solder-refs">{row.refs.join(', ')}</td>
                        <td className="num">{row.qty}</td>
                        <td>{row.virtual ? '—' : row.layer === 'F' ? t('solder.board.layer.top') : t('solder.board.layer.bottom')}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </ResizableTable>
          )}
          <p className="muted solder-keys">{t('solder.board.keys')}</p>
        </div>
        <div
          aria-label={t('solder.board.splitter')}
          aria-orientation="vertical"
          aria-valuemax={MAX_SPLIT}
          aria-valuemin={MIN_SPLIT}
          aria-valuenow={Math.round(split)}
          className="solder-splitter"
          data-dragging={dragging ? 'true' : undefined}
          data-testid="solder-splitter"
          onDoubleClick={resetSplit}
          onKeyDown={onSplitterKeyDown}
          onPointerCancel={endDrag}
          onPointerDown={startDrag}
          onPointerMove={moveDrag}
          onPointerUp={endDrag}
          role="separator"
          tabIndex={0}
          title={t('solder.board.splitterHint')}
        />
        <div className="solder-workbench-viewer">
          <h2>{t('solder.board.viewerTitle')}</h2>
          <iframe data-testid="solder-viewer" ref={iframeRef} src={`/solder/${board.id}/viewer?theme=${theme}`} title={board.title} />
        </div>
      </div>
      {filtered && <p className="muted">{t('solder.board.filteredNote')}</p>}
    </div>
  )
}
