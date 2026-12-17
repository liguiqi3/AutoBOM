// 纯函数 BOM 换版对比引擎（蓝图阶段 5 N5-02）：零运行时依赖，服务端、Worker 与前端共用。
// 将新旧两版 BOM 的行对齐并归类为：
//   unchanged    未变化（位号、料号、描述、封装、数量、贴片面均一致；可安全沿用旧版人工复核结论）
//   refdes_moved 位号移动（规格与数量完全未变，仅位号集合发生变化，带增删位号明细）
//   changed      变更（同位号或同料号行的料号/描述/封装/数量/贴片面发生变化，带逐字段 diff）
//   added        新增（仅在新版出现）
//   removed      删除（仅在旧版出现）

export type BomDiffRowInput = {
  rowId: string
  rowNo: number
  refdes?: string | null
  customerPartNumber?: string | null
  manufacturerPN?: string | null
  description?: string | null
  packageRaw?: string | null
  qty?: number | null
  layer?: string | null
}

export type BomDiffKind = 'unchanged' | 'refdes_moved' | 'changed' | 'added' | 'removed'

export type BomDiffFieldName =
  | 'refdes'
  | 'customerPartNumber'
  | 'manufacturerPN'
  | 'description'
  | 'packageRaw'
  | 'qty'
  | 'layer'

export type BomFieldChange = {
  field: BomDiffFieldName
  before: string
  after: string
}

export type BomDiffEntry = {
  kind: BomDiffKind
  base: BomDiffRowInput | null
  target: BomDiffRowInput | null
  changes: BomFieldChange[]
  addedRefdes: string[]
  removedRefdes: string[]
}

export type BomDiffSummary = {
  baseRowCount: number
  targetRowCount: number
  unchanged: number
  refdesMoved: number
  changed: number
  added: number
  removed: number
}

export type BomDiffResult = {
  summary: BomDiffSummary
  entries: BomDiffEntry[]
}

const normUpper = (value?: string | null): string => String(value ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
const normDesc = (value?: string | null): string => String(value ?? '').trim().replace(/\s+/g, ' ')
const normQty = (value?: number | null): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)

const MAX_RANGE_EXPAND = 200

export const compareNaturalToken = (a: string, b: string): number => {
  const ma = /^([A-Z_]+)(\d+)$/.exec(a)
  const mb = /^([A-Z_]+)(\d+)$/.exec(b)
  if (ma && mb && ma[1] === mb[1]) return Number(ma[2]) - Number(mb[2])
  return a.localeCompare(b)
}

// 解析位号字符串为有序去重数组：支持逗号/空格/分号/顿号分隔，以及同类前缀区间展开（如 R1-R4 -> R1,R2,R3,R4）
export const parseRefdesTokens = (raw?: string | null): string[] => {
  const text = String(raw ?? '').trim()
  if (!text) return []
  const parts = text
    .split(/[\s,，、;；]+/)
    .map((item) => item.trim().toUpperCase())
    .filter(Boolean)
  const tokens = new Set<string>()
  for (const part of parts) {
    const range = /^([A-Z_]+)(\d+)\s*[-~–—]\s*(?:([A-Z_]+))?(\d+)$/.exec(part)
    if (range) {
      const prefixA = range[1]
      const start = Number(range[2])
      const prefixB = range[3] || prefixA
      const end = Number(range[4])
      if (prefixA === prefixB && end >= start && end - start + 1 <= MAX_RANGE_EXPAND) {
        for (let n = start; n <= end; n += 1) tokens.add(`${prefixA}${n}`)
        continue
      }
    }
    tokens.add(part)
  }
  return [...tokens].sort(compareNaturalToken)
}

type PreparedRow = {
  row: BomDiffRowInput
  refdesTokens: string[]
  refdesSet: Set<string>
  refdesKey: string
  cpn: string
  mpn: string
  descKey: string
  pkg: string
  qty: number | null
  layer: string
  specKey: string
  fullKey: string
}

const prepare = (row: BomDiffRowInput): PreparedRow => {
  const refdesTokens = parseRefdesTokens(row.refdes)
  const refdesKey = refdesTokens.join(',')
  const cpn = normUpper(row.customerPartNumber)
  const mpn = normUpper(row.manufacturerPN)
  const descKey = normDesc(row.description).toLowerCase()
  const pkg = normUpper(row.packageRaw)
  const qty = normQty(row.qty)
  const layer = normUpper(row.layer)
  const specKey = [cpn, mpn, descKey, pkg, layer].join('\u001f')
  const fullKey = `${refdesKey}\u001e${specKey}\u001e${qty ?? ''}`
  return {
    row,
    refdesTokens,
    refdesSet: new Set(refdesTokens),
    refdesKey,
    cpn,
    mpn,
    descKey,
    pkg,
    qty,
    layer,
    specKey,
    fullKey,
  }
}

