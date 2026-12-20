// 夹具回归：packages/importers/src/solder/fixtures/ 下的虚构样例文件与 expected/ 的期望结果逐份核对。
// verify:fixtures（apps/web 的 vitest.fast.config.mts）会通过 packages/importers/src/**/*.test.ts 自动发现本文件。
// 样例的客户、项目、人名都是编的（Example 风格）；XLSX 由同目录的 generate-fixtures.mjs 生成。
import { readFileSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'

import { describe, expect, it } from 'vitest'

import { buildPcbdata, extractIbomPage, parseOutlineDxf, parsePickAndPlace, parseSolderBom } from './index'

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), 'fixtures')
const expectedDir = join(fixturesDir, 'expected')

const fixture = (name: string): Buffer => readFileSync(join(fixturesDir, name), null as unknown as BufferEncoding)
const expected = <T>(name: string): T => JSON.parse(readFileSync(join(expectedDir, name), 'utf8')) as T

describe('pick and place fixtures', () => {
  it('csv: english headers, mm, multi-ref cell, duplicate and skipped rows', async () => {
    const result = await parsePickAndPlace(fixture('pick-and-place-example.csv'), 'pick-and-place-example.csv')
    expect(result).toEqual(expected('pick-and-place-csv.json'))
  })

  it('txt: ## comment header, mil units converted to mm', async () => {
    const result = await parsePickAndPlace(fixture('pick-and-place-example.txt'), 'pick-and-place-example.txt')
    expect(result).toEqual(expected('pick-and-place-txt.json'))
  })

  it('xlsx: chinese headers with a units row above the table', async () => {
    const result = await parsePickAndPlace(fixture('pick-and-place-example.xlsx'), 'pick-and-place-example.xlsx')
    expect(result).toEqual(expected('pick-and-place-xlsx.json'))
  })
})

describe('solder bom fixture', () => {
  it('xlsx: ref ranges, dedup, out-of-range ranges and extra columns', async () => {
    const result = await parseSolderBom(fixture('bom-example.xlsx'), 'bom-example.xlsx')
    expect(result).toEqual(expected('solder-bom-xlsx.json'))
  })
})

describe('outline dxf fixture', () => {
  it('dxf: closed rectangle polyline, hole circle and arc in mm', () => {
    const result = parseOutlineDxf(fixture('outline-example.dxf'))
    expect(result).toEqual(expected('outline-dxf.json'))
  })
})

describe('pcbdata fixture', () => {
  it('builds pcbdata from the csv placements, the bom and the dxf outline', () => {
    const placements = expected<{ placements: Parameters<typeof buildPcbdata>[0]['placements'] }>('pick-and-place-csv.json').placements
    const bomRows = expected<{ rows: Parameters<typeof buildPcbdata>[0]['bomRows'] }>('solder-bom-xlsx.json').rows
    const outline = expected<{ drawings: Parameters<typeof buildPcbdata>[0]['outline'] }>('outline-dxf.json').drawings
    const result = buildPcbdata({ placements, bomRows, outline, title: 'Example Demo Board', revision: 'A' })
    expect(result).toEqual(expected('pcbdata.json'))
  })
})

describe('ibom page fixture', () => {
  it('extracts pcbdata and config from the handwritten minimal page', () => {
    const html = readFileSync(join(fixturesDir, 'ibom-example.html'), 'utf8')
    expect(extractIbomPage(html)).toEqual(expected('ibom-page.json'))
  })
})
