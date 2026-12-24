import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

import type { BomNormalizedRow, NormalizedRecord } from '@autobom/importers'
import { bomImporter, materialsImporter, truthRecordsImporter } from '@autobom/importers'
import { diffBomVersions } from '@autobom/core'
import ExcelJS from 'exceljs'
import { describe, expect, it } from 'vitest'

import {
  analyzeRow,
  buildBomSamples,
  buildMaterialCatalog,
  buildMaterialRows,
  buildSampleManifest,
  buildTruthRows,
  checkSamplePack,
  checkWrittenSamplePack,
  codeSegmentOfCategory,
  definedRowSource,
  FICTION_CUSTOMERS,
  FICTION_MANUFACTURERS,
  importedFileSource,
  manifestText,
  MATERIAL_HEADERS,
  materialParameters,
  NOT_APPLICABLE,
  normalizeSampleBom,
  parameterStage,
  SAMPLE_CODE_SEGMENTS,
  SAMPLE_CODE_SEGMENT_SIZE,
  sampleRows,
  storedParameters,
  TEMPERATURE_PATTERNS,
  TRUTH_HEADERS,
  valuesOfHints,
} from './index'
import { buildSampleWorkbooks, workbookBytes } from './build'
import { DEMO_LIBRARIES } from './demoLibraries'
import type { BomExpect } from './boms'
import type { ParameterValues } from './parameters'

// 仓库里的示例数据包（仓库根目录的 samples/）与生成器：提交的工作簿、清单必须是生成器此刻写出来的那一份；
// 每一份 BOM 用导入器读出来与定义一致（带着空格子往下填充这些真实的处理）；客户与制造商只有虚构的那几个。
// 改了生成器却没有重新生成（pnpm samples:build）时，这里会失败
const packDir = path.resolve(process.cwd(), '..', '..', 'samples')
const bomDir = path.join(packDir, 'bom')
// 规则库（随仓库公开）：行上的介质靠它里面的算子读出来
const rulesFile = path.resolve(process.cwd(), '..', '..', 'json', 'base_patterns.json')

const catalog = buildMaterialCatalog()
const samples = buildBomSamples(catalog)
const customerNames = FICTION_CUSTOMERS.map((customer) => customer.name)

const cell = (value: unknown) => (value === null || value === undefined ? '' : String(value))

// 已提交的 BOM 用导入器读出来（parse → normalize → validate，带着介质算子），按文件名取
const readCommitted = async () => {
  const recordsOf = new Map<string, NormalizedRecord<BomNormalizedRow>[]>()
  for (const sample of samples) {
    const records = normalizeSampleBom(await bomImporter.parse(path.join(bomDir, sample.file)))
    recordsOf.set(sample.file, records)
  }
  return (file: string) => recordsOf.get(file) ?? []
}

