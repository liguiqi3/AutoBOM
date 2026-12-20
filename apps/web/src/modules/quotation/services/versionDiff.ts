// 报价单两次计价之间的逐行差异（清单第 163 节）：纯函数，不碰数据库。
// 输入是两份计价快照（services/revisions.ts），按 BOM 行配对，列出单价、成本、金额、数量、物料、价格来源、计价结果与子 BOM 的变化，
// 以及新增与移除的行；合计的差与逐行之和按「分」整数核对，一致时 balanced 为 true。
// 金额都是保留两位小数的数，换成整数再相减：逐行之和与小计的差才可能逐分相等。
// 多级 BOM（清单第 164 节）：子 BOM 里的行按「BOM 行 + 它上面各行」配对（同一个 BOM 行可能出现在几个子装配下面），
// 合计只与第一层的行核对（子装配那一行的金额已经是它展开出来的各行之和）

export type RevisionItem = {
  lineNo: number
  bomRow: string
  refdes: string
  description: string
  customerPartNumber: string
  material: string | null
  materialCode: string
  manufacturerPN: string
  manufacturer: string
  category: string
  // 每一份顶层 BOM 用到几个（第一层就是这一行自己的数量）
  qty: number
  // 第几层（1 是报价的那一份 BOM 自己的行）、父行的序号、这一行引用的子 BOM；加上这几项之前的快照都是第一层
  level: number
  parentLine: number | null
  subBom: string | null
  pricingStatus: string
  priceListCode: string
  priceListName: string
  sourceCurrency: string | null
  sourceUnitPrice: number | null
  tierQty: number | null
  unitCost: number | null
  unitPrice: number | null
  costExtended: number | null
  extendedPrice: number | null
  // 加工费与可制造性调整的行金额（清单第 197 节）：加上这几列之前的快照里没有（undefined），对比时按「没有」处理
  processingFeeExtended?: number | null
  dfmExtended?: number | null
  flags: string[]
}

export type RevisionTotals = {
  materialCost: number
  subtotal: number
  taxAmount: number
  total: number
  itemCount: number
  noPriceCount: number
  unmatchedCount: number
  // 加工费与可制造性调整的合计（清单第 197 节）：加上之前的快照里没有，按 0 计
  processingFeeTotal?: number
  dfmAdjustmentTotal?: number
}

// 一份计价快照里对比用得到的部分
export type RevisionSnapshot = {
  revisionNo: number
  origin: string
  pricedAt: string
  rateDate: string
  currency: string
  markupPct: number
  taxRatePct: number
  items: RevisionItem[]
  totals: RevisionTotals
}

export type RevisionHead = Omit<RevisionSnapshot, 'items'>

// 一行里哪些方面变了。从缺价变成有价（或反过来）只记 status：单价、成本、金额与价格来源跟着从无到有，不算「价格变了」「来源变了」
export type RevisionChange = 'material' | 'qty' | 'status' | 'source' | 'cost' | 'price' | 'amount' | 'fee' | 'subBom'
export type RevisionRowKind = 'added' | 'removed' | 'changed' | 'unchanged'

export type QuotationDiffRow = {
  // 配对用的键：BOM 行；子 BOM 里的行前面带着它上面各行（用斜线隔开），两次计价里是同一行
  key: string
  // 排版用的序号：新版有的行用新版的，只剩旧版有的行用旧版的
  lineNo: number
  kind: RevisionRowKind
  changes: RevisionChange[]
  before: RevisionItem | null
  after: RevisionItem | null
  // 新版减旧版，按分计；没有金额的那一边按 0 计（新增的行是新版的全额，移除的行是旧版全额的负数）。两版币种不同时是空值
  amountDelta: number | null
  costDelta: number | null
  // 加工费的差（行金额，按分计，同一套口径）
  feeDelta: number | null
}

export type StatusMove = { from: string; to: string; count: number }
export type AmountChange = { before: number; after: number; delta: number | null }

export type QuotationDiffSummary = {
  unchanged: number
  changed: number
  added: number
  removed: number
  materialChanged: number
  qtyChanged: number
  statusChanged: number
  sourceChanged: number
  // 引用的子 BOM 换了、或者从有到没有（从没有到有）的行数（多级 BOM）
  subBomChanged: number
  // 两版都有单价、单价不一样的行数；两版都有成本、成本不一样的行数
  priceChanged: number
  costChanged: number
  // 两版都有加工费、加工费不一样的行数（清单第 197 节）
  feeChanged: number
  // 计价结果从一种变成另一种的行数，多的在前
  statusMoves: StatusMove[]
  // 原先缺价或未匹配、现在有价的行数；原先有价、现在缺价或未匹配的行数
  priced: number
  unpriced: number
  materialCost: AmountChange
  subtotal: AmountChange
  taxAmount: AmountChange
  total: AmountChange
  // 加工费与可制造性调整的合计变化（清单第 197 节）
  processingFee: AmountChange
  dfmAdjustment: AmountChange
  // 逐行金额的差加起来（按分），与小计的差相等时 balanced 为 true；两版币种不同时都是空值与 false
  rowSum: number | null
  balanced: boolean
}

