import path from 'path'

import ExcelJS from 'exceljs'

import { cellValueToPrimitive, findHeaderRow, readWorkbook } from '../../shared/excel'
import { normalizeHeader, normalizeNumber, normalizeText } from '../../shared/normalizers'
import type { ImportIssue, NormalizedRecord, ProbeResult } from '../../shared/types'
import { getFileExtension, isSupportedWorkbookExtension } from '../../shared/workbookSupport'

// 价格数据批量导入（v0.44.0，平台蓝图 4.11 第二轮）。一个工作簿里最多三张表：「价格表」「价格条目」「汇率」，缺哪张就不导哪张。
// 这里只做不碰数据库的部分：认表、认列、把同一个物料的多行拼成阶梯价、格式与取值范围的校验。
// 物料编码、客户编码、价格表编码在不在库里，由导入任务在写库的时候核对（modules/quotation/services/priceImport.ts）。
//
// 列名以中文为准，另认一组英文别名；比较之前去掉空白（「制造商 PN」与「制造商PN」是同一列）。
// 「价格条目」里同一个物料可以写多行表示阶梯价：要么每行都填价格表编码、物料编码、制造商 PN，要么只在第一行填、
// 后面的行只填最低数量与单价（接在上一条后面）。除这两列之外的其它列，后面的行要么留空、要么与第一行一致。

export type PriceSheet = 'priceLists' | 'priceItems' | 'exchangeRates'

type Columns = Record<string, readonly string[]>

const SHEETS: Record<PriceSheet, { names: readonly string[]; columns: Columns; required: readonly string[] }> = {
  priceLists: {
    names: ['价格表', 'Pricelist', 'Pricelists'],
    columns: {
      code: ['编码', 'Code'],
      name: ['名称', 'Name'],
      kind: ['类型', 'Kind'],
      supplier: ['供应商', 'Supplier'],
      customerCode: ['客户编码', 'Customercode', '客户'],
      currency: ['币种', 'Currency'],
      effectiveFrom: ['生效日期', '生效起', 'Effectivefrom'],
      effectiveTo: ['失效日期', '生效止', 'Effectiveto'],
      status: ['状态', 'Status'],
      notes: ['备注', 'Notes'],
    },
    required: ['code', 'name'],
  },
  priceItems: {
    names: ['价格条目', 'Priceitem', 'Priceitems'],
    columns: {
      priceListCode: ['价格表编码', 'Pricelistcode'],
      materialCode: ['物料编码', 'Materialcode'],
      manufacturerPN: ['制造商PN', 'MPN', 'ManufacturerPN'],
      unit: ['计价单位', 'Unit'],
      moq: ['最小起订量', 'MOQ'],
      leadTimeDays: ['交期(天)', '交期', 'Leadtime(days)', 'Leadtime'],
      effectiveFrom: ['生效日期', '生效起', 'Effectivefrom'],
      effectiveTo: ['失效日期', '生效止', 'Effectiveto'],
      minQty: ['最低数量', 'Minquantity'],
      unitPrice: ['单价', 'Unitprice'],
      notes: ['备注', 'Notes'],
    },
    required: ['priceListCode', 'minQty', 'unitPrice'],
  },
  exchangeRates: {
    names: ['汇率', 'Exchangerate', 'Exchangerates'],
    columns: {
      currency: ['币种', 'Currency'],
      rate: ['汇率', 'Rate'],
      effectiveOn: ['生效日期', 'Effectiveon'],
      notes: ['备注', 'Notes'],
    },
    required: ['currency', 'rate', 'effectiveOn'],
  },
}

const SHEET_ORDER: PriceSheet[] = ['priceLists', 'priceItems', 'exchangeRates']
const sheetLabel: Record<PriceSheet, string> = { priceLists: '价格表', priceItems: '价格条目', exchangeRates: '汇率' }

// 模板里的表头（下载模板、报错里提到的列名都用它）：中文写法的第一个别名
export const PRICE_HEADERS: Record<PriceSheet, string[]> = {
  priceLists: ['编码', '名称', '类型', '供应商', '客户编码', '币种', '生效日期', '失效日期', '状态', '备注'],
  priceItems: ['价格表编码', '物料编码', '制造商 PN', '计价单位', '最小起订量', '交期（天）', '生效日期', '失效日期', '最低数量', '单价', '备注'],
  exchangeRates: ['币种', '汇率', '生效日期', '备注'],
}

