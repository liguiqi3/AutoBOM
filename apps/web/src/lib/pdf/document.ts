// 在 pdfkit 之上的一层薄封装：一页 A4、按字体分段画文字、会分页的表格、页眉与页脚。
// 只管版面，不认识报价单这类业务内容：文字取哪种语言、数字与日期怎么排，由调用方定好再交进来。
// 文字的断行在 text.ts 里算好（layoutText），这里只按算好的位置画，所以中西文混排、窄表格里的长描述都不会溢出
import PDFDocument from 'pdfkit'

import type { PdfFontFace, PdfFontSet } from './fonts'
import { layoutText, type PdfLine } from './text'

export const PDF_COLORS = {
  ink: '#1f2933',
  muted: '#5f6b73',
  line: '#d5dbe0',
  accent: '#176b87',
  soft: '#eef4f6',
  zebra: '#f5f8fa',
  warn: '#b45309',
} as const

// 行高是字号的 1.5 倍：汉字之间留出够用的空隙，两行小字也不挤在一起
export const pdfLineHeight = (size: number) => size * 1.5

export type PdfAlign = 'left' | 'center' | 'right'
export type PdfTextStyle = { size?: number; color?: string }
export type PdfTextOptions = PdfTextStyle & { width: number; align?: PdfAlign; maxLines?: number }
export type PdfColumn = { title: string; width: number; align?: 'left' | 'right' }
export type PdfTableOptions = {
  columns: PdfColumn[]
  rows: ReadonlyArray<ReadonlyArray<string>>
  size?: number
  // 一个格子最多排几行，超出的截掉并加省略号
  maxLines?: number
  zebra?: boolean
  // 表的宽度（点）；不填占满内容区
  width?: number
}

export type PdfSheetOptions = {
  fonts: PdfFontSet
  layout?: 'portrait' | 'landscape'
  margin?: number
  title?: string
      // 第 2 页起每页顶上的一行字（比如单据编号）；给了它，每一页的内容区都往下让出页眉的高度
      runningHeader?: string
      // 写进 PDF 属性的生成时间；不填取当前时间（精确到秒，同一秒里同一份内容生成的文件相同）
      createdAt?: Date
  // 页脚右侧的页码文字
  footer?: (page: number, pages: number) => string
}

const HEADER_SIZE = 8
const HEADER_HEIGHT = 18
const FOOTER_SIZE = 7.5

export class PdfSheet {
  readonly pageWidth: number
  readonly pageHeight: number
  readonly margin: number
  // 下一段内容从这一行高度开始画（从页面顶边量起，单位是点）
  y: number

  private readonly doc: InstanceType<typeof PDFDocument>
  private readonly fonts: PdfFontSet
  private readonly headerText: string | undefined
  private readonly footerText: ((page: number, pages: number) => string) | undefined
  private pages = 1
  private face: PdfFontFace | null = null

  constructor(options: PdfSheetOptions) {
    this.fonts = options.fonts
    this.headerText = options.runningHeader
    this.footerText = options.footer
    this.margin = options.margin ?? 40
    const createdAt = options.createdAt ?? new Date()
    this.doc = new PDFDocument({
      size: 'A4',
      layout: options.layout ?? 'portrait',
      margin: this.margin,
      bufferPages: true,
      compress: true,
      // pdfkit 逐项读这些属性的值：没有标题时不放进去（放一个 undefined 进去，生成文件编号时会报错）
      info: {
        Producer: 'AutoBOM',
        Creator: 'AutoBOM',
        CreationDate: createdAt,
        ModDate: createdAt,
        ...(options.title ? { Title: options.title } : {}),
      },
    })
    this.pageWidth = this.doc.page.width
    this.pageHeight = this.doc.page.height
    this.y = this.top
  }

