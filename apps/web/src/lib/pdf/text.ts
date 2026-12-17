// 排文字：把一段文字按可用的宽度断成几行。只做计算、不碰 pdfkit，方便单测。
// 断行按字符类别的简化规则：汉字、假名、谚文与全角标点之间可以断；西文与数字连着写，只在空格、连字符、
// 斜杠后面断；一个词本身比一行还宽时（料号这类）才逐字硬断。
// 标点不单独落在行的两头：收尾的标点跟着前一个字，起始的标点带着后一个字。
// 主字体没有的字改用兜底字体（见 fonts.ts），所以一行里可能混着两种字体，按「截」分开交给 pdfkit
import type { PdfFontSet } from './fonts'

// 一截用同一种字体的文字；width 是这一截的宽度（点），画的时候按它往后挪
export type PdfRun = { text: string; fallback: boolean; width: number }
export type PdfLine = { width: number; runs: PdfRun[]; truncated: boolean }

export type PdfLayoutOptions = {
  // 可用的宽度（点）
  width: number
  size: number
  // 最多排几行；超出的截掉，行尾加省略号。不填就排完
  maxLines?: number
}

type Item = { char: string; codePoint: number; fallback: boolean; width: number }
// 「原子」是断行的最小单位：一个汉字、一个空格、一段连写的西文；hardBreak 是文字里的换行，
// opens 表示这一截只有起始标点、后面还得跟着一个原子
type Atom = { items: Item[]; width: number; hardBreak: boolean; opens: boolean }

const ELLIPSIS = 0x2026
const LINE_FEED = 0x0a

