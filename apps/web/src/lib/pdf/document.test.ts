// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

import { PdfSheet, loadPdfFonts } from './index'

// 在 pdfkit 之上的那一层，用随应用提供的真实字体文件：表格跨页时表头每页重画、行不跨页；页脚拿到正确的页码；
// 窄表只占给定的宽度；同一时刻、同一份内容生成的文件逐字节相同（对象存储按内容寻址，同一份文件不会存两遍）

const fonts = await loadPdfFonts()
const createdAt = new Date('2026-12-12T08:00:00Z')
const pageObjects = (buffer: Buffer) => (buffer.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length

const landscapeSheet = () =>
  new PdfSheet({ fonts, layout: 'landscape', runningHeader: '报价单号: QT-2026-00042', footer: (page: number, pages: number) => `第 ${page} / ${pages} 页` })

describe('PdfSheet：表格与分页', () => {
  it('明细比一页长：表头在每一页上都重画一次，行数一行不少，交出来的是 PDF', async () => {
    const sheet = landscapeSheet()
    sheet.text('报价单', { size: 16, width: sheet.contentWidth })
    const columns = Array.from({ length: 6 }, (_, index) => ({ title: `第 ${index + 1} 列`, width: 1 }))
    const rows = Array.from({ length: 150 }, (_, index) => columns.map((_column, cell) => `第 ${index + 1} 行 ${cell + 1}`))
    const { drawn, headerPages } = sheet.table({ columns, rows })
    const buffer = await sheet.end()

    expect(drawn).toBe(150)
    expect(sheet.pageCount).toBeGreaterThan(2)
    expect(headerPages).toEqual(Array.from({ length: sheet.pageCount }, (_, index) => index + 1))
    expect(buffer.subarray(0, 5).toString()).toBe('%PDF-')
    expect(pageObjects(buffer)).toBe(sheet.pageCount)
  })

  it('剩下的高度放不下一行时，整行挪到下一页（一行不拆到两页上）', async () => {
    // 竖版一页的内容区约 762 点（高 842，上下各留 40）：表头 17.5 点之后，两行各 30 行小字（各 322 点）放得下，第三行放不下
    const sheet = new PdfSheet({ fonts })
    const tall = Array.from({ length: 30 }, (_value, index) => `第 ${index + 1} 行`).join('\n')
    const { drawn, headerPages } = sheet.table({ size: 7, maxLines: 30, columns: [{ title: '描述', width: 1 }], rows: [[tall], [tall], [tall]] })
    await sheet.end()

    expect(drawn).toBe(3)
    expect(sheet.pageCount).toBe(2)
    expect(headerPages).toEqual([1, 2])
  })

  it('页脚拿到的是这一页的页码与总页数，每页一次', async () => {
    const footer = vi.fn((page: number, pages: number) => `第 ${page} / ${pages} 页`)
    const sheet = new PdfSheet({ fonts, layout: 'landscape', footer })
    sheet.table({ columns: [{ title: '列', width: 1 }], rows: Array.from({ length: 90 }, (_, index) => [`第 ${index + 1} 行`]) })
    await sheet.end()

    expect(footer).toHaveBeenCalledTimes(sheet.pageCount)
    expect(footer.mock.calls).toEqual(Array.from({ length: sheet.pageCount }, (_value, index) => [index + 1, sheet.pageCount]))
  })

  it('窄表只占给定的宽度；空的格子不出错', async () => {
    const sheet = new PdfSheet({ fonts })
    const { drawn } = sheet.table({ width: 300, columns: [{ title: '币种', width: 1 }, { title: '汇率', width: 1, align: 'right' }], rows: [['USD', '7.12'], ['', '']] })
    const buffer = await sheet.end()

    expect(drawn).toBe(2)
    expect(sheet.pageCount).toBe(1)
    expect(buffer.length).toBeGreaterThan(1_000)
  })
})

describe('PdfSheet：文件', () => {
  const build = async (title: string, time: Date) => {
    const sheet = new PdfSheet({ fonts, layout: 'landscape', title, createdAt: time })
    sheet.text('报价单 QT-2026-00042，贴片电阻 10kΩ 1% 0603 — Łódź œ', { size: 10, width: sheet.contentWidth })
    return sheet.end()
  }

  it('同一时刻、同一份内容生成的文件逐字节相同', async () => {
    expect(await build('报价单', createdAt)).toEqual(await build('报价单', createdAt))
  })

  it('时刻不同，文件不同（生成时间写进了 PDF 的属性）', async () => {
    expect(await build('报价单', createdAt)).not.toEqual(await build('报价单', new Date('2026-12-12T08:00:01Z')))
  })

  it('字体文件只读一次：两次取到的是同一份', async () => {
    expect(await loadPdfFonts()).toBe(fonts)
  })
})
