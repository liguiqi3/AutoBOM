import { mkdtemp, rm } from 'fs/promises'
import os from 'os'
import path from 'path'

import ExcelJS from 'exceljs'
import { describe, expect, it } from 'vitest'

import { extractParameterHints, fromJsonRows, normalize, parse, preprocess, validate } from './index'

describe('bom importer legacy normalization', () => {
  it('extracts legacy PN, package and parameter hints', () => {
    const [record] = normalize([
      {
        rowNo: 2,
        raw: {
          位号: 'R12',
          客户编码: 'CUST-R-10K',
          客户封装: 603,
          性能参数: '贴片电阻 10K ±1% 1/10W',
          厂商PN列: '{"PN":"RS-03K1002FT","供应商":"no_value","制造商":"风华"}',
        },
      },
    ])

    expect(record.normalized.manufacturerPN).toBe('RS-03K1002FT')
    expect(record.normalized.manufacturerPNs).toContain('RS-03K1002FT')
    expect(record.normalized.packageRaw).toBe('0603')
    expect(record.normalized.normalizedData.category).toBe('电阻类')
    expect(record.normalized.normalizedData.parameterHints).toMatchObject({
      package: '0603',
      resistance: '10000.000000R',
      tolerance: 'F',
      power: '0.100000W',
    })
  })

  it('extracts resistance from compact Ω text like 330Ω±5%&0805 (legacy anchor sample)', () => {
    const [record] = normalize([
      {
        rowNo: 2,
        raw: {
          位号: 'R609,R903',
          类别: '贴片电阻',
          性能参数: '330Ω±5%&0805',
          数量: 4,
        },
      },
    ])

    expect(record.normalized.normalizedData.parameterHints).toMatchObject({
      resistance: '330.000000R',
      tolerance: 'J',
      package: '0805',
    })
  })

  it('extracts PN from the combined 性能参数+PN列 header (Aurora-B sample)', () => {
    const [record] = normalize([
      {
        rowNo: 3,
        raw: {
          序号: 1,
          类别: 'MCU',
          '性能参数+PN列': 'R7F0C901B2DNP-C',
          封装列: 'HWQFN(32)',
          位号: 'U2',
          数量: 1,
        },
      },
    ])

    expect(record.normalized.manufacturerPNs).toContain('R7F0C901B2DNP-C')
    expect(record.normalized.packageRaw).toBe('HWQFN(32)')
  })

  it('recognizes english Supplier P/N header as manufacturer PN column', () => {
    const [record] = normalize([
      {
        rowNo: 2,
        raw: {
          'Supplier P/N': 'GRM188R71C104KA01D',
          位号: 'C1',
          数量: 1,
        },
      },
    ])

    expect(record.normalized.manufacturerPNs).toContain('GRM188R71C104KA01D')
  })

  it('applies profile-driven header mappings on normalize (P1-03)', () => {
    const [record] = normalize(
      [
        {
          rowNo: 2,
          raw: {
            'Reference No.': 'R11',
            'Component Spec': '1KΩ ±1% 0603',
            'Maker Part No.': 'RC0603FR-071KL',
            'Qty per PCB': 2,
          },
        },
      ],
      {
        headerMappings: {
          refdes: ['Reference No.'],
          description: ['Component Spec'],
          manufacturerPN: ['Maker Part No.'],
          qty: ['Qty per PCB'],
        },
      },
    )

    expect(record.normalized.refdes).toBe('R11')
    expect(record.normalized.manufacturerPNs).toContain('RC0603FR-071KL')
    expect(record.normalized.normalizedData.parameterHints).toMatchObject({
      resistance: '1000.000000R',
      package: '0603',
    })
    expect(record.normalized.qty).toBe(2)
  })

  it('parses a profile-specified sheet and header row', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'autobom-bom-test-'))
    const filePath = path.join(tempDir, 'profile-sheet-bom.xlsx')

    try {
      const workbook = new ExcelJS.Workbook()
      const cover = workbook.addWorksheet('封面')
      cover.addRow(['客户提供的封面说明'])
      const target = workbook.addWorksheet('Material List')
      target.addRow(['抬头信息行，不是表头'])
      target.addRow(['位号', '数量', '描述', 'PN'])
      target.addRow(['C7', 1, '100nF 50V X7R 0603', 'CL10B104KB8NNNC'])
      await workbook.xlsx.writeFile(filePath)

      const records = await parse(filePath, { sheetName: 'Material List', headerRow: 2 })

      expect(records).toHaveLength(1)
      expect(records[0].raw).toMatchObject({ 位号: 'C7', PN: 'CL10B104KB8NNNC', __sheetName: 'Material List' })
    } finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  it('preprocesses rename headers and cell replacements before normalize (P1-03)', () => {
    const records = [
      {
        rowNo: 2,
        raw: { 'Ref#': 'R31', 'Part Number': 'RC0603FR-071KL~', Usage: 1 },
      },
    ]
    const [record] = normalize(
      preprocess(records, {
        renameHeaders: { 'Ref#': '位号', 'Part Number': '制造商零件编号', Usage: '数量' },
        cellReplacements: [{ header: '制造商零件编号', find: '~', replace: '' }],
      }),
    )

    expect(record.normalized.refdes).toBe('R31')
    expect(record.normalized.manufacturerPNs).toContain('RC0603FR-071KL')
    expect(record.normalized.qty).toBe(1)
  })

  it('enforces profile required fields during validate (P1-03)', () => {
    const records = normalize([
      { rowNo: 2, raw: { 位号: 'R41', 描述: '10K 0603', 数量: 1 } },
      { rowNo: 3, raw: { 位号: 'R42', 描述: '22K 0603', 数量: 2, 厂商PN列: 'RC0603FR-0722KL' } },
    ])
    const validated = validate(records, { requiredFields: ['manufacturerPN'] })

    expect(validated[0].validationErrors).toHaveLength(1)
    expect(validated[0].validationErrors[0].message).toContain('manufacturerPN')
    expect(validated[1].validationErrors).toHaveLength(0)
  })

  it('fills down column-arranged BOM cells like the legacy desktop flow', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'autobom-bom-test-'))
    const filePath = path.join(tempDir, 'legacy-column-bom.xlsx')

    try {
      const workbook = new ExcelJS.Workbook()
      const worksheet = workbook.addWorksheet('客户BOM')
      worksheet.addRow(['位号', '客户编码', '数量', '性能参数', 'PN'])
      worksheet.addRow(['R1', 'CUST-R-10K', 1, '贴片电阻 10K ±1% 1/10W', 'RS-03K1002FT'])
      worksheet.addRow(['R2', undefined, 1, undefined, undefined])
      await workbook.xlsx.writeFile(filePath)

      const records = await parse(filePath, { arrangement: '列' })

      expect(records[1].raw).toMatchObject({
        位号: 'R2',
        客户编码: 'CUST-R-10K',
        性能参数: '贴片电阻 10K ±1% 1/10W',
        PN: 'RS-03K1002FT',
        __arrangement: '列',
      })
    } finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  })
})

