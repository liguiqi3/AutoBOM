import { describe, expect, it } from 'vitest'

import {
  AB_MATERIAL_CODE_PATTERN,
  AB_MATERIAL_CODE_SEQUENTIAL_PATTERN,
  abMaterialCodeOf,
  isAbMaterialCode,
  sequentialAbMaterialCode,
} from './codes'

describe('AB 物料编码规则（清单第 194 节）', () => {
  it('11 位纯数字照原样接在 AB 后', () => {
    expect(abMaterialCodeOf('10100001712')).toBe('AB10100001712')
  })

  it('短数字左补零到 11 位', () => {
    expect(abMaterialCodeOf('123')).toBe('AB00000000123')
    expect(abMaterialCodeOf('9')).toBe('AB00000000009')
  })

  it('超过 11 位的纯数字照原样接在 AB 后', () => {
    expect(abMaterialCodeOf('101000017120')).toBe('AB101000017120')
    expect(abMaterialCodeOf('1234567890123')).toBe('AB1234567890123')
  })

  it('已是 AB 编号的原样大写返回（大小写各一）', () => {
    expect(abMaterialCodeOf('AB10100001712')).toBe('AB10100001712')
    expect(abMaterialCodeOf('ab10100001712')).toBe('AB10100001712')
    expect(abMaterialCodeOf('Ab10100001712')).toBe('AB10100001712')
  })

  it('带字母或符号的原编号返回 null（由调用方分配顺序号）', () => {
    expect(abMaterialCodeOf('M-001')).toBeNull()
    expect(abMaterialCodeOf('ABC123')).toBeNull()
    expect(abMaterialCodeOf('10100001712 ')).not.toBeNull()
    expect(abMaterialCodeOf('1010-0001712')).toBeNull()
    expect(abMaterialCodeOf('１２３')).toBeNull()
  })

  it('空与只有符号返回 null', () => {
    expect(abMaterialCodeOf('')).toBeNull()
    expect(abMaterialCodeOf('   ')).toBeNull()
    expect(abMaterialCodeOf('---')).toBeNull()
    expect(abMaterialCodeOf('.,;')).toBeNull()
  })

  it('首尾空白去掉后按纯数字转换；中间的空白不是纯数字', () => {
    expect(abMaterialCodeOf('  123  ')).toBe('AB00000000123')
    expect(abMaterialCodeOf('\t10100001712\n')).toBe('AB10100001712')
    expect(abMaterialCodeOf('12 3')).toBeNull()
  })

  it('不同长度的纯数字原编号映射到不同的 AB 编号', () => {
    const codes = ['123', '1234', '10100001712', '101000017120'].map((code) => abMaterialCodeOf(code))
    expect(new Set(codes).size).toBe(codes.length)
    expect(abMaterialCodeOf('10100001712')).not.toBe(abMaterialCodeOf('101000017120'))
  })

  it('顺序号是 AB9 开头的 11 位数字，落在 AB_MATERIAL_CODE_PATTERN 里', () => {
    expect(sequentialAbMaterialCode(0)).toBe('AB90000000000')
    expect(sequentialAbMaterialCode(1)).toBe('AB90000000001')
    expect(sequentialAbMaterialCode(150)).toBe('AB90000000150')
    expect(sequentialAbMaterialCode(1234567)).toBe('AB90001234567')
    for (const n of [0, 1, 9999, 12345678]) expect(sequentialAbMaterialCode(n)).toMatch(AB_MATERIAL_CODE_PATTERN)
  })

  it('顺序号的形状（AB_MATERIAL_CODE_SEQUENTIAL_PATTERN）认得出每一个顺序号，补零来的与更长的编号不算', () => {
    for (const n of [0, 1, 41, 114, 9999, 12345678]) expect(sequentialAbMaterialCode(n)).toMatch(AB_MATERIAL_CODE_SEQUENTIAL_PATTERN)
    // 补零来的编号是 AB0 开头；恰好落进顺序号区间的 11 位原编号本来就是顺序号的形状（与顺序号重合的那一种）
    expect(abMaterialCodeOf('123')).not.toMatch(AB_MATERIAL_CODE_SEQUENTIAL_PATTERN)
    expect(abMaterialCodeOf('9000000001')).not.toMatch(AB_MATERIAL_CODE_SEQUENTIAL_PATTERN)
    expect(abMaterialCodeOf('900000000001')).not.toMatch(AB_MATERIAL_CODE_SEQUENTIAL_PATTERN)
    expect(abMaterialCodeOf('90000000000')).toMatch(AB_MATERIAL_CODE_SEQUENTIAL_PATTERN)
    // 它的 source 在 SQL 里也是同一段正则（PostgreSQL 认 [0-9] 与量词）
    expect(AB_MATERIAL_CODE_SEQUENTIAL_PATTERN.source).toBe('^AB9[0-9]{10}$')
  })

  it('恰好 11 位、以 9 开头的纯数字原编号与顺序号区间重合：写入前必须核对唯一性', () => {
    // 原编号 90000000000 走补零规则（AB 后照抄），与 sequentialAbMaterialCode(0) 同一个字符串。
    // 这是调用方（快速导入、迁移）写入前核对 material_code 唯一性的原因，规则本身不改写它
    expect(abMaterialCodeOf('90000000000')).toBe('AB90000000000')
    expect(abMaterialCodeOf('90000000000')).toBe(sequentialAbMaterialCode(0))
  })

  it('isAbMaterialCode 认大写 AB 编号，不认其它', () => {
    expect(isAbMaterialCode('AB10100001712')).toBe(true)
    expect(isAbMaterialCode('AB90000000001')).toBe(true)
    expect(isAbMaterialCode('ab10100001712')).toBe(false)
    expect(isAbMaterialCode('AB1010000171')).toBe(false)
    expect(isAbMaterialCode('10100001712')).toBe(false)
    expect(isAbMaterialCode('AB-10100001712')).toBe(false)
    expect(isAbMaterialCode('')).toBe(false)
  })
})
