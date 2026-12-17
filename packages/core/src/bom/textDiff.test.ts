import { describe, expect, it } from 'vitest'

import { diffCellText, tokenizeCellText } from './textDiff'

// 把段拼回文字（用【】括出标出来的部分），断言写起来短
const show = (segments: { type: string; text: string }[]) => segments.map((segment) => (segment.type === 'same' ? segment.text : `【${segment.text}】`)).join('')

describe('格子里的逐字高亮', () => {
  it('切词：字母数字连成词，符号各算一个，汉字每个字一个，连续空白算一个', () => {
    expect(tokenizeCellText('NVR-0603-1002F')).toEqual(['NVR', '-', '0603', '-', '1002F'])
    expect(tokenizeCellText('贴片电阻 10kΩ 1% 0402')).toEqual(['贴', '片', '电', '阻', ' ', '10k', 'Ω', ' ', '1', '%', ' ', '0402'])
    expect(tokenizeCellText('10K   1%')).toEqual(['10K', ' ', '1', '%'])
    expect(tokenizeCellText('')).toEqual([])
  })

  it('只换了封装：两侧只标出封装', () => {
    const diff = diffCellText('贴片电阻 10kΩ 1% 0402', '贴片电阻 10kΩ 1% 0603')
    expect(diff).not.toBeNull()
    expect(show(diff!.left)).toBe('贴片电阻 10kΩ 1% 【0402】')
    expect(show(diff!.right)).toBe('贴片电阻 10kΩ 1% 【0603】')
    expect(diff!.left.every((segment) => segment.type !== 'ins')).toBe(true)
    expect(diff!.right.every((segment) => segment.type !== 'del')).toBe(true)
  })

  it('料号换了规格：连字符保留，规格段标出来', () => {
    const diff = diffCellText('NVR-0603-1002F', 'NVR-0805-15R0F')
    expect(show(diff!.left)).toBe('NVR-【0603】-【1002F】')
    expect(show(diff!.right)).toBe('NVR-【0805】-【15R0F】')
  })

  it('汉字逐个比：只标出不同的那个字', () => {
    const diff = diffCellText('贴片电容 10uF', '贴片电阻 10uF')
    expect(show(diff!.left)).toBe('贴片电【容】 10uF')
    expect(show(diff!.right)).toBe('贴片电【阻】 10uF')
  })

  it('只在右侧多出来一段：左侧没有标出来的部分', () => {
    const diff = diffCellText('Cap 100nF', 'Cap 100nF 50V')
    expect(show(diff!.left)).toBe('Cap 100nF')
    expect(show(diff!.right)).toBe('Cap 100nF【 50V】')
    expect(diff!.ratio).toBe(1)
  })

  it('不分大小写、不管空白的多少：这样相等的两段不标', () => {
    expect(diffCellText('10K  1%', '10k 1%')).toBeNull()
    expect(diffCellText('RC0603FR-0710KL', 'rc0603fr  0710kl')).not.toBeNull()
  })

  it('完全一样的、有一边是空白的、差得太远的都不标', () => {
    expect(diffCellText('0603', '0603')).toBeNull()
    expect(diffCellText('', '0603')).toBeNull()
    expect(diffCellText('0603', '   ')).toBeNull()
    // 「电机」与「螺丝 M3x6」没有一个词相同
    expect(diffCellText('螺钉 十字槽盘头 M3x6', 'ABS')).toBeNull()
    // 数量 2 与 3：没有相同的部分
    expect(diffCellText('2', '3')).toBeNull()
  })

  it('差得远不远按没变的词占较短一段的比例算，比例可以自己定', () => {
    // 「C1 10uF」与「C1 22uF」：两个词里相同的一个，占一半；词前的空白算没变的，标记从词本身开始
    expect(show(diffCellText('C1 10uF', 'C1 22uF')!.right)).toBe('C1 【22uF】')
    expect(diffCellText('C1 10uF', 'C1 22uF', { minRatio: 0.6 })).toBeNull()
    // 字母与数字连在一起算一个词，所以 R1 与 R2 整格都换了、不单独标
    expect(diffCellText('R1', 'R2')).toBeNull()
    const diff = diffCellText('贴片电阻 10kΩ 1% 0402', '贴片电阻 10kΩ 1% 0603')
    expect(diff!.ratio).toBeGreaterThan(0.8)
  })

  it('太长的文字（词太多）退回只比公共的前后缀，不报错', () => {
    const words = (middle: string) => [...Array.from({ length: 100 }, (_, index) => `w${index}`), ...middle.split(' '), ...Array.from({ length: 60 }, (_, index) => `t${index}`)].join(' ')
    const before = words(Array.from({ length: 20 }, (_, index) => `b${index}`).join(' '))
    const after = words(Array.from({ length: 20 }, (_, index) => `c${index}`).join(' '))
    expect(tokenizeCellText(before).length).toBeGreaterThan(160)
    const diff = diffCellText(before, after)
    expect(diff).not.toBeNull()
    const head = before.slice(0, before.indexOf(' b0 '))
    expect(diff!.left[0].type).toBe('same')
    expect(diff!.left[0].text.startsWith(head)).toBe(true)
    expect(diff!.left[1].type).toBe('del')
    expect(diff!.right[1].type).toBe('ins')
    expect(diff!.left.map((segment) => segment.text).join('')).toBe(before)
    expect(diff!.right.map((segment) => segment.text).join('')).toBe(after)
  })

  it('拼回去就是原文（两侧都没有丢字）', () => {
    const pairs: Array<[string, string]> = [
      ['贴片电阻 15Ω ±5% 0805', '贴片电阻 15Ω 1% 0805'],
      ['零欧电阻 0Ω 0603', 'Zero-Ohm Resistor 0R 0603'],
      ['MOS管 NMOS 40V 12A TO-252', 'MOSFET N-Ch 40V 12A DPAK'],
    ]
    for (const [before, after] of pairs) {
      const diff = diffCellText(before, after)
      if (!diff) continue
      expect(diff.left.map((segment) => segment.text).join('')).toBe(before)
      expect(diff.right.map((segment) => segment.text).join('')).toBe(after)
    }
  })
})
