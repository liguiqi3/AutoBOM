// @vitest-environment node
import { describe, expect, it } from 'vitest'

import type { PdfFontFace, PdfFontSet } from './fonts'
import { layoutText } from './text'

// 排文字（不碰 pdfkit，用替身字体算）：汉字之间可以断，西文只在空格、连字符、斜杠后面断，
// 标点不单独落在行的两头，超长的词逐字硬断，主字体没有的字改用兜底字体，超出最多行数时截掉加省略号

// 替身字体：主字体里汉字一个字 1 em、其余半个 em；兜底字体只有主字体缺的那几个拉丁扩展字母，每个 0.6 em。
// 宽度都是整数好算，断在哪里一眼能对上
const FALLBACK_ONLY = new Set([0x141, 0x142, 0x130])
const primary: PdfFontFace = {
  name: 'primary',
  data: Buffer.from('primary'),
  ascent: 0.88,
  has: (codePoint) => !FALLBACK_ONLY.has(codePoint),
  advance: (codePoint) => (codePoint >= 0x2e80 ? 1 : 0.5),
}
const fallback: PdfFontFace = { name: 'fallback', data: Buffer.from('fallback'), ascent: 1.05, has: (codePoint) => FALLBACK_ONLY.has(codePoint), advance: () => 0.6 }
const fonts: PdfFontSet = { primary, fallback }

const SIZE = 10
const layout = (text: string, width: number, maxLines?: number) => layoutText(text, fonts, { width, size: SIZE, maxLines })
const linesOf = (text: string, width: number, maxLines?: number) => layout(text, width, maxLines).map((line) => line.runs.map((run) => run.text).join(''))

describe('layoutText：断行', () => {
  it('汉字之间可以断行：一行放得下几个字就是几个字', () => {
    expect(linesOf('报价单明细表', 25)).toEqual(['报价', '单明', '细表'])
  })

  it('收尾的标点不排在行首，跟着前一个字', () => {
    expect(linesOf('报价，单', 25)).toEqual(['报', '价，', '单'])
    expect(linesOf('甲乙丙。丁', 20)).toEqual(['甲乙', '丙。', '丁'])
  })

  it('起始的标点不排在行尾，带着后一个字；弯引号也是一样', () => {
    expect(linesOf('甲乙（丙）丁', 30)).toEqual(['甲乙', '（丙）', '丁'])
    // “ ” 不在汉字的码位范围里，按西文处理（替身字体里半个 em）：单独一截时并进旁边的字
    expect(linesOf('他说“你好”吗', 30)).toEqual(['他说', '“你好”', '吗'])
    expect(linesOf('他说“你好”吗', 25)).toEqual(['他说', '“你', '好”吗'])
  })

  it('西文与数字连着写，只在空格处断行；行尾不留空格', () => {
    expect(linesOf('Chip resistor 10kOhm 1% 0603', 100)).toEqual(['Chip resistor 10kOhm', '1% 0603'])
    expect(linesOf('Chip resistor 10kOhm 1% 0603', 99)).toEqual(['Chip resistor', '10kOhm 1% 0603'])
    // 撇号是词的一部分：don’t、l’hôtel 不会被拆开
    expect(linesOf("don't stop", 30)).toEqual(["don't", 'stop'])
    expect(linesOf('l’année 2026', 55)).toEqual(['l’année', '2026'])
  })

  it('连字符与斜杠后面可以断', () => {
    expect(linesOf('RC0603FR-0710KL/X', 60)).toEqual(['RC0603FR-', '0710KL/X'])
  })

  it('一个词本身比一行还宽（料号这类）：逐字硬断', () => {
    expect(linesOf('GRM188R71H104KA93D', 40)).toEqual(['GRM188R7', '1H104KA9', '3D'])
  })

  it('中西文混排：汉字前后的西文各成一段，到汉字处可以断', () => {
    // MCU 后面到汉字处断；LQFP48 比一行宽，接在「器」后面逐字硬断
    expect(linesOf('MCU微控制器LQFP48', 25)).toEqual(['MCU微', '控制', '器LQF', 'P48'])
  })

  it('文字里的换行是硬断行；行首不留空格', () => {
    expect(linesOf('  甲乙 \n 丙 ', 100)).toEqual(['甲乙', '丙'])
  })

  it('制表符当空格，其余控制字符不排', () => {
    const [line] = layout('甲\t乙\u0007丙', 100)
    expect(line?.runs.map((run) => run.text).join('')).toBe('甲 乙丙')
    expect(line?.width).toBe(35)
  })

  it('空文字不排行', () => {
    expect(layout('', 100)).toEqual([])
    expect(layout('   ', 100)).toEqual([])
    expect(layout('\n\n', 100)).toEqual([])
  })
})

describe('layoutText：字体与宽度', () => {
  it('主字体没有的字改用兜底字体，一行里按字体分成几截', () => {
    const [line] = layout('Łœ报价', 100)
    // œ 主字体里有，Ł 没有
    expect(line?.runs).toEqual([
      { text: 'Ł', fallback: true, width: 6 },
      { text: 'œ报价', fallback: false, width: 25 },
    ])
    expect(line?.width).toBe(31)
    expect(line?.truncated).toBe(false)
  })

  it('每行的宽度不大于给定的宽度（逐字硬断的词除外：它只多出一个字）', () => {
    for (const text of ['Ceramic capacitor 100nF 50V X7R 0603 — AEC-Q200', '贴片电容 100nF 50V X7R 0603，封装 0603（公制）', 'İstanbul Łódź œ Ő']) {
      for (const width of [20, 33, 50, 80]) {
        for (const line of layout(text, width)) {
          expect(line.width, `"${text}" @ ${width}`).toBeLessThanOrEqual(width + SIZE)
          expect(line.runs.reduce((sum, run) => sum + run.width, 0)).toBe(line.width)
        }
      }
    }
  })
})

describe('layoutText：最多排几行', () => {
  it('超出的行截掉，最后一行末尾加省略号，并标上截断', () => {
    const lines = layout('甲乙丙丁戊己', 20, 2)
    expect(lines.map((line) => line.runs.map((run) => run.text).join(''))).toEqual(['甲乙', '丙…'])
    expect(lines.map((line) => line.truncated)).toEqual([false, true])
    // 放得下省略号为止：最后一行原来的字去掉一个（替身字体里省略号是半个 em）
    expect(lines[1]?.width).toBe(15)
  })

  it('没超出行数时不截断；行数不给或给 0 就排完', () => {
    const lines = layout('甲乙丙丁', 20, 2)
    expect(lines.map((line) => line.truncated)).toEqual([false, false])
    expect(layout('甲乙丙丁', 20)).toHaveLength(2)
    expect(layout('甲乙丙丁', 20, 0)).toHaveLength(2)
  })

  it('只排一行时窄格子里的长叫法截成「词…」', () => {
    const [line] = layout('Source de prix', 40, 1)
    expect(line?.runs.map((run) => run.text).join('')).toBe('Source…')
    expect(line?.truncated).toBe(true)
  })
})