export type QuotationDiff = {
  // 两版的币种相同才能相减
  comparable: boolean
  before: RevisionHead
  after: RevisionHead
  rows: QuotationDiffRow[]
  summary: QuotationDiffSummary
}

const PRICED = new Set(['priced', 'customer_priced'])

// 一行在第几层；没有记层次的（加上层级之前的快照）都是第一层。报价单明细上读出来的行也走这里（那一头没有值时是 undefined 或 null）
export const levelOf = (item: { level?: number | null } | null | undefined): number => item?.level ?? 1

// 行金额、行成本这类保留两位小数的数换成「分」。单价有四位小数，不能这样换，另用 nearlyEqual 比
export const centsOf = (value: number | null | undefined): number | null => (value === null || value === undefined || !Number.isFinite(value) ? null : Math.round(value * 100))

// 单价、成本这类保留四位小数的数：差在亿分之一以内当成没变
export const nearlyEqual = (a: number | null | undefined, b: number | null | undefined) => {
  if (a === null || a === undefined || b === null || b === undefined) return a === b
  return Math.abs(a - b) < 1e-8
}

const changesOf = (before: RevisionItem, after: RevisionItem): RevisionChange[] => {
  const changes: RevisionChange[] = []
  if (before.material !== after.material || before.materialCode !== after.materialCode || before.manufacturerPN !== after.manufacturerPN) changes.push('material')
  if (before.qty !== after.qty) changes.push('qty')
  if (before.pricingStatus !== after.pricingStatus) changes.push('status')
  if (before.priceListCode && after.priceListCode && before.priceListCode !== after.priceListCode) changes.push('source')
  if (before.unitCost !== null && after.unitCost !== null && !nearlyEqual(before.unitCost, after.unitCost)) changes.push('cost')
  if (before.unitPrice !== null && after.unitPrice !== null && !nearlyEqual(before.unitPrice, after.unitPrice)) changes.push('price')
  if (before.extendedPrice !== null && after.extendedPrice !== null && !nearlyEqual(before.extendedPrice, after.extendedPrice)) changes.push('amount')
  // 加工费变了（清单第 197 节）：规则版本换发布、人工映射改过，重新计价后行上的加工费金额不一样。
  // 从没有加工费到有（或反过来）不算——那跟着 status 走（从缺价到有价的那几列本来就从无到有）；undefined（旧快照）按「没有」算
  if (before.processingFeeExtended != null && after.processingFeeExtended != null && !nearlyEqual(before.processingFeeExtended, after.processingFeeExtended)) changes.push('fee')
  if (before.subBom !== after.subBom) changes.push('subBom')
  return changes
}

// 配对用的键：BOM 行，子 BOM 里的行前面带着它上面各行。同一个 BOM 行出现在几个子装配下面时各算各的；
// 第一层就是 BOM 行本身，与没有层级时相同。父行在明细里找不到（不该有）时按第一层算
const keyMapOf = (items: RevisionItem[]): Map<string, RevisionItem> => {
  const byLine = new Map(items.map((item) => [item.lineNo, item]))
  const keys = new Map<number, string>()
  const keyOf = (item: RevisionItem, depth: number): string => {
    const known = keys.get(item.lineNo)
    if (known !== undefined) return known
    const parent = item.parentLine === null || depth > 64 ? undefined : byLine.get(item.parentLine)
    const key = parent ? `${keyOf(parent, depth + 1)}/${item.bomRow}` : item.bomRow
    keys.set(item.lineNo, key)
    return key
  }
  return new Map(items.map((item) => [keyOf(item, 0), item]))
}

// 一份快照里不带明细的部分（「历次计价」的一行）
export const headOf = (snapshot: RevisionSnapshot): RevisionHead => ({
  revisionNo: snapshot.revisionNo,
  origin: snapshot.origin,
  pricedAt: snapshot.pricedAt,
  rateDate: snapshot.rateDate,
  currency: snapshot.currency,
  markupPct: snapshot.markupPct,
  taxRatePct: snapshot.taxRatePct,
  totals: snapshot.totals,
})