// 某一列在模板里的叫法（给人看的报错用）：列的内部名 → 表头。不认识的列原样返回
export const priceColumnLabel = (sheet: PriceSheet, column: string): string => PRICE_HEADERS[sheet][Object.keys(SHEETS[sheet].columns).indexOf(column)] ?? column

const KINDS: Record<string, 'supplier' | 'customer'> = {
  供应商价: 'supplier',
  供应商: 'supplier',
  采购价: 'supplier',
  supplier: 'supplier',
  客户价: 'customer',
  客户: 'customer',
  协议价: 'customer',
  customer: 'customer',
}
const STATUSES: Record<string, 'draft' | 'active' | 'archived'> = {
  草稿: 'draft',
  draft: 'draft',
  启用: 'active',
  生效: 'active',
  active: 'active',
  归档: 'archived',
  archived: 'archived',
}
const optionKey = (value: string) => value.trim().toLowerCase()

export type PriceListRow = {
  code: string
  name?: string
  kind?: 'supplier' | 'customer'
  supplier?: string
  customerCode?: string
  currency?: string
  effectiveFrom?: string
  effectiveTo?: string
  status?: 'draft' | 'active' | 'archived'
  notes?: string
}
export type PriceTierRow = { minQty: number; unitPrice: number }
export type PriceItemRow = {
  priceListCode: string
  materialCode?: string
  manufacturerPN?: string
  unit?: string
  moq?: number
  leadTimeDays?: number
  effectiveFrom?: string
  effectiveTo?: string
  tiers: PriceTierRow[]
  notes?: string
  // 这一条占了工作表里的哪几行（组级的问题挂在第一行）
  rowNos: number[]
}
export type ExchangeRateRow = { currency: string; rate?: number; effectiveOn?: string; notes?: string }

// 一张表读出来的样子。cells 按列取好了值；raw 保留使用者写的表头，落暂存时原样存
export type SheetRows = { found: boolean; rows: Array<{ rowNo: number; cells: Record<string, unknown>; raw: Record<string, unknown> }>; unknownHeaders: string[] }
export type PriceWorkbookParsed = {
  sheets: Record<PriceSheet, SheetRows>
  // 表级问题（找不到表头行、有没认出来的列）：不带行号，field 是表名
  sheetIssues: ImportIssue[]
}
export type PriceWorkbookRecords = {
  priceLists: NormalizedRecord<PriceListRow>[]
  priceItems: NormalizedRecord<PriceItemRow>[]
  exchangeRates: NormalizedRecord<ExchangeRateRow>[]
}

const isEmpty = (value: unknown) => value === undefined || value === null || String(value).trim() === ''
// 全角括号与半角括号当成同一种写法：「交期（天）」与「交期(天)」是同一列
const fold = (value: string) => value.replace(/（/g, '(').replace(/）/g, ')')

const readSheet = (worksheet: ExcelJS.Worksheet, sheet: PriceSheet): SheetRows => {
  const definition = SHEETS[sheet]
  const toColumn = new Map<string, string>()
  for (const [column, aliases] of Object.entries(definition.columns)) {
    for (const alias of aliases) toColumn.set(fold(alias), column)
  }
  const headerRow = findHeaderRow(worksheet, (headers) => definition.required.every((column) => headers.some((header) => toColumn.get(fold(header)) === column)))
  const result: SheetRows = { found: false, rows: [], unknownHeaders: [] }
  if (!headerRow) return result
  result.found = true

  const headerValues = (worksheet.getRow(headerRow).values as Array<unknown>).map((value) => normalizeHeader(cellValueToPrimitive(value)))
  const headers = headerValues.map(fold)
  const columnOf: Record<number, string> = {}
  headers.forEach((header, index) => {
    if (index === 0 || !header) return
    const column = toColumn.get(header)
    if (column) columnOf[index] = column
    // 报错时给人看的是使用者写的那一列
    else result.unknownHeaders.push(headerValues[index] ?? header)
  })

  worksheet.eachRow((row, rowNo) => {
    if (rowNo <= headerRow) return
    const cells: Record<string, unknown> = {}
    const raw: Record<string, unknown> = {}
    let hasValue = false
    row.eachCell({ includeEmpty: false }, (cell, colNo) => {
      const value = cellValueToPrimitive(cell.value)
      if (isEmpty(value)) return
      hasValue = true
      const header = headerValues[colNo]
      if (header) raw[header] = value
      const column = columnOf[colNo]
      if (column && !(column in cells)) cells[column] = value
    })
    if (hasValue) result.rows.push({ rowNo, cells, raw })
  })
  return result
}

