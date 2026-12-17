// 生成 PDF 的通用件：取字体、排文字、表格与分页。报价单这类业务内容在各业务模块里拼好再交进来，
// 这里不认识任何业务数据。字体文件与许可见 apps/web/assets/fonts/README.md
export { PDF_FONT_DIR, PDF_FONT_FILES, loadPdfFonts, type PdfFontFace, type PdfFontSet } from './fonts'
export { layoutText, type PdfLayoutOptions, type PdfLine, type PdfRun } from './text'
export {
  PDF_COLORS,
  PdfSheet,
  pdfLineHeight,
  type PdfAlign,
  type PdfColumn,
  type PdfSheetOptions,
  type PdfTableOptions,
  type PdfTextOptions,
  type PdfTextStyle,
} from './document'
export { pdfAmount, pdfDay } from './format'