const computeRefdesDelta = (base: PreparedRow, target: PreparedRow): { addedRefdes: string[]; removedRefdes: string[] } => {
  const addedRefdes = target.refdesTokens.filter((token) => !base.refdesSet.has(token))
  const removedRefdes = base.refdesTokens.filter((token) => !target.refdesSet.has(token))
  return { addedRefdes, removedRefdes }
}

const computeFieldChanges = (base: PreparedRow, target: PreparedRow): BomFieldChange[] => {
  const changes: BomFieldChange[] = []
  const check = (field: BomDiffFieldName, same: boolean, before: string, after: string) => {
    if (!same) changes.push({ field, before, after })
  }
  check('refdes', base.refdesKey === target.refdesKey, base.refdesTokens.join(', '), target.refdesTokens.join(', '))
  check('customerPartNumber', base.cpn === target.cpn, normDesc(base.row.customerPartNumber), normDesc(target.row.customerPartNumber))
  check('manufacturerPN', base.mpn === target.mpn, normDesc(base.row.manufacturerPN), normDesc(target.row.manufacturerPN))
  check('description', base.descKey === target.descKey, normDesc(base.row.description), normDesc(target.row.description))
  check('packageRaw', base.pkg === target.pkg, normDesc(base.row.packageRaw), normDesc(target.row.packageRaw))
  check('qty', base.qty === target.qty, base.qty === null ? '' : String(base.qty), target.qty === null ? '' : String(target.qty))
  check('layer', base.layer === target.layer, normDesc(base.row.layer), normDesc(target.row.layer))
  return changes
}

