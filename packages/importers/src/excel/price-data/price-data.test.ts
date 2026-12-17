import ExcelJS from 'exceljs'
import { describe, expect, it } from 'vitest'

import { buildPriceTemplate, normalizeWorkbook, parseDay, priceColumnLabel, readSheets, summarizeWorkbook, validateWorkbook } from './index'

// 与应用的币种清单一致（packages 不引用应用代码，这里照抄一份）
const CURRENCIES = ['CNY', 'USD', 'EUR', 'HKD', 'JPY', 'GBP']

const addSheet = (workbook: ExcelJS.Workbook, name: string, headers: string[], rows: unknown[][]) => {
  const worksheet = workbook.addWorksheet(name)
  worksheet.addRow(headers)
  rows.forEach((row) => worksheet.addRow(row))
}

const run = (workbook: ExcelJS.Workbook) => validateWorkbook(normalizeWorkbook(readSheets(workbook)), { currencies: CURRENCIES })
const messages = (records: Array<{ validationErrors: Array<{ rowNo?: number; message: string }> }>) =>
  records.flatMap((record) => record.validationErrors.map((issue) => `[${issue.rowNo}] ${issue.message}`))

const LIST_HEADERS = ['编码', '名称', '类型', '供应商', '客户编码', '币种', '生效日期', '失效日期', '状态', '备注']
const ITEM_HEADERS = ['价格表编码', '物料编码', '制造商 PN', '计价单位', '最小起订量', '交期（天）', '生效日期', '失效日期', '最低数量', '单价', '备注']
const RATE_HEADERS = ['币种', '汇率', '生效日期', '备注']