describe('parameter patterns (v0.5.2 规则中心运行期算子)', () => {
  it('extracts compact markings via library pattern segment when builtin misses (C2N2X7R)', () => {
    const hints = extractParameterHints({
      text: 'C2N2X7R', // 紧凑标记无词边界，内置 \b 正则无法分词
      patterns: [{ name: '电容容量标准化', pattern: '(\\d[NPUu]\\d)', flags: 'i' }],
    })
    // 算子无边界模式找到片段 2N2 → 内置容值归一化（2.2nF = 0.0022µF）
    expect(hints.capacitance).toBe('0.002200000uf')
  })

  it('keeps raw segment for types without a normalizer (current)', () => {
    const hints = extractParameterHints({
      text: 'DIODE SS34 3A 40V',
      patterns: [{ name: '分立式电流标准化', pattern: '\\b(\\d+(?:\\.\\d+)?A)\\b' }],
    })
    expect(hints.current).toBe('3A')
  })

  it('skips invalid regex and keeps builtin extraction intact', () => {
    const hints = extractParameterHints({
      text: '10K ±1%',
      patterns: [
        { name: '电阻阻值标准化', pattern: '([unclosed' },
        { name: '电阻公差标准化', pattern: '(±\\s*(\\d+)%?)' },
      ],
    })
    expect(hints.resistance).toBe('10000.000000R') // 非法算子被跳过，内置提取不受影响
    expect(hints.tolerance).toBe('F')
  })

  it('threads parameterPatterns through normalize options', () => {
    const [record] = normalize(
      [
        {
          rowNo: 2,
          raw: { 位号: 'C5', 类别: '电容', 性能参数: 'MLCC C2N2X7R 0805' },
        },
      ],
      { parameterPatterns: [{ name: '电容容量标准化', pattern: '(\\d[NPUu]\\d)' }] },
    )
    expect(record.normalized.normalizedData.parameterHints?.capacitance).toBe('0.002200000uf')
  })

  it('parses engineering notation capacitance directly (2N2 / 4U7)', () => {
    expect(extractParameterHints({ text: 'CAP 2N2 X7R' }).capacitance).toBe('0.002200000uf')
    expect(extractParameterHints({ text: 'CAP 4U7 25V' }).capacitance).toBe('4.700000000uf')
  })

  it('parses engineering notation voltage (3V3 / 5V0) without breaking explicit units', () => {
    expect(extractParameterHints({ text: 'MCU 3V3 LDO' }).voltage).toBe('3.3000VDC')
    expect(extractParameterHints({ text: 'CAP 5V0 X5R' }).voltage).toBe('5.0000VDC')
    expect(extractParameterHints({ text: 'CAP 100nF 50V X7R' }).voltage).toBe('50.0000VDC')
    // 交流耐压如实归 VAC（原先一律归成 VDC）
    expect(extractParameterHints({ text: 'AC 220V input' }).voltage).toBe('220.0000VAC')
  })
})