export const readSheets = (workbook: ExcelJS.Workbook): PriceWorkbookParsed => {
  const sheets = {} as Record<PriceSheet, SheetRows>
  const sheetIssues: ImportIssue[] = []
  for (const sheet of SHEET_ORDER) {
    const definition = SHEETS[sheet]
    const worksheet = workbook.worksheets.find((candidate) => definition.names.includes(normalizeHeader(candidate.name)))
    if (!worksheet) {
      sheets[sheet] = { found: false, rows: [], unknownHeaders: [] }
      continue
    }
    sheets[sheet] = readSheet(worksheet, sheet)
    if (!sheets[sheet].found) {
      const needed = definition.required.map((column) => `「${definition.columns[column][0]}」`).join('、')
      sheetIssues.push({ field: sheetLabel[sheet], message: `「${worksheet.name}」里找不到表头行：表头要有 ${needed}` })
    }
    if (sheets[sheet].unknownHeaders.length > 0) {
      sheetIssues.push({ field: sheetLabel[sheet], message: `「${worksheet.name}」里没有认出这些列（已忽略）：${sheets[sheet].unknownHeaders.join('、')}` })
    }
  }
  return { sheets, sheetIssues }
}

export const probe = async (filePath: string): Promise<ProbeResult> => {
  const ext = getFileExtension(path.basename(filePath))
  if (!isSupportedWorkbookExtension(ext)) return { matched: false, reason: `不支持的价格数据文件扩展名：${ext}` }
  return { matched: true }
}

export const parse = async (filePath: string): Promise<PriceWorkbookParsed> => readSheets(await readWorkbook(filePath))

// ---- 取值：空与「填错了」要分开，后者是校验错误 ----

type Parsed<T> = { ok: true; value: T | undefined } | { ok: false; message: string }

const text = (cells: Record<string, unknown>, column: string) => normalizeText(cells[column])

const number = (cells: Record<string, unknown>, column: string, label: string): Parsed<number> => {
  if (isEmpty(cells[column])) return { ok: true, value: undefined }
  const value = normalizeNumber(cells[column])
  return value === undefined ? { ok: false, message: `${label}不是数字` } : { ok: true, value }
}

// 日期只认 YYYY-MM-DD、YYYY/M/D、YYYY.M.D、YYYYMMDD 与 Excel 的日期单元格；一律返回 YYYY-MM-DD
export const parseDay = (value: unknown): string | undefined => {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : value.toISOString().slice(0, 10)
  const source = String(value ?? '').trim()
  const match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(source) ?? /^(\d{4})(\d{2})(\d{2})$/.exec(source)
  if (!match) return undefined
  const [, year, month, day] = match
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)))
  if (date.getUTCFullYear() !== Number(year) || date.getUTCMonth() !== Number(month) - 1 || date.getUTCDate() !== Number(day)) return undefined
  return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
}

const day = (cells: Record<string, unknown>, column: string, label: string): Parsed<string> => {
  if (isEmpty(cells[column])) return { ok: true, value: undefined }
  const value = parseDay(cells[column])
  return value ? { ok: true, value } : { ok: false, message: `${label}的格式应为 2026-01-31` }
}

// ---- 标准化：一行一条记录；「价格条目」把同一个物料的多行拼成一条 ----

