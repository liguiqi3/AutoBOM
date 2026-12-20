import { readFileSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'

import { describe, expect, it } from 'vitest'

import { extractIbomPage, parseObjectLiteralForTest } from './ibomPage'

const page = (scriptBody: string): string =>
  [
    '<!DOCTYPE html>',
    '<html><head><title>Example BOM</title></head><body>',
    '<script type="text/javascript">',
    scriptBody,
    '</script>',
    '</body></html>',
  ].join('\n')

describe('object literal parser', () => {
  it('parses JSON as a subset', () => {
    const result = parseObjectLiteralForTest('{"a": 1, "b": ["x", 2.5e2], "c": {"d": true}, "e": null}')
    expect(result?.value).toEqual({ a: 1, b: ['x', 250], c: { d: true }, e: null })
  })

  it('parses unquoted keys, single quoted strings and trailing commas', () => {
    const result = parseObjectLiteralForTest("{dark_mode: false, title: 'Example\\'s Board', list: [1, 2, 3,], tail: {}}"
    )
    expect(result?.value).toEqual({ dark_mode: false, title: "Example's Board", list: [1, 2, 3], tail: {} })
  })

  it('parses escaped characters and numbers with signs and exponents', () => {
    const result = parseObjectLiteralForTest("{a: 'line\\nbreak\\u0041\\x42', b: -1.5, c: +2, d: 1e-3}")
    expect(result?.value).toEqual({ a: 'line\nbreakAB', b: -1.5, c: 2, d: 0.001 })
  })

  it('reports the end index after the closing brace', () => {
    const result = parseObjectLiteralForTest('{a: 1}; var next = 2;')
    expect(result?.endIndex).toBe(6)
  })

  it('returns null for function calls and member access', () => {
    expect(parseObjectLiteralForTest('JSON.parse(LZString.decompressFromBase64("x"))')).toBeNull()
    expect(parseObjectLiteralForTest('{a: alert(1)}')).toBeNull()
    expect(parseObjectLiteralForTest('(function(){})()')).toBeNull()
    expect(parseObjectLiteralForTest('{a: new Date()}')).toBeNull()
  })

  it('returns null for variable references and other non-literal tokens', () => {
    expect(parseObjectLiteralForTest('{a: someVar}')).toBeNull()
    expect(parseObjectLiteralForTest('{a: undefined}')).toBeNull()
    expect(parseObjectLiteralForTest('{a: NaN}')).toBeNull()
    expect(parseObjectLiteralForTest('{a: /regex/}')).toBeNull()
    expect(parseObjectLiteralForTest('{a: `template`}')).toBeNull()
  })

  it('returns null for prototype pollution keys', () => {
    expect(parseObjectLiteralForTest('{__proto__: {polluted: 1}}')).toBeNull()
    expect(parseObjectLiteralForTest('{"__proto__": [1]}')).toBeNull()
    expect(parseObjectLiteralForTest('{constructor: {}}')).toBeNull()
    expect(parseObjectLiteralForTest('{prototype: {}}')).toBeNull()
    expect(parseObjectLiteralForTest('{a: 1, __proto__: 2}')).toBeNull()
  })

  it('returns null for unterminated or malformed input', () => {
    expect(parseObjectLiteralForTest("{a: 'unterminated}")).toBeNull()
    expect(parseObjectLiteralForTest('{a: 1')).toBeNull()
    expect(parseObjectLiteralForTest('[1, 2')).toBeNull()
    expect(parseObjectLiteralForTest('')).toBeNull()
  })

  it('does not pollute Object.prototype even on success paths', () => {
    const result = parseObjectLiteralForTest('{a: {b: 1}}')
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    expect(result?.value).toEqual({ a: { b: 1 } })
  })
})

describe('extractIbomPage', () => {
  it('extracts pcbdata and config from an ibom style page', () => {
    const html = page(
      [
        "var config = {dark_mode: false, bom_view: 'left-right'};",
        "var pcbdata = {edges_bbox: {minx: 0, miny: 0, maxx: 30, maxy: 25}, edges: [], footprints: [{ref: 'R1', center: [10, 10], layer: 'F'}], bom: {both: [[['R1', 0]]]}, metadata: {title: 'Example'}};",
      ].join('\n'),
    )
    const result = extractIbomPage(html)
    expect(result).not.toBeNull()
    expect(result?.pcbdata.footprints[0]).toMatchObject({ ref: 'R1', center: [10, 10], layer: 'F' })
    expect(result?.config).toEqual({ dark_mode: false, bom_view: 'left-right' })
  })

  it('normalizes missing fields to the format version defaults', () => {
    const html = page("var pcbdata = {footprints: [{ref: 'R1'}], bom: {both: [[['R1', 0]]]}};")
    const result = extractIbomPage(html)
    expect(result?.pcbdata.edges).toEqual([])
    expect(result?.pcbdata.edges_bbox).toEqual({ minx: 0, miny: 0, maxx: 0, maxy: 0 })
    expect(result?.pcbdata.bom.F).toEqual([])
    expect(result?.pcbdata.bom.B).toEqual([])
    expect(result?.pcbdata.bom.skipped).toEqual([])
    expect(result?.pcbdata.metadata).toEqual({ title: '' })
    expect(result?.pcbdata.footprints[0]).toMatchObject({ ref: 'R1', center: [0, 0], layer: 'F' })
    expect(result?.config).toBeUndefined()
  })

  it('keeps the correspondence between footprint index and bom ids', () => {
    const html = page(
      "var pcbdata = {edges: [], footprints: [{ref: 'R1'}, {ref: 'R2'}, {ref: 'C1'}], bom: {both: [[['R1', 0], ['R2', 1]], [['C1', 2]]]}};",
    )
    const result = extractIbomPage(html)
    expect(result?.pcbdata.footprints.map((footprint) => footprint.ref)).toEqual(['R1', 'R2', 'C1'])
    expect(result?.pcbdata.bom.both).toEqual([[['R1', 0], ['R2', 1]], [['C1', 2]]])
  })

  it('keeps extra fields like drawings and font_data untouched', () => {
    const html = page("var pcbdata = {edges: [], footprints: [], bom: {}, drawings: {silkscreen: {F: [1], B: []}}, ibom_version: '2.12.0'};")
    const result = extractIbomPage(html)
    expect(result?.pcbdata.drawings).toEqual({ silkscreen: { F: [1], B: [] } })
    expect((result?.pcbdata as unknown as Record<string, unknown>).ibom_version).toBe('2.12.0')
  })

  it('derives the bounding box from edges when edges_bbox is missing', () => {
    const html = page("var pcbdata = {edges: [{type: 'segment', start: [2, 3], end: [8, 9], width: 0.15}], footprints: [], bom: {}};")
    const result = extractIbomPage(html)
    expect(result?.pcbdata.edges_bbox).toEqual({ minx: 2, miny: 3, maxx: 8, maxy: 9 })
  })

  it('returns null when pcbdata is compressed or missing', () => {
    expect(
      extractIbomPage(page('var pcbdata = JSON.parse(LZString.decompressFromBase64("x"));')),
    ).toBeNull()
    expect(extractIbomPage(page('var other = 1;'))).toBeNull()
  })

  it('returns null when pcbdata is not an object', () => {
    expect(extractIbomPage(page('var pcbdata = [1, 2];'))).toBeNull()
  })

  it('still returns pcbdata when config is unparsable', () => {
    const html = page(
      [
        'var config = broken;',
        "var pcbdata = {edges: [], footprints: [], bom: {}};",
      ].join('\n'),
    )
    const result = extractIbomPage(html)
    expect(result?.pcbdata).toBeDefined()
    expect(result?.config).toBeUndefined()
  })

  // 上游页面自带的 bom.fields（键是 footprints 下标、值的次序随原页面 config.fields）必须原样带回：
  // 调用方把「值 / 封装」折算成固定列序靠它，此前重建 bom 时被丢掉，折算出来两列全空。
  // 用仓库里的 ibom 网页夹具（手写的最小页面，config.fields = ['Value', 'Footprint']）
  it('keeps the upstream bom.fields from the handwritten example page', () => {
    const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), 'fixtures')
    const html = readFileSync(join(fixturesDir, 'ibom-example.html'), 'utf8')
    const result = extractIbomPage(html)
    expect(result?.pcbdata.bom.fields).toEqual({ 0: ['10k', 'R_0603'], 1: ['10k', 'R_0603'], 2: ['100n', 'C_0402'] })
    // 折算要靠 config.fields 的列名与次序找 Value / Footprint 的下标，夹具页面给的正是固定列序
    expect(result?.config?.fields).toEqual(['Value', 'Footprint'])
  })

  it('drops bom.fields entries whose values are not arrays', () => {
    // 上游页面是 json.dumps 的产物，fields 的键带引号（字面量解析器也不认不带引号的数字键）
    const html = page("var pcbdata = {edges: [], footprints: [], bom: {both: [], fields: {'0': 'not-an-array', '1': ['10k', 'R_0603']}}};")
    const result = extractIbomPage(html)
    expect(result?.pcbdata.bom.fields).toEqual({ 1: ['10k', 'R_0603'] })
    expect(result?.pcbdata.bom.fields?.['0']).toBeUndefined()
  })

  it('omits bom.fields when the page has none (callers fill their own)', () => {
    const html = page("var pcbdata = {edges: [], footprints: [], bom: {both: []}};")
    const result = extractIbomPage(html)
    expect((result?.pcbdata.bom as Record<string, unknown>).fields).toBeUndefined()
  })
})
