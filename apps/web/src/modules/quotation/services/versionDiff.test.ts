import { describe, expect, it } from 'vitest'

import { centsOf, diffQuotationRevisions, headOf, levelOf, nearlyEqual, type RevisionItem, type RevisionSnapshot } from './versionDiff'
import { snapshotOf, snapshotOfRevision } from './revisions'

// 两次计价之间的逐行差异（清单第 163 节）：纯函数。按 BOM 行配对，逐项列出变化，合计的差与逐行之和按分核对

const item = (overrides: Partial<RevisionItem> & Pick<RevisionItem, 'bomRow' | 'lineNo'>): RevisionItem => ({
  refdes: `R${overrides.lineNo}`,
  description: '贴片电阻 10kΩ 1% 0603',
  customerPartNumber: '',
  material: 'material-1',
  materialCode: 'RES-10K-0603',
  manufacturerPN: 'RC0603FR-0710KL',
  manufacturer: 'Yageo',
  category: '贴片电阻',
  qty: 10,
  level: 1,
  parentLine: null,
  subBom: null,
  pricingStatus: 'priced',
  priceListCode: 'SUP',
  priceListName: '供应商价',
  sourceCurrency: 'CNY',
  sourceUnitPrice: 10,
  tierQty: 1,
  unitCost: 10,
  unitPrice: 11.5,
  costExtended: 100,
  extendedPrice: 115,
  flags: [],
  ...overrides,
})

const round = (value: number) => Math.round(value * 100) / 100
// 合计按报价单的算法算：小计是行金额之和，含税合计按税率算
const totalsOf = (items: RevisionItem[], taxRatePct: number) => {
  const subtotal = round(items.reduce((sum, entry) => sum + (entry.extendedPrice ?? 0), 0))
  return {
    materialCost: round(items.reduce((sum, entry) => sum + (entry.costExtended ?? 0), 0)),
    subtotal,
    taxAmount: round(subtotal * (taxRatePct / 100)),
    total: round(subtotal * (1 + taxRatePct / 100)),
    itemCount: items.length,
    noPriceCount: items.filter((entry) => entry.pricingStatus === 'no_price').length,
    unmatchedCount: items.filter((entry) => entry.pricingStatus === 'unmatched').length,
  }
}

// 一份快照：没给的那几项用常见的值（重新计价来的、人民币、加价 15%）；合计按报价单的算法从明细算出来
const snapshot = (head: Partial<Omit<RevisionSnapshot, 'items' | 'totals'>> & { revisionNo: number }, items: RevisionItem[]): RevisionSnapshot => {
  const taxRatePct = head.taxRatePct ?? 13
  return {
    revisionNo: head.revisionNo,
    origin: head.origin ?? 'reprice',
    pricedAt: head.pricedAt ?? '2026-12-13T01:00:00.000Z',
    rateDate: head.rateDate ?? '2026-12-13',
    currency: head.currency ?? 'CNY',
    markupPct: head.markupPct ?? 15,
    taxRatePct,
    items,
    totals: totalsOf(items, taxRatePct),
  }
}

