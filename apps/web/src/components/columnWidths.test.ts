import { afterEach, describe, expect, it, vi } from 'vitest'

import { clearColumnWidths, columnWidthsKey, COLUMN_MAX_WIDTH, COLUMN_MIN_WIDTH, fitColumnWidths, formatColumnWidths, nextColumnWidth, parseColumnWidths, readColumnWidths, saveColumnWidths } from './columnWidths'

// 用一份内存里的存储顶替浏览器的 localStorage
const memoryStorage = () => {
  const items = new Map<string, string>()
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      items.set(key, value)
    },
    removeItem: (key: string) => {
      items.delete(key)
    },
    dump: () => Object.fromEntries(items),
  }
}

describe('列表表格的列宽（ResizableTable 存与算的部分）', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('拖动之后的宽不小于最小宽、不大于最大宽，并取整', () => {
    expect(nextColumnWidth(200, 40)).toBe(240)
    expect(nextColumnWidth(60, -100)).toBe(COLUMN_MIN_WIDTH)
    expect(nextColumnWidth(1990, 500)).toBe(COLUMN_MAX_WIDTH)
    expect(nextColumnWidth(100.4, 20.4)).toBe(121)
    expect(COLUMN_MIN_WIDTH).toBe(48)
  })

  it('天生比最小宽还窄的列（勾选框、行号）：不能再往窄里拖，往宽里拖不会先跳到 48', () => {
    expect(nextColumnWidth(36, -10)).toBe(36)
    expect(nextColumnWidth(36, 5)).toBe(41)
    expect(nextColumnWidth(36, 40)).toBe(76)
    // 过了 48 之后照常受下限约束
    expect(nextColumnWidth(50, -100)).toBe(COLUMN_MIN_WIDTH)
  })

  it('存下来的内容不对就当作没有：宁可回到默认列宽，也不把表格弄坏', () => {
    expect(parseColumnWidths(null)).toBeNull()
    expect(parseColumnWidths('')).toBeNull()
    expect(parseColumnWidths('不是 JSON')).toBeNull()
    expect(parseColumnWidths('{}')).toBeNull()
    expect(parseColumnWidths('[]')).toBeNull()
    expect(parseColumnWidths('[120, "a"]')).toBeNull()
    expect(parseColumnWidths('[120, 0]')).toBeNull()
    expect(parseColumnWidths('[120, -5]')).toBeNull()
    expect(parseColumnWidths('[120, 9999]')).toBeNull()
    expect(parseColumnWidths('[120, 120.5]')).toBeNull()
    // 勾选框、行号列只有三四十像素，照样存得下、读得回（否则一张表里只要有这样一列，拖过也不会还原）
    expect(parseColumnWidths('[120, 36]')).toEqual([120, 36])
    // 64 列还认，65 列不像列表页的表格
    expect(parseColumnWidths(JSON.stringify(Array(64).fill(100)))).toHaveLength(64)
    expect(parseColumnWidths(JSON.stringify(Array(65).fill(100)))).toBeNull()
    expect(parseColumnWidths('[120, 300]')).toEqual([120, 300])
  })

  it('还原时加起来比容器窄的补到最后一列，比容器宽的照记住的宽度', () => {
    expect(fitColumnWidths([100, 200], 400)).toEqual([100, 300])
    expect(fitColumnWidths([100, 200], 300)).toEqual([100, 200])
    expect(fitColumnWidths([100, 200], 250)).toEqual([100, 200])
    expect(fitColumnWidths([100, 200], 330.6)).toEqual([100, 231])
  })

  it('存了读得到（取整），键互不影响，清了就读不到', () => {
    const storage = memoryStorage()
    vi.stubGlobal('localStorage', storage)
    expect(readColumnWidths('materials.list')).toBeNull()
    saveColumnWidths('materials.list', [120.4, 200.6])
    expect(storage.dump()).toEqual({ 'autobom.colwidths.materials.list': '[120,201]' })
    expect(readColumnWidths('materials.list')).toEqual([120, 201])
    expect(readColumnWidths('review.queue')).toBeNull()
    expect(formatColumnWidths([120, 300])).toBe('[120,300]')
    clearColumnWidths('materials.list')
    expect(readColumnWidths('materials.list')).toBeNull()
    expect(storage.dump()).toEqual({})
  })

  it('有收起的列时，记住的宽度按看得见的列数另记一条，不覆盖列全都看得见时记下的那条', () => {
    // 列全都看得见：键不变，早先记下的宽度照旧还原
    expect(columnWidthsKey('bom.detail.raw', 8, 8)).toBe('bom.detail.raw')
    // 窄屏下收起了两列：键后面带上看得见的列数
    expect(columnWidthsKey('bom.detail.raw', 6, 8)).toBe('bom.detail.raw#6')
    expect(columnWidthsKey('bom.detail.raw', 5, 8)).toBe('bom.detail.raw#5')
    const storage = memoryStorage()
    vi.stubGlobal('localStorage', storage)
    saveColumnWidths(columnWidthsKey('bom.detail.raw', 8, 8), [60, 80, 120, 200, 300, 60, 90, 140])
    saveColumnWidths(columnWidthsKey('bom.detail.raw', 6, 8), [60, 80, 300, 160, 60, 90])
    expect(readColumnWidths('bom.detail.raw')).toHaveLength(8)
    expect(readColumnWidths('bom.detail.raw#6')).toEqual([60, 80, 300, 160, 60, 90])
    clearColumnWidths(columnWidthsKey('bom.detail.raw', 6, 8))
    expect(readColumnWidths('bom.detail.raw#6')).toBeNull()
    expect(readColumnWidths('bom.detail.raw')).toHaveLength(8)
  })

  it('浏览器不让存（隐私模式、存满了）或者根本没有 localStorage 时不抛错', () => {
    const refusing = {
      getItem: () => {
        throw new Error('SecurityError')
      },
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
      removeItem: () => {
        throw new Error('SecurityError')
      },
    }
    vi.stubGlobal('localStorage', refusing)
    expect(() => saveColumnWidths('materials.list', [120])).not.toThrow()
    expect(readColumnWidths('materials.list')).toBeNull()
    expect(() => clearColumnWidths('materials.list')).not.toThrow()
    vi.stubGlobal('localStorage', undefined)
    expect(readColumnWidths('materials.list')).toBeNull()
    expect(() => saveColumnWidths('materials.list', [120])).not.toThrow()
    expect(() => clearColumnWidths('materials.list')).not.toThrow()
  })
})
