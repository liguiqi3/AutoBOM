// PDF 用的字体：随应用提供的两份字体文件（apps/web/assets/fonts，说明与许可见那里的 README.md）。
// 这里只管把文件读进来、打开、按码位量宽，不认识任何业务内容。
// PDF 只嵌入文件里实际用到的字（子集），所以字体文件虽大，生成出来的 PDF 很小；两份字体的内容在进程里只读一次
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import * as fontkit from 'fontkit'

import { PublicError } from '@/lib/utils/errors'

export const PDF_FONT_DIR = path.join(process.cwd(), 'assets', 'fonts')
// 主字体覆盖汉字、假名、谚文与拉丁字母；兜底字体补主字体没有的字符（Ł、İ、ş 这类拉丁扩展字母，₹ 这类货币符号）
export const PDF_FONT_FILES = { primary: 'NotoSansCJKsc-Regular.otf', fallback: 'NotoSans-Regular.ttf' } as const

// 一份字体的内容与量宽信息。宽度与上升高度的单位都是 em（乘以字号得到点）
export type PdfFontFace = {
  name: string
  // 交给 pdfkit 嵌入的内容：同一个对象反复交给它，它只嵌入一次
  data: Buffer
  ascent: number
  has(codePoint: number): boolean
  advance(codePoint: number): number
}

export type PdfFontSet = { primary: PdfFontFace; fallback: PdfFontFace }

const openFace = (name: string, data: Buffer): PdfFontFace => {
  const font = fontkit.create(data)
  const advances = new Map<number, number>()
  return {
    name,
    data,
    ascent: font.ascent / font.unitsPerEm,
    has: (codePoint) => font.hasGlyphForCodePoint(codePoint),
    advance: (codePoint) => {
      let width = advances.get(codePoint)
      if (width === undefined) {
        width = font.glyphForCodePoint(codePoint).advanceWidth / font.unitsPerEm
        advances.set(codePoint, width)
      }
      return width
    },
  }
}

let loading: Promise<PdfFontSet> | null = null

export const loadPdfFonts = (): Promise<PdfFontSet> => {
  loading ??= (async () => {
    const read = async (file: string) => {
      try {
        return await readFile(path.join(PDF_FONT_DIR, file))
      } catch (cause) {
        console.error('[pdf] 字体文件读不到', file, cause)
        // 缺的是哪个文件只记在服务端日志里；回给调用方的是一句固定的话（按请求的语言取词）
        throw new PublicError('生成 PDF 需要的字体文件读不到，请确认部署里带着 assets/fonts 目录。', 500, { code: 'pdf_font_unavailable' })
      }
    }
    const [primary, fallback] = await Promise.all([read(PDF_FONT_FILES.primary), read(PDF_FONT_FILES.fallback)])
    return { primary: openFace('primary', primary), fallback: openFace('fallback', fallback) }
  })().catch((error: unknown) => {
    // 读失败不缓存：下一次调用再试（比如部署补上了字体目录之后）
    loading = null
    throw error
  })
  return loading
}