describe('报价单两次计价之间的差异', () => {
  it('金额换成「分」：没有金额的是空值，保留两位小数的数四舍五入成整数；单价这类数差在亿分之一以内当成没变', () => {
    expect(centsOf(null)).toBeNull()
    expect(centsOf(undefined)).toBeNull()
    expect(centsOf(Number.NaN)).toBeNull()
    expect(centsOf(129.95)).toBe(12995)
    expect(centsOf(0.1 + 0.2)).toBe(30)
    expect(centsOf(-3)).toBe(-300)

    expect(nearlyEqual(null, null)).toBe(true)
    expect(nearlyEqual(null, 1)).toBe(false)
    expect(nearlyEqual(1, null)).toBe(false)
    expect(nearlyEqual(1.1235, 1.1235 + 1e-9)).toBe(true)
    expect(nearlyEqual(1.1235, 1.1236)).toBe(false)
  })

  it('两次计价完全一样：每一行都是未变，差额都是 0，合计的差与逐行之和一致', () => {
    const items = [item({ bomRow: 'row-1', lineNo: 1 }), item({ bomRow: 'row-2', lineNo: 2, pricingStatus: 'no_price', unitCost: null, unitPrice: null, costExtended: null, extendedPrice: null, sourceUnitPrice: null })]
    const diff = diffQuotationRevisions(snapshot({ revisionNo: 1 }, items), snapshot({ revisionNo: 2 }, items))
    expect(diff.comparable).toBe(true)
    expect(diff.rows.map((row) => [row.key, row.kind, row.changes, row.amountDelta])).toEqual([
      ['row-1', 'unchanged', [], 0],
      ['row-2', 'unchanged', [], 0],
    ])
    expect(diff.summary).toMatchObject({
      unchanged: 2,
      changed: 0,
      added: 0,
      removed: 0,
      priceChanged: 0,
      statusMoves: [],
      priced: 0,
      unpriced: 0,
      materialCost: { before: 100, after: 100, delta: 0 },
      subtotal: { before: 115, after: 115, delta: 0 },
      taxAmount: { before: 14.95, after: 14.95, delta: 0 },
      total: { before: 129.95, after: 129.95, delta: 0 },
      rowSum: 0,
      balanced: true,
    })
    // 两端是不带明细的那一部分
    expect(diff.before).toEqual(headOf(snapshot({ revisionNo: 1 }, items)))
    expect(diff.after).not.toHaveProperty('items')
  })

  it('逐行列出变化：单价与来源、计价结果从缺价变成有价、数量、物料；新增与移除的行各列一行，差额按分加起来与小计的差一致', () => {
    const before = snapshot({ revisionNo: 1 }, [
      item({ bomRow: 'row-1', lineNo: 1 }),
      item({ bomRow: 'row-2', lineNo: 2, pricingStatus: 'no_price', priceListCode: '', priceListName: '', sourceUnitPrice: null, tierQty: null, unitCost: null, unitPrice: null, costExtended: null, extendedPrice: null }),
      item({ bomRow: 'row-3', lineNo: 3 }),
      item({ bomRow: 'row-4', lineNo: 4 }),
    ])
    const after = snapshot({ revisionNo: 2 }, [
      // 换了价格表：来源、单价、成本、行金额都变了，计价结果从「有价」变成「协议价」
      item({ bomRow: 'row-1', lineNo: 1, pricingStatus: 'customer_priced', priceListCode: 'CUS', priceListName: '协议价', sourceUnitPrice: 9.6, unitCost: 9.6, unitPrice: 9.6, costExtended: 96, extendedPrice: 96 }),
      // 原先缺价的行有了价：只记计价结果，单价与金额是从无到有，不算「价格变了」
      item({ bomRow: 'row-2', lineNo: 2, sourceUnitPrice: 7, unitCost: 7, unitPrice: 8.05, costExtended: 35, extendedPrice: 40.25 }),
      // 数量变了：行金额跟着变
      item({ bomRow: 'row-3', lineNo: 3, qty: 20, costExtended: 200, extendedPrice: 230 }),
      // 新增的行
      item({ bomRow: 'row-5', lineNo: 5 }),
      // row-4 移除了
    ])
    const diff = diffQuotationRevisions(before, after)

    expect(diff.rows.map((row) => [row.key, row.lineNo, row.kind, row.changes])).toEqual([
      ['row-1', 1, 'changed', ['status', 'source', 'cost', 'price', 'amount']],
      ['row-2', 2, 'changed', ['status']],
      ['row-3', 3, 'changed', ['qty', 'amount']],
      ['row-4', 4, 'removed', []],
      ['row-5', 5, 'added', []],
    ])
    // 新版减旧版：移除的行是旧版全额的负数，新增的行是新版的全额
    expect(diff.rows.map((row) => [row.amountDelta, row.costDelta])).toEqual([
      [-1900, -400],
      [4025, 3500],
      [11500, 10000],
      [-11500, -10000],
      [11500, 10000],
    ])
    expect(diff.rows[3]).toMatchObject({ before: { bomRow: 'row-4' }, after: null })
    expect(diff.rows[4]).toMatchObject({ before: null, after: { bomRow: 'row-5' } })

    expect(diff.summary).toMatchObject({
      unchanged: 0,
      changed: 3,
      added: 1,
      removed: 1,
      materialChanged: 0,
      qtyChanged: 1,
      statusChanged: 2,
      sourceChanged: 1,
      priceChanged: 1,
      costChanged: 1,
      // 有价 → 协议价 1 行；缺价 → 有价 1 行（一样多的按原先的结果排）
      statusMoves: [
        { from: 'no_price', to: 'priced', count: 1 },
        { from: 'priced', to: 'customer_priced', count: 1 },
      ],
      priced: 1,
      unpriced: 0,
      subtotal: { before: 345, after: 481.25, delta: 13625 },
      rowSum: -1900 + 4025 + 11500 - 11500 + 11500,
      balanced: true,
    })
  })

  it('物料变了（换成别的物料）记为物料变化；从有价变成缺价记为「变成缺价」，单价与金额不算变化', () => {
    const before = snapshot({ revisionNo: 3 }, [item({ bomRow: 'row-1', lineNo: 1 }), item({ bomRow: 'row-2', lineNo: 2 })])
    const after = snapshot({ revisionNo: 4 }, [
      item({ bomRow: 'row-1', lineNo: 1, material: 'material-2', materialCode: 'RES-10K-0402', manufacturerPN: 'RC0402', unitCost: 8, unitPrice: 9.2, costExtended: 80, extendedPrice: 92 }),
      item({ bomRow: 'row-2', lineNo: 2, pricingStatus: 'unmatched', priceListCode: '', priceListName: '', sourceUnitPrice: null, tierQty: null, unitCost: null, unitPrice: null, costExtended: null, extendedPrice: null }),
    ])
    const diff = diffQuotationRevisions(before, after)
    expect(diff.rows[0].changes).toEqual(['material', 'cost', 'price', 'amount'])
    expect(diff.rows[1].changes).toEqual(['status'])
    expect(diff.summary).toMatchObject({ materialChanged: 1, statusChanged: 1, priceChanged: 1, priced: 0, unpriced: 1, statusMoves: [{ from: 'priced', to: 'unmatched', count: 1 }], balanced: true })
  })

  it('计价结果的变化多的在前，一样多的按原先、现在的结果排', () => {
    const rows = (statuses: string[]) => statuses.map((pricingStatus, index) => item({ bomRow: `row-${index}`, lineNo: index + 1, pricingStatus }))
    const diff = diffQuotationRevisions(
      snapshot({ revisionNo: 1 }, rows(['priced', 'priced', 'unmatched', 'no_price'])),
      snapshot({ revisionNo: 2 }, rows(['customer_priced', 'customer_priced', 'no_price', 'priced'])),
    )
    expect(diff.summary.statusMoves).toEqual([
      { from: 'priced', to: 'customer_priced', count: 2 },
      { from: 'no_price', to: 'priced', count: 1 },
      { from: 'unmatched', to: 'no_price', count: 1 },
    ])
    // 缺价 → 有价算「补上价格」；未匹配 → 缺价两边都没有价，两边的数都不动
    expect([diff.summary.priced, diff.summary.unpriced]).toEqual([1, 0])
  })

  it('两版币种不同：不能相减，逐行与合计的差额都是空值，不做核对', () => {
    const items = [item({ bomRow: 'row-1', lineNo: 1 })]
    const diff = diffQuotationRevisions(snapshot({ revisionNo: 1 }, items), snapshot({ revisionNo: 2, currency: 'USD' }, [item({ bomRow: 'row-1', lineNo: 1, unitPrice: 12 })]))
    expect(diff.comparable).toBe(false)
    expect(diff.rows[0]).toMatchObject({ kind: 'changed', changes: ['price'], amountDelta: null, costDelta: null })
    expect(diff.summary).toMatchObject({
      subtotal: { before: 115, after: 115, delta: null },
      total: { before: 129.95, after: 129.95, delta: null },
      rowSum: null,
      balanced: false,
    })
  })

  it('小数金额按分相加：0.1 + 0.2 这样的行金额，逐行之和与小计的差逐分相等（直接用小数相减会差在末位上）', () => {
    const cheap = (bomRow: string, lineNo: number, extendedPrice: number) => item({ bomRow, lineNo, unitCost: extendedPrice, unitPrice: extendedPrice, costExtended: extendedPrice, extendedPrice, sourceUnitPrice: extendedPrice })
    const before = snapshot({ revisionNo: 1, taxRatePct: 0 }, [cheap('row-1', 1, 0.1), cheap('row-2', 2, 0.2), cheap('row-3', 3, 0.3)])
    const after = snapshot({ revisionNo: 2, taxRatePct: 0 }, [cheap('row-1', 1, 0.3), cheap('row-2', 2, 0.1), cheap('row-3', 3, 0.25)])
    // 换了个排法、第三行少了 0.05：小计的差是 5 分，逐行的差加起来也是 5 分
    expect(diffQuotationRevisions(before, after).summary).toMatchObject({ subtotal: { before: 0.6, after: 0.65, delta: 5 }, rowSum: 5, balanced: true })
    // 两边合计一样、只是各行挪了挪：差是 0，逐行之和也是 0
    const same = snapshot({ revisionNo: 3, taxRatePct: 0 }, [cheap('row-1', 1, 0.3), cheap('row-2', 2, 0.1), cheap('row-3', 3, 0.2)])
    expect(diffQuotationRevisions(before, same).summary).toMatchObject({ subtotal: { delta: 0 }, rowSum: 0, balanced: true })
  })

  it('小计的差与逐行之和对不上时（合计是另算的，不跟着明细走）核对不通过：balanced 是 false，逐行之和照样给出', () => {
    const before = snapshot({ revisionNo: 1 }, [item({ bomRow: 'row-1', lineNo: 1 })])
    const after = snapshot({ revisionNo: 2 }, [item({ bomRow: 'row-1', lineNo: 1, unitPrice: 12, extendedPrice: 120 })])
    after.totals.subtotal = 115
    const diff = diffQuotationRevisions(before, after)
    expect(diff.summary).toMatchObject({ subtotal: { before: 115, after: 115, delta: 0 }, rowSum: 500, balanced: false })
  })

  it('逐行按序号排；同一个序号上先列旧版有、新版没有的那一行', () => {
    const before = snapshot({ revisionNo: 1 }, [item({ bomRow: 'row-a', lineNo: 2 }), item({ bomRow: 'row-b', lineNo: 1 })])
    const after = snapshot({ revisionNo: 2 }, [item({ bomRow: 'row-c', lineNo: 2 }), item({ bomRow: 'row-d', lineNo: 1 })])
    expect(diffQuotationRevisions(before, after).rows.map((row) => [row.key, row.kind])).toEqual([
      ['row-b', 'removed'],
      ['row-d', 'added'],
      ['row-a', 'removed'],
      ['row-c', 'added'],
    ])
  })
})

