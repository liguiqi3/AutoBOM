import { describe, expect, it } from 'vitest'

import { buildTruthSignature, parseTruthSignature } from './signature'

// 签名契约：签名字符串是匹配期唯一依据（simpleMatcher 按客户名前缀 like 查询 + 位号/类别/封装分段校验），
// API 与导入器都必须经由这两个函数构建/解析，这里固化其行为契约。
describe('truth signature utils', () => {
  it('parses a full customer|refdesRE|category|package signature', () => {
    expect(parseTruthSignature('Aurora|R\\d+|电阻|0603')).toEqual({
      customerName: 'Aurora',
      refdesPattern: 'R\\d+',
      category: '电阻',
      packageName: '0603',
    })
  })

  it('parses short signatures leaving later parts empty', () => {
    expect(parseTruthSignature('青岚|L')).toEqual({
      customerName: '青岚',
      refdesPattern: 'L',
      category: '',
      packageName: '',
    })
  })

  it('returns empty parts for null/empty/blank input without throwing', () => {
    for (const input of [null, undefined, '', '   ']) {
      expect(parseTruthSignature(input as string)).toEqual({
        customerName: '',
        refdesPattern: '',
        category: '',
        packageName: '',
      })
    }
  })

  it('round-trips normalized signatures (build∘parse = identity)', () => {
    const original = 'Cedarline|C\\d+|电容|0805'
    expect(buildTruthSignature(parseTruthSignature(original))).toBe(original)
  })

  it('builds signatures by trimming and dropping empty segments (importer 兼容)', () => {
    expect(
      buildTruthSignature({
        customerName: ' Aurora ',
        refdesPattern: 'RT',
        category: '   ',
        packageName: '',
      }),
    ).toBe('Aurora|RT')
  })

  it('builds an empty string when every part is blank', () => {
    expect(buildTruthSignature({ customerName: ' ', refdesPattern: '', category: '', packageName: '' })).toBe('')
  })

  it('keeps segments containing regex metacharacters intact', () => {
    expect(buildTruthSignature({ customerName: 'A|B', refdesPattern: 'R\\d{2,4}', category: '电阻', packageName: '' })).toBe(
      'A|B|R\\d{2,4}|电阻',
    )
  })
})
