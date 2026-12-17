import { describe, expect, it } from 'vitest'

import {
  compareDeterministicCandidates,
  jaroWinklerSimilarity,
  matchesTruthSignature,
  normalizePackageToken,
  normalizePNForSimilarity,
  pickTruthMatch,
} from './simpleMatcher'

describe('simple matcher PN similarity', () => {
  it('normalizes PN before similarity comparison', () => {
    expect(normalizePNForSimilarity(' RS-03K1002FT ')).toBe('RS03K1002FT')
    expect(normalizePNForSimilarity('“RS-03K1002FT”')).toBe('RS03K1002FT')
  })

  it('keeps near PN values above the legacy fuzzy threshold', () => {
    expect(jaroWinklerSimilarity('RS-03K1002FT', 'RS-03K1002F')).toBeGreaterThanOrEqual(0.9)
    expect(jaroWinklerSimilarity('RS-03K1002FT', 'CC-0603-104K')).toBeLessThan(0.9)
  })
})

describe('truth signature matching', () => {
  it('matches a full customer|refdesRE|category|package signature', () => {
    expect(
      matchesTruthSignature('Aurora|R\\d+|电阻|0603', { refdes: 'R12,R13', category: '电阻', package: '0603' }),
    ).toBe(true)
  })

  it('supports loose category and package comparison', () => {
    expect(
      matchesTruthSignature('Aurora|R\\d+|贴片电阻|0603R', { refdes: 'R1', category: '电阻', package: '0603' }),
    ).toBe(true)
  })

  it('rejects rows whose first designator fails the signature regex', () => {
    expect(
      matchesTruthSignature('Aurora|C\\d+|电容|0603', { refdes: 'R12', category: '电容', package: '0603' }),
    ).toBe(false)
  })

  it('rejects rows with mismatched category or package part', () => {
    expect(matchesTruthSignature('Aurora|R\\d+|电阻|0603', { refdes: 'R1', category: '电容', package: '0603' })).toBe(false)
    expect(matchesTruthSignature('Aurora|R\\d+|电阻|0805', { refdes: 'R1', category: '电阻', package: '0603' })).toBe(false)
  })

  it('ignores absent signature parts and rejects empty refdes rows', () => {
    expect(matchesTruthSignature('Aurora|R\\d+', { refdes: 'R9' })).toBe(true)
    expect(matchesTruthSignature('Aurora|R\\d+|电阻', { refdes: '', category: '电阻' })).toBe(false)
  })

  it('falls back to prefix letters when the signature part is not a valid regex', () => {
    expect(matchesTruthSignature('Aurora|R[|电阻', { refdes: 'R4', category: '电阻' })).toBe(true)
    expect(matchesTruthSignature('Aurora|R[|电阻', { refdes: 'C4', category: '电阻' })).toBe(false)
  })
})

// 同一个签名在真值表里可能有好几条记录（源文件里同一客户、位号前缀、类别、封装出现多次）。
// 取哪一条不能取决于记录的返回顺序：用户把期望物料绑在靠后的那条上，匹配时也必须生效
describe('truth hit selection', () => {
  const signature = 'Aurora|R\\d+|电阻|0603'
  const row = { refdes: 'R12', packageRaw: '0603', normalizedData: { parameterHints: { category: '电阻' } } }

  it('prefers the record that has an expected material, whichever position it is in', () => {
    const plain = { inputSignature: signature }
    const bound = { inputSignature: signature, expectedMaterial: 'material-2' }

    expect(pickTruthMatch([plain, plain, bound], row)).toMatchObject({ expectedMaterialId: 'material-2' })
    expect(pickTruthMatch([{ inputSignature: signature, expectedMaterial: { id: 'material-1' } }, plain], row)).toMatchObject({
      expectedMaterialId: 'material-1',
    })
  })

  it('keeps the category confirmation when no record has an expected material', () => {
    expect(pickTruthMatch([{ inputSignature: signature }, { inputSignature: signature }], row)).toEqual({
      inputSignature: signature,
      category: '电阻',
      expectedMaterialId: undefined,
    })
  })

  it('returns null when no record matches the row', () => {
    expect(pickTruthMatch([{ inputSignature: 'Aurora|C\\d+|电容|0603' }], row)).toBeNull()
    expect(pickTruthMatch([], row)).toBeNull()
  })
})

describe('deterministic candidate tie-break', () => {
  it('orders by score first', () => {
    expect(compareDeterministicCandidates({ score: 99 }, { score: 90 })).toBeLessThan(0)
  })

  it('breaks score ties by package exactness, then matched parameters', () => {
    const withPackage = { score: 95, packageExact: true, matchedParameters: 4 }
    const withoutPackage = { score: 95, packageExact: false, matchedParameters: 4 }
    expect(compareDeterministicCandidates(withPackage, withoutPackage)).toBeLessThan(0)
    expect(compareDeterministicCandidates(withoutPackage, withPackage)).toBeGreaterThan(0)

    const moreMatched = { score: 95, packageExact: false, matchedParameters: 5 }
    const lessMatched = { score: 95, packageExact: false, matchedParameters: 3 }
    expect(compareDeterministicCandidates(moreMatched, lessMatched)).toBeLessThan(0)
  })

  it('breaks full ties by library order first, then material code ascending', () => {
    // 库序 1494 更早入库，即使物料编码更大也应排在前面
    const earlier = { score: 95, packageExact: true, matchedParameters: 4, libraryOrder: 1494, materialCode: '10100099999' }
    const later = { score: 95, packageExact: true, matchedParameters: 4, libraryOrder: 20346, materialCode: '10100000001' }
    expect(compareDeterministicCandidates(earlier, later)).toBeLessThan(0)
    expect(compareDeterministicCandidates(later, earlier)).toBeGreaterThan(0)

    const noOrder = { score: 95, packageExact: true, matchedParameters: 4, materialCode: '10100000001' }
    const withOrder = { score: 95, packageExact: true, matchedParameters: 4, libraryOrder: 99999, materialCode: '10100099999' }
    // 缺失库序视为最末
    expect(compareDeterministicCandidates(withOrder, noOrder)).toBeLessThan(0)
  })

  it('breaks ties without library order by material code ascending for reproducibility', () => {
    const lower = { score: 95, packageExact: true, matchedParameters: 4, materialCode: '10100001712' }
    const higher = { score: 95, packageExact: true, matchedParameters: 4, materialCode: '10100020346' }
    expect(compareDeterministicCandidates(lower, higher)).toBeLessThan(0)
    expect(compareDeterministicCandidates(higher, lower)).toBeGreaterThan(0)
    // 完全同键时比较结果稳定（自反）
    expect(compareDeterministicCandidates(lower, { ...lower })).toBe(0)
  })
})

describe('package token normalization via rule aliases', () => {
  const aliases = new Map([
    ['0603', '0603'],
    ['0603-2', '0603*2'],
    ['0603*2', '0603*2'],
    ['1206(排阻)', '1206*4'],
  ])

  it('normalizes case and whitespace and resolves aliases to canonical forms', () => {
    expect(normalizePackageToken(' 0603 ', aliases)).toBe('0603')
    expect(normalizePackageToken('0603-2', aliases)).toBe('0603*2')
    expect(normalizePackageToken('0603*2', aliases)).toBe('0603*2')
    expect(normalizePackageToken('1206(排阻)', aliases)).toBe('1206*4')
  })

  it('keeps unknown tokens uppercased as-is', () => {
    expect(normalizePackageToken('sot-23', aliases)).toBe('SOT-23')
    expect(normalizePackageToken(undefined, aliases)).toBe('')
  })
})
