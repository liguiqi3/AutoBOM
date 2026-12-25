import ExcelJS from 'exceljs'

// 客户列表的 Excel 导入 / 导出 / 模板（清单第 208 节）：列与客户列表页的导出、导入共用一张表。
// 解析与校验单独成纯函数（customerSheet.test.ts 不连数据库），Worker 的导入流程（customerImport.ts）与导出路由共用它

export const CUSTOMER_SHEET_HEADERS = ['客户名称', '客户编码', '状态', '别名', '联系人', '电话', '邮箱', '备注'] as const

export const CUSTOMER_HEADER_ALIASES: Record<(typeof CUSTOMER_SHEET_HEADERS)[number], string[]> = {
  客户名称: ['客户名称', '客户名', '名称', 'CustomerName', 'Customer', 'Name'],
  客户编码: ['客户编码', '编码', 'CustomerCode', 'Code'],
  状态: ['状态', 'Status'],
  别名: ['别名', '客户别名', 'Aliases', 'Alias'],
  联系人: ['联系人', 'Contact'],
  电话: ['电话', '联系电话', 'Phone', 'Tel'],
  邮箱: ['邮箱', '电子邮箱', 'Email', 'E-mail'],
  备注: ['备注', '说明', 'Notes', 'Note', 'Remark'],
}

export type CustomerSheetField = 'name' | 'code' | 'status' | 'aliases' | 'contact' | 'phone' | 'email' | 'notes'

const FIELD_BY_HEADER = new Map<string, CustomerSheetField>()
for (const [field, aliases] of Object.entries({
  name: CUSTOMER_HEADER_ALIASES['客户名称'],
  code: CUSTOMER_HEADER_ALIASES['客户编码'],
  status: CUSTOMER_HEADER_ALIASES['状态'],
  aliases: CUSTOMER_HEADER_ALIASES['别名'],
  contact: CUSTOMER_HEADER_ALIASES['联系人'],
  phone: CUSTOMER_HEADER_ALIASES['电话'],
  email: CUSTOMER_HEADER_ALIASES['邮箱'],
  notes: CUSTOMER_HEADER_ALIASES['备注'],
} as Record<CustomerSheetField, string[]>)) {
  for (const alias of aliases) FIELD_BY_HEADER.set(alias.toLowerCase(), field as CustomerSheetField)
}

export type CustomerNormalizedRow = {
  name: string
  code?: string
  status?: 'active' | 'inactive'
  aliases?: string[]
  contact?: string
  phone?: string
  email?: string
  notes?: string
}

export type CustomerSheetRecord = {
  rowNo: number
  raw: Record<string, string>
  normalized: CustomerNormalizedRow
  errors: Array<{ field?: string; message: string }>
}

const cellText = (value: unknown): string => {
  if (value === null || value === undefined) return ''
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  if (typeof value === 'object') {
    const rich = value as { text?: unknown; result?: unknown; hyperlink?: unknown }
    if (typeof rich.text === 'string') return rich.text
    if (typeof rich.result === 'string' || typeof rich.result === 'number') return String(rich.result)
    if (typeof rich.hyperlink === 'string') return rich.hyperlink
    return ''
  }
  return String(value)
}

const splitList = (value: string): string[] => {
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of value.split(/[,，;；、\n]/)) {
    const item = part.trim()
    if (!item) continue
    const key = item.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(item)
  }
  return out
}

const parseStatus = (value: string): 'active' | 'inactive' | undefined | null => {
  const text = value.trim().toLowerCase()
  if (!text) return undefined
  if (text === 'active' || text === '启用' || text === '开启' || text === '正常') return 'active'
  if (text === 'inactive' || text === '停用' || text === '禁用' || text === '关闭') return 'inactive'
  return null
}