// 多级 BOM 的差异（清单第 164 节）。合计按报价单的算法：只加第一层的行金额（子装配那一行已经是它展开出来的各行之和），行数各层都算
const topTotalsOf = (items: RevisionItem[], taxRatePct: number) => {
  const top = items.filter((entry) => entry.level === 1)
  const subtotal = round(top.reduce((sum, entry) => sum + (entry.extendedPrice ?? 0), 0))
  return {
    materialCost: round(items.filter((entry) => entry.subBom === null).reduce((sum, entry) => sum + (entry.costExtended ?? 0), 0)),
    subtotal,
    taxAmount: round(subtotal * (taxRatePct / 100)),
    total: round(subtotal * (1 + taxRatePct / 100)),
    itemCount: items.length,
    noPriceCount: top.filter((entry) => entry.pricingStatus === 'no_price').length,
    unmatchedCount: top.filter((entry) => entry.pricingStatus === 'unmatched').length,
  }
}
const multiLevelSnapshot = (revisionNo: number, items: RevisionItem[]): RevisionSnapshot => ({
  revisionNo,
  origin: 'reprice',
  pricedAt: '2026-12-13T01:00:00.000Z',
  rateDate: '2026-12-13',
  currency: 'CNY',
  markupPct: 15,
  taxRatePct: 13,
  items,
  totals: topTotalsOf(items, 13),
})
// 两个子装配引用同一份子 BOM：子 BOM 的 c、d 两行在明细里各出现两次
const multiLevelItems = (cSecondUnitCost: number): RevisionItem[] => {
  const secondC = 150 * cSecondUnitCost
  const secondD = 50
  const secondCost = secondC + secondD
  return [
    item({ bomRow: 'a', lineNo: 1, subBom: 'sub-1', qty: 2, unitCost: 310, unitPrice: 356.5, priceListCode: '', costExtended: 620, extendedPrice: 713 }),
    item({ bomRow: 'c', lineNo: 2, level: 2, parentLine: 1, qty: 60, unitCost: 10, unitPrice: 11.5, tierQty: 1, sourceUnitPrice: 10, costExtended: 600, extendedPrice: 690 }),
    item({ bomRow: 'd', lineNo: 3, level: 2, parentLine: 1, qty: 2, unitCost: 10, unitPrice: 11.5, costExtended: 20, extendedPrice: 23 }),
    item({
      bomRow: 'b',
      lineNo: 4,
      subBom: 'sub-1',
      qty: 5,
      unitCost: secondCost / 5,
      unitPrice: round((secondCost / 5) * 1.15),
      priceListCode: '',
      costExtended: secondCost,
      extendedPrice: round(secondCost * 1.15),
    }),
    item({ bomRow: 'c', lineNo: 5, level: 2, parentLine: 4, qty: 150, unitCost: cSecondUnitCost, unitPrice: round(cSecondUnitCost * 1.15), tierQty: 100, sourceUnitPrice: cSecondUnitCost, costExtended: secondC, extendedPrice: round(secondC * 1.15) }),
    item({ bomRow: 'd', lineNo: 6, level: 2, parentLine: 4, qty: 5, unitCost: 10, unitPrice: 11.5, costExtended: secondD, extendedPrice: 57.5 }),
  ]
}

