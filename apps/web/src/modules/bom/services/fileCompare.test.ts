import { mkdtemp, rm, writeFile } from 'fs/promises'
import os from 'os'
import path from 'path'

import { mergeBomDiff } from '@autobom/core'
import ExcelJS from 'exceljs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { translate } from '@/i18n/dictionaries'
import { PublicError } from '@/lib/utils/errors'

import { COMPARE_FILE_MESSAGES, CompareFileError, compareFileResponse, createCompareFilesWorkbook, diffCompareFiles, parseCompareChoices, parseCompareFile } from './fileCompare'

// 两个上传文件的对比（清单第 188 节）：先校验是不是 BOM，再对比；每一处差异定了取舍之后导出合并结果。
// 工作簿在运行时用 ExcelJS 现写；解析走的是导入器自己的实现

const say = (locale: 'zh' | 'en', key: string) => translate(locale, key)

type Line = [refdes: string, mpn: string, description: string, pkg: string, qty: number]

const writeBom = async (dir: string, name: string, lines: Line[], headers = ['位号', '客户料号', 'MPN', '描述', '封装', '数量', 'PCB板层']) => {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('BOM')
  sheet.addRow(headers)
  lines.forEach((line) => sheet.addRow([line[0], `C-${line[1]}`, line[1], line[2], line[3], line[4], 'Top']))
  const file = path.join(dir, name)
  await workbook.xlsx.writeFile(file)
  return file
}

// 左文件 3 行：R1 未变化、R2 位号移动、R3 换了料；右文件另有新增行 L1
const leftLines: Line[] = [
  ['R1', 'PN-A', '贴片电阻 10K 0603', '0603', 1],
  ['R2', 'PN-A', '贴片电阻 10K 0603', '0603', 2],
  ['R3', 'PN-B', '贴片电容 100nF 0805', '0805', 1],
]
const rightLines: Line[] = [
  ['R1', 'PN-A', '贴片电阻 10K 0603', '0603', 1],
  ['R2, R9', 'PN-A', '贴片电阻 10K 0603', '0603', 2],
  ['R3', 'PN-X', '贴片电容 100nF 0805', '0805', 1],
  ['L1', 'PN-L', '贴片电感 10uH 0603', '0603', 1],
]

describe('两个上传文件的对比：校验与解析', () => {
  let dir = ''
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'autobom-fcmp-'))
  })
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('是 BOM 的文件整份解析：七个标准字段取全，贴片面从原始值里取，行的标识带左侧前缀', async () => {
    const parsed = await parseCompareFile(await writeBom(dir, '旧版 BOM.xlsx', leftLines), 'left', '旧版 BOM.xlsx')
    expect(parsed.fileName).toBe('旧版 BOM.xlsx')
    expect(parsed.sheet).toBe('BOM')
    expect(parsed.headerRow).toBe(1)
    expect(parsed.headers).toContain('位号')
    expect(parsed.rowCount).toBe(3)
    expect(parsed.skipped).toBe(0)
    expect(parsed.specSource).toBe('suggested')
    expect(parsed.rows[0]).toEqual({
      rowId: 'L0',
      rowNo: 2,
      refdes: 'R1',
      customerPartNumber: 'C-PN-A',
      manufacturerPN: 'PN-A',
      description: '贴片电阻 10K 0603',
      packageRaw: '0603',
      qty: 1,
      layer: 'Top',
    })
    expect(parsed.rows.map((row) => row.rowId)).toEqual(['L0', 'L1', 'L2'])
    const right = await parseCompareFile(await writeBom(dir, 'new.xlsx', rightLines, ['RefDes', 'Customer PN', 'MPN', 'Description', 'Package', 'Qty', 'Layer']), 'right', 'new.xlsx')
    expect(right.rows[3]).toMatchObject({ rowId: 'R3', refdes: 'L1', layer: 'Top' })
  })

  it('表头不像 BOM（没有位号列，也没有描述列或原厂料号列）时拒绝，并说明是哪一侧的文件', async () => {
    const file = await writeBom(dir, '报价.xlsx', [['x', 'y', 'z', 'w', 1]], ['名称', '金额', '备注', '日期', '数量'])
    const attempt = parseCompareFile(file, 'right', '报价.xlsx')
    await expect(attempt).rejects.toBeInstanceOf(CompareFileError)
    await attempt.catch((error: CompareFileError) => {
      expect(error.message).toBe(COMPARE_FILE_MESSAGES.NOT_BOM)
      expect(error.status).toBe(422)
      expect(error.side).toBe('right')
    })
  })

  it('有表头但没有数据行时拒绝', async () => {
    await expect(parseCompareFile(await writeBom(dir, '空.xlsx', []), 'left', '空.xlsx')).rejects.toMatchObject({ message: COMPARE_FILE_MESSAGES.NO_ROWS, side: 'left' })
  })

  it('打不开的文件（不是有效的工作簿）按读不了处理，原因不外泄', async () => {
    const file = path.join(dir, '坏的 BOM.xlsx')
    await writeFile(file, '这不是一个工作簿')
    await expect(parseCompareFile(file, 'left', '坏的 BOM.xlsx')).rejects.toMatchObject({ message: COMPARE_FILE_MESSAGES.UNREADABLE, side: 'left' })
  })
})