const normalizeLists = (sheet: SheetRows): NormalizedRecord<PriceListRow>[] =>
  sheet.rows.map(({ rowNo, cells, raw }) => {
    const validationErrors: ImportIssue[] = []
    const add = (field: string, message: string) => validationErrors.push({ rowNo, field, message })
    const effectiveFrom = day(cells, 'effectiveFrom', '生效日期')
    const effectiveTo = day(cells, 'effectiveTo', '失效日期')
    if (!effectiveFrom.ok) add('effectiveFrom', effectiveFrom.message)
    if (!effectiveTo.ok) add('effectiveTo', effectiveTo.message)
    const kindText = text(cells, 'kind')
    const statusText = text(cells, 'status')
    const code = text(cells, 'code') ?? ''
    return {
      rowNo,
      raw,
      normalized: {
        code,
        name: text(cells, 'name'),
        // 类型与状态留空取默认值；填了但不在可选范围里的报错
        kind: kindText === undefined ? 'supplier' : KINDS[optionKey(kindText)],
        supplier: text(cells, 'supplier'),
        customerCode: text(cells, 'customerCode'),
        currency: text(cells, 'currency'),
        effectiveFrom: effectiveFrom.ok ? effectiveFrom.value : undefined,
        effectiveTo: effectiveTo.ok ? effectiveTo.value : undefined,
        status: statusText === undefined ? 'active' : STATUSES[optionKey(statusText)],
        notes: text(cells, 'notes'),
      },
      dedupeKey: code ? `price-lists:${code}` : `row:${rowNo}`,
      validationErrors,
    }
  })

const normalizeRates = (sheet: SheetRows): NormalizedRecord<ExchangeRateRow>[] =>
  sheet.rows.map(({ rowNo, cells, raw }) => {
    const validationErrors: ImportIssue[] = []
    const rate = number(cells, 'rate', '汇率')
    const effectiveOn = day(cells, 'effectiveOn', '生效日期')
    if (!rate.ok) validationErrors.push({ rowNo, field: 'rate', message: rate.message })
    if (!effectiveOn.ok) validationErrors.push({ rowNo, field: 'effectiveOn', message: effectiveOn.message })
    const currency = text(cells, 'currency') ?? ''
    return {
      rowNo,
      raw,
      normalized: { currency, rate: rate.ok ? rate.value : undefined, effectiveOn: effectiveOn.ok ? effectiveOn.value : undefined, notes: text(cells, 'notes') },
      dedupeKey: `exchange-rates:${currency}:${effectiveOn.ok ? (effectiveOn.value ?? '') : `row${rowNo}`}`,
      validationErrors,
    }
  })

type ItemGroup = { key: string; item: PriceItemRow; firstRowNo: number; tierRows: Map<number, number> }
const groupKeyOf = (key: string) => `price-items:${key}`