describe('示例数据包：物料目录与自检', () => {
  it('物料编码与料号唯一；每次生成的结果都一样', () => {
    expect(new Set(catalog.map((item) => item.code)).size).toBe(catalog.length)
    expect(new Set(catalog.map((item) => item.manufacturerPN)).size).toBe(catalog.length)
    const again = buildMaterialCatalog()
    expect(again.map((item) => item.code)).toEqual(catalog.map((item) => item.code))
    expect(again.map((item) => item.description)).toEqual(catalog.map((item) => item.description))
  })

  it('物料编号是 AB + 11 位数字：每只都落在它所属类别的段里，段内从 1 起连续编号，段与段不重叠', () => {
    // 编号形状：AB + 11 位数字（与真实物料库的编号形状一致）
    for (const item of catalog) expect(item.code, `${item.name}`).toMatch(/^AB\d{11}$/)
    // 每只物料的编号都落在它所属类别的段里；段内偏移从 1 起连续（没有跳号、没有重复），段大小不被超
    const offsetsBySegment = new Map<string, number[]>()
    for (const item of catalog) {
      const segment = codeSegmentOfCategory(item.category)
      expect(segment, `物料组「${item.category}」没有对应的编号分段`).toBeTruthy()
      const offset = Number(item.code.slice(2)) - SAMPLE_CODE_SEGMENTS[segment!]
      expect(offset, item.code).toBeGreaterThan(0)
      expect(offset, item.code).toBeLessThanOrEqual(SAMPLE_CODE_SEGMENT_SIZE)
      offsetsBySegment.set(segment!, [...(offsetsBySegment.get(segment!) ?? []), offset])
    }
    // 分段表里每一段都有物料在用，没有多余的空段
    expect(offsetsBySegment.size).toBe(Object.keys(SAMPLE_CODE_SEGMENTS).length)
    for (const [segment, offsets] of offsetsBySegment) {
      expect([...offsets].sort((a, b) => a - b), segment).toEqual(Array.from({ length: offsets.length }, (_, index) => index + 1))
    }
    // 工作簿的物料行数与目录一致（物料编号是第一列）
    expect(buildMaterialRows(catalog, materialParameters).map((row) => row['物料编号'])).toEqual(catalog.map((item) => item.code))
  })

  it('阻容感与常用器件都有，规模够撑起一份演示', () => {
    const count = (family: string) => catalog.filter((item) => item.family === family).length
    expect(count('resistor')).toBeGreaterThan(500)
    expect(count('capacitor')).toBeGreaterThan(50)
    expect(count('inductor')).toBeGreaterThan(50)
    expect(count('other')).toBeGreaterThan(50)
    // 三种生命周期都有：候选里看得到量产、试产与停产
    expect(new Set(catalog.map((item) => item.lifecycle))).toEqual(new Set(['批量生产', '试产', '停产']))
  })

  it('制造商只有虚构的那几家', () => {
    const fictional = new Set<string>(Object.values(FICTION_MANUFACTURERS))
    for (const item of catalog) expect(fictional.has(item.manufacturer), item.code).toBe(true)
  })

  it('生成器的自检通过（写文件之前那一遍）', () => {
    checkSamplePack(catalog, samples)
  })

  it('五份示例：每份都有留给人工处理的行；带料号列的四份有靠料号匹配的行，预置的四份都有只写参数的行；客户只有虚构的那三位', () => {
    expect(samples.map((sample) => sample.customer)).toEqual(['ExampleWorks', 'ExampleWorks', 'Fernwood Instruments', 'Lakeshore Controls', 'ExampleWorks'])
    for (const [position, sample] of samples.entries()) {
      expect(customerNames).toContain(sample.customer)
      const expects = sample.sheets.flatMap((sheet) => sheet.lines.map((line) => line.expect))
      expect(expects.length).toBeGreaterThan(40)
      expect(expects).toContain('none')
      // 第二份（电源板）没有料号列，整份都靠参数；其余四份都有靠料号匹配的行
      if (position !== 1) expect(expects).toContain('pn')
      // 第四份（Lakeshore）只演示一个单元格里写多个料号，没有只写参数的行
      if (position < 3 || position === 4) expect(expects).toContain('param')
    }
    // 没有料号列的那一份（电源板）整张表不带料号列
    const power = samples.find((sample) => sample.file === 'ExampleWorks_PowerBoard_R01.xlsx')!
    expect(power.sheets.every((sheet) => sheet.roles.pn.length === 0)).toBe(true)
  })

  // 工作台换版对比（modules/bom/services/versionDiff.ts）把每一行交给核心包的换版对比引擎时就是这几个字段；
  // 这里照同一个写法把示例 BOM 的行交给引擎，核对第三版 → 第四版这份演示里每一种结果都有、行数对得上
  const diffInputsOf = (sample: (typeof samples)[number]) => {
    let rowNo = 0
    return sample.sheets.flatMap((sheet) =>
      sampleRows(sample, sheet).map((row, index) => {
        const line = sheet.lines[index]!
        const cellOf = (header?: string) => {
          const value = header ? row[header] : undefined
          return value === undefined || value === null ? '' : String(value)
        }
        rowNo += 1
        return {
          rowId: `${sample.file}:${sheet.sheetName}:${index}`,
          rowNo,
          refdes: line.refdes,
          customerPartNumber: cellOf(sheet.roles.customerPN),
          manufacturerPN: sheet.roles.pn.map(cellOf).join(','),
          description: line.description,
          packageRaw: cellOf(sheet.roles.package),
          qty: line.qty,
          layer: '',
        }
      }),
    )
  }

  it('控制板的第三版与第四版：换版对比的五种结果都有（变更 4、位号移动 1、新增 4、删除 4，其余 85 行未变化）', () => {
    const base = samples.find((sample) => sample.file === 'ExampleWorks_ControlBoard_R03.xlsx')!
    const target = samples.find((sample) => sample.file === 'ExampleWorks_ControlBoard_R04.xlsx')!
    const { summary, entries } = diffBomVersions(diffInputsOf(base), diffInputsOf(target))
    expect(summary).toEqual({ baseRowCount: 94, targetRowCount: 94, unchanged: 85, refdesMoved: 1, changed: 4, added: 4, removed: 4 })
    const ofKind = (kind: string) => entries.filter((entry) => entry.kind === kind)
    const refdesOf = (entry: (typeof entries)[number]) => String((entry.target ?? entry.base)?.refdes)
    const set = (values: string[]) => new Set(values)
    expect(set(ofKind('changed').map(refdesOf))).toEqual(set(['R1', 'R5', 'R16', 'U9']))
    const fieldsOf = (refdes: string) => ofKind('changed').find((entry) => refdesOf(entry) === refdes)!.changes.map((change) => change.field)
    // 数量变了；换了料（描述跟着变）；只写参数的行补上了料号；换了封装不同的另一只料
    expect(fieldsOf('R1')).toEqual(['qty'])
    expect(fieldsOf('R5')).toEqual(['description'])
    expect(fieldsOf('R16')).toEqual(['manufacturerPN'])
    expect(fieldsOf('U9')).toContain('manufacturerPN')
    expect(fieldsOf('U9')).toContain('packageRaw')
    // 位号移动：R14 → R31，料与客户料号都没变
    const moved = ofKind('refdes_moved')
    expect(moved).toHaveLength(1)
    expect(String(moved[0]!.base?.refdes)).toBe('R14')
    expect(String(moved[0]!.target?.refdes)).toBe('R31')
    expect(moved[0]!.base?.customerPartNumber).toBe(moved[0]!.target?.customerPartNumber)
    expect(moved[0]!.base?.manufacturerPN).toBe(moved[0]!.target?.manufacturerPN)
    expect(set(ofKind('added').map(refdesOf))).toEqual(set(['R29', 'R30', 'C21', 'MP7']))
    expect(set(ofKind('removed').map(refdesOf))).toEqual(set(['R24', 'R25', 'LED3', 'MP5']))
    // 未变化的行客户料号都没变：第四版的客户料号跟着料走，不是按行序重编的
    for (const entry of ofKind('unchanged')) expect(entry.changes).toEqual([])
  })
})