// Headless API 的异步 JSON 转化：外部系统给的标准化字段要先变成内置列头认得的记录，
// 之后与 Excel 走同一条 normalize / validate。字段对不上时不会报错、只会悄悄丢字段，所以逐个字段断言读回来的值
describe('bom importer: structured JSON rows', () => {
  it('feeds normalize/validate with the same result as an Excel row: fields, parameter hints, category, validation', () => {
    const records = fromJsonRows([
      { rowNo: 7, refdes: 'C1,C2', customerPartNumber: 'ACME-CAP-100N', manufacturerPN: 'GRM188R71C104KAALD', description: '贴片电容 100nF 16V', packageRaw: '0603', qty: 2, layer: 'Top', externalLineId: '501' },
      { description: '' },
    ])
    expect(records.map((record) => record.rowNo)).toEqual([7, 2])
    // 七个字段的列头名逐个钉死：normalize 认列头时除了内置列表还有正则兜底，列头改错了多半「读得到但走了兜底」
    // （层这一列没有兜底，改错了直接丢），所以这里对整份原始行断言，不留兜底蒙混过去的余地
    expect(records[0].raw).toEqual({
      RefDes: 'C1,C2',
      CustomerPN: 'ACME-CAP-100N',
      MPN: 'GRM188R71C104KAALD',
      Description: '贴片电容 100nF 16V',
      Package: '0603',
      Qty: 2,
      Layer: 'Top',
      externalLineId: '501',
    })

    const validated = validate(normalize(records))
    const [first, second] = validated
    expect(first.normalized).toMatchObject({
      refdes: 'C1,C2',
      customerPartNumber: 'ACME-CAP-100N',
      manufacturerPN: 'GRM188R71C104KAALD',
      manufacturerPNs: ['GRM188R71C104KAALD'],
      description: '贴片电容 100nF 16V',
      packageRaw: '0603',
      qty: 2,
      layer: 'Top',
    })
    // 类别按位号前缀推断、参数从描述里提取：与 Excel 行一样走内置提取
    expect(first.normalized.normalizedData).toMatchObject({ category: '电容类', designatorPrefix: 'C' })
    expect(first.normalized.normalizedData.parameterHints).toMatchObject({ package: '0603' })
    expect(first.dedupeKey).toBe('C1,C2|ACME-CAP-100N|GRM188R71C104KAALD|贴片电容 100nF 16V')
    expect(first.validationErrors).toEqual([])
    // 三个可匹配字段都没有的行进暂存时是无效行，不会进正式表
    expect(second.validationErrors.map((issue) => issue.rowNo)).toEqual([2])
  })

  it('keeps a customer part number out of the manufacturer PN column', () => {
    const [record] = normalize(fromJsonRows([{ customerPartNumber: 'ACME-1001', description: '电阻 10K' }]))
    expect(record.normalized.customerPartNumber).toBe('ACME-1001')
    expect(record.normalized.manufacturerPN).toBeUndefined()
    expect(record.normalized.manufacturerPNs).toEqual([])
  })

  it('reads parameters from the description just like an Excel row', () => {
    const [record] = normalize(fromJsonRows([{ refdes: 'R12', description: '贴片电阻 10K ±1% 1/10W 0603' }]))
    expect(record.normalized.normalizedData.category).toBe('电阻类')
    expect(record.normalized.normalizedData.parameterHints).toMatchObject({ resistance: '10000.000000R', tolerance: 'F' })
  })
})

