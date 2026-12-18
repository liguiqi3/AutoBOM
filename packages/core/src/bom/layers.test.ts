import { describe, expect, it } from 'vitest'

import { BOTTOM_LAYER, TOP_LAYER, compareLayerOrder, layerNumbersOf } from './layers'

describe('PCB 贴装层的层号（layerNumbersOf）', () => {
  it('顶面一类的写法是第 1 层，底面一类是第 2 层，不分大小写与全角半角', () => {
    for (const text of ['Top', 'TOP', 'top', 'Ｔｏｐ', 'T', 'Top side', 'Front', 'Component side', '顶层', '顶面', '正面', '元件面', '上面', '顶层插件', 'TOP侧']) {
      expect(layerNumbersOf(text), text).toEqual([TOP_LAYER])
    }
    for (const text of ['Bottom', 'ＢＯＴＴＯＭ', 'B', 'Bottom side', 'Back', 'Solder side', '底层', '底面', '反面', '焊接面', '下面', '底层贴片']) {
      expect(layerNumbersOf(text), text).toEqual([BOTTOM_LAYER])
    }
  })

  it('两面都贴的行同时属于第 1 层与第 2 层', () => {
    for (const text of ['Both', 'Both sides', 'Top/Bottom', 'Top & Bottom', 'T/B', 'TB', 'top and bottom', '顶/底', '上、下', '双面', '上下两面', '顶底面']) {
      expect(layerNumbersOf(text), text).toEqual([TOP_LAYER, BOTTOM_LAYER])
    }
  })

  it('直接写了数字的照数字，层号最多四位数', () => {
    expect(layerNumbersOf('1')).toEqual([1])
    expect(layerNumbersOf('2')).toEqual([2])
    expect(layerNumbersOf('3')).toEqual([3])
    expect(layerNumbersOf('12')).toEqual([12])
    // 四位数以内都认（与按层筛选的参数同一上限），更长的数字串不是层
    expect(layerNumbersOf('1024')).toEqual([1024])
    expect(layerNumbersOf('第 1024 层')).toEqual([1024])
    expect(layerNumbersOf('12345')).toEqual([])
    expect(layerNumbersOf('第3层')).toEqual([3])
    expect(layerNumbersOf('3层')).toEqual([3])
    expect(layerNumbersOf('L4')).toEqual([4])
    expect(layerNumbersOf('Layer 5')).toEqual([5])
    expect(layerNumbersOf('layer6')).toEqual([6])
    expect(layerNumbersOf('2nd')).toEqual([2])
    expect(layerNumbersOf('三')).toEqual([3])
    expect(layerNumbersOf('十二')).toEqual([12])
    expect(layerNumbersOf('第二层')).toEqual([2])
    // 同一行写在几个层上
    expect(layerNumbersOf('1/2')).toEqual([1, 2])
    expect(layerNumbersOf('1、3')).toEqual([1, 3])
    expect(layerNumbersOf('1,2,3')).toEqual([1, 2, 3])
    // 重复的只算一次，从小到大
    expect(layerNumbersOf('2 / 1 / 2')).toEqual([1, 2])
  })

  it('空、明确写了不贴装的、写的是封装形式的与认不出的写法都不是任何一层', () => {
    for (const text of ['', '   ', null, undefined, '-', '—', '0', 'None', 'NONE', 'N/A', 'n/a', 'Not placed', 'No', '不贴', '不贴装', '无', '不适用', 'SMD', 'SMT', 'TH', 'THT', 'DIP', '贴片', '插件', '单面', 'side', '层', '待定']) {
      expect(layerNumbersOf(text), String(text)).toEqual([])
    }
  })

  it('一层写的是层号、一层写的是顶底这类混着写的，取并集；整格里夹着说明文字的也认得出', () => {
    expect(layerNumbersOf('Top (SMD)')).toEqual([TOP_LAYER])
    expect(layerNumbersOf('Bottom - TH')).toEqual([BOTTOM_LAYER])
    expect(layerNumbersOf('3 (top)')).toEqual([TOP_LAYER, 3])
    expect(layerNumbersOf('top, none')).toEqual([TOP_LAYER])
  })
})

describe('按层先后的比较（compareLayerOrder）', () => {
  it('层号小的在前，没有层号的排在最后', () => {
    const order = [[], [2], [1, 2], [1], [3], [2, 4]].sort(compareLayerOrder)
    expect(order).toEqual([[1], [1, 2], [2], [2, 4], [3], []])
  })

  it('同一个起始层号时比后面的层号；都一样返回 0，由调用方按行号定先后', () => {
    expect(compareLayerOrder([1, 2], [1])).toBe(1)
    expect(compareLayerOrder([1], [1, 2])).toBe(-1)
    expect(compareLayerOrder([2], [2])).toBe(0)
    expect(compareLayerOrder([], [])).toBe(0)
  })
})