describe('示例数据包：工作簿的字节', () => {
  it('生成两次，九份工作簿逐字节相同（元数据与压缩包里每个条目的时间写的都是固定值）', async () => {
    const first = buildSampleWorkbooks()
    const second = buildSampleWorkbooks()
    expect(first.map((entry) => entry.file)).toEqual([
      'materials.xlsx',
      'truth-table.xlsx',
      ...DEMO_LIBRARIES.map((spec) => spec.file),
      ...samples.map((sample) => `bom/${sample.file}`),
    ])
    for (const [index, entry] of first.entries()) {
      expect(await workbookBytes(entry.workbook)).toEqual(await workbookBytes(second[index]!.workbook))
    }
  })
})

describe('示例数据包：提交的文件就是生成器此刻写出来的那一份', () => {
  it('materials.xlsx 与生成的物料库逐行逐列一致', async () => {
    const generated = buildMaterialRows(catalog, materialParameters)
    const parsed = await materialsImporter.parse(path.join(packDir, 'materials.xlsx'))
    expect(parsed.length).toBe(generated.length)
    parsed.forEach((record, index) => {
      for (const header of MATERIAL_HEADERS) expect(cell(record.raw[header]), `${header}，第 ${index + 1} 行`).toBe(generated[index]![header])
    })
  })

  it('truth-table.xlsx 与生成的真值表一致，客户只有虚构的那三位', async () => {
    const generated = buildTruthRows(customerNames)
    const parsed = await truthRecordsImporter.parse(path.join(packDir, 'truth-table.xlsx'))
    expect(parsed.length).toBe(generated.length)
    parsed.forEach((record, index) => {
      expect(customerNames).toContain(cell(record.raw['客户名']))
      for (const header of TRUTH_HEADERS) expect(cell(record.raw[header]), `${header}，第 ${index + 1} 行`).toBe(generated[index]![header])
    })
  })

  it('samples/bom/samples.json 与生成的清单一致，行数是用导入器读工作簿数出来的', async () => {
    const recordsOf = await readCommitted()
    const manifest = buildSampleManifest(samples, (file) => recordsOf(file).length)
    expect(readFileSync(path.join(bomDir, 'samples.json'), 'utf8')).toBe(manifestText(manifest))
    // 五份都置顶，都写了行数、归属客户与两种文字的说明；四份预置进演示环境，多料号的那一份不预置，留给试用的人自己导
    expect(manifest.recommended.map((entry) => entry.file)).toEqual(samples.map((sample) => sample.file))
    expect(manifest.recommended.map((entry) => entry.seed)).toEqual(['reviewed', 'open', 'open', 'none', 'open'])
    for (const entry of manifest.recommended) {
      expect(entry.rows).toBeGreaterThan(40)
      expect(customerNames).toContain(entry.customer)
      expect(entry.noteEn).not.toMatch(/[\u4e00-\u9fff]/)
    }
    // 置顶但不预置的那一份：说明里写明了没有预置，清单里的归属客户与工作簿里写的是同一位
    // （2026-12-13 之前它不在清单里，上传页选用之后不切客户，只能挂在别的演示客户名下导入）
    const notSeeded = manifest.recommended.filter((entry) => entry.seed === 'none')
    expect(notSeeded).toHaveLength(1)
    expect(notSeeded[0]?.note).toContain('没有预置')
    expect(notSeeded[0]?.noteEn).toContain('not preloaded')
    expect(notSeeded[0]?.customer).toBe(samples.find((sample) => sample.file === notSeeded[0]?.file)?.customer)
    // 控制板的第四版是第三版的新版本（清单第 190 节）：清单里写了 revisionOf 的只有它，指的是清单里靠前的某一份，客户相同。
    // pnpm seed:demo 据此把它归到第三版的项目下；排在清单末尾，已经预置过的库里原来的项目不变
    const revisions = manifest.recommended.filter((entry) => entry.revisionOf)
    expect(revisions.map((entry) => [entry.file, entry.revisionOf])).toEqual([['ExampleWorks_ControlBoard_R04.xlsx', 'ExampleWorks_ControlBoard_R03.xlsx']])
    expect(manifest.recommended[manifest.recommended.length - 1]).toBe(revisions[0])
    const origin = manifest.recommended.find((entry) => entry.file === revisions[0]?.revisionOf)
    expect(origin?.customer).toBe(revisions[0]?.customer)
  })

  it('samples/libraries 的两份演示自建库工作簿与生成器逐字节一致，编号是本库自己的写法', async () => {
    const generated = new Map(buildSampleWorkbooks().map((entry) => [entry.file, entry.workbook]))
    for (const spec of DEMO_LIBRARIES) {
      const committed = readFileSync(path.join(packDir, spec.file))
      expect(committed.equals(await workbookBytes(generated.get(spec.file)!)), spec.file).toBe(true)
      const workbook = new ExcelJS.Workbook()
      await workbook.xlsx.load(committed)
      const sheet = workbook.worksheets[0]!
      const header = (sheet.getRow(1).values as unknown[]).slice(1)
      expect(header).toEqual([...MATERIAL_HEADERS])
      const codes = sheet
        .getColumn(1)
        .values.slice(2)
        .filter(Boolean)
        .map(String)
      expect(codes).toHaveLength(spec.manufacturerPNs.length)
      expect(codes[0]).toMatch(new RegExp(`^${spec.codePrefix}-01$`))
      expect(codes.some((code) => code.startsWith('AB'))).toBe(false)
    }
  })

  it('示例目录里只有这几份：物料库、真值表、演示自建库、说明、五份工作簿与清单', () => {
    expect(readdirSync(packDir).sort()).toEqual(['README.md', 'bom', 'libraries', 'materials.xlsx', 'truth-table.xlsx'])
    expect(readdirSync(bomDir).sort()).toEqual([...samples.map((sample) => sample.file), 'samples.json'].sort())
    expect(readdirSync(path.join(packDir, 'libraries')).sort()).toEqual(DEMO_LIBRARIES.map((spec) => path.basename(spec.file)).sort())
  })
})