// 料号、描述、客户编码、封装这些文字格里写「/」「无」「N/A」的，是「这一格没有内容」，不是内容本身。
// 示例数据包用它避免空格子被当成合并单元格往下填，结果「/」被当成料号去找，未匹配原因也跟着报成「料号不在物料库」
describe('bom importer: placeholder cells', () => {
  it.each(['/', '//', '无', 'N/A', 'n/a', '-', 'TBD', '待定'])('料号格写 %s：这一行没有料号', (pn) => {
    const [record] = normalize([{ rowNo: 2, raw: { 位号: 'R1', 描述: '贴片电阻 10K 0603', PN: pn } }])
    expect(record.normalized.manufacturerPN).toBeUndefined()
    expect(record.normalized.manufacturerPNs).toEqual([])
  })

  it('一格里有几个料号时只跳过占位的那个', () => {
    const [record] = normalize([{ rowNo: 2, raw: { 位号: 'R1', PN: 'RC0603FR-0710KL, /, RC0603FR-0720KL; 无' } }])
    expect(record.normalized.manufacturerPNs).toEqual(['RC0603FR-0710KL', 'RC0603FR-0720KL'])
  })

  it('结构化料号文本里的占位写法同样跳过', () => {
    const [record] = normalize([
      { rowNo: 2, raw: { 位号: 'R1', 厂商PN列: '{"PN":"RC0603FR-0710KL","备选PN":"/"}' } },
    ])
    expect(record.normalized.manufacturerPNs).toEqual(['RC0603FR-0710KL'])
  })

  it('描述、类别、封装、客户编码、制造商里的占位写法按没有填处理', () => {
    const [record] = normalize([
      { rowNo: 2, raw: { 位号: 'R1', 描述: '无', 类别: '/', 封装: '-', 客户编码: 'N/A', 制造商: '/', PN: 'RC0603FR-0710KL' } },
    ])
    expect(record.normalized).toMatchObject({
      description: undefined,
      packageRaw: undefined,
      customerPartNumber: undefined,
      manufacturer: undefined,
    })
    // 类别格是占位符：不把「/」当成类别，照常按位号推断
    expect(record.normalized.normalizedData.category).toBe('电阻类')
  })

  it('带斜杠、带「无」字的描述不是占位符，照旧读出来', () => {
    const [record] = normalize([
      { rowNo: 2, raw: { 位号: 'R1', 描述: '贴片电阻 10K/1% 1/16W', 类别: '贴片电阻', 客户编码: '无极性电容-01' } },
    ])
    expect(record.normalized.description).toBe('贴片电阻 10K/1% 1/16W')
    expect(record.normalized.customerPartNumber).toBe('无极性电容-01')
    expect(record.normalized.normalizedData.category).toBe('贴片电阻')
  })

  it('封装格的占位写法不会变成封装词元', () => {
    expect(extractParameterHints({ packageRaw: '/' }).package).toBeUndefined()
    expect(extractParameterHints({ packageRaw: '无' }).package).toBeUndefined()
    expect(extractParameterHints({ packageRaw: '0603' }).package).toBe('0603')
  })
})