// 一行原始数据 → 标准化结果与错误：空的可选单元格在更新时表示「不动已有值」
export const normalizeCustomerRow = (raw: Record<string, string>, rowNo: number): CustomerSheetRecord => {
  const errors: Array<{ field?: string; message: string }> = []
  const normalized: CustomerNormalizedRow = { name: '' }

  const name = String(raw.name ?? '').trim()
  if (!name) errors.push({ field: 'name', message: '客户名称不能为空。' })
  else if (name.length > 200) errors.push({ field: 'name', message: '客户名称不能超过 200 个字符。' })
  normalized.name = name

  const code = String(raw.code ?? '').trim()
  if (code.length > 60) errors.push({ field: 'code', message: '客户编码不能超过 60 个字符。' })
  else if (code) normalized.code = code

  const rawStatus = String(raw.status ?? '').trim()
  const status = parseStatus(rawStatus)
  if (status === null) errors.push({ field: 'status', message: '状态只能是启用或停用。' })
  else if (status) normalized.status = status

  const aliasesText = String(raw.aliases ?? '').trim()
  if (aliasesText) {
    const aliases = splitList(aliasesText)
    if (aliases.length > 50) errors.push({ field: 'aliases', message: '客户别名最多 50 个。' })
    else if (aliases.some((item) => item.length > 200)) errors.push({ field: 'aliases', message: '单个客户别名不能超过 200 个字符。' })
    else normalized.aliases = aliases
  }

  const contact = String(raw.contact ?? '').trim()
  if (contact.length > 200) errors.push({ field: 'contact', message: '联系人不能超过 200 个字符。' })
  else if (contact) normalized.contact = contact

  const phone = String(raw.phone ?? '').trim()
  if (phone.length > 60) errors.push({ field: 'phone', message: '电话不能超过 60 个字符。' })
  else if (phone) normalized.phone = phone

  const email = String(raw.email ?? '').trim()
  if (email && (email.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
    errors.push({ field: 'email', message: '邮箱格式不正确。' })
  } else if (email) normalized.email = email

  const notes = String(raw.notes ?? '').trim()
  if (notes.length > 2000) errors.push({ field: 'notes', message: '备注不能超过 2000 个字符。' })
  else if (notes) normalized.notes = notes

  return { rowNo, raw, normalized, errors }
}

// 读工作簿：第一张表的第一行是表头；列名按中文或英文别名认。没有表头或不认识「客户名称」列时抛错（整份文件读不了）
export const parseCustomerWorkbookBuffer = async (buffer: Buffer): Promise<CustomerSheetRecord[]> => {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer)
  const sheet = workbook.worksheets[0]
  if (!sheet) throw new Error('工作簿里没有工作表。')
  const headerRow = sheet.getRow(1)
  const columns = new Map<number, CustomerSheetField>()
  headerRow.eachCell({ includeEmpty: false }, (cell, colNo) => {
    const header = cellText(cell.value).trim()
    if (!header) return
    const field = FIELD_BY_HEADER.get(header.toLowerCase())
    if (field && ![...columns.values()].includes(field)) columns.set(colNo, field)
  })
  if (![...columns.values()].includes('name')) throw new Error('客户导入表格缺少「客户名称」列。')

  const records: CustomerSheetRecord[] = []
  for (let rowNo = 2; rowNo <= sheet.rowCount; rowNo += 1) {
    const row = sheet.getRow(rowNo)
    const raw: Record<string, string> = {}
    for (const [colNo, field] of columns) raw[field] = cellText(row.getCell(colNo).value).trim()
    if (Object.values(raw).every((value) => !value)) continue
    records.push(normalizeCustomerRow(raw, rowNo))
  }
  return records
}

const STATUS_TEXT: Record<string, string> = { active: '启用', inactive: '停用' }

export const buildCustomerWorkbookBuffer = async (
  rows: Array<{ name: string; code: string; status: string; aliases: string[]; contact: string; phone: string; email: string; notes: string }>,
): Promise<Buffer> => {
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'AutoBOM'
  workbook.created = new Date()
  workbook.modified = new Date()
  const sheet = workbook.addWorksheet('Customers')
  sheet.addRow([...CUSTOMER_SHEET_HEADERS]).font = { bold: true }
  for (const item of rows) {
    sheet.addRow([
      item.name,
      item.code,
      STATUS_TEXT[item.status] ?? item.status,
      item.aliases.join('; '),
      item.contact,
      item.phone,
      item.email,
      item.notes,
    ])
  }
  CUSTOMER_SHEET_HEADERS.forEach((_header, index) => {
    sheet.getColumn(index + 1).width = index === 0 ? 28 : 18
  })
  return Buffer.from(await workbook.xlsx.writeBuffer())
}

// 客户导入模板：表头 + 一行虚构的示例（没有真实客户数据）
export const buildCustomerTemplateBuffer = async (): Promise<Buffer> => {
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'AutoBOM'
  workbook.created = new Date()
  workbook.modified = new Date()
  const sheet = workbook.addWorksheet('Customers')
  sheet.addRow([...CUSTOMER_SHEET_HEADERS]).font = { bold: true }
  sheet.addRow(['示例客户（可删除）', 'DEMO-CUST-001', '启用', '示例别名A; 示例别名B', '张工', '13800000000', 'demo@example.com', '示例备注'])
  CUSTOMER_SHEET_HEADERS.forEach((_header, index) => {
    sheet.getColumn(index + 1).width = index === 0 ? 28 : 18
  })
  return Buffer.from(await workbook.xlsx.writeBuffer())
}
