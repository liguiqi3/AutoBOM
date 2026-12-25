import ExcelJS from 'exceljs'
import { describe, expect, it } from 'vitest'

import { CUSTOMER_SHEET_HEADERS, buildCustomerTemplateBuffer, buildCustomerWorkbookBuffer, normalizeCustomerRow, parseCustomerWorkbookBuffer } from './customerSheet'

const workbookOf = async (rows: unknown[][]): Promise<Buffer> => {
  const book = new ExcelJS.Workbook()
  const sheet = book.addWorksheet('Customers')
  for (const row of rows) sheet.addRow(row)
  return Buffer.from(await book.xlsx.writeBuffer())
}

describe('客户列表的 Excel 表：解析、校验、模板与导出', () => {
  it('按中文或英文表头读第一张表，空行跳过，字段与别名拆分', async () => {
    const buffer = await workbookOf([
      ['CustomerName', 'Code', 'Status', 'Aliases', 'Contact', 'Phone', 'Email', 'Notes'],
      ['示例客户甲', 'CUST-001', '启用', '甲; 甲别名，Alt', '张工', '13800000000', 'demo@example.com', '备注一'],
      ['', '', '', '', '', '', '', ''],
      ['示例客户乙', '', '停用', '', '', '', '', ''],
    ])
    const records = await parseCustomerWorkbookBuffer(buffer)
    expect(records).toHaveLength(2)
    expect(records[0]).toMatchObject({
      rowNo: 2,
      errors: [],
      normalized: {
        name: '示例客户甲',
        code: 'CUST-001',
        status: 'active',
        aliases: ['甲', '甲别名', 'Alt'],
        contact: '张工',
        phone: '13800000000',
        email: 'demo@example.com',
        notes: '备注一',
      },
    })
    expect(records[1]).toMatchObject({ rowNo: 4, errors: [], normalized: { name: '示例客户乙', status: 'inactive' } })
    expect(records[1]?.normalized.aliases).toBeUndefined()
  })

  it('缺名称、状态认不出、邮箱格式不对的行带着原因；没有名称列的整份文件读不了', async () => {
    const buffer = await workbookOf([
      [...CUSTOMER_SHEET_HEADERS],
      ['', 'C1', '启用', '', '', '', '', ''],
      ['坏状态客户', 'C2', '好', '', '', '', 'not-an-email', ''],
    ])
    const records = await parseCustomerWorkbookBuffer(buffer)
    expect(records[0]?.errors.map((error) => error.message)).toEqual(['客户名称不能为空。'])
    expect(records[1]?.errors.map((error) => error.message)).toEqual(['状态只能是启用或停用。', '邮箱格式不正确。'])
    await expect(parseCustomerWorkbookBuffer(await workbookOf([['Code', 'Status'], ['C1', '启用']]))).rejects.toThrow('客户导入表格缺少「客户名称」列。')
  })

  it('可选单元格留空表示更新时不动已有值；超长字段报错', () => {
    const blank = normalizeCustomerRow({ name: '客户', code: '', status: '', aliases: '', contact: '', phone: '', email: '', notes: '' }, 2)
    expect(blank.errors).toEqual([])
    expect(blank.normalized).toEqual({ name: '客户' })
    const tooLong = normalizeCustomerRow({ name: 'x'.repeat(201), code: 'c'.repeat(61), status: 'active', aliases: '', contact: '', phone: '', email: '', notes: '' }, 3)
    expect(tooLong.errors.map((error) => error.message)).toEqual(['客户名称不能超过 200 个字符。', '客户编码不能超过 60 个字符。'])
  })

  it('导入模板的表头与导出一致；导出再用解析器读回来是同一批客户', async () => {
    const template = await parseCustomerWorkbookBuffer(await buildCustomerTemplateBuffer())
    expect(template).toHaveLength(1)
    expect(template[0]?.errors).toEqual([])
    expect(Object.keys(template[0]?.raw ?? {})).toEqual(['name', 'code', 'status', 'aliases', 'contact', 'phone', 'email', 'notes'])

    const exported = await buildCustomerWorkbookBuffer([
      { name: '示例客户甲', code: 'CUST-001', status: 'active', aliases: ['甲', '甲别名'], contact: '张工', phone: '13800000000', email: 'demo@example.com', notes: '备注' },
      { name: '示例客户乙', code: 'CUST-002', status: 'inactive', aliases: [], contact: '', phone: '', email: '', notes: '' },
    ])
    const parsed = await parseCustomerWorkbookBuffer(exported)
    expect(parsed.map((item) => item.normalized)).toEqual([
      { name: '示例客户甲', code: 'CUST-001', status: 'active', aliases: ['甲', '甲别名'], contact: '张工', phone: '13800000000', email: 'demo@example.com', notes: '备注' },
      { name: '示例客户乙', code: 'CUST-002', status: 'inactive' },
    ])
  })
})
