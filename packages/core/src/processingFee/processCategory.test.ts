import { describe, expect, it } from 'vitest'

import { PROCESS_CATEGORY_LABELS } from './types'
import { normalizeProcessCategory } from './processCategory'

describe('工序类别归一：工作簿「安装方式」一列的写法归成六种', () => {
  it('认英文代码与中文词，不分大小写、去空白', () => {
    const cases: Array<[unknown, string]> = [
      ['SMT', 'smt'],
      ['smt', 'smt'],
      [' SMT ', 'smt'],
      ['贴片', 'smt'],
      ['贴 片', 'smt'],
      ['贴装', 'smt'],
      ['MI', 'mi'],
      ['机插', 'mi'],
      ['RI', 'ri'],
      ['径向插件', 'ri'],
      ['径向', 'ri'],
      ['AI', 'ai'],
      ['轴向插件', 'ai'],
      ['轴向', 'ai'],
      ['NA', 'other'],
      ['OT', 'other'],
      ['OTHER', 'other'],
      ['其它', 'other'],
      ['其他', 'other'],
      ['RIVET', 'rivet'],
      ['NAIL', 'rivet'],
      ['铆钉', 'rivet'],
      ['铆接', 'rivet'],
    ]
    for (const [raw, expected] of cases) expect(normalizeProcessCategory(raw), String(raw)).toBe(expected)
  })

  it('认不出的给 unknown', () => {
    for (const raw of ['', '   ', null, undefined, 0, 'DIP', '手工焊', 'abc', '插件']) {
      expect(normalizeProcessCategory(raw), String(raw)).toBe('unknown')
    }
  })

  it('中英叫法表覆盖六种与 unknown，中英文都有', () => {
    const keys = Object.keys(PROCESS_CATEGORY_LABELS)
    expect(keys).toEqual(['smt', 'mi', 'ri', 'ai', 'rivet', 'other', 'unknown'])
    for (const key of keys) {
      expect(PROCESS_CATEGORY_LABELS[key as keyof typeof PROCESS_CATEGORY_LABELS].zh.trim()).not.toBe('')
      expect(PROCESS_CATEGORY_LABELS[key as keyof typeof PROCESS_CATEGORY_LABELS].en.trim()).not.toBe('')
    }
    expect(PROCESS_CATEGORY_LABELS.smt.zh).toBe('贴片')
    expect(PROCESS_CATEGORY_LABELS.rivet.en).toBe('Rivet')
  })
})