// 确定性对比两版 BOM：四阶段逐级配对，确保同一输入永远得到同一差异结果
export const diffBomVersions = (baseRows: readonly BomDiffRowInput[], targetRows: readonly BomDiffRowInput[]): BomDiffResult => {
  const baseList = [...baseRows].sort((a, b) => a.rowNo - b.rowNo || a.rowId.localeCompare(b.rowId)).map(prepare)
  const targetList = [...targetRows].sort((a, b) => a.rowNo - b.rowNo || a.rowId.localeCompare(b.rowId)).map(prepare)

  const usedBase = new Set<number>()
  const usedTarget = new Set<number>()
  const entries: BomDiffEntry[] = []

  const pair = (bi: number, ti: number, kind: 'unchanged' | 'refdes_moved' | 'changed') => {
    usedBase.add(bi)
    usedTarget.add(ti)
    const b = baseList[bi]
    const t = targetList[ti]
    const changes = kind === 'unchanged' ? [] : computeFieldChanges(b, t)
    const { addedRefdes, removedRefdes } = kind === 'unchanged' ? { addedRefdes: [], removedRefdes: [] } : computeRefdesDelta(b, t)
    entries.push({ kind, base: b.row, target: t.row, changes, addedRefdes, removedRefdes })
  }

  // 阶段 1：完全一致的行（全字段指纹相等）→ unchanged
  const baseByFull = new Map<string, number[]>()
  baseList.forEach((item, idx) => {
    const queue = baseByFull.get(item.fullKey) ?? []
    queue.push(idx)
    baseByFull.set(item.fullKey, queue)
  })
  targetList.forEach((item, ti) => {
    const queue = baseByFull.get(item.fullKey)
    if (!queue || queue.length === 0) return
    const bi = queue.shift()!
    pair(bi, ti, 'unchanged')
  })

  // 阶段 2：同规格 + 同数量，仅位号集合发生变化（且至少一边带位号）→ refdes_moved
  // 优先配对位号有交集的，再按行号顺序配对同规格同数量的
  const specQtyKey = (item: PreparedRow) => `${item.specKey}\u001e${item.qty ?? ''}`
  const baseBySpecQty = new Map<string, number[]>()
  baseList.forEach((item, bi) => {
    if (usedBase.has(bi)) return
    if (!item.specKey.replace(/\u001f/g, '')) return
    const key = specQtyKey(item)
    const list = baseBySpecQty.get(key) ?? []
    list.push(bi)
    baseBySpecQty.set(key, list)
  })
  targetList.forEach((item, ti) => {
    if (usedTarget.has(ti)) return
    if (!item.specKey.replace(/\u001f/g, '')) return
    const candidates = baseBySpecQty.get(specQtyKey(item))?.filter((bi) => !usedBase.has(bi)) ?? []
    if (candidates.length === 0) return
    // 选位号交集最大的那个旧行
    let bestBi = candidates[0]
    let bestOverlap = -1
    for (const bi of candidates) {
      let overlap = 0
      for (const token of item.refdesTokens) if (baseList[bi].refdesSet.has(token)) overlap += 1
      if (overlap > bestOverlap) {
        bestOverlap = overlap
        bestBi = bi
      }
    }
    pair(bestBi, ti, 'refdes_moved')
  })

  // 阶段 3：位号完全一致或有位号交集 → changed（同位号换了料/参数/数量）
  const baseByRefdes = new Map<string, number[]>()
  baseList.forEach((item, bi) => {
    if (usedBase.has(bi) || !item.refdesKey) return
    const list = baseByRefdes.get(item.refdesKey) ?? []
    list.push(bi)
    baseByRefdes.set(item.refdesKey, list)
  })
  // 3a. 位号集合完全一致
  targetList.forEach((item, ti) => {
    if (usedTarget.has(ti) || !item.refdesKey) return
    const queue = baseByRefdes.get(item.refdesKey)
    while (queue && queue.length > 0) {
      const bi = queue.shift()!
      if (!usedBase.has(bi)) {
        pair(bi, ti, 'changed')
        break
      }
    }
  })
  // 3b. 位号集合部分重叠（按重叠度 / Jaccard 贪心对齐）
  const overlaps: Array<{ bi: number; ti: number; overlap: number; jaccard: number }> = []
  targetList.forEach((t, ti) => {
    if (usedTarget.has(ti) || t.refdesTokens.length === 0) return
    baseList.forEach((b, bi) => {
      if (usedBase.has(bi) || b.refdesTokens.length === 0) return
      let overlap = 0
      for (const token of t.refdesTokens) if (b.refdesSet.has(token)) overlap += 1
      if (overlap > 0) {
        const union = t.refdesTokens.length + b.refdesTokens.length - overlap
        overlaps.push({ bi, ti, overlap, jaccard: overlap / union })
      }
    })
  })
  overlaps.sort((a, b) => b.jaccard - a.jaccard || b.overlap - a.overlap || a.ti - b.ti || a.bi - b.bi)
  for (const item of overlaps) {
    if (usedBase.has(item.bi) || usedTarget.has(item.ti)) continue
    pair(item.bi, item.ti, 'changed')
  }

  // 阶段 4：两边都没有位号的行，按非空客户料号或原厂料号相同配对（无位号 BOM 改了数量或描述）→ changed。
  // 两边都有位号却不相交时不在这里配对：那是「删一行、加一行」（同一料装到了别的位置），不能混成同一行
  const matchByPartKey = (getter: (item: PreparedRow) => string) => {
    const map = new Map<string, number[]>()
    baseList.forEach((item, bi) => {
      if (usedBase.has(bi) || item.refdesKey) return
      const key = getter(item)
      if (!key) return
      const list = map.get(key) ?? []
      list.push(bi)
      map.set(key, list)
    })
    targetList.forEach((item, ti) => {
      if (usedTarget.has(ti) || item.refdesKey) return
      const key = getter(item)
      if (!key) return
      const list = map.get(key)
      while (list && list.length > 0) {
        const bi = list.shift()!
        if (!usedBase.has(bi)) {
          pair(bi, ti, 'changed')
          break
        }
      }
    })
  }
  matchByPartKey((item) => item.cpn)
  matchByPartKey((item) => item.mpn)

  // 阶段 5：剩余的分别归为 added / removed
  targetList.forEach((item, ti) => {
    if (!usedTarget.has(ti)) {
      entries.push({ kind: 'added', base: null, target: item.row, changes: [], addedRefdes: item.refdesTokens, removedRefdes: [] })
    }
  })
  baseList.forEach((item, bi) => {
    if (!usedBase.has(bi)) {
      entries.push({ kind: 'removed', base: item.row, target: null, changes: [], addedRefdes: [], removedRefdes: item.refdesTokens })
    }
  })

  // 稳定排序：先按新版行号（纯删除项按旧版行号排在后面）
  entries.sort((a, b) => {
    const aHasTarget = a.target !== null
    const bHasTarget = b.target !== null
    if (aHasTarget !== bHasTarget) return aHasTarget ? -1 : 1
    if (a.target && b.target) return a.target.rowNo - b.target.rowNo
    return (a.base?.rowNo ?? 0) - (b.base?.rowNo ?? 0)
  })

  const summary: BomDiffSummary = {
    baseRowCount: baseRows.length,
    targetRowCount: targetRows.length,
    unchanged: 0,
    refdesMoved: 0,
    changed: 0,
    added: 0,
    removed: 0,
  }
  for (const entry of entries) {
    if (entry.kind === 'unchanged') summary.unchanged += 1
    else if (entry.kind === 'refdes_moved') summary.refdesMoved += 1
    else if (entry.kind === 'changed') summary.changed += 1
    else if (entry.kind === 'added') summary.added += 1
    else if (entry.kind === 'removed') summary.removed += 1
  }

  return { summary, entries }
}