describe('示例数据包：每份 BOM 用导入器读出来与定义一致', () => {
  it('行数、每一行的料号、位号、参数匹配的落点都对得上（读回工作簿之后那一遍自检）', async () => {
    checkWrittenSamplePack(catalog, samples, await readCommitted())
  })

  it('工作表与表头和定义一致：有标题的那一张标题在第一行、表头在第二行；表里不留空格子', async () => {
    for (const sample of samples) {
      const workbook = new ExcelJS.Workbook()
      await workbook.xlsx.readFile(path.join(bomDir, sample.file))
      expect(workbook.worksheets.map((sheet) => sheet.name), sample.file).toEqual(sample.sheets.map((sheet) => sheet.sheetName))
      for (const sheet of sample.sheets) {
        const worksheet = workbook.getWorksheet(sheet.sheetName)!
        const headerRow = sheet.caption ? 2 : 1
        expect((worksheet.getRow(headerRow).values as unknown[]).slice(1).map(cell), `${sample.file}/${sheet.sheetName}`).toEqual(sheet.headers)
        if (sheet.caption) expect(worksheet.getCell('A1').value).toBe(sheet.caption)
        // 导入器会把空格子当成合并单元格、用上一行的值往下填，所以每一格都要有字（没写的那一格写「/」）
        worksheet.eachRow((row, rowNo) => {
          if (rowNo <= headerRow) return
          for (let column = 1; column <= sheet.headers.length; column += 1) {
            const value = row.getCell(column).value
            expect(value === null || value === undefined || String(value).trim() === '', `${sample.file}/${sheet.sheetName} 第 ${rowNo} 行第 ${column} 列是空的`).toBe(false)
          }
        })
      }
    }
  })

  it('生成的行两次一样；只写参数的行，料号格子里是「/」', () => {
    for (const sample of samples) {
      for (const sheet of sample.sheets) {
        expect(JSON.stringify(sampleRows(sample, sheet))).toBe(JSON.stringify(sampleRows(sample, sheet)))
      }
    }
    const control = samples[0]!.sheets[0]!
    const pnColumn = control.roles.pn[0]
    expect(pnColumn).toBeTruthy()
    const paramRow = sampleRows(samples[0]!, control).find((row, index) => control.lines[index]?.expect === 'param')
    expect(paramRow?.[pnColumn!]).toBe(NOT_APPLICABLE)
  })
})