describe('两个上传文件的对比：差异、取舍与导出', () => {
  let dir = ''
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'autobom-fcmp-diff-'))
  })
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  const pair = async () => {
    const left = await parseCompareFile(await writeBom(dir, 'old.xlsx', leftLines), 'left', 'old.xlsx')
    const right = await parseCompareFile(await writeBom(dir, 'new.xlsx', rightLines), 'right', 'new.xlsx')
    return { left, right, diff: diffCompareFiles(left, right) }
  }

  it('差异按换版对比的同一套配对算出来；回给页面的只有元信息，不带行', async () => {
    const { left, right, diff } = await pair()
    expect(diff.summary).toEqual({ baseRowCount: 3, targetRowCount: 4, unchanged: 1, refdesMoved: 1, changed: 1, added: 1, removed: 0 })
    const response = compareFileResponse(left, right, diff)
    expect(response.left.rowCount).toBe(3)
    expect(response.right).toMatchObject({ fileName: 'new.xlsx', sheet: 'BOM', headerRow: 1, rowCount: 4 })
    expect(JSON.parse(JSON.stringify(response)).left).not.toHaveProperty('rows')
    // 要人定的有三条：位号移动（键按新版行 R1）、变更（R2）、新增（R3）；都采用右侧就是新文件的 4 行
    const { summary } = mergeBomDiff(diff, { R1: 'target', R2: 'target', R3: 'target' })
    expect(summary).toEqual({ total: 4, unchanged: 1, taken: 3, kept: 0, undecided: 0 })
  })

  it('还有没定的差异时拒绝导出', async () => {
    const { left, right, diff } = await pair()
    await expect(createCompareFilesWorkbook({ left, right, diff, choices: { R1: 'target' } })).rejects.toBeInstanceOf(PublicError)
    await createCompareFilesWorkbook({ left, right, diff, choices: {} }).catch((error: PublicError) => {
      expect(error.status).toBe(422)
      expect(error.message).toBe(COMPARE_FILE_MESSAGES.UNDECIDED)
    })
  })

  it('都定了之后导出：两张表，合并结果按新版行号排，每一行标明是怎么来的；叫法按导出语言走', async () => {
    const { left, right, diff } = await pair()
    // 变更那一行保留左侧：合并结果里是旧文件那只料；新增行（R3）保留左侧就是不要它
    const output = await createCompareFilesWorkbook({ left, right, diff, choices: { R1: 'target', R2: 'base', R3: 'base' } })
    expect(output.filename).toMatch(/^BOM对比-\d{12}\.xlsx$/)
    expect(output.buffer.subarray(0, 2).toString('latin1')).toBe('PK')

    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(output.buffer as unknown as ExcelJS.Buffer)
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual([say('zh', 'fc.sheet.merged'), say('zh', 'fc.sheet.changes')])
    const merged = workbook.worksheets[0]
    // 表头在第 6 行（前面四行是文件信息）
    expect(merged.getRow(6).getCell(1).value).toBe(say('zh', 'fc.col.sourceRow'))
    expect(merged.getRow(6).getCell(9).value).toBe(say('zh', 'fc.col.resolution'))
    const dataRows = [7, 8, 9, 10].map((row) => {
      const cells = merged.getRow(row)
      return [cells.getCell(1).value, cells.getCell(4).value, cells.getCell(5).value, cells.getCell(9).value, cells.getCell(10).value, cells.getCell(11).value]
    })
    expect(dataRows).toEqual([
      [2, 'PN-A', '贴片电阻 10K 0603', say('zh', 'fc.resolution.unchanged'), 2, 2],
      [3, 'PN-A', '贴片电阻 10K 0603', say('zh', 'fc.resolution.target'), 3, 3],
      [4, 'PN-B', '贴片电容 100nF 0805', say('zh', 'fc.resolution.base'), 4, 4],
      [null, null, null, null, null, null],
    ])
    // 差异明细只列要人定的三类
    const changes = workbook.worksheets[1]
    expect([2, 3, 4].map((row) => changes.getRow(row).getCell(1).value)).toEqual([say('zh', 'cmp.kind.refdes_moved'), say('zh', 'cmp.kind.changed'), say('zh', 'cmp.kind.added')])
    // 换了料的那一行：客户料号与原厂料号两处都变了
    expect(String(changes.getRow(3).getCell(5).value)).toContain(`${say('zh', 'cmp.field.manufacturerPN')}: PN-B → PN-X`)
    expect(changes.getRow(4).getCell(4).value).toBe(say('zh', 'fc.resolution.base'))

    const english = await createCompareFilesWorkbook({ left, right, diff, choices: { R1: 'target', R2: 'base', R3: 'base' }, locale: 'en' })
    const englishBook = new ExcelJS.Workbook()
    await englishBook.xlsx.load(english.buffer as unknown as ExcelJS.Buffer)
    expect(englishBook.worksheets.map((sheet) => sheet.name)).toEqual([say('en', 'fc.sheet.merged'), say('en', 'fc.sheet.changes')])
    expect(englishBook.worksheets[0].getRow(9).getCell(9).value).toBe(say('en', 'fc.resolution.base'))
    expect(english.filename).toMatch(/^BOM compare-\d{12}\.xlsx$/)
  })

  it('料号以等号开头时按文本写，不被 Excel 当成公式', async () => {
    const dangerous: Line[] = [['R9', '=1+1', '描述', '0603', 1]]
    const left = await parseCompareFile(await writeBom(dir, 'danger-old.xlsx', dangerous), 'left', 'danger-old.xlsx')
    const right = await parseCompareFile(await writeBom(dir, 'danger-new.xlsx', dangerous), 'right', 'danger-new.xlsx')
    const output = await createCompareFilesWorkbook({ left, right, diff: diffCompareFiles(left, right), choices: {} })
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(output.buffer as unknown as ExcelJS.Buffer)
    expect(workbook.worksheets[0].getRow(7).getCell(4).value).toBe("'=1+1")
  })
})

// 开放接口的取舍参数（清单第 194 节）：与应用里 /api/bom/compare/files/export 的 readChoices 同一个口径，纯函数直接单测
describe('parseCompareChoices：取舍数据只认 base / target', () => {
  it('JSON 对象原样收下；空串按没有取舍回空对象', () => {
    expect(parseCompareChoices('{"L0":"base","R1":"target"}')).toEqual({ L0: 'base', R1: 'target' })
    expect(parseCompareChoices('')).toEqual({})
    expect(parseCompareChoices('{}')).toEqual({})
  })

  it('不是 JSON、不是对象、值不是 base / target 时按 422 拒绝', () => {
    for (const bad of ['not json', '[]', '{"L0":"left"}', '{"L0":null}', '{"L0":"base","R1":"top"}']) {
      try {
        parseCompareChoices(bad)
        throw new Error(`应当拒绝：${bad}`)
      } catch (error) {
        expect(error).toBeInstanceOf(PublicError)
        expect((error as PublicError).status).toBe(422)
        expect((error as PublicError).message).toBe('取舍数据不合法，请刷新页面重新选择。')
      }
    }
  })
})
