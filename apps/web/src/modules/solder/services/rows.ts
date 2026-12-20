// 焊接板明细行的纯函数：从 pcbdata 提取左表要显示的行、按搜索词与筛选条件过滤。
// 不依赖 Node 与数据库——页面（服务端）与工作台组件（客户端）共用，经 client.ts 给浏览器

// pcbdata 里这一路真正用到的形状（完整结构见 InteractiveHtmlBom 的 DATAFORMAT.md 与 packages/importers 的 Solder 类型）
export type PcbdataLike = {
  footprints: Array<{ ref: string; center: [number, number]; layer: 'F' | 'B' }>
  bom: {
    both: Array<Array<[string, number]>>
    skipped: number[]
    fields: Record<string, string[]>
    // BOM 里有、坐标文件里没有的位号（导入器 pcbdata.ts 的补充字段）：没有 footprints 下标，单独成行展示
    skippedRefs?: string[]
  }
}

// 左表的一行：同一「值 + 封装」分组的位号们（同一行的位号在板上一起高亮）
export type SolderBoardRow = {
  // 行键：值 + 封装（页面上用它当 React key 与键盘导航的当前行键）
  key: string
  value: string
  footprint: string
  refs: string[]
  // 各位号在 pcbdata.footprints 里的下标（与 refs 一一对应）：父页面把一行发给查看器高亮时用；
  // BOM 独有的位号没有下标（ids 为空），行上也不给勾选框
  ids: number[]
  qty: number
  layer: 'F' | 'B'
  // BOM 独有位号的那一行（坐标文件里没有它们的位置）：没有勾选框、点它也不给查看器发高亮
  virtual?: boolean
}

// 从 pcbdata 的 bom 分组里还原左表：值与封装取 bom.fields（config.fields = ['Value', 'Footprint'] 的顺序），
// 面取组里第一个位号的封装面（同组同面：分组口径就是值 + 封装，跨面的组按第一块算）
export const boardRowsFromPcbdata = (pcbdata: PcbdataLike): SolderBoardRow[] => {
  const skipped = new Set(pcbdata.bom.skipped ?? [])
  const rows: SolderBoardRow[] = []
  pcbdata.bom.both.forEach((group, index) => {
    const present = group.filter(([, id]) => !skipped.has(id))
    if (present.length === 0) return
    const refs = present.map(([ref]) => ref)
    const ids = present.map(([, id]) => id)
    const firstId = group[0][1]
    const footprint = pcbdata.bom.fields[String(firstId)]?.[1] ?? ''
    const value = pcbdata.bom.fields[String(firstId)]?.[0] ?? ''
    rows.push({
      key: `row-${index}-${refs.join(',')}`,
      value,
      footprint,
      refs,
      ids,
      qty: refs.length,
      layer: pcbdata.footprints[firstId]?.layer === 'B' ? 'B' : 'F',
    })
  })
  // BOM 里有、坐标文件里没有的位号：单独一行放在最后，页面上说明它们进不了布局
  const skippedRefs = pcbdata.bom.skippedRefs ?? []
  if (skippedRefs.length > 0) {
    rows.push({ key: 'skipped-refs', value: '—', footprint: '', refs: skippedRefs, ids: [], qty: skippedRefs.length, layer: 'F', virtual: true })
  }
  return rows
}

export type SolderRowFilter = {
  query: string
  layer: 'all' | 'F' | 'B'
  done: 'all' | 'done' | 'todo'
}

export const EMPTY_SOLDER_FILTER: SolderRowFilter = { query: '', layer: 'all', done: 'all' }

// 搜索不区分大小写，值、封装与位号都搜；面与已焊状态各按下拉的取值收窄
export const filterSolderRows = (rows: SolderBoardRow[], doneRefs: ReadonlySet<string>, filter: SolderRowFilter): SolderBoardRow[] => {
  const query = filter.query.trim().toLowerCase()
  return rows.filter((row) => {
    if (filter.layer !== 'all' && row.layer !== filter.layer) return false
    if (filter.done !== 'all') {
      const allDone = row.refs.every((ref) => doneRefs.has(ref))
      if (filter.done === 'done' && !allDone) return false
      if (filter.done === 'todo' && allDone) return false
    }
    if (!query) return true
    return row.value.toLowerCase().includes(query) || row.footprint.toLowerCase().includes(query) || row.refs.some((ref) => ref.toLowerCase().includes(query))
  })
}

// 一行算不算「已焊」：行里全部位号都在进度里才算（部分焊了的行在两边的筛选里都出现）
export const rowFullyDone = (row: SolderBoardRow, doneRefs: ReadonlySet<string>): boolean => row.refs.every((ref) => doneRefs.has(ref))

// 板子上全部位号的清单（进度回传时拿它取交集），按 pcbdata 的 footprints 顺序
export const refsOfPcbdata = (pcbdata: PcbdataLike): string[] => pcbdata.footprints.map((footprint) => footprint.ref)
