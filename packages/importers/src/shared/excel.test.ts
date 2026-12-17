import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import ExcelJS from 'exceljs'
import { afterEach, describe, expect, it } from 'vitest'

import { cellValueToPrimitive, readWorkbook, WORKBOOK_UNREADABLE_MESSAGE } from './excel'

describe('readWorkbook', () => {
  const temps: string[] = []
  const makeTemp = async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'autobom-importers-excel-'))
    temps.push(dir)
    return dir
  }

  afterEach(async () => {
    for (const dir of temps.splice(0)) await rm(dir, { recursive: true, force: true })
  })

  it('有效的工作簿读得出来', async () => {
    const dir = await makeTemp()
    const file = path.join(dir, 'ok.xlsx')
    const workbook = new ExcelJS.Workbook()
    workbook.addWorksheet('BOM').addRow(['位号', 'PN', '描述'])
    await workbook.xlsx.writeFile(file)

    expect((await readWorkbook(file)).worksheets.map((sheet) => sheet.name)).toEqual(['BOM'])
  })

  it('不是有效工作簿的文件按输入错误报：带 422，原因读得懂，原本的报错留在 cause 里', async () => {
    const dir = await makeTemp()
    const file = path.join(dir, 'not-excel.xlsx')
    await writeFile(file, Buffer.from('this is not a zip archive\n', 'utf8'))

    const failure = await readWorkbook(file).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(Error)
    expect((failure as { status?: unknown }).status).toBe(422)
    expect((failure as { message?: unknown }).message).toBe(WORKBOOK_UNREADABLE_MESSAGE)
    expect((failure as { cause?: unknown }).cause).toBeInstanceOf(Error)
  })

  it('文件不存在是系统错误：原样抛出，不包成输入错误', async () => {
    const dir = await makeTemp()
    // ExcelJS 读不到文件时抛的是它自己的一句 “File not found: …”，没有错误码
    const failure = await readWorkbook(path.join(dir, 'missing.xlsx')).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(Error)
    expect((failure as { message?: unknown }).message).toMatch(/^File not found: /)
    expect((failure as { status?: unknown }).status).toBeUndefined()
  })
})

describe('cellValueToPrimitive', () => {
  it('日期单元格转成 ISO 字符串', () => {
    expect(cellValueToPrimitive(new Date('2026-11-24T00:00:00Z'))).toBe('2026-11-24T00:00:00.000Z')
  })

  it('超出日期范围的无效 Date 按空单元格处理，不让导入崩溃', () => {
    // 来自一份真实的历史样本：它的日期列里有读不出日期的单元格，不处理会让整份导入崩溃
    expect(cellValueToPrimitive(new Date('not a date'))).toBe('')
  })

  it('富文本、公式结果、超链接取其显示内容', () => {
    expect(cellValueToPrimitive({ richText: [{ text: '电阻' }, { text: ' 10K' }] })).toBe('电阻 10K')
    expect(cellValueToPrimitive({ result: 42 })).toBe(42)
    expect(cellValueToPrimitive({ display: '打开', hyperlink: 'https://example.com' })).toBe('打开')
    expect(cellValueToPrimitive({ text: '文本' })).toBe('文本')
  })

  it('原始值与空值原样返回，其余对象转成字符串', () => {
    expect(cellValueToPrimitive(12.5)).toBe(12.5)
    expect(cellValueToPrimitive(null)).toBeNull()
    expect(cellValueToPrimitive(undefined)).toBeUndefined()
    expect(cellValueToPrimitive({ other: 1 })).toBe('[object Object]')
  })
})