describe('price data importer', () => {
  it('reads the three sheets by name, accepts English header aliases and reports unknown columns at sheet level', () => {
    const workbook = new ExcelJS.Workbook()
    addSheet(workbook, 'Price lists', ['Code', 'Name', 'Kind', 'Currency'], [['SUP-A', 'A 家', 'Supplier', 'USD']])
    addSheet(workbook, '价格条目', ['Price list code', 'Manufacturer PN', 'Lead time (days)', '最低数量', '单价', '备注'], [['SUP-A', 'PN-1', 7, 1, 0.5]])
    addSheet(workbook, '汇率', ['Currency', 'Rate', 'Effective on'], [['USD', 7.1, '2026-01-01']])
    addSheet(workbook, '说明', ['x'], [['不是导入的表']])

    const parsed = readSheets(workbook)
    expect(parsed.sheetIssues).toEqual([])
    const records = validateWorkbook(normalizeWorkbook(parsed), { currencies: CURRENCIES })
    expect(records.priceLists[0]?.normalized).toMatchObject({ code: 'SUP-A', name: 'A 家', kind: 'supplier', currency: 'USD', status: 'active' })
    expect(records.priceItems[0]?.normalized).toMatchObject({ priceListCode: 'SUP-A', manufacturerPN: 'PN-1', leadTimeDays: 7, tiers: [{ minQty: 1, unitPrice: 0.5 }] })
    expect(records.exchangeRates[0]?.normalized).toEqual({ currency: 'USD', rate: 7.1, effectiveOn: '2026-01-01', notes: undefined })

    const withTypo = new ExcelJS.Workbook()
    addSheet(withTypo, '汇率', ['币种', '汇率', '生效日期', '备注（内部）'], [['USD', 7.1, '2026-01-01', 'x']])
    const typoIssues = readSheets(withTypo).sheetIssues
    expect(typoIssues).toHaveLength(1)
    expect(typoIssues[0]?.message).toContain('没有认出这些列')
    expect(typoIssues[0]?.message).toContain('备注（内部）')
  })

  it('reports a missing header row instead of reading the sheet as data', () => {
    const workbook = new ExcelJS.Workbook()
    addSheet(workbook, '价格条目', ['随便', '写的'], [['a', 'b']])
    const parsed = readSheets(workbook)
    expect(parsed.sheets.priceItems.found).toBe(false)
    expect(parsed.sheetIssues[0]?.message).toContain('找不到表头行')
    expect(parsed.sheetIssues[0]?.message).toContain('「价格表编码」')
  })

  it('price lists: defaults, enums, currency and duplicate codes', () => {
    const workbook = new ExcelJS.Workbook()
    addSheet(workbook, '价格表', LIST_HEADERS, [
      ['SUP-A', '留空取默认'],
      ['CUS-A', '缺客户编码', '客户价', '', '', 'cny'],
      ['CUS-B', '客户价', '协议价', '', 'CUST-0001', 'USD', '2026-01-01', '2026-12-31', '归档'],
      ['BAD-1', '类型不认识', '批发价', '某供应商', '', 'CNY'],
      ['SUP-B', '供应商价不填供应商也可以', '', '', '', 'CNY'],
      ['BAD-3', '币种不认识', '', '某供应商', '', 'RMB'],
      ['BAD-4', '日期反了', '', '某供应商', '', 'CNY', '2026-12-31', '2026-01-01'],
      ['BAD-5', '状态不认识', '', '某供应商', '', 'CNY', '', '', '停用'],
      ['SUP-A', '编码重复', '', '某供应商', '', 'CNY'],
      ['', '', '', '某供应商', '', 'CNY'],
    ])
    const records = run(workbook).priceLists
    expect(records[0]?.normalized).toMatchObject({ kind: 'supplier', status: 'active', currency: undefined })
    expect(messages([records[0]])).toEqual(['[2] 请填写币种'])
    expect(records[1]?.normalized).toMatchObject({ kind: 'customer', currency: 'CNY' })
    expect(messages([records[1]])).toEqual(['[3] 客户价要填客户编码'])
    expect(records[2]?.normalized).toMatchObject({ kind: 'customer', currency: 'USD', status: 'archived', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31' })
    expect(messages([records[2]])).toEqual([])
    expect(messages([records[3]])).toEqual(['[5] 类型只能是「供应商价」或「客户价」'])
    expect(messages([records[4]])).toEqual([])
    expect(messages([records[5]])).toEqual(['[7] 不认识的币种 RMB'])
    expect(messages([records[6]])).toEqual(['[8] 失效日期早于生效日期'])
    expect(messages([records[7]])).toEqual(['[9] 状态只能是「草稿」「启用」或「归档」'])
    expect(messages([records[8]])).toEqual(['[10] 编码 SUP-A 与第 2 行重复'])
    expect(messages([records[9]])).toEqual(['[11] 缺少编码', '[11] 缺少名称'])
  })

  it('price items: continuation rows become one item with tiers sorted by minimum quantity', () => {
    const workbook = new ExcelJS.Workbook()
    addSheet(workbook, '价格条目', ITEM_HEADERS, [
      ['SUP-A', 'MAT-1', '', 'PCS', 100, 7, '2026-01-01', '', 1000, 0.09, '备注'],
      ['', '', '', '', '', '', '', '', 1, 0.12],
      ['', '', '', '', '', '', '', '', 100, 0.1],
    ])
    const records = run(workbook).priceItems
    expect(records).toHaveLength(3)
    expect(records.every((record) => record.dedupeKey === 'price-items:SUP-A|MAT-1|')).toBe(true)
    expect(records[0]?.normalized).toMatchObject({
      priceListCode: 'SUP-A',
      materialCode: 'MAT-1',
      unit: 'PCS',
      moq: 100,
      leadTimeDays: 7,
      effectiveFrom: '2026-01-01',
      notes: '备注',
      tiers: [
        { minQty: 1, unitPrice: 0.12 },
        { minQty: 100, unitPrice: 0.1 },
        { minQty: 1000, unitPrice: 0.09 },
      ],
      rowNos: [2, 3, 4],
    })
    expect(records.flatMap((record) => record.validationErrors)).toEqual([])
  })

  it('price items: the key repeated on every row is the same item; a duplicate tier quantity names the earlier row', () => {
    const workbook = new ExcelJS.Workbook()
    addSheet(workbook, '价格条目', ITEM_HEADERS, [
      ['SUP-A', 'MAT-1', '', 'PCS', '', '', '', '', 1, 0.12],
      ['SUP-A', 'MAT-1', '', 'PCS', '', '', '', '', 100, 0.1],
      ['SUP-A', 'MAT-1', '', '', '', '', '', '', 100, 0.99],
      ['', 'MAT-2', 'PN-2', '', '', '', '', '', 10, 1.5],
      ['SUP-A', '', 'PN-3', '', '', '', '', '', 1, 2],
    ])
    const records = run(workbook).priceItems
    expect(new Set(records.map((record) => record.dedupeKey)).size).toBe(3)
    expect(records[0]?.normalized.tiers).toEqual([
      { minQty: 1, unitPrice: 0.12 },
      { minQty: 100, unitPrice: 0.1 },
    ])
    expect(messages([records[2]])).toEqual(['[4] 最低数量 100 与第 3 行重复'])
    expect(messages([records[3]])).toEqual(['[5] 缺少价格表编码'])
    expect(records[4]?.normalized).toMatchObject({ materialCode: undefined, manufacturerPN: 'PN-3' })
  })

  it('price items: later rows must not contradict the first row of the same item', () => {
    const workbook = new ExcelJS.Workbook()
    addSheet(workbook, '价格条目', ITEM_HEADERS, [
      ['SUP-A', 'MAT-1', '', 'PCS', 100, 7, '2026-01-01', '', 1, 0.12, '备注'],
      ['', '', '', 'KG', 200, '', '', '', 100, 0.1],
      ['', '', '', '', '', '', '2026-02-01', '', 1000, 0.09, '别的备注'],
    ])
    const records = run(workbook).priceItems
    expect(messages([records[1]])).toEqual(['[3] 计价单位与第 2 行不一致：同一个物料只能有一个值', '[3] 最小起订量与第 2 行不一致：同一个物料只能有一个值'])
    expect(messages([records[2]])).toEqual(['[4] 生效日期与第 2 行不一致：同一个物料只能有一个值', '[4] 备注与第 2 行不一致：同一个物料只能有一个值'])
  })

  it('price items: missing price, missing keys, stray continuation rows and negative numbers', () => {
    const workbook = new ExcelJS.Workbook()
    addSheet(workbook, '价格条目', ITEM_HEADERS, [
      ['', '', '', '', '', '', '', '', 1, 0.5],
      ['SUP-A', 'MAT-1', '', 'PCS', '', '', '', '', '', ''],
      ['SUP-A', '', '', '', '', '', '', '', 1, -1],
      ['SUP-A', 'MAT-3', '', '', 10, 1.5, '', '', 1, 0.5],
      ['SUP-A', 'MAT-4', '', '', '', '', '2026-12-31', '2026-01-01', -5, 0.5],
      ['SUP-A', 'MAT-5', '', '', '', '', '', '', 'abc', 0.5],
    ])
    const records = run(workbook).priceItems
    expect(messages([records[0]])).toEqual(['[2] 这一行没有价格表编码、物料编码与制造商 PN，也不知道接在哪一条后面'])
    expect(messages([records[1]])).toEqual(['[3] 这一行没有填最低数量与单价'])
    expect(messages([records[2]])).toEqual(['[4] 物料编码与制造商 PN 至少填一个', '[4] 单价不能是负数'])
    expect(messages([records[3]])).toEqual(['[5] 交期要是不小于 0 的整数（天）'])
    expect(messages([records[4]])).toEqual(['[6] 失效日期早于生效日期', '[6] 最低数量不能是负数'])
    expect(messages([records[5]])).toEqual(['[7] 最低数量不是数字'])
  })

  it('exchange rates: required date, base currency, positive rate and one rate per currency and day', () => {
    const workbook = new ExcelJS.Workbook()
    addSheet(workbook, '汇率', RATE_HEADERS, [
      ['usd', 7.1, '2026/1/5'],
      ['CNY', 1, '2026-01-01'],
      ['EUR', 0, '2026-01-01'],
      ['USD', 7.2, ''],
      ['USD', 7.3, '20260105'],
      ['USD', 'x', '2026-01-06'],
      ['USD', 7.4, '2026-13-01'],
    ])
    const records = run(workbook).exchangeRates
    expect(records[0]?.normalized).toEqual({ currency: 'USD', rate: 7.1, effectiveOn: '2026-01-05', notes: undefined })
    expect(messages([records[0]])).toEqual([])
    expect(messages([records[1]])).toEqual(['[3] CNY 是基准币种，不用填汇率'])
    expect(messages([records[2]])).toEqual(['[4] 汇率要大于 0'])
    expect(messages([records[3]])).toEqual(['[5] 请填写生效日期'])
    expect(messages([records[4]])).toEqual(['[6] USD 在 2026-01-05 的汇率与第 2 行重复'])
    expect(messages([records[5]])).toEqual(['[7] 汇率不是数字'])
    expect(messages([records[6]])).toEqual(['[8] 生效日期的格式应为 2026-01-31', '[8] 请填写生效日期'])
  })

  it('reads Excel date cells and rejects impossible dates', () => {
    const workbook = new ExcelJS.Workbook()
    const worksheet = workbook.addWorksheet('汇率')
    worksheet.addRow(RATE_HEADERS)
    worksheet.addRow(['USD', 7.1, new Date(Date.UTC(2026, 1, 28))])
    expect(run(workbook).exchangeRates[0]?.normalized.effectiveOn).toBe('2026-02-28')
    expect(parseDay('2026-02-30')).toBeUndefined()
    expect(parseDay('2026.3.7')).toBe('2026-03-07')
    expect(parseDay(20260105)).toBe('2026-01-05')
    expect(parseDay('')).toBeUndefined()
  })

  it('summarizes every sheet and prefixes issues with the sheet name and the template header', () => {
    const workbook = new ExcelJS.Workbook()
    addSheet(workbook, '价格表', LIST_HEADERS, [['SUP-A', 'A 家', '', '某供应商', '', 'CNY']])
    addSheet(workbook, '价格条目', ITEM_HEADERS, [
      ['SUP-A', 'MAT-1', '', '', '', '', '', '', 1, 0.5],
      ['SUP-A', '', '', '', '', '', '', '', 1, 0.5],
    ])
    addSheet(workbook, '汇率', RATE_HEADERS, [['CNY', 1, '2026-01-01']])
    const summary = summarizeWorkbook(run(workbook))
    expect(summary.sheets).toEqual({ priceLists: { total: 1, valid: 1, invalid: 0 }, priceItems: { total: 2, valid: 1, invalid: 1 }, exchangeRates: { total: 1, valid: 0, invalid: 1 } })
    expect(summary).toMatchObject({ total: 4, valid: 2, invalid: 2 })
    // 字段写成模板里的表头，不认识的列原样保留
    expect(summary.issues.map((issue) => issue.field)).toEqual(['价格条目.物料编码', '汇率.币种'])
    expect(priceColumnLabel('priceItems', 'nope')).toBe('nope')
  })

  it('builds a template that this importer reads back with every example row valid', () => {
    const workbook = buildPriceTemplate()
    expect(workbook.worksheets.map((worksheet) => worksheet.name)).toEqual(['价格表', '价格条目', '汇率', '说明'])
    const parsed = readSheets(workbook)
    expect(parsed.sheetIssues).toEqual([])
    const summary = summarizeWorkbook(validateWorkbook(normalizeWorkbook(parsed), { currencies: CURRENCIES }))
    expect(summary.sheets.priceLists).toEqual({ total: 2, valid: 2, invalid: 0 })
    expect(summary.sheets.priceItems).toEqual({ total: 3, valid: 3, invalid: 0 })
    expect(summary.sheets.exchangeRates).toEqual({ total: 1, valid: 1, invalid: 0 })
    // 三行条目是两个物料：第一行与第二行是同一个物料的两个档位
    const items = normalizeWorkbook(parsed).priceItems
    expect(new Set(items.map((record) => record.dedupeKey)).size).toBe(2)
  })
})