describe('多级 BOM：两次计价之间的差异', () => {
  it('子 BOM 里的行按「BOM 行 + 上面各行」配对：同一个 BOM 行出现在两个子装配下面时各算各的', () => {
    const diff = diffQuotationRevisions(multiLevelSnapshot(1, multiLevelItems(8)), multiLevelSnapshot(2, multiLevelItems(7)))
    expect(diff.rows.map((row) => [row.key, row.kind, row.changes])).toEqual([
      ['a', 'unchanged', []],
      ['a/c', 'unchanged', []],
      ['a/d', 'unchanged', []],
      ['b', 'changed', ['cost', 'price', 'amount']],
      ['b/c', 'changed', ['cost', 'price', 'amount']],
      ['b/d', 'unchanged', []],
    ])
    // 第二处的子装配与它下面那一行都变了
    expect(diff.summary).toMatchObject({ unchanged: 4, changed: 2, costChanged: 2, priceChanged: 2 })
  })

  it('合计的差只与第一层的行核对：子装配那一行已经是它展开出来的各行之和', () => {
    const diff = diffQuotationRevisions(multiLevelSnapshot(1, multiLevelItems(8)), multiLevelSnapshot(2, multiLevelItems(7)))
    // 第二处的子装配：1,250 → 1,100，卖 1,437.5 → 1,265，差 −172.5
    expect(diff.summary.subtotal).toEqual({ before: 2150.5, after: 1978, delta: -17250 })
    expect(diff.summary.rowSum).toBe(-17250)
    expect(diff.summary.balanced).toBe(true)
    // 把子行也算进去的话就成了 −345（重复算了一遍）
    expect(diff.rows.filter((row) => row.after?.level === 2).reduce((sum, row) => sum + (row.amountDelta ?? 0), 0)).toBe(-17250)
  })

  it('引用的子 BOM 换了：这一行记「子 BOM 换了」，它下面的子行整体换成新增与移除', () => {
    const before = multiLevelSnapshot(1, [
      item({ bomRow: 'a', lineNo: 1, subBom: 'sub-1', costExtended: 100, extendedPrice: 115, unitCost: 10, unitPrice: 11.5 }),
      item({ bomRow: 'c', lineNo: 2, level: 2, parentLine: 1, costExtended: 100, extendedPrice: 115 }),
    ])
    const after = multiLevelSnapshot(2, [
      item({ bomRow: 'a', lineNo: 1, subBom: 'sub-2', costExtended: 100, extendedPrice: 115, unitCost: 10, unitPrice: 11.5 }),
      item({ bomRow: 'e', lineNo: 2, level: 2, parentLine: 1, costExtended: 100, extendedPrice: 115 }),
    ])
    const diff = diffQuotationRevisions(before, after)
    expect(diff.rows.map((row) => [row.key, row.kind, row.changes])).toEqual([
      ['a', 'changed', ['subBom']],
      ['a/c', 'removed', []],
      ['a/e', 'added', []],
    ])
    expect(diff.summary).toMatchObject({ subBomChanged: 1, added: 1, removed: 1, balanced: true })
  })

  it('同一个 BOM 行换到另一个父行下面：按移除与新增各记一行', () => {
    const before = multiLevelSnapshot(1, [item({ bomRow: 'a', lineNo: 1, subBom: 'sub-1' }), item({ bomRow: 'c', lineNo: 2, level: 2, parentLine: 1 }), item({ bomRow: 'b', lineNo: 3, subBom: 'sub-2' })])
    const after = multiLevelSnapshot(2, [item({ bomRow: 'a', lineNo: 1, subBom: 'sub-2' }), item({ bomRow: 'b', lineNo: 2, subBom: 'sub-1' }), item({ bomRow: 'c', lineNo: 3, level: 2, parentLine: 2 })])
    expect(diffQuotationRevisions(before, after).rows.map((row) => [row.key, row.kind])).toEqual([
      ['a', 'changed'],
      ['a/c', 'removed'],
      ['b', 'changed'],
      ['b/c', 'added'],
    ])
  })

  it('升级前留下的计价记录：没有记层次的行按第一层核对，不记成「子 BOM 换了」，移除的行也计入逐行之和', () => {
    // 第 1 次计价留在加上层级之前：记录的明细上没有层次、父行与子 BOM 这几项，读回来时补成第一层
    const kept = [item({ bomRow: 'a', lineNo: 1 }), item({ bomRow: 'b', lineNo: 2, qty: 5, costExtended: 50, extendedPrice: 57.5 })]
    const all = [...kept, item({ bomRow: 'c', lineNo: 3, qty: 2, costExtended: 20, extendedPrice: 23 })]
    const totals = totalsOf(all, 13)
    const legacy = snapshotOfRevision({
      revisionNo: 1,
      origin: 'create',
      pricedAt: '2026-12-01T01:00:00.000Z',
      rateDate: '2026-12-01',
      currency: 'CNY',
      markupPct: 15,
      taxRatePct: 13,
      totalAmount: totals.total,
      totals,
      items: all.map((entry) => Object.fromEntries(Object.entries(entry).filter(([key]) => !['level', 'parentLine', 'subBom'].includes(key)))),
    })
    expect(legacy.items.map((entry) => [entry.bomRow, entry.level, entry.parentLine, entry.subBom])).toEqual([
      ['a', 1, null, null],
      ['b', 1, null, null],
      ['c', 1, null, null],
    ])
    const diff = diffQuotationRevisions(legacy, snapshot({ revisionNo: 2 }, kept))
    expect(diff.rows.map((row) => [row.key, row.kind, row.changes])).toEqual([
      ['a', 'unchanged', []],
      ['b', 'unchanged', []],
      ['c', 'removed', []],
    ])
    // 第 3 行是第一层：它的 23 元从逐行之和里减掉，与小计的差一致
    expect(diff.summary).toMatchObject({ changed: 0, subBomChanged: 0, subtotal: { delta: -2300 }, rowSum: -2300, balanced: true })
  })
})

