'use client'

import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react'

import { clearColumnWidths, columnWidthsKey, fitColumnWidths, nextColumnWidth, readColumnWidths, saveColumnWidths } from './columnWidths'
import styles from './ResizableTable.module.css'

// 表头右缘多宽以内算抓住了列边：与样式里 th::after 的宽度一致
const EDGE = 6

type Drag = {
  table: HTMLTableElement
  cells: HTMLTableCellElement[]
  // 表头第一行一共几个单元格（算上收起的）：记列宽时要分清是哪一组列
  total: number
  index: number
  startX: number
  startWidth: number
  startTotal: number
}

// 表格的包装（工作台的列表页与详情页，清单第 149、174 节；后台的自定义页面，第 176 节）：表格照原来的写法，只把外层的 <div className="table-wrap"> 换成它。
// 表头单元格的右缘可以拖动改这一列的宽，双击右缘这一张表恢复默认列宽；拖过的宽度按 storageKey 记在本机浏览器里，
// 下次打开同一张表时还原。只认鼠标与触控笔——手指的拖动留给滚动。
// 做法是开始拖的时候先量出每一列此刻的宽，把表格改成固定布局（table-layout: fixed）并逐列写上宽度，
// 之后只改被拖的那一列与表格的总宽；表格比容器宽时由外层横向滚动（外层自己要有 overflow，见 ResizableTable.module.css 开头的说明）。
// 窄屏下收起的列不算在列里：看得见的列照样能拖，记住的宽度按看得见的列数各记各的（窄屏拖的不会覆盖宽屏拖的）；
// 窗口跨过收起列的那一档时，先放回自动布局，再按新的一组列记住的宽度还原。
// 表头第一行看得见的单元格里有跨列的表格不做拖拽：固定布局下这样的列宽对不上。
// 一张表一个包装、一个 storageKey（只管容器里的第一张表）；外层原先带着的样式类、行内样式、测试标记、aria-busy 由调用处给。
export const ResizableTable = ({
  storageKey,
  className,
  style,
  testId,
  busy,
  children,
}: {
  // 记住列宽用的键：全应用不重复（两张表共用一个键会互相还原对方的列宽），有守护用例
  storageKey: string
  // 外层原先带着的样式类（限高、操作列吸右这类）
  className?: string
  // 外层原先带着的行内样式
  style?: CSSProperties
  // 原先写在外层上的 data-testid
  testId?: string
  // 取数中：原先写在外层上的 aria-busy
  busy?: boolean
  children: ReactNode
}) => {
  const wrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const wrap = wrapRef.current
    if (!wrap) return

    type Head = { table: HTMLTableElement; cells: HTMLTableCellElement[]; total: number }
    // 表头第一行里看得见的单元格：样式收起来的列（display: none）不算。没有看得见的、或看得见的里有跨列单元格的，回 null
    const headOf = (table: HTMLTableElement | null): Head | null => {
      const all = table?.tHead?.rows[0] ? Array.from(table.tHead.rows[0].cells) : []
      const cells = all.filter((cell) => getComputedStyle(cell).display !== 'none')
      if (!table || cells.length === 0 || cells.some((cell) => cell.colSpan !== 1)) return null
      // 整张表量不出宽度（还没排版，或者在收起的容器里）：现在不是处理它的时候
      return cells.every((cell) => cell.getBoundingClientRect().width === 0) ? null : { table, cells, total: all.length }
    }
    const measure = (cells: HTMLTableCellElement[]) => cells.map((cell) => cell.getBoundingClientRect().width)
    const totalOf = (widths: number[]) => widths.reduce((total, width) => total + width, 0)
    // 每个表头单元格原先写在行内样式里的宽（有的列在写法里就定了宽，例如勾选框列的 30 像素）：放开布局时放回原值，不是一概清掉
    const authored = new WeakMap<HTMLTableCellElement, string>()
    // 把表格定成固定布局并逐列写上宽度
    const lock = (table: HTMLTableElement, cells: HTMLTableCellElement[], widths: number[]) => {
      if (table.style.tableLayout !== 'fixed') for (const cell of Array.from(table.tHead?.rows[0]?.cells ?? [])) authored.set(cell, cell.style.width)
      // 锁定期间带上这个类：样式里把单元格的最大宽度放开，列宽只认下面写上的（见样式表 is-col-locked 那一条）
      table.classList.add('is-col-locked')
      table.style.tableLayout = 'fixed'
      table.style.width = `${totalOf(widths)}px`
      cells.forEach((cell, index) => {
        cell.style.width = `${widths[index]}px`
      })
    }
    const release = (table: HTMLTableElement) => {
      table.classList.remove('is-col-locked')
      table.style.removeProperty('table-layout')
      table.style.removeProperty('width')
      // 收起的列也一起放掉：以后露出来时不该带着上一次拖出来的宽
      for (const cell of Array.from(table.tHead?.rows[0]?.cells ?? [])) {
        const width = authored.get(cell)
        if (width) cell.style.width = width
        else cell.style.removeProperty('width')
      }
    }

    // 记住的列宽按看得见的列数各记各的；同一种列数只从本机读一次，之后的改动都走内存里的这一份
    const remembered = new Map<number, number[] | null>()
    const widthsFor = (head: Pick<Head, 'cells' | 'total'>) => {
      const count = head.cells.length
      if (!remembered.has(count)) remembered.set(count, readColumnWidths(columnWidthsKey(storageKey, count, head.total)))
      return remembered.get(count) ?? null
    }
    // 还原记住的列宽：这一组列没有记过、或记的时候列数不一样（以后给这张表加了一列或去掉一列），就不还原。
    // 表格可能晚于这个组件出现（页面先取数再渲染），所以除了打开时还原一次，还盯着容器里新出现的表格。
    // 记住的宽度加起来比外层窄时（换过更大的窗口）：表格在自动布局下自己就铺满外层的（工作台的表都是），把差的补到最后一列、照旧铺满；
    // 表格本来就比外层窄的（后台有几张按内容的宽走的表），照记住的宽度还原，不撑满
    let seenCount = 0
    const restore = () => {
      const head = headOf(wrap.querySelector('table'))
      if (!head) return
      seenCount = head.cells.length
      const widths = widthsFor(head)
      if (widths && widths.length === head.cells.length && head.table.style.tableLayout !== 'fixed') {
        const fills = head.table.getBoundingClientRect().width >= wrap.clientWidth - 1
        lock(head.table, head.cells, fills ? fitColumnWidths(widths, wrap.clientWidth) : widths)
      }
    }
    restore()
    const observer = new MutationObserver(restore)
    observer.observe(wrap, { childList: true, subtree: true })

    let drag: Drag | null = null
    let userSelectBefore = ''
    // 窗口跨过了样式里收起列的那一档（看得见的列数变了）：先放回自动布局，再按这一组列记住的宽度还原
    const onResize = () => {
      if (drag) return
      const head = headOf(wrap.querySelector('table'))
      if (!head || head.cells.length === seenCount) return
      seenCount = head.cells.length
      release(head.table)
      restore()
    }
    window.addEventListener('resize', onResize)

    // 指针是不是落在了某一列表头的右缘上
    const edgeHit = (event: { target: EventTarget | null; clientX: number }): Omit<Drag, 'startX' | 'startWidth' | 'startTotal'> | null => {
      if (!(event.target instanceof Element)) return null
      // 表头里的按钮、链接照常响应点击，不从它们上面开始拖
      if (event.target.closest('button, a, input, select, label')) return null
      const cell = event.target.closest('th')
      const table = cell?.closest('table') ?? null
      if (!cell || !table || !wrap.contains(table)) return null
      const head = headOf(table)
      const index = head ? head.cells.indexOf(cell) : -1
      if (!head || index < 0) return null
      return cell.getBoundingClientRect().right - event.clientX <= EDGE ? { table, cells: head.cells, total: head.total, index } : null
    }
    const onPointerMove = (event: PointerEvent) => {
      if (!drag) return
      const next = nextColumnWidth(drag.startWidth, event.clientX - drag.startX)
      drag.cells[drag.index].style.width = `${next}px`
      drag.table.style.width = `${Math.round(drag.startTotal + (next - drag.startWidth))}px`
    }
    const endDrag = () => {
      if (!drag) return
      const { cells, index, total } = drag
      drag = null
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', endDrag)
      window.removeEventListener('pointercancel', endDrag)
      document.body.style.userSelect = userSelectBefore
      cells[index].classList.remove('is-resizing')
      const widths = measure(cells).map((width) => Math.round(width))
      remembered.set(cells.length, widths)
      saveColumnWidths(columnWidthsKey(storageKey, cells.length, total), widths)
    }
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || event.pointerType === 'touch' || drag) return
      const hit = edgeHit(event)
      if (!hit) return
      // 先把此刻的布局定住再开始拖：别的列不会跟着跳
      const widths = measure(hit.cells)
      drag = { ...hit, startX: event.clientX, startWidth: widths[hit.index], startTotal: totalOf(widths) }
      lock(hit.table, hit.cells, widths)
      hit.cells[hit.index].classList.add('is-resizing')
      userSelectBefore = document.body.style.userSelect
      document.body.style.userSelect = 'none'
      window.addEventListener('pointermove', onPointerMove)
      window.addEventListener('pointerup', endDrag)
      window.addEventListener('pointercancel', endDrag)
      event.preventDefault()
    }
    // 双击某一列表头的右缘：这一张表恢复默认列宽，这一组列记住的也不再记
    const onDoubleClick = (event: MouseEvent) => {
      const hit = edgeHit(event)
      if (!hit) return
      release(hit.table)
      remembered.set(hit.cells.length, null)
      clearColumnWidths(columnWidthsKey(storageKey, hit.cells.length, hit.total))
    }

    wrap.addEventListener('pointerdown', onPointerDown)
    wrap.addEventListener('dblclick', onDoubleClick)
    // 接管完成的标记：页面在服务端先出 HTML、客户端稍后才接管，接管之前的拖动会被丢掉。端到端用例等这个标记出现再拖
    wrap.dataset.resizableReady = 'true'
    return () => {
      wrap.removeEventListener('pointerdown', onPointerDown)
      wrap.removeEventListener('dblclick', onDoubleClick)
      delete wrap.dataset.resizableReady
      observer.disconnect()
      window.removeEventListener('resize', onResize)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', endDrag)
      window.removeEventListener('pointercancel', endDrag)
    }
  }, [storageKey])

  return (
    <div
      aria-busy={busy}
      className={`${styles.wrap} table-wrap table-wrap--resizable${className ? ` ${className}` : ''}`}
      data-resizable-table={storageKey}
      data-testid={testId}
      ref={wrapRef}
      style={style}
    >
      {children}
    </div>
  )
}