describe('示例数据包：参数匹配的模拟与匹配管线同一口径', () => {
  const storedCapacitor = (temperature: string | undefined, extra: ParameterValues = {}): ParameterValues => ({
    package: '0603',
    capacitance: '0.100000000uf',
    voltage: '50.0000VDC',
    ...(temperature ? { temperature } : {}),
    ...extra,
  })
  // 物料库里每只物料记的介质
  const storedDielectric = new Map(buildMaterialRows(catalog, materialParameters).map((row) => [row['物料编号'], row['电容温度特性标准化']]))
  const byParameters = (expect: BomExpect) => expect === 'param' || expect === 'relaxed' || expect === 'minimal'

  it('生成器带的介质算子与规则库里那一条是同一个写法', () => {
    const rules = JSON.parse(readFileSync(rulesFile, 'utf8')) as Record<string, unknown>
    const operators = rules['电容温度特性标准化']
    expect(Array.isArray(operators)).toBe(true)
    for (const operator of TEMPERATURE_PATTERNS) expect((operators as string[]).includes(operator.pattern)).toBe(true)
  })

  it('行上的介质由那一条算子读出来：料号里写的、描述里写的都认，NP0 归成 C0G，单个字母不算', () => {
    expect(analyzeRow({ refdes: 'C1', packageRaw: '0603', description: '贴片电容 100nF 50V 0603', manufacturerPN: 'KPC-0603-104-X7R-50-K' }).values.temperature).toBe('X7R')
    expect(analyzeRow({ refdes: 'C2', packageRaw: '0603', description: '贴片电容 100nF 50V X7R 0603' }).values.temperature).toBe('X7R')
    expect(analyzeRow({ refdes: 'C3', packageRaw: '0603', description: '贴片电容 100nF 50V 0603' }).values.temperature).toBeUndefined()
    expect(analyzeRow({ refdes: 'C4', packageRaw: '0402', description: '贴片电容 100pF 50V NP0 0402' }).values.temperature).toBe('C0G')
    // 算子词表里的单个字母（电阻的公差码）不算介质
    expect(valuesOfHints({ temperatureCharacteristic: 'F' }).temperature).toBeUndefined()
    expect(valuesOfHints({ temperatureCharacteristic: '/X5R/' }).temperature).toBe('X5R')
  })

  it('物料库里每种电容都记着自己的介质（C0G、X7R、X5R），别的物料不记', () => {
    const rows = buildMaterialRows(catalog, materialParameters)
    const dielectrics = new Map<string, number>()
    catalog.forEach((item, index) => {
      const cell = rows[index]!['电容温度特性标准化']
      if (item.family !== 'capacitor') {
        expect(cell, item.code).toBe('')
        return
      }
      const defined = / (C0G|X7R|X5R) /.exec(item.description)?.[1]
      expect(defined, item.code).toBeTruthy()
      expect(cell, item.code).toBe(defined)
      expect(storedParameters(rows[index]!).temperature, item.code).toBe(defined)
      dielectrics.set(defined!, (dielectrics.get(defined!) ?? 0) + 1)
    })
    expect([...dielectrics.keys()].sort()).toEqual(['C0G', 'X5R', 'X7R'])
  })

  it('对上的两项里要有数值参数：数值参数一项都没有的、数值参数对不上的，都不成候选；类别词对不上的也不成候选', () => {
    const resistor: ParameterValues = { package: '0603', tolerance: 'F', resistance: '10000.000000R', power: '0.125000W' }
    // 数值参数一项都没有：封装与公差对上了也不成候选
    expect(parameterStage({ category: '贴片电阻', values: resistor }, { category: '电阻类', values: { package: '0603', tolerance: 'F' } })).toBeNull()
    expect(parameterStage({ category: '贴片电阻', values: resistor }, { category: '电阻类', values: resistor })).toBe('precise')
    // 数值参数只有功率，还对不上：去掉功率的那一档封装与公差都对得上，仍然不成候选
    expect(parameterStage({ category: '贴片电阻', values: resistor }, { category: '电阻类', values: { package: '0603', tolerance: 'F', power: '0.250000W' } })).toBeNull()
    // 行的类别词是电阻，库里这只的类别里没有「电阻」：参数一样也不成候选
    expect(parameterStage({ category: '贴片电容', values: resistor }, { category: '电阻类', values: resistor })).toBeNull()
  })

  it('至少对上两项：只对上容值一项的不成候选，介质对上了算一项', () => {
    const row = { category: '电容类', values: { capacitance: '0.100000000uf', temperature: 'X7R' } }
    // 库里记着同一个介质：容值与介质两项
    expect(parameterStage({ category: '贴片电容', values: storedCapacitor('X7R') }, row)).toBe('precise')
    // 库里没记介质：只对上容值一项
    expect(parameterStage({ category: '贴片电容', values: storedCapacitor(undefined) }, row)).toBeNull()
    expect(parameterStage({ category: '贴片电容', values: storedCapacitor('no_temp_char') }, row)).toBeNull()
  })

  it('行上写了介质：记着别的介质的记录三档都不取，没记的照旧是候选，NP0 与 C0G 是同一种介质', () => {
    const row = { category: '电容类', values: { package: '0603', capacitance: '0.100000000uf', voltage: '50.0000VDC', temperature: 'X7R' } }
    expect(parameterStage({ category: '贴片电容', values: storedCapacitor('X7R') }, row)).toBe('precise')
    expect(parameterStage({ category: '贴片电容', values: storedCapacitor('X5R') }, row)).toBeNull()
    expect(parameterStage({ category: '贴片电容', values: storedCapacitor(undefined) }, row)).toBe('precise')
    expect(parameterStage({ category: '贴片电容', values: storedCapacitor('no_temp_char') }, row)).toBe('precise')
    // 行上没写介质时，库里记着什么介质都不影响
    const { temperature: _stated, ...plain } = row.values
    expect(parameterStage({ category: '贴片电容', values: storedCapacitor('X5R') }, { category: '电容类', values: plain })).toBe('precise')
    const classOne = { category: '电容类', values: { package: '0402', capacitance: '0.000100000uf', temperature: 'C0G' } }
    expect(parameterStage({ category: '贴片电容', values: storedCapacitor('NP0', { package: '0402', capacitance: '0.000100000uf' }) }, classOne)).toBe('precise')
    expect(parameterStage({ category: '贴片电容', values: storedCapacitor('X7R', { package: '0402', capacitance: '0.000100000uf' }) }, classOne)).toBeNull()
  })

  it('公差或功率对不上的，落到去掉它的那一档；封装也不同的，要到去掉封装的那一档；容值对不上的哪一档都对不上', () => {
    const row = { category: '电容类', values: { package: '0603', capacitance: '0.100000000uf', voltage: '50.0000VDC', tolerance: 'F' } }
    // 公差不同：去掉公差的那一档对得上；封装也不同的，要到去掉封装的那一档（那一档又带着公差比）
    expect(parameterStage({ category: '贴片电容', values: storedCapacitor(undefined, { tolerance: 'J' }) }, row)).toBe('relaxed')
    expect(parameterStage({ category: '贴片电容', values: storedCapacitor(undefined, { package: '1206', tolerance: 'F' }) }, row)).toBe('minimal')
    expect(parameterStage({ category: '贴片电容', values: storedCapacitor(undefined, { package: '1206', tolerance: 'J' }) }, row)).toBeNull()
    // 容值对不上的哪一档都对不上
    expect(parameterStage({ category: '贴片电容', values: storedCapacitor(undefined, { capacitance: '0.150000000uf' }) }, row)).toBeNull()
    // 功率不同：去掉功率的那一档对得上
    const resistor: ParameterValues = { package: '0603', tolerance: 'F', resistance: '10000.000000R', power: '0.125000W' }
    expect(parameterStage({ category: '贴片电阻', values: resistor }, { category: '电阻类', values: { ...resistor, power: '0.250000W' } })).toBe('relaxed')
  })

  it('示例 BOM 里写了介质的行，介质与它该匹配到的那只物料记的是同一种', () => {
    let stated = 0
    for (const sample of samples) {
      for (const sheet of sample.sheets) {
        sheet.lines.forEach((line, index) => {
          const dielectric = definedRowSource(sample, sheet, index).values.temperature
          if (!dielectric) return
          stated += 1
          // 靠参数匹配到电容的行：行上的介质就是库里那只的介质
          if (byParameters(line.expect)) expect(storedDielectric.get(line.item!.code), `${sample.file} ${line.refdes}`).toBe(dielectric)
        })
      }
    }
    expect(stated).toBeGreaterThan(30)
  })

  it('读回工作簿之后，行上的介质与写文件之前按定义算出来的一样（读的时候带着介质算子）', async () => {
    // 行上少了介质提示时，另外三项对上仍然够两项，自检照样通过；所以读回的那一遍有没有带上介质算子，要在这里逐行比。
    // 定义那一遍不看料号（写了料号的行靠料号匹配）：料号里写的介质只有读回的那一遍读得出来
    const recordsOf = await readCommitted()
    let stated = 0
    let fromPartNumber = 0
    for (const sample of samples) {
      const readBack = importedFileSource(recordsOf(sample.file))
      for (const sheet of sample.sheets) {
        sheet.lines.forEach((line, index) => {
          const defined = definedRowSource(sample, sheet, index)
          const read = readBack(sample, sheet, index)
          const where = `${sample.file} ${line.refdes}`
          if (defined.values.temperature) {
            stated += 1
            expect(read.values.temperature, where).toBe(defined.values.temperature)
          } else if (read.values.temperature) {
            // 读回多出来的介质只能出在带料号的行上
            fromPartNumber += 1
            expect(defined.pns.some((pn) => pn.trim() !== '' && pn !== NOT_APPLICABLE), where).toBe(true)
          }
          // 靠参数匹配到电容的行：读回来的介质就是库里那只的介质（料号里写的也算）
          if (line.item && byParameters(line.expect) && read.values.temperature) expect(storedDielectric.get(line.item.code), where).toBe(read.values.temperature)
        })
      }
    }
    expect(stated).toBeGreaterThan(30)
    expect(fromPartNumber).toBeGreaterThan(0)
  })
})
