// 工作台表格的列宽拖拽（components/ResizableTable.tsx）用的纯函数：宽度怎么算、怎么存。
// 拖过的宽度记在本机浏览器里，一张表一条记录：键是调用处给的 storageKey（有收起的列时后面再带上看得见的列数，见 columnWidthsKey），
// 值是每一列的宽度（像素，整数）。这里不碰 DOM，取用与校验分开写，便于用例核对

export const COLUMN_MIN_WIDTH = 48
export const COLUMN_MAX_WIDTH = 2000
// 一张表最多认多少列：超过的不像列表页的表格，存下来的内容不认
const COLUMN_LIMIT = 64
const STORAGE_PREFIX = 'autobom.colwidths.'

// 记住列宽用的键（不含前缀）：列全都看得见时就是页面给的键，与早先记下的一样；
// 有收起的列时在后面带上看得见的列数——窄屏下拖的与宽屏下拖的各记各的，互不覆盖
export const columnWidthsKey = (key: string, visibleCount: number, totalCount: number): string => (visibleCount === totalCount ? key : `${key}#${visibleCount}`)

// 拖动之后的宽：不小于最小宽，不大于最大宽，取整（小数像素会让相邻的边线发虚）。
// 天生就比最小宽还窄的列（勾选框、行号）下限取它原先的宽：不会一拖就跳到 48，也不能再往窄里拖
export const nextColumnWidth = (current: number, delta: number): number =>
  Math.round(Math.min(COLUMN_MAX_WIDTH, Math.max(Math.min(COLUMN_MIN_WIDTH, current), current + delta)))

export const withColumnWidth = (widths: number[], index: number, next: number): number[] => widths.map((width, at) => (at === index ? next : width))

// 存下来的每一个宽都要是正整数：勾选框、行号这样的列天生只有三四十像素，比拖动的下限还窄，照样要存得下、读得回
const isWidth = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= COLUMN_MAX_WIDTH

// 存下来的内容不对（不是数组、是空的、条数超出上限、有空值或越界的数）就当作没有：宁可回到默认列宽，也不把表格弄坏
export const parseColumnWidths = (raw: string | null): number[] | null => {
  if (!raw) return null
  try {
    const value: unknown = JSON.parse(raw)
    if (!Array.isArray(value) || value.length === 0 || value.length > COLUMN_LIMIT || !value.every(isWidth)) return null
    return value
  } catch {
    return null
  }
}

export const formatColumnWidths = (widths: number[]): string => JSON.stringify(widths.map((width) => Math.round(width)))

// 还原时记住的宽度加起来比容器窄（比如换了更大的窗口）：把差的补到最后一列，表格照旧铺满容器，别的列保持记住的宽度。
// 只用在自动布局下自己就铺满外层的表上（工作台的表都是）；按内容的宽走的表（后台有几张）不补差，由包装组件判断
export const fitColumnWidths = (saved: number[], containerWidth: number): number[] => {
  const shortfall = Math.round(containerWidth) - saved.reduce((total, width) => total + width, 0)
  return shortfall > 0 ? withColumnWidth(saved, saved.length - 1, saved[saved.length - 1] + shortfall) : saved
}

// 浏览器不让存（隐私模式、存满了、不是浏览器）：取的时候当作没有，存的时候这次拖动照常生效、只是不记住
export const readColumnWidths = (key: string): number[] | null => {
  try {
    return parseColumnWidths(globalThis.localStorage?.getItem(STORAGE_PREFIX + key) ?? null)
  } catch {
    return null
  }
}

export const saveColumnWidths = (key: string, widths: number[]): void => {
  try {
    globalThis.localStorage?.setItem(STORAGE_PREFIX + key, formatColumnWidths(widths))
  } catch {
    // 不记住
  }
}

export const clearColumnWidths = (key: string): void => {
  try {
    globalThis.localStorage?.removeItem(STORAGE_PREFIX + key)
  } catch {
    // 本来就没记住
  }
}
