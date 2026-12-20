import { describe, expect, it } from 'vitest'

import {
  decodeTextBuffer,
  expandRefRanges,
  normalizeHeaderKey,
  parseCoordinate,
  parseCsv,
  parseWhitespaceTable,
  parseWhitespaceLine,
  readUnitFromText,
  REF_RANGE_LIMIT,
  splitRefs,
  unitFactor,
} from './textTable'

describe('decodeTextBuffer', () => {
  it('decodes plain UTF-8 and keeps the UTF-8 BOM out', () => {
    const text = 'Designator,Footprint\nR1,0603\n'
    expect(decodeTextBuffer(Buffer.from(text, 'utf8'))).toBe(text)
    expect(decodeTextBuffer(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]))).toBe(text)
  })

  it('decodes GBK Chinese headers (strict UTF-8 fails first)', () => {
    // 「位号,封装,中心X(mm),中心Y(mm),层\nR1,0603,1,2,顶层\n」的 GBK 字节（用外部工具转的固定序列）
    const gbk = Buffer.from(
      'cebbbac52cb7e2d7b02cd6d0d0c458286d6d292cd6d0d0c459286d6d292cb2e30a52312c303630332c312c322cb6a5b2e30a',
      'hex',
    )
    // 用例自证：这段字节不是合法 UTF-8
    expect(() => new TextDecoder('utf-8', { fatal: true }).decode(gbk)).toThrow()
    const decoded = decodeTextBuffer(gbk)
    expect(decoded).toBe('位号,封装,中心X(mm),中心Y(mm),层\nR1,0603,1,2,顶层\n')
  })

  it('decodes UTF-16LE with BOM', () => {
    const buffer = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Designator\r\nR1\r\n', 'utf16le')])
    expect(decodeTextBuffer(buffer)).toBe('Designator\r\nR1\r\n')
  })
})

describe('parseCsv', () => {
  it('keeps commas inside quoted cells and unescapes doubled quotes', () => {
    const rows = parseCsv('a,"b,c","d""e"\r\n1,2,3\n')
    expect(rows).toEqual([
      ['a', 'b,c', 'd"e'],
      ['1', '2', '3'],
    ])
  })

  it('drops fully blank rows and handles a trailing newline', () => {
    expect(parseCsv('a,b\n\n1,2\n')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ])
  })

  it('keeps quoted newlines inside a cell', () => {
    expect(parseCsv('a,"b\nc",d')).toEqual([['a', 'b\nc', 'd']])
  })
})

describe('parseWhitespaceTable', () => {
  it('splits tab aligned tables and skips ## comment lines', () => {
    const table = parseWhitespaceTable('## Pick and Place Export\n## Units: mils\nDesignator\tFootprint\tMid X\nR1\t0603\t100\n')
    expect(table).toEqual([
      ['Designator', 'Footprint', 'Mid X'],
      ['R1', '0603', '100'],
    ])
  })

  it('splits whitespace aligned tables', () => {
    expect(parseWhitespaceTable('R1 0603 100\nR2  0603  101\n')).toEqual([
      ['R1', '0603', '100'],
      ['R2', '0603', '101'],
    ])
  })

  it('parseWhitespaceLine returns undefined for comments and blank lines', () => {
    expect(parseWhitespaceLine('## note')).toBeUndefined()
    expect(parseWhitespaceLine('   ')).toBeUndefined()
    expect(parseWhitespaceLine('a\tb')).toEqual(['a', 'b'])
  })
})

describe('normalizeHeaderKey', () => {
  it('lowercases, strips whitespace and parenthesized unit suffixes', () => {
    expect(normalizeHeaderKey('Mid X (mm)')).toBe('midx')
    expect(normalizeHeaderKey('Center-X(mm)')).toBe('centerx')
    expect(normalizeHeaderKey(' 中心X（mm） ')).toBe('中心x')
    expect(normalizeHeaderKey('Ref Des')).toBe('refdes')
    expect(normalizeHeaderKey('Footprint_Name')).toBe('footprintname')
  })
})

describe('splitRefs', () => {
  it('splits comma / semicolon / ideographic comma / whitespace separated refs', () => {
    expect(splitRefs('R1,R2;R3、R4 R5')).toEqual(['R1', 'R2', 'R3', 'R4', 'R5'])
    expect(splitRefs('  R1  ')).toEqual(['R1'])
    expect(splitRefs('')).toEqual([])
  })
})

describe('expandRefRanges', () => {
  it('expands ranges with the same letter prefix', () => {
    expect(expandRefRanges(['R1-R5'])).toEqual({ refs: ['R1', 'R2', 'R3', 'R4', 'R5'], invalidRanges: [] })
    expect(expandRefRanges(['R1~R3'])).toEqual({ refs: ['R1', 'R2', 'R3'], invalidRanges: [] })
    expect(expandRefRanges(['R1…R2'])).toEqual({ refs: ['R1', 'R2'], invalidRanges: [] })
    expect(expandRefRanges(['R1–R2'])).toEqual({ refs: ['R1', 'R2'], invalidRanges: [] })
    expect(expandRefRanges(['R1...R2'])).toEqual({ refs: ['R1', 'R2'], invalidRanges: [] })
    expect(expandRefRanges(splitRefs('C4,C10-C12'))).toEqual({ refs: ['C4', 'C10', 'C11', 'C12'], invalidRanges: [] })
    // 大小写不同的前缀也算同一个前缀（R1-r3）
    expect(expandRefRanges(['R1-r3'])).toEqual({ refs: ['R1', 'R2', 'R3'], invalidRanges: [] })
  })

  it('keeps tokens whole when prefixes differ or the range is reversed', () => {
    expect(expandRefRanges(['R1-C5'])).toEqual({ refs: ['R1-C5'], invalidRanges: ['R1-C5'] })
    expect(expandRefRanges(['R5-R1'])).toEqual({ refs: ['R5-R1'], invalidRanges: ['R5-R1'] })
  })

  it('refuses ranges wider than the limit', () => {
    const wide = expandRefRanges(['R1-R201'])
    expect(wide).toEqual({ refs: ['R1-R201'], invalidRanges: ['R1-R201'] })
    expect(expandRefRanges([`R1-R${REF_RANGE_LIMIT}`]).refs).toHaveLength(REF_RANGE_LIMIT)
    expect(expandRefRanges([`R1-R${REF_RANGE_LIMIT + 1}`]).invalidRanges).toHaveLength(1)
  })
})

describe('numbers and units', () => {
  it('parseCoordinate accepts plain and rejects junk', () => {
    expect(parseCoordinate('12.5')).toBe(12.5)
    expect(parseCoordinate(' -3 ')).toBe(-3)
    expect(parseCoordinate('1e2')).toBe(100)
    expect(parseCoordinate('')).toBeUndefined()
    expect(parseCoordinate('abc')).toBeUndefined()
  })

  it('readUnitFromText finds unit declarations in header comments', () => {
    expect(readUnitFromText('## Units: mils')).toBe('mil')
    expect(readUnitFromText('单位= mm')).toBe('mm')
    expect(readUnitFromText('Units,inch')).toBe('inch')
    expect(readUnitFromText('Unit: millimeters')).toBe('mm')
    expect(readUnitFromText('no unit here')).toBeUndefined()
  })

  it('unitFactor converts mil and inch to mm', () => {
    expect(unitFactor('mm')).toBe(1)
    expect(unitFactor('mil')).toBeCloseTo(0.0254, 12)
    expect(unitFactor('inch')).toBeCloseTo(25.4, 12)
  })
})