// 类别推断：类别列有值就用它；没有时认得的位号前缀直接定类别；都没有才看描述。
// 描述里的拉丁文关键词按整词匹配，写明的器件种类优先于单位
describe('bom importer: category inference', () => {
  const categoryOf = (raw: Record<string, unknown>) => normalize([{ rowNo: 2, raw }])[0].normalized.normalizedData.category

  it('类别列有值就用它，位号和描述都不再参与', () => {
    expect(categoryOf({ 位号: 'R1', 描述: '贴片电阻 10K', 类别: 'Custom' })).toBe('Custom')
  })

  it('认得的位号前缀直接定类别，不被描述带偏', () => {
    // 以前把位号和描述拼起来做子串匹配：J3 的 Micro-B 里有 ic，被当成集成电路
    expect(categoryOf({ 位号: 'J3', 描述: 'USB Micro-B' })).toBe('连接器')
    expect(categoryOf({ 位号: 'P1', 描述: 'Header 2x5 2.54mm' })).toBe('连接器')
    // 磁珠的阻抗写着 60Ω：类别由位号定，不看单位
    expect(categoryOf({ 位号: 'FB1', 描述: 'Ferrite bead 60Ω@100MHz 0603' })).toBe('电感类')
    expect(categoryOf({ 位号: 'L2', 描述: '功率电感 4.7uH DCR 0.1Ω' })).toBe('电感类')
    expect(categoryOf({ 位号: 'C1', 描述: 'MLCC 100nF 25V' })).toBe('电容类')
    expect(categoryOf({ 位号: 'R23', 描述: 'Chip resistor 10kΩ ±1%' })).toBe('电阻类')
    expect(categoryOf({ 位号: 'D4', 描述: 'Schottky diode 40V 3A' })).toBe('分立式')
    expect(categoryOf({ 位号: 'LED5', 描述: 'Green LED 0603' })).toBe('分立式')
    expect(categoryOf({ 位号: 'Q4', 描述: 'NMOS 30V' })).toBe('分立式')
    expect(categoryOf({ 位号: 'U8', 描述: 'LDO 3.3V SOT-23-3' })).toBe('集成电路')
    // 描述里写着「内置电阻」的三极管、稳压器，不会因为这两个字被当成电阻
    expect(categoryOf({ 位号: 'Q3', 描述: 'ROHM\\NPN SOT-416FL 0.1A/50V DTC043EEB_内置电阻R1=R2=4K7' })).toBe('分立式')
    expect(categoryOf({ 位号: 'U1', 描述: 'MPS\\IC SOIC-8 EP 内置电阻R1=2K2,R2=10K' })).toBe('集成电路')
  })

  it('排阻的位号前缀（RN、RA、RR）也算电阻：描述里常常没有「电阻」两个字', () => {
    expect(categoryOf({ 位号: 'RR1,RR2,RR3', 描述: 'ROHM\\RN 0603 4*100R J 1/16W_MNR14E0APJ101' })).toBe('电阻类')
    expect(categoryOf({ 位号: 'RN2', 描述: '4x 10kΩ ±1%' })).toBe('电阻类')
    // 没有位号时，制造商名 ROHM 里的 ohm 不再被当成单位（以前是子串匹配）
    expect(categoryOf({ 描述: 'ROHM\\RN 0603 4*100R J 1/16W' })).toBeUndefined()
  })

  it('没有位号时看描述：写明的种类优先于单位', () => {
    // 磁珠的阻抗写成 60Ω、功率电感的直流电阻写成 0.1Ω：先看种类，就不会因为带 Ω 被当成电阻
    expect(categoryOf({ 描述: 'Ferrite bead 60Ω@100MHz 0603' })).toBe('电感类')
    expect(categoryOf({ 描述: 'Chip inductor 4.7uH 0.1Ω' })).toBe('电感类')
    expect(categoryOf({ 描述: 'Chip resistor 10kΩ ±1%' })).toBe('电阻类')
    expect(categoryOf({ 描述: '贴片电容 100nF 25V' })).toBe('电容类')
    expect(categoryOf({ 描述: 'Schottky diode 40V' })).toBe('分立式')
    expect(categoryOf({ 描述: '逻辑集成电路 74HC04' })).toBe('集成电路')
    expect(categoryOf({ 描述: '排针连接器 2.54mm' })).toBe('连接器')
  })

  it('没有位号、描述只写了单位时按单位归到阻容感', () => {
    expect(categoryOf({ 描述: '10uF 25V X5R' })).toBe('电容类')
    expect(categoryOf({ 描述: '4.7uH ±20%' })).toBe('电感类')
    expect(categoryOf({ 描述: '60Ω 1%' })).toBe('电阻类')
    expect(categoryOf({ 描述: '33 ohm 1/4W' })).toBe('电阻类')
  })

  it('拉丁文关键词按整词匹配：MHz 里的 mh、Micro 里的 ic、Sealed 里的 led 不再误判', () => {
    // 以前是子串匹配：8MHz 命中 mh（电感）
    expect(categoryOf({ 描述: 'Crystal 8MHz 20pF 0603' })).toBeUndefined()
    expect(categoryOf({ 描述: '晶振 16MHz' })).toBeUndefined()
    expect(categoryOf({ 描述: 'Oscillator 24MHz 3.3V' })).toBeUndefined()
    expect(categoryOf({ 描述: 'Sealed tactile switch 6x6mm' })).toBeUndefined()
    expect(categoryOf({ 描述: 'SMD 24MHz' })).toBeUndefined()
    expect(categoryOf({ 描述: 'Thermal pad 20x20mm' })).toBeUndefined()
  })

  it('整词的关键词照常认，前后挨着数字也算', () => {
    expect(categoryOf({ 描述: 'NMOS 30V 60A' })).toBe('分立式')
    expect(categoryOf({ 描述: 'P-MOS -20V' })).toBe('分立式')
    expect(categoryOf({ 描述: 'MOSFET N-ch 100V' })).toBe('分立式')
    expect(categoryOf({ 描述: 'MCU STM32F103' })).toBe('集成电路')
    expect(categoryOf({ 描述: '贴片IC LDO' })).toBe('集成电路')
    expect(categoryOf({ 描述: 'IC, LDO, SOT-23-5' })).toBe('集成电路')
    expect(categoryOf({ 描述: 'Capacitor 2nF' })).toBe('电容类')
    expect(categoryOf({ 描述: 'Inductor, 4.7µH' })).toBe('电感类')
    expect(categoryOf({ 描述: 'Ferrite Bead' })).toBe('电感类')
    expect(categoryOf({ 描述: 'LED, green, 0603' })).toBe('分立式')
  })
})