const normalizeItems = (sheet: SheetRows): NormalizedRecord<PriceItemRow>[] => {
  const records: NormalizedRecord<PriceItemRow>[] = []
  const groups = new Map<string, ItemGroup>()
  let current: ItemGroup | undefined

  for (const { rowNo, cells, raw } of sheet.rows) {
    const validationErrors: ImportIssue[] = []
    const priceListCode = text(cells, 'priceListCode')
    const materialCode = text(cells, 'materialCode')
    const manufacturerPN = text(cells, 'manufacturerPN')

    let group = current
    let isFirst = false
    if (priceListCode || materialCode || manufacturerPN) {
      const key = `${priceListCode ?? ''}|${materialCode ?? ''}|${manufacturerPN ?? ''}`
      group = groups.get(key)
      if (!group) {
        group = { key, item: { priceListCode: priceListCode ?? '', materialCode, manufacturerPN, tiers: [], rowNos: [] }, firstRowNo: rowNo, tierRows: new Map() }
        groups.set(key, group)
        isFirst = true
      }
      current = group
    } else if (!group) {
      records.push({
        rowNo,
        raw,
        normalized: { priceListCode: '', tiers: [], rowNos: [rowNo] },
        dedupeKey: `row:${rowNo}`,
        validationErrors: [{ rowNo, field: 'priceListCode', message: '这一行没有价格表编码、物料编码与制造商 PN，也不知道接在哪一条后面' }],
      })
      continue
    }
    const target = group
    const scalars = [
      ['moq', '最小起订量'],
      ['leadTimeDays', '交期'],
    ] as const
    const days = [
      ['effectiveFrom', '生效日期'],
      ['effectiveTo', '失效日期'],
    ] as const
    if (isFirst) {
      const { item } = target
      item.unit = text(cells, 'unit')
      item.notes = text(cells, 'notes')
      for (const [column, label] of scalars) {
        const parsed = number(cells, column, label)
        if (!parsed.ok) validationErrors.push({ rowNo, field: column, message: parsed.message })
        else item[column] = parsed.value
      }
      for (const [column, label] of days) {
        const parsed = day(cells, column, label)
        if (!parsed.ok) validationErrors.push({ rowNo, field: column, message: parsed.message })
        else item[column] = parsed.value
      }
    } else {
      // 同一个物料的后续行（键又出现了一次，或者没填键、接在上一条后面）：除阶梯两列之外的列要么留空、要么与第一行一致
      const mismatch = (field: 'unit' | 'moq' | 'leadTimeDays' | 'effectiveFrom' | 'effectiveTo' | 'notes', label: string, later: string | number | undefined) => {
        if (later !== undefined && later !== target.item[field]) {
          validationErrors.push({ rowNo, field, message: `${label}与第 ${target.firstRowNo} 行不一致：同一个物料只能有一个值` })
        }
      }
      mismatch('unit', '计价单位', text(cells, 'unit'))
      for (const [column, label] of scalars) {
        const parsed = number(cells, column, label)
        if (!parsed.ok) validationErrors.push({ rowNo, field: column, message: parsed.message })
        else mismatch(column, label, parsed.value)
      }
      for (const [column, label] of days) {
        const parsed = day(cells, column, label)
        if (!parsed.ok) validationErrors.push({ rowNo, field: column, message: parsed.message })
        else mismatch(column, label, parsed.value)
      }
      mismatch('notes', '备注', text(cells, 'notes'))
    }

    const minQty = number(cells, 'minQty', '最低数量')
    const unitPrice = number(cells, 'unitPrice', '单价')
    if (minQty.ok && unitPrice.ok && minQty.value === undefined && unitPrice.value === undefined) {
      validationErrors.push({ rowNo, field: 'minQty', message: '这一行没有填最低数量与单价' })
    } else {
      if (!minQty.ok) validationErrors.push({ rowNo, field: 'minQty', message: minQty.message })
      if (!unitPrice.ok) validationErrors.push({ rowNo, field: 'unitPrice', message: unitPrice.message })
      if (minQty.ok && unitPrice.ok && minQty.value !== undefined && unitPrice.value !== undefined) {
        const existing = target.tierRows.get(minQty.value)
        if (existing !== undefined) validationErrors.push({ rowNo, field: 'minQty', message: `最低数量 ${minQty.value} 与第 ${existing} 行重复` })
        else {
          target.tierRows.set(minQty.value, rowNo)
          target.item.tiers.push({ minQty: minQty.value, unitPrice: unitPrice.value })
        }
      }
    }
    target.item.rowNos.push(rowNo)
    records.push({ rowNo, raw, normalized: target.item, dedupeKey: groupKeyOf(target.key), validationErrors })
  }

  // 组级的问题挂在这一条的第一行
  const firstOf = new Map<string, NormalizedRecord<PriceItemRow>>()
  for (const record of records) if (!firstOf.has(record.dedupeKey)) firstOf.set(record.dedupeKey, record)
  for (const group of groups.values()) {
    const record = firstOf.get(groupKeyOf(group.key))
    if (!record) continue
    const { item } = group
    const first = item.rowNos[0] ?? group.firstRowNo
    if (!item.priceListCode) record.validationErrors.push({ rowNo: first, field: 'priceListCode', message: '缺少价格表编码' })
    if (!item.materialCode && !item.manufacturerPN) record.validationErrors.push({ rowNo: first, field: 'materialCode', message: '物料编码与制造商 PN 至少填一个' })
    item.tiers.sort((a, b) => a.minQty - b.minQty)
  }
  return records
}

export const normalizeWorkbook = (parsed: PriceWorkbookParsed): PriceWorkbookRecords => ({
  priceLists: normalizeLists(parsed.sheets.priceLists),
  priceItems: normalizeItems(parsed.sheets.priceItems),
  exchangeRates: normalizeRates(parsed.sheets.exchangeRates),
})

// ---- 校验：必填、取值范围、同一张表里的重复。币种由调用方给（币种清单在应用的报价模块里，这个包不引用它）----

export type PriceValidateOptions = { currencies: readonly string[]; baseCurrency?: string }