export const diffQuotationRevisions = (before: RevisionSnapshot, after: RevisionSnapshot): QuotationDiff => {
  const comparable = before.currency === after.currency
  const beforeByKey = keyMapOf(before.items)
  const afterByKey = keyMapOf(after.items)
  const deltaOf = (old: number | null, next: number | null): number | null => (comparable ? (centsOf(next) ?? 0) - (centsOf(old) ?? 0) : null)
  const rowOf = (kind: RevisionRowKind, changes: RevisionChange[], old: RevisionItem | null, next: RevisionItem | null, key: string): QuotationDiffRow => ({
    key,
    lineNo: next?.lineNo ?? old!.lineNo,
    kind,
    changes,
    before: old,
    after: next,
    amountDelta: deltaOf(old?.extendedPrice ?? null, next?.extendedPrice ?? null),
    costDelta: deltaOf(old?.costExtended ?? null, next?.costExtended ?? null),
    feeDelta: deltaOf(old?.processingFeeExtended ?? null, next?.processingFeeExtended ?? null),
  })

  const rows: QuotationDiffRow[] = []
  for (const [key, item] of afterByKey) {
    const old = beforeByKey.get(key) ?? null
    if (!old) {
      rows.push(rowOf('added', [], null, item, key))
      continue
    }
    const changes = changesOf(old, item)
    rows.push(rowOf(changes.length === 0 ? 'unchanged' : 'changed', changes, old, item, key))
  }
  for (const [key, item] of beforeByKey) {
    if (!afterByKey.has(key)) rows.push(rowOf('removed', [], item, null, key))
  }
  // 按序号排；同一个序号上先列旧版有、新版没有的那一行
  const orderOf = (row: QuotationDiffRow) => (row.kind === 'removed' ? -1 : 0)
  rows.sort((a, b) => a.lineNo - b.lineNo || orderOf(a) - orderOf(b))

  const amountChange = (old: number, next: number): AmountChange => ({ before: old, after: next, delta: comparable ? (centsOf(next) ?? 0) - (centsOf(old) ?? 0) : null })
  const summary: QuotationDiffSummary = {
    unchanged: 0,
    changed: 0,
    added: 0,
    removed: 0,
    materialChanged: 0,
    qtyChanged: 0,
    statusChanged: 0,
    sourceChanged: 0,
    subBomChanged: 0,
    priceChanged: 0,
    costChanged: 0,
    feeChanged: 0,
    statusMoves: [],
    priced: 0,
    unpriced: 0,
    materialCost: amountChange(before.totals.materialCost, after.totals.materialCost),
    subtotal: amountChange(before.totals.subtotal, after.totals.subtotal),
    taxAmount: amountChange(before.totals.taxAmount, after.totals.taxAmount),
    total: amountChange(before.totals.total, after.totals.total),
    processingFee: amountChange(before.totals.processingFeeTotal ?? 0, after.totals.processingFeeTotal ?? 0),
    dfmAdjustment: amountChange(before.totals.dfmAdjustmentTotal ?? 0, after.totals.dfmAdjustmentTotal ?? 0),
    rowSum: null,
    balanced: false,
  }
  const moves = new Map<string, StatusMove>()
  for (const row of rows) {
    summary[row.kind] += 1
    for (const change of row.changes) {
      if (change === 'material') summary.materialChanged += 1
      else if (change === 'qty') summary.qtyChanged += 1
      else if (change === 'status') summary.statusChanged += 1
      else if (change === 'source') summary.sourceChanged += 1
      else if (change === 'subBom') summary.subBomChanged += 1
      else if (change === 'price') summary.priceChanged += 1
      else if (change === 'cost') summary.costChanged += 1
      else if (change === 'fee') summary.feeChanged += 1
    }
    if (!row.changes.includes('status')) continue
    const from = row.before!.pricingStatus
    const to = row.after!.pricingStatus
    const key = `${from}>${to}`
    const move = moves.get(key) ?? { from, to, count: 0 }
    move.count += 1
    moves.set(key, move)
    if (!PRICED.has(from) && PRICED.has(to)) summary.priced += 1
    if (PRICED.has(from) && !PRICED.has(to)) summary.unpriced += 1
  }
  summary.statusMoves = [...moves.values()].sort((a, b) => b.count - a.count || a.from.localeCompare(b.from) || a.to.localeCompare(b.to))
  if (comparable) {
    // 只与第一层的行核对：子装配那一行的金额已经是它展开出来的各行之和，再按子行加一遍就重复了
    summary.rowSum = rows.filter((row) => levelOf(row.after ?? row.before) === 1).reduce((sum, row) => sum + (row.amountDelta ?? 0), 0)
    summary.balanced = summary.rowSum === summary.subtotal.delta
  }
  return { comparable, before: headOf(before), after: headOf(after), rows, summary }
}