// 汉字、假名、谚文、全角与半角符号、部首、注音、兼容区：这些字之间可以断行
const isCjk = (codePoint: number) =>
  (codePoint >= 0x2e80 && codePoint <= 0x9fff) ||
  (codePoint >= 0xac00 && codePoint <= 0xd7af) ||
  (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
  (codePoint >= 0xfe30 && codePoint <= 0xfe4f) ||
  (codePoint >= 0xff00 && codePoint <= 0xffef) ||
  (codePoint >= 0x20000 && codePoint <= 0x3ffff)

const isSpace = (codePoint: number) => codePoint === 0x20 || codePoint === 0x3000 || codePoint === 0x00a0 || codePoint === 0x2009

const codePointsOf = (text: string) => [...text].map((char) => char.codePointAt(0) as number)
// 收尾的标点不排在行首。撇号不算：西文里的 don’t、l’hôtel 要连着写，它跟在词里
const CLOSING = new Set(codePointsOf('，。、；：！？）〕〉》」』】｝”’),.;:!?%)]}…‰°'))
// 起始的标点不排在行尾
const OPENING = new Set(codePointsOf('（〔〈《「『【｛“‘([{'))
// 西文里这些字符后面可以断
const BREAK_AFTER_LATIN = new Set(codePointsOf('-/'))

// 这个码位用不用兜底字体：主字体没有、兜底字体有才用
const usesFallback = (fonts: PdfFontSet, codePoint: number) => !fonts.primary.has(codePoint) && fonts.fallback.has(codePoint)
// 一个字在某种字体下的宽度（em）
const emOf = (fonts: PdfFontSet, codePoint: number, fallback: boolean) =>
  fallback ? fonts.fallback.advance(codePoint) : fonts.primary.advance(codePoint)

const itemsOf = (text: string, fonts: PdfFontSet, size: number): Item[] => {
  const items: Item[] = []
  for (const char of text) {
    const codePoint = char.codePointAt(0) as number
    // 换行留作硬断行；其余控制字符不排（制表符当空格）
    if (codePoint === LINE_FEED) items.push({ char, codePoint, fallback: false, width: 0 })
    else if (codePoint < 0x20 || codePoint === 0x7f) {
      if (codePoint === 0x09) items.push({ char: ' ', codePoint: 0x20, fallback: false, width: emOf(fonts, 0x20, false) * size })
    } else {
      const fallback = usesFallback(fonts, codePoint)
      items.push({ char, codePoint, fallback, width: emOf(fonts, codePoint, fallback) * size })
    }
  }
  return items
}

const widthOf = (slice: Item[]) => slice.reduce((sum, item) => sum + item.width, 0)
const atomOf = (slice: Item[]): Atom => ({
  items: slice,
  width: widthOf(slice),
  hardBreak: false,
  opens: slice.every((item) => OPENING.has(item.codePoint)),
})

// 把新的一截接进原子列表，顺带处理标点：只有收尾标点的一截并进前一个原子；
// 前一个原子只有起始标点时，这一截跟着它并进去
const append = (atoms: Atom[], slice: Item[]): void => {
  if (slice.length === 0) return
  const last = atoms[atoms.length - 1]
  const joinsPrevious = last !== undefined && !last.hardBreak && !isSpace(last.items[0].codePoint)
  if (joinsPrevious && (last.opens || slice.every((item) => CLOSING.has(item.codePoint)))) {
    last.items.push(...slice)
    last.width += widthOf(slice)
    last.opens = false
    return
  }
  atoms.push(atomOf(slice))
}

const atomsOf = (items: Item[]): Atom[] => {
  const atoms: Atom[] = []
  let index = 0
  while (index < items.length) {
    const item = items[index] as Item
    if (item.codePoint === LINE_FEED) {
      atoms.push({ items: [], width: 0, hardBreak: true, opens: false })
      index += 1
      continue
    }
    if (isSpace(item.codePoint)) {
      atoms.push(atomOf([item]))
      index += 1
      continue
    }
    if (isCjk(item.codePoint)) {
      append(atoms, [item])
      index += 1
      continue
    }
    // 连写的西文：到空格、中日韩文字或换行为止；连字符、斜杠后面可以断
    let end = index + 1
    while (end < items.length && !isSpace(items[end].codePoint) && !isCjk(items[end].codePoint) && items[end].codePoint !== LINE_FEED) {
      end += 1
    }
    let sliceStart = index
    for (let cursor = index; cursor < end; cursor += 1) {
      if (BREAK_AFTER_LATIN.has(items[cursor].codePoint) && cursor + 1 < end) {
        append(atoms, items.slice(sliceStart, cursor + 1))
        sliceStart = cursor + 1
      }
    }
    append(atoms, items.slice(sliceStart, end))
    index = end
  }
  return atoms
}

const toRuns = (items: Item[]): PdfRun[] => {
  const runs: PdfRun[] = []
  for (const item of items) {
    const last = runs[runs.length - 1]
    if (last && last.fallback === item.fallback) {
      last.text += item.char
      last.width += item.width
    } else runs.push({ text: item.char, fallback: item.fallback, width: item.width })
  }
  return runs
}

// 一段文字排成几行：每行的宽度不大于 width（逐字硬断的词除外，它本来就比一行宽）
export const layoutText = (text: string, fonts: PdfFontSet, options: PdfLayoutOptions): PdfLine[] => {
  const { size } = options
  const width = Math.max(options.width, size * 0.5)
  const maxLines = options.maxLines && options.maxLines > 0 ? options.maxLines : Number.POSITIVE_INFINITY
  const atoms = atomsOf(itemsOf(text, fonts, size))
  if (atoms.length === 0) return []

  const lines: Item[][] = []
  let line: Item[] = []
  let lineWidth = 0
  const flush = () => {
    // 行尾不留空格
    while (line.length > 0 && isSpace(line[line.length - 1].codePoint)) {
      lineWidth -= line[line.length - 1].width
      line.pop()
    }
    if (line.length > 0) lines.push(line)
    line = []
    lineWidth = 0
  }
  for (const atom of atoms) {
    if (atom.hardBreak) {
      flush()
      continue
    }
    if (atom.width > width) {
      // 一个词就比一行宽：逐字硬断
      for (const item of atom.items) {
        if (line.length > 0 && lineWidth + item.width > width) flush()
        line.push(item)
        lineWidth += item.width
      }
      continue
    }
    if (line.length > 0 && lineWidth + atom.width > width) flush()
    // 行首不留空格
    if (line.length === 0 && isSpace(atom.items[0].codePoint)) continue
    line.push(...atom.items)
    lineWidth += atom.width
  }
  flush()

  const truncated = lines.length > maxLines
  const kept = truncated ? lines.slice(0, maxLines) : lines
  if (truncated && kept.length > 0) {
    const last = kept[kept.length - 1] as Item[]
    const ellipsisFallback = usesFallback(fonts, ELLIPSIS)
    const ellipsisWidth = emOf(fonts, ELLIPSIS, ellipsisFallback) * size
    let lastWidth = last.reduce((sum, item) => sum + item.width, 0)
    while (last.length > 0 && lastWidth + ellipsisWidth > width) {
      lastWidth -= (last[last.length - 1] as Item).width
      last.pop()
    }
    last.push({ char: '…', codePoint: ELLIPSIS, fallback: ellipsisFallback, width: ellipsisWidth })
  }
  return kept.map((items, index) => ({
    width: items.reduce((sum, item) => sum + item.width, 0),
    runs: toRuns(items),
    truncated: truncated && index === kept.length - 1,
  }))
}