const validateLists = (records: NormalizedRecord<PriceListRow>[], options: PriceValidateOptions): NormalizedRecord<PriceListRow>[] => {
  const seen = new Map<string, number>()
  return records.map((record) => {
    const row = record.normalized
    const validationErrors = [...record.validationErrors]
    const add = (field: string, message: string) => validationErrors.push({ rowNo: record.rowNo, field, message })
    if (!row.code) add('code', '缺少编码')
    else if (seen.has(row.code)) add('code', `编码 ${row.code} 与第 ${seen.get(row.code)} 行重复`)
    else seen.set(row.code, record.rowNo)
    if (!row.name) add('name', '缺少名称')
    if (!row.kind) add('kind', '类型只能是「供应商价」或「客户价」')
    if (row.kind === 'customer' && !row.customerCode) add('customerCode', '客户价要填客户编码')
    if (!row.currency) add('currency', '请填写币种')
    else if (!options.currencies.includes(row.currency.toUpperCase())) add('currency', `不认识的币种 ${row.currency}`)
    else row.currency = row.currency.toUpperCase()
    if (row.effectiveFrom && row.effectiveTo && row.effectiveFrom > row.effectiveTo) add('effectiveTo', '失效日期早于生效日期')
    if (!row.status) add('status', '状态只能是「草稿」「启用」或「归档」')
    return { ...record, normalized: row, validationErrors }
  })
}

const validateItems = (records: NormalizedRecord<PriceItemRow>[]): NormalizedRecord<PriceItemRow>[] => {
  const checked = new Set<string>()
  return records.map((record) => {
    const row = record.normalized
    const validationErrors = [...record.validationErrors]
    const add = (field: string, message: string) => validationErrors.push({ rowNo: record.rowNo, field, message })
    // 取值范围每一条只查一次（挂在第一行）
    if (!checked.has(record.dedupeKey)) {
      checked.add(record.dedupeKey)
      if (row.moq !== undefined && row.moq < 0) add('moq', '最小起订量不能是负数')
      if (row.leadTimeDays !== undefined && (row.leadTimeDays < 0 || !Number.isInteger(row.leadTimeDays))) add('leadTimeDays', '交期要是不小于 0 的整数（天）')
      if (row.effectiveFrom && row.effectiveTo && row.effectiveFrom > row.effectiveTo) add('effectiveTo', '失效日期早于生效日期')
      for (const tier of row.tiers) {
        if (tier.minQty < 0) add('minQty', '最低数量不能是负数')
        if (tier.unitPrice < 0) add('unitPrice', '单价不能是负数')
      }
    }
    return { ...record, normalized: row, validationErrors }
  })
}

const validateRates = (records: NormalizedRecord<ExchangeRateRow>[], options: PriceValidateOptions): NormalizedRecord<ExchangeRateRow>[] => {
  const base = options.baseCurrency ?? 'CNY'
  const seen = new Map<string, number>()
  return records.map((record) => {
    const row = record.normalized
    const validationErrors = [...record.validationErrors]
    const add = (field: string, message: string) => validationErrors.push({ rowNo: record.rowNo, field, message })
    const currency = row.currency.toUpperCase()
    if (!currency) add('currency', '请填写币种')
    else if (!options.currencies.includes(currency)) add('currency', `不认识的币种 ${currency}`)
    else if (currency === base) add('currency', `${base} 是基准币种，不用填汇率`)
    else row.currency = currency
    if (row.rate !== undefined && !(row.rate > 0)) add('rate', '汇率要大于 0')
    if (!row.effectiveOn) add('effectiveOn', '请填写生效日期')
    else if (currency && seen.has(`${currency}|${row.effectiveOn}`)) add('effectiveOn', `${currency} 在 ${row.effectiveOn} 的汇率与第 ${seen.get(`${currency}|${row.effectiveOn}`)} 行重复`)
    else if (currency && row.effectiveOn) seen.set(`${currency}|${row.effectiveOn}`, record.rowNo)
    return { ...record, normalized: row, validationErrors }
  })
}

export const validateWorkbook = (records: PriceWorkbookRecords, options: PriceValidateOptions): PriceWorkbookRecords => ({
  priceLists: validateLists(records.priceLists, options),
  priceItems: validateItems(records.priceItems),
  exchangeRates: validateRates(records.exchangeRates, options),
})

