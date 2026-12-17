// 纯函数：BOM 换版对比的物料汇总（清单第 187 节）。零运行时依赖，服务端、Worker 与前端共用。
// 把新旧两版的行按「物料」归组，回答「前后两版每个物料的总用量变了多少、装在哪些位号上、谁换了料」。
// 它拿逐行对比的结果（diffBomVersions）与每个行对上的物料来算，配对口径与逐行对比完全一致。
//
// 归组的键按这个顺序取：
//   1. 对上的物料编码（人工确认的优先，其次是自动匹配选中的候选）
//   2. 这一行没对上物料，但它的原厂料号在别的行上对上过物料 → 并到那个物料
//      （新版常常还没确认、甚至还没匹配，靠原厂料号把两版的同一个物料接上；被全部驳回的行不接）
//   3. 原厂料号 → 客户料号 → 描述加封装
//   4. 这些都没有的行各自成一组（按行号）
//
// 每个物料的归类：
//   added          新增物料（只在后一版里出现）
//   removed        删掉的物料（只在前一版里出现）
//   qty_increased  总用量增加
//   qty_decreased  总用量减少
//   refdes_changed 总用量没变，装的位号变了
//   unchanged      没变
// 换料：逐行对比里配成一对的行（同位号或同料号），前后对上的物料不同，就记一笔「新物料替代了旧物料」。
import { compareNaturalToken, parseRefdesTokens } from './diff'
import type { BomDiffResult, BomDiffRowInput } from './diff'

// 一行对上的物料：人工确认的结论优先（review），其次是自动匹配选中的候选（auto）；都没对上是空串
export type BomRowMaterialSource = 'review' | 'auto' | ''

export type BomRowMaterial = {
  code: string
  name: string
  source: BomRowMaterialSource
  // 这一行的候选被人全部驳回：不算用了任何物料，也不按原厂料号接到别的物料上（人已经说了它不是那个物料）
  rejected?: boolean
}

export type BomMaterialKind = 'added' | 'removed' | 'qty_increased' | 'qty_decreased' | 'refdes_changed' | 'unchanged'

// 某个物料在其中一版的情况
export type BomMaterialSide = {
  // 各行用量之和；全部行的用量都缺失时是 null
  qty: number | null
  // 有行的用量缺失（求和时按 0 计）
  incompleteQty: boolean
  rowCount: number
  rowNos: number[]
  // 位号的并集（自然排序）
  refdes: string[]
  // 这些行里物料是怎么对上的：有人工结论的行就是 review，否则是 auto，都没对上是空串
  source: BomRowMaterialSource
  // 已有人工结论的行数
  decidedRows: number
}

export type BomMaterialSwap = {
  key: string
  code: string
  name: string
  manufacturerPN: string
  refdes: string
  rowNos: number[]
}

export type BomMaterialDiffEntry = {
  key: string
  // 归到了物料库里的物料（两版至少有一边对上了物料编码）
  matched: boolean
  materialCode: string
  materialName: string
  manufacturerPN: string
  customerPartNumber: string
  description: string
  packageRaw: string
  base: BomMaterialSide | null
  target: BomMaterialSide | null
  // 后一版总用量 − 前一版总用量；有一边的用量全部缺失时是 null
  qtyDelta: number | null
  kind: BomMaterialKind
  addedRefdes: string[]
  removedRefdes: string[]
  // 换料：后一版的这个物料，在哪些位号上替代了前一版的哪些物料
  replaces: BomMaterialSwap[]
  // 换料：前一版的这个物料，在后一版被哪些物料替代了
  replacedBy: BomMaterialSwap[]
}

export type BomMaterialDiffSummary = {
  baseMaterials: number
  targetMaterials: number
  added: number
  removed: number
  qtyIncreased: number
  qtyDecreased: number
  refdesChanged: number
  unchanged: number
  // 换料的对数（前一版的物料 → 后一版的物料，按对计，不按行计）
  swaps: number
}

export type BomMaterialDiffResult = {
  summary: BomMaterialDiffSummary
  entries: BomMaterialDiffEntry[]
}

export type BomRowMaterials = {
  base: ReadonlyMap<string, BomRowMaterial>
  target: ReadonlyMap<string, BomRowMaterial>
}

type Side = 'base' | 'target'
const SIDES: readonly Side[] = ['base', 'target']

