import { describe, expect, it } from 'vitest'

import { translatorFor } from '@/i18n/language'

import {
  layerCountsOf,
  layerEntriesOf,
  layerGroupOf,
  layerGroupsOf,
  layerLabel,
  matchesLayerFilter,
  parseBomLayerFilter,
  sortByLayer,
  type BomRowLayerEntry,
} from './rowLayers'

describe('贴装层在读取时的用法（清单第 193 节）', () => {
  it('地址栏里的 layer 参数：1 到 4 位数字是层号，none 是没有层的行，别的都按没给处理', () => {
    expect(parseBomLayerFilter('1')).toBe(1)
    expect(parseBomLayerFilter(12)).toBe(12)
    expect(parseBomLayerFilter(' 3 ')).toBe(3)
    expect(parseBomLayerFilter('9999')).toBe(9999)
    expect(parseBomLayerFilter('none')).toBe('none')
    for (const value of ['', '  ', null, undefined, '0', '00', '-1', '1.5', 'abc', 'top', '10000', '1e3', 'none ', {}, []]) {
      expect(parseBomLayerFilter(value), String(value)).toBe('')
    }
  })

  it('轻量读取的行归出层号：层的原文照留，层号按核心包的认法', () => {
    expect(
      layerEntriesOf([
        { id: 'a', rowNo: 1, layer: 'Top' },
        { id: 'b', rowNo: 2, layer: null },
        { id: 'c', rowNo: 3 },
        { id: 'd', rowNo: 4, layer: 'Both' },
      ]),
    ).toEqual([
      { id: 'a', rowNo: 1, layer: 'Top', layerNos: [1] },
      { id: 'b', rowNo: 2, layer: '', layerNos: [] },
      { id: 'c', rowNo: 3, layer: '', layerNos: [] },
      { id: 'd', rowNo: 4, layer: 'Both', layerNos: [1, 2] },
    ])
  })

  it('按层筛选：写在几个层上的行在几个层里都算；none 只是没有层的行', () => {
    const both = { layerNos: [1, 2] }
    expect(matchesLayerFilter(both, 1)).toBe(true)
    expect(matchesLayerFilter(both, 2)).toBe(true)
    expect(matchesLayerFilter(both, 3)).toBe(false)
    expect(matchesLayerFilter(both, 'none')).toBe(false)
    expect(matchesLayerFilter({ layerNos: [] }, 'none')).toBe(true)
    expect(matchesLayerFilter({ layerNos: [2] }, 'none')).toBe(false)
  })

  it('按层先后的排序：层号小的在前、没有层的在最后，先后相同的保持原来的次序；不改动传进来的数组', () => {
    const entry = (id: string, layerNos: number[]): BomRowLayerEntry => ({ id, rowNo: Number(id), layer: '', layerNos })
    const entries = [entry('5', []), entry('1', [2]), entry('2', [1]), entry('6', [1, 2]), entry('3', [3]), entry('7', []), entry('4', [1])]
    expect(sortByLayer(entries).map((item) => item.id)).toEqual(['2', '4', '6', '1', '3', '5', '7'])
    expect(entries.map((item) => item.id)).toEqual(['5', '1', '2', '6', '3', '7', '4'])
  })

  it('分组：取行排在最前面的那个层号，没有层的归为一组', () => {
    expect(layerGroupOf([])).toBeNull()
    expect(layerGroupOf([2, 4])).toBe(2)
    const entries: BomRowLayerEntry[] = [
      { id: 'a', rowNo: 1, layer: '', layerNos: [1] },
      { id: 'b', rowNo: 2, layer: '', layerNos: [1, 2] },
      { id: 'c', rowNo: 3, layer: '', layerNos: [2] },
      { id: 'd', rowNo: 4, layer: '', layerNos: [] },
      { id: 'e', rowNo: 5, layer: '', layerNos: [] },
    ]
    expect(layerGroupsOf(sortByLayer(entries))).toEqual([
      { layerNo: 1, count: 2 },
      { layerNo: 2, count: 1 },
      { layerNo: null, count: 2 },
    ])
  })

  it('整份文件各层的行数：按层的原文分组数出来之后归成层号，一行写在几个层上就各算一次', () => {
    expect(
      layerCountsOf([
        { layer: null, n: 100 },
        { layer: 'Top', n: 30 },
        { layer: 'Bottom', n: 12 },
        { layer: 'T/B', n: 3 },
        { layer: '3', n: 2 },
        { layer: 'SMD', n: 4 },
      ]),
    ).toEqual({
      counts: [
        { layerNo: 1, count: 33 },
        { layerNo: 2, count: 15 },
        { layerNo: 3, count: 2 },
      ],
      labelled: 47,
      unlabelled: 104,
    })
    // 一层都没有：counts 是空的，页面上不出层筛选条
    expect(layerCountsOf([{ layer: null, n: 5 }])).toEqual({ counts: [], labelled: 0, unlabelled: 5 })
    expect(layerCountsOf([])).toEqual({ counts: [], labelled: 0, unlabelled: 0 })
  })

  it('层号的叫法：一层「第 1 层」、几层「第 1、2 层」、没有层「未标层」，六种语言各有各的分隔符', () => {
    expect(layerLabel([1], 'zh', translatorFor('zh'))).toBe('第 1 层')
    expect(layerLabel([1, 2], 'zh', translatorFor('zh'))).toBe('第 1、2 层')
    expect(layerLabel([], 'zh', translatorFor('zh'))).toBe('未标层')
    expect(layerLabel([12, 3], 'en', translatorFor('en'))).toBe('Layers 12, 3')
    expect(layerLabel([], 'en', translatorFor('en'))).toBe('No layer')
    expect(layerLabel([1, 2], 'ja', translatorFor('ja'))).toBe('第1、2層')
    expect(layerLabel([1, 2], 'fr', translatorFor('fr'))).toBe('Couches 1, 2')
    expect(layerLabel([1, 2], 'de', translatorFor('de'))).toBe('Lagen 1, 2')
    expect(layerLabel([1, 2], 'ko', translatorFor('ko'))).toBe('레이어 1, 2')
    // 六种语言都有这几个词条，不会落回键名
    for (const locale of ['zh', 'en', 'ja', 'fr', 'de', 'ko'] as const) {
      const text = translatorFor(locale)
      for (const key of ['bom.layer.n', 'bom.layer.list', 'bom.layer.none', 'bom.layer.label', 'bom.layer.group', 'bom.layer.exportScope', 'bom.layer.exportAll', 'cmp.layer.hint']) {
        expect(text(key), `${locale} ${key}`).not.toBe(key)
      }
    }
  })
})