describe('计价快照里的层级', () => {
  const head = { revisionNo: 1, origin: 'create' as const, pricedAt: '2026-12-13T01:00:00.000Z' }

  it('从报价单的明细取快照：层级、父行、子 BOM 与每套的数量（累计数量）都留着', () => {
    const snapshot = snapshotOf(
      {
        currency: 'CNY',
        markupPct: 15,
        taxRatePct: 13,
        materialCost: 1,
        subtotal: 1,
        taxAmount: 1,
        totalAmount: 1,
        itemCount: 3,
        items: [
          { lineNo: 1, bomRow: 'a', qty: 2, totalQty: 2, level: 1, parentLine: null, subBom: 'sub-1' },
          { lineNo: 2, bomRow: 'c', qty: 30, totalQty: 60, level: 2, parentLine: 1, subBom: null },
          { lineNo: 3, bomRow: 'c', qty: 30, totalQty: 150, level: 2, parentLine: 1, subBom: { id: 'sub-9' } },
        ],
      },
      head,
    )
    expect(snapshot.items.map((entry) => [entry.bomRow, entry.qty, entry.level, entry.parentLine, entry.subBom])).toEqual([
      ['a', 2, 1, null, 'sub-1'],
      ['c', 60, 2, 1, null],
      ['c', 150, 2, 1, 'sub-9'],
    ])
  })

  it('加上层级之前的快照：都是第一层、数量就是自己的数量', () => {
    const snapshot = snapshotOf({ items: [{ lineNo: 1, bomRow: 'a', qty: 3 }] }, head)
    expect(snapshot.items[0]).toMatchObject({ qty: 3, level: 1, parentLine: null, subBom: null })
  })

  it('读一行在第几层：没有记层次的（升级前的报价单明细）按第一层算，记着的照原样', () => {
    expect(levelOf(undefined)).toBe(1)
    expect(levelOf(null)).toBe(1)
    expect(levelOf({})).toBe(1)
    expect(levelOf({ level: null })).toBe(1)
    expect(levelOf({ level: 3 })).toBe(3)
  })
})