const normUpper = (value?: string | null): string => String(value ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
const normDesc = (value?: string | null): string => String(value ?? '').trim().replace(/\s+/g, ' ')

type SideAcc = {
  qty: number
  missingQty: number
  rowCount: number
  rowNos: number[]
  refdes: string[]
  source: BomRowMaterialSource
  decidedRows: number
}

type SwapAcc = { key: string; refdes: string[]; rowNos: number[] }

type Group = {
  key: string
  code: string
  name: string
  source: BomRowMaterialSource
  manufacturerPN: string
  customerPartNumber: string
  description: string
  packageRaw: string
  sides: Partial<Record<Side, SideAcc>>
  replaces: Map<string, SwapAcc>
  replacedBy: Map<string, SwapAcc>
}

const KIND_ORDER: BomMaterialKind[] = ['removed', 'added', 'qty_decreased', 'qty_increased', 'refdes_changed', 'unchanged']

const sortedRefdes = (tokens: string[]): string[] => [...new Set(tokens)].sort(compareNaturalToken)

const finishSide = (state: SideAcc | undefined): BomMaterialSide | null =>
  state
    ? {
        qty: state.missingQty === state.rowCount ? null : state.qty,
        incompleteQty: state.missingQty > 0,
        rowCount: state.rowCount,
        rowNos: [...state.rowNos].sort((a, b) => a - b),
        refdes: sortedRefdes(state.refdes),
        source: state.source,
        decidedRows: state.decidedRows,
      }
    : null

const finishSwaps = (swaps: Map<string, SwapAcc>, groups: Map<string, Group>): BomMaterialSwap[] =>
  [...swaps.values()]
    .map((swap) => {
      const other = groups.get(swap.key)
      return {
        key: swap.key,
        code: other?.code ?? (swap.key.startsWith('mat:') ? swap.key.slice(4) : ''),
        name: other?.name ?? '',
        manufacturerPN: other?.manufacturerPN ?? '',
        refdes: sortedRefdes(swap.refdes).join(' '),
        rowNos: [...swap.rowNos].sort((a, b) => a - b),
      }
    })
    .sort((a, b) => compareNaturalToken(a.code || a.manufacturerPN, b.code || b.manufacturerPN) || a.key.localeCompare(b.key))

export const summarizeBomMaterials = (diff: BomDiffResult, materialsOf: BomRowMaterials): BomMaterialDiffResult => {
  const materialOf = (side: Side, row: BomDiffRowInput): BomRowMaterial | undefined => materialsOf[side].get(row.rowId)

  // 原厂料号 → 物料编码：先从有人工结论的行学，再从自动匹配的行学；同一个料号对上过多个物料时取先学到的
  const alias = new Map<string, string>()
  for (const wanted of ['review', 'auto'] as const) {
    for (const side of SIDES) {
      for (const entry of diff.entries) {
        const row = entry[side]
        const material = row ? materialOf(side, row) : undefined
        const mpn = row ? normUpper(row.manufacturerPN) : ''
        if (row && material?.code && material.source === wanted && mpn && !alias.has(mpn)) alias.set(mpn, material.code)
      }
    }
  }

  const keyOf = (row: BomDiffRowInput, material: BomRowMaterial | undefined): string => {
    if (material?.code) return `mat:${material.code}`
    const mpn = normUpper(row.manufacturerPN)
    if (mpn && !material?.rejected && alias.has(mpn)) return `mat:${alias.get(mpn)}`
    if (mpn) return `mpn:${mpn}`
    const cpn = normUpper(row.customerPartNumber)
    if (cpn) return `cpn:${cpn}`
    const desc = normDesc(row.description).toLowerCase()
    if (desc) return `desc:${desc}\u001f${normUpper(row.packageRaw)}`
    return `row:${row.rowId}`
  }

  const groups = new Map<string, Group>()
  const addRow = (side: Side, row: BomDiffRowInput): Group => {
    const material = materialOf(side, row)
    const key = keyOf(row, material)
    let group = groups.get(key)
    if (!group) {
      group = {
        key,
        code: '',
        name: '',
        source: '',
        manufacturerPN: normDesc(row.manufacturerPN),
        customerPartNumber: normDesc(row.customerPartNumber),
        description: normDesc(row.description),
        packageRaw: normDesc(row.packageRaw),
        sides: {},
        replaces: new Map(),
        replacedBy: new Map(),
      }
      groups.set(key, group)
    }
    // 物料编码与名称：有人工结论的优先，其次自动匹配
    if (material?.code && (!group.code || (material.source === 'review' && group.source !== 'review'))) {
      group.code = material.code
      group.name = material.name
      group.source = material.source
    }
    const state = (group.sides[side] ??= { qty: 0, missingQty: 0, rowCount: 0, rowNos: [], refdes: [], source: '', decidedRows: 0 })
    if (row.qty === null || row.qty === undefined) state.missingQty += 1
    else state.qty += row.qty
    state.rowCount += 1
    state.rowNos.push(row.rowNo)
    state.refdes.push(...parseRefdesTokens(row.refdes))
    if (material?.source === 'review') {
      state.decidedRows += 1
      state.source = 'review'
    } else if (material?.source === 'auto' && !state.source) {
      state.source = 'auto'
    }
    return group
  }

  const recordSwap = (swaps: Map<string, SwapAcc>, other: Group, row: BomDiffRowInput) => {
    const acc = swaps.get(other.key) ?? { key: other.key, refdes: [], rowNos: [] }
    acc.refdes.push(...parseRefdesTokens(row.refdes))
    acc.rowNos.push(row.rowNo)
    swaps.set(other.key, acc)
  }

  for (const entry of diff.entries) {
    const baseGroup = entry.base ? addRow('base', entry.base) : null
    const targetGroup = entry.target ? addRow('target', entry.target) : null
    // 配成一对的行前后物料不同：换料（新增、删除的行没有另一边，不算换料）
    if (baseGroup && targetGroup && entry.base && entry.target && baseGroup.key !== targetGroup.key) {
      recordSwap(targetGroup.replaces, baseGroup, entry.base)
      recordSwap(baseGroup.replacedBy, targetGroup, entry.target)
    }
  }

  const entries: BomMaterialDiffEntry[] = []
  const summary: BomMaterialDiffSummary = {
    baseMaterials: 0,
    targetMaterials: 0,
    added: 0,
    removed: 0,
    qtyIncreased: 0,
    qtyDecreased: 0,
    refdesChanged: 0,
    unchanged: 0,
    swaps: 0,
  }
  const swapPairs = new Set<string>()
  for (const group of groups.values()) {
    const base = finishSide(group.sides.base)
    const target = finishSide(group.sides.target)
    const sameRefdes = Boolean(base && target && base.refdes.length === target.refdes.length && base.refdes.every((token) => target.refdes.includes(token)))
    let kind: BomMaterialKind
    let qtyDelta: number | null = null
    if (!base) kind = 'added'
    else if (!target) kind = 'removed'
    else if (base.qty !== null && target.qty !== null) {
      qtyDelta = target.qty - base.qty
      kind = qtyDelta > 0 ? 'qty_increased' : qtyDelta < 0 ? 'qty_decreased' : sameRefdes ? 'unchanged' : 'refdes_changed'
    } else kind = sameRefdes ? 'unchanged' : 'refdes_changed'

    if (base) summary.baseMaterials += 1
    if (target) summary.targetMaterials += 1
    if (kind === 'added') summary.added += 1
    else if (kind === 'removed') summary.removed += 1
    else if (kind === 'qty_increased') summary.qtyIncreased += 1
    else if (kind === 'qty_decreased') summary.qtyDecreased += 1
    else if (kind === 'refdes_changed') summary.refdesChanged += 1
    else summary.unchanged += 1
    for (const other of group.replaces.keys()) swapPairs.add(`${group.key}\u001e${other}`)

    const baseSet = new Set(base?.refdes ?? [])
    const targetSet = new Set(target?.refdes ?? [])
    const materialCode = group.key.startsWith('mat:') ? group.key.slice(4) : ''
    entries.push({
      key: group.key,
      matched: Boolean(materialCode),
      materialCode,
      materialName: group.name,
      manufacturerPN: group.manufacturerPN,
      customerPartNumber: group.customerPartNumber,
      description: group.description,
      packageRaw: group.packageRaw,
      base,
      target,
      qtyDelta,
      kind,
      addedRefdes: (target?.refdes ?? []).filter((token) => !baseSet.has(token)),
      removedRefdes: (base?.refdes ?? []).filter((token) => !targetSet.has(token)),
      replaces: finishSwaps(group.replaces, groups),
      replacedBy: finishSwaps(group.replacedBy, groups),
    })
  }
  summary.swaps = swapPairs.size
  entries.sort(
    (a, b) =>
      KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
      Number(b.matched) - Number(a.matched) ||
      compareNaturalToken(a.materialCode || a.manufacturerPN, b.materialCode || b.manufacturerPN) ||
      a.key.localeCompare(b.key),
  )
  return { summary, entries }
}
