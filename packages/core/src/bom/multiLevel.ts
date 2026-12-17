// 多级 BOM（清单第 164 节）里与数据库无关的公共口径：展开的层数上限、明细的层级序号。
// 引用本身（行引用一份子 BOM）的核对在 BOM 模块，按层级滚动成本在报价模块

// 一份 BOM 连同它引用的子 BOM 最多展开到第几层（第 1 层是报价的那一份）。
// 保存引用时查「从这份子 BOM 往下」，报价时查整份展开；两处用的是这一个数
export const SUB_BOM_MAX_LEVELS = 10

// 明细里的一行：自己的序号，与父行的序号（第一层的行没有父行；没给也按没有算）
export type LeveledLine = { lineNo: number; parentLine?: number | null }

// 层级序号：明细按先父后子的顺序排着。第一层的行写它自己的序号（与没有层级时的报价单逐字相同，所以单层 BOM 的导出不变），
// 下面几层写成「父行的序号.这是父行下的第几个」，如 2.1.3，兄弟各自从 1 数起。父行找不到（不该有）时按第一层算
export const hierarchicalNumbers = (items: readonly LeveledLine[]): Map<number, string> => {
  const children = new Map<number, number>()
  const numbers = new Map<number, string>()
  for (const item of items) {
    const parent = item.parentLine != null && numbers.has(item.parentLine) ? item.parentLine : null
    if (parent === null) {
      numbers.set(item.lineNo, String(item.lineNo))
      continue
    }
    const count = (children.get(parent) ?? 0) + 1
    children.set(parent, count)
    numbers.set(item.lineNo, `${numbers.get(parent)}.${count}`)
  }
  return numbers
}