  get left(): number {
    return this.margin
  }
  get right(): number {
    return this.pageWidth - this.margin
  }
  get bottom(): number {
    return this.pageHeight - this.margin
  }
  get contentWidth(): number {
    return this.pageWidth - this.margin * 2
  }
  get pageCount(): number {
    return this.pages
  }
  private get top(): number {
    return this.margin + (this.headerText ? HEADER_HEIGHT : 0)
  }

  // 一段文字在给定的宽度里排成几行（不画）
  measure(text: string, options: PdfTextOptions): PdfLine[] {
    return layoutText(text, this.fonts, { width: options.width, size: options.size ?? 9, maxLines: options.maxLines })
  }

  // 同一份字体的内容只交给 pdfkit 一次：它按对象认字体，反复交给它同一个对象，嵌入的只有一份
  private useFace(face: PdfFontFace): void {
    if (this.face !== face) {
      this.doc.font(face.data)
      this.face = face
    }
  }

  private drawLine(line: PdfLine, x: number, top: number, size: number, color: string): void {
    // pdfkit 按当前字体的上升高度定基线；两种字体的上升高度不一样，换字体时对到同一根基线上
    const baseline = top + this.fonts.primary.ascent * size
    let cursor = x
    for (const run of line.runs) {
      const face = run.fallback ? this.fonts.fallback : this.fonts.primary
      this.useFace(face)
      this.doc.fontSize(size).fillColor(color).text(run.text, cursor, baseline - face.ascent * size, { lineBreak: false })
      cursor += run.width
    }
  }

  // 画已经排好的几行，返回占掉的高度
  drawLines(lines: PdfLine[], left: number, top: number, options: PdfTextOptions): number {
    const size = options.size ?? 9
    const lineHeight = pdfLineHeight(size)
    const color = options.color ?? PDF_COLORS.ink
    lines.forEach((line, index) => {
      const offset = options.align === 'right' ? options.width - line.width : options.align === 'center' ? (options.width - line.width) / 2 : 0
      this.drawLine(line, left + Math.max(offset, 0), top + index * lineHeight, size, color)
    })
    return lines.length * lineHeight
  }

  // 从当前位置竖着排一段文字，返回占掉的高度。整段放不下时先换页
  text(text: string, options: PdfTextOptions): number {
    const size = options.size ?? 9
    const lines = this.measure(text, options)
    const height = lines.length * pdfLineHeight(size)
    if (lines.length > 0) this.ensure(height)
    const drawn = this.drawLines(lines, this.left, this.y, options)
    this.y += drawn
    return drawn
  }

  // 在指定的位置画一段文字（不改动当前位置），返回占掉的高度
  textAt(text: string, left: number, top: number, options: PdfTextOptions): number {
    return this.drawLines(this.measure(text, options), left, top, options)
  }

  // 剩下的高度不够就换页
  ensure(height: number): void {
    if (this.y + height > this.bottom) this.addPage()
  }

  addPage(): void {
    this.doc.addPage()
    this.pages += 1
    this.face = null
    this.y = this.top
  }

  space(gap: number): void {
    this.y += gap
  }

  // 一条横线
  rule(color: string = PDF_COLORS.line, width = 0.5): void {
    this.ensure(2)
    this.doc.save().strokeColor(color).lineWidth(width).moveTo(this.left, this.y).lineTo(this.right, this.y).stroke().restore()
    this.y += 8
  }

  // 一块底色
  box(height: number, color: string): void {
    this.ensure(height)
    this.doc.rect(this.left, this.y, this.contentWidth, height).fill(color)
    this.y += height
  }

