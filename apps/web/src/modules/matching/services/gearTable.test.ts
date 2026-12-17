import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { extractDescriptorFeatures } from './simpleMatcher'
import gearMapping from './gearMapping.json' with { type: 'json' }
import { gearFamilies, loadGearLibraries, parseGearLibraries, snapToGearValues } from './gearTable'

// 仓库根目录 json/ 下旧系统的档位表还在不在（工作目录是 apps/web）：在的时候核对内置的那一份与它相同
const legacyGearFile = path.resolve(process.cwd(), '..', '..', 'json', 'Local_Parameters_Standardize_Gear_Mapping_Lib.json')
const hasLegacyGearFile = existsSync(legacyGearFile)

// 档位表随代码自带，不再依赖仓库根目录的 json/：全新的克隆里没有那个目录，档位回退也要照常工作
describe('档位库', () => {
  it('三类档位都读得到：条数、常见的标准值、升序且没有重复', async () => {
    const libs = await loadGearLibraries()
    expect(libs.resistance?.length).toBe(646)
    expect(libs.capacitance?.length).toBe(185)
    expect(libs.inductance?.length).toBe(252)
    expect(libs.resistance).toEqual(expect.arrayContaining([220, 330, 1000]))
    for (const family of gearFamilies) {
      const gears = libs[family.valueKey] ?? []
      expect(gears).toEqual([...new Set(gears)])
      expect(gears).toEqual([...gears].sort((left, right) => left - right))
    }
  })

  it('解析时只收有限的数字；不是数组的键当作空表', () => {
    const parsed = parseGearLibraries({
      电阻类本地阻值库: [1, Number.NaN, Number.POSITIVE_INFINITY, '2', 3],
      电容类本地容量库: 'x',
      电感类本地电感量库: null,
    })
    expect(parsed).toEqual({ resistance: [1, 3], capacitance: [], inductance: [] })
  })

  // 内置的表就是从旧系统的那一份拷过来的：两份都在时逐项相同（要换表就两处一起换）
  it.skipIf(!hasLegacyGearFile)('内置的档位表与仓库 json/ 下旧系统的那一份一致', () => {
    expect(gearMapping).toEqual(JSON.parse(readFileSync(legacyGearFile, 'utf8')))
  })
})

describe('descriptor feature extraction', () => {
  it('extracts type keyword, package variants and electrical features', () => {
    const features = extractDescriptorFeatures({
      description: 'DIODE, Signal-Schottky, 30V 200mA SOD-323',
      category: 'DIODE',
    })
    expect(features.typeKeyword).toBe('schottky')
    expect(features.categoryFragments).toContain('肖特基')
    expect(features.packageVariants).toContain('SOD-323')
    expect(features.packageVariants).toContain('SOD323')
    expect(features.voltage).toMatch(/30V/i)
    expect(features.current).toMatch(/200mA/i)
  })

  it('maps bjt and fet descriptors to chinese category fragments', () => {
    expect(extractDescriptorFeatures({ description: 'BJT, NPN Biased, 50V 0.1A SOT-323', category: 'BJT' }).categoryFragments).toContain('NPN三极管')
    expect(extractDescriptorFeatures({ description: 'FET, NMOS, 650V 9A DPAK', category: 'FET' }).packageVariants).toContain('DPAK')
  })

  it('requires both type keyword and package token (quality gate data)', () => {
    const onlyPackage = extractDescriptorFeatures({ description: 'SOT-23', category: 'IC' })
    expect(onlyPackage.categoryFragments).toHaveLength(0)
    expect(onlyPackage.packageVariants.length).toBeGreaterThan(0)
    const onlyType = extractDescriptorFeatures({ description: 'DIODE', category: 'DIODE' })
    expect(onlyType.categoryFragments.length).toBeGreaterThan(0)
    expect(onlyType.packageVariants).toHaveLength(0)
  })
})

describe('gear snap', () => {
  const resistanceGears = [0, 1, 3.3, 10, 33, 100, 220, 270, 300, 330, 360, 390, 470, 510, 1000]

  it('returns the two nearest gear values in ascending order', () => {
    expect(snapToGearValues(320, resistanceGears, 2)).toEqual([300, 330])
    expect(snapToGearValues(400, resistanceGears, 2)).toEqual([360, 390])
  })

  it('excludes the exact value when it exists in the library (exact already failed to match)', () => {
    expect(snapToGearValues(330, resistanceGears, 2)).toEqual([300, 360])
  })

  it('handles boundaries and empty libraries', () => {
    expect(snapToGearValues(0.5, [1, 10], 2)).toEqual([1, 10])
    expect(snapToGearValues(5, [], 2)).toEqual([])
  })
})

describe('gear family formats', () => {
  it('round trips resistance between storage format and library units', () => {
    const resistance = gearFamilies.find((family) => family.valueKey === 'resistance')!
    expect(resistance.parse('330.000000R')).toBeCloseTo(330)
    expect(resistance.format(330)).toBe('330.000000R')
  })

  it('round trips capacitance (storage uF ↔ library farads)', () => {
    const capacitance = gearFamilies.find((family) => family.valueKey === 'capacitance')!
    expect(capacitance.parse('0.000220000uf')).toBeCloseTo(2.2e-10)
    expect(capacitance.format(2.2e-10)).toBe('0.000220000uf')
  })

  it('round trips inductance (storage mH ↔ library henries)', () => {
    const inductance = gearFamilies.find((family) => family.valueKey === 'inductance')!
    expect(inductance.parse('0.000000100000mH')).toBeCloseTo(1e-10)
    expect(inductance.format(1e-10)).toBe('0.000000100000mH')
  })
})