// ---- 汇总 ----

export type SheetCounts = { total: number; valid: number; invalid: number }
export type PriceWorkbookSummary = { sheets: Record<PriceSheet, SheetCounts>; total: number; valid: number; invalid: number; issues: ImportIssue[] }

export const summarizeWorkbook = (records: PriceWorkbookRecords): PriceWorkbookSummary => {
  const sheets = {} as Record<PriceSheet, SheetCounts>
  const issues: ImportIssue[] = []
  let total = 0
  let invalid = 0
  for (const sheet of SHEET_ORDER) {
    // 三张表的记录类型不同，但汇总只看行数与有没有校验错误
    const rows = records[sheet] as NormalizedRecord<unknown>[]
    const bad = rows.filter((record) => record.validationErrors.length > 0)
    sheets[sheet] = { total: rows.length, valid: rows.length - bad.length, invalid: bad.length }
    total += rows.length
    invalid += bad.length
    for (const record of bad) issues.push(...record.validationErrors.map((issue) => ({ ...issue, field: `${sheetLabel[sheet]}.${issue.field ? priceColumnLabel(sheet, issue.field) : ''}` })))
  }
  return { sheets, total, valid: total - invalid, invalid, issues }
}

// ---- 模板：表头加两三行示例（都是编造的，导入前要删掉）----

export const PRICE_TEMPLATE_NOTES = [
  '价格数据导入模板：三张表可以只留需要的，表名不要改。第一行是表头，列的顺序可以调整，多出来的列会被忽略。',
  '只新增、不改动：编码已存在的价格表、同一张表里已有的物料、同一天已有的汇率都跳过，并在任务结果里列出来。要改价格请在后台改，或换一个编码。',
  '价格表：类型填「供应商价」或「客户价」，客户价要填客户编码（客户管理里已存在的编码）；币种填 CNY、USD 等；状态留空按「启用」。',
  '价格条目：物料编码与制造商 PN 至少填一个。同一个物料写多行就是阶梯价——后面的行可以只填最低数量与单价。',
  '汇率：1 单位外币换多少人民币，按生效日期取报价日当天或之前最近的一条；人民币不用填。',
  '示例行都是编造的，导入前请删掉。',
]

export const buildPriceTemplate = (): ExcelJS.Workbook => {
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'AutoBOM'
  const add = (name: string, headers: string[], rows: unknown[][]) => {
    const worksheet = workbook.addWorksheet(name)
    const header = worksheet.addRow(headers)
    header.font = { bold: true }
    rows.forEach((row) => worksheet.addRow(row))
    headers.forEach((_, index) => {
      worksheet.getColumn(index + 1).width = Math.max(12, String(headers[index]).length * 2 + 4)
    })
  }
  add('价格表', PRICE_HEADERS.priceLists, [
    ['SUP-DEMO', '示例供应商价格表', '供应商价', '示例供应商', '', 'CNY', '2026-01-01', '', '启用', '示例数据，导入前删掉'],
    ['CUS-DEMO', '示例客户协议价', '客户价', '', 'CUST-0001', 'CNY', '2026-01-01', '2026-12-31', '启用', '客户编码要在客户管理里已存在'],
  ])
  add('价格条目', PRICE_HEADERS.priceItems, [
    ['SUP-DEMO', 'MAT-00001', '', 'PCS', 100, 7, '2026-01-01', '', 1, 0.12, '同一个物料多行就是阶梯价'],
    ['', '', '', '', '', '', '', '', 1000, 0.09, ''],
    ['SUP-DEMO', '', 'RC0402FR-0710KL', 'PCS', '', '', '', '', 1, 0.02, '只按制造商 PN 计价时物料编码可以留空'],
  ])
  add('汇率', PRICE_HEADERS.exchangeRates, [['USD', 7.12, '2026-01-01', '']])
  const notes = workbook.addWorksheet('说明')
  notes.getColumn(1).width = 120
  PRICE_TEMPLATE_NOTES.forEach((line) => notes.addRow([line]))
  return workbook
}

export const priceDataImporter = {
  probe,
  parse,
  readSheets,
  normalize: normalizeWorkbook,
  validate: validateWorkbook,
  summarize: summarizeWorkbook,
  buildTemplate: buildPriceTemplate,
}