  // 一张表：表头每页重画一次，行不跨页。返回画了多少行、表头画在了哪几页（页码从 1 起）
  table(options: PdfTableOptions): { drawn: number; headerPages: number[] } {
    const size = options.size ?? 7.5
    const lineHeight = pdfLineHeight(size)
    const padX = 3
    const padY = 3.5
    const total = options.columns.reduce((sum, column) => sum + column.width, 0)
    const tableWidth = Math.min(options.width ?? this.contentWidth, this.contentWidth)
    const widths = options.columns.map((column) => (column.width / total) * tableWidth)
    const maxLines = options.maxLines ?? 3
    // 表头最多排三行（法文、德文的叫法长，窄的列里要折行）
    const header = options.columns.map((column, index) => layoutText(column.title, this.fonts, { width: widths[index] - padX * 2, size, maxLines: 3 }))
    const headerHeight = Math.max(1, ...header.map((lines) => lines.length)) * lineHeight + padY * 2
    const headerPages: number[] = []
    const drawHeader = () => {
      headerPages.push(this.pages)
      this.doc.rect(this.left, this.y, tableWidth, headerHeight).fill(PDF_COLORS.accent)
      let x = this.left
      header.forEach((lines, index) => {
        lines.forEach((line, lineIndex) => this.drawLine(line, x + padX, this.y + padY + lineIndex * lineHeight, size, '#ffffff'))
        x += widths[index]
      })
      this.y += headerHeight
    }

    this.ensure(headerHeight + lineHeight + padY * 2)
    drawHeader()
    let drawn = 0
    options.rows.forEach((row, rowIndex) => {
      const cells = options.columns.map((column, columnIndex) =>
        layoutText(row[columnIndex] ?? '', this.fonts, { width: widths[columnIndex] - padX * 2, size, maxLines }),
      )
      const height = Math.max(1, ...cells.map((cell) => cell.length)) * lineHeight + padY * 2
      if (this.y + height > this.bottom) {
        this.addPage()
        drawHeader()
      }
      if (options.zebra !== false && rowIndex % 2 === 1) this.doc.rect(this.left, this.y, tableWidth, height).fill(PDF_COLORS.zebra)
      let x = this.left
      cells.forEach((cell, columnIndex) => {
        const inner = widths[columnIndex] - padX * 2
        cell.forEach((line, lineIndex) => {
          const offset = options.columns[columnIndex].align === 'right' ? inner - line.width : 0
          this.drawLine(line, x + padX + Math.max(offset, 0), this.y + padY + lineIndex * lineHeight, size, PDF_COLORS.ink)
        })
        x += widths[columnIndex]
      })
      this.doc.save().strokeColor(PDF_COLORS.line).lineWidth(0.5).moveTo(this.left, this.y + height).lineTo(this.left + tableWidth, this.y + height).stroke().restore()
      this.y += height
      drawn += 1
    })
    return { drawn, headerPages }
  }

  // 内容都写完之后调用：从第 2 页起逐页补上页眉、每页补上页脚，交出整份 PDF
  async end(): Promise<Buffer> {
    for (let page = 0; page < this.pages; page += 1) {
      this.doc.switchToPage(page)
      this.face = null
      // 第 1 页有标题，不再写页眉
      if (this.headerText && page > 0) {
        const line = layoutText(this.headerText, this.fonts, { width: this.contentWidth, size: HEADER_SIZE, maxLines: 1 })[0]
        if (line) this.drawLine(line, this.left, this.margin - 3, HEADER_SIZE, PDF_COLORS.muted)
        this.doc.save().strokeColor(PDF_COLORS.line).lineWidth(0.5).moveTo(this.left, this.top - 5).lineTo(this.right, this.top - 5).stroke().restore()
      }
      if (this.footerText) {
        const text = this.footerText(page + 1, this.pages)
        const line = layoutText(text, this.fonts, { width: this.contentWidth, size: FOOTER_SIZE, maxLines: 1 })[0]
        if (line) this.drawLine(line, this.right - line.width, this.pageHeight - this.margin + 8, FOOTER_SIZE, PDF_COLORS.muted)
      }
    }
    return new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = []
      this.doc.on('data', (chunk: Buffer) => chunks.push(chunk))
      this.doc.on('end', () => resolve(Buffer.concat(chunks)))
      this.doc.on('error', reject)
      this.doc.flushPages()
      this.doc.end()
    })
  }
}
