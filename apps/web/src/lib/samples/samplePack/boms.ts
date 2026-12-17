import { findBead, findCapacitor, findInductor, findResistor, findZeroOhm, formatOhms } from './fiction'
import type { MaterialSpec } from './fiction'

// 五份虚构的客户 BOM：内容在代码里定义，workbooks.ts 把它们写成工作簿。
// 每一行都标了预期的匹配结果（BomExpect），生成器按它自检，用例也按它核对：
//   pn       写了料号，靠料号精确匹配
//   param    不写料号，靠封装、阻容感、公差、电压、功率这些参数匹配；relaxed、minimal 是参数匹配的后两档（见 parameters.ts）
//   rule     没有可比较的参数，靠描述里的器件关键词回退
//   none     物料库里没有（结构件、库里没有的料号、参数不够或对不上的行），留给人工处理
//
// 工作表的两种形态，对应客户的两种常见格式：
//   带料号列的表：每一行都写了料号，或者在不写料号的格子里写「/」；
//   不带料号列的表：整张表只写参数（结构件单独一张工作表，没有料号列）。
// 导入器把空格子当成合并单元格、往下填上一行的值，所以表里不留空格子。
export type BomExpect = 'pn' | 'param' | 'relaxed' | 'minimal' | 'rule' | 'none'

export type BomLine = {
  refdes: string
  qty: number
  description: string
  expect: BomExpect
  // 这一行要匹配到的物料；none 行与有多个候选的 rule 行不写
  item?: MaterialSpec
  // 写进料号列的料号。不给时：pn 行写物料的料号，其余行不写
  pns?: string[]
  // 封装列的取值：给了就用它；不然写 item 的封装
  package?: string
  withPackage?: boolean
  note?: string
  // 其余各列的固定内容（材料、表面处理）
  cells?: Record<string, SheetCell>
}

export type BomRoles = {
  refdes: string
  qty: string
  description: string
  // 料号列：一个格子一个料号的只有一列；一个单元格里写多个料号的客户有两列（PN1、PN2）；没有料号列的表是空数组
  pn: string[]
  package?: string
  customerPN?: string
  manufacturer?: string
  note?: string
  // 行号之类的其余列 → 取值
  extra?: Record<string, (line: BomLine, index: number) => string | number | undefined>
}

export type BomSheet = {
  sheetName: string
  // 表头上方合并成一行的标题（没有就不写）
  caption?: string
  headers: string[]
  // 各列的角色 → 表头。生成器自检与用例按它读位号、数量、描述、料号、封装
  roles: BomRoles
  lines: BomLine[]
}

export type BomSample = {
  file: string
  customer: string
  // 客户料号 = 前缀-序号（客户自己的编号，与本公司的物料编码无关）
  customerPNPrefix: string
  // 导入器先读「客户BOM」这一张，再按工作簿里的顺序读其余的
  sheets: BomSheet[]
}

export type SheetCell = string | number | undefined
export type SheetRow = Record<string, SheetCell>

// 示例 BOM 里「这一格不适用」的写法（客户表格里常见的写法）
export const NOT_APPLICABLE = '/'

// 客户描述的写法：ExampleWorks、Lakeshore 写中文，Fernwood 的 AVL 是英文。
// 不带料号的行，客户通常把「±」省掉、也不写功率
type Style = {
  resistor: (ohms: number, pkg: string, tolerance: '±1%' | '±5%') => string
  zeroOhm: (pkg: string) => string
  capacitor: (item: MaterialSpec) => string
  inductor: (item: MaterialSpec) => string
  powerInductor: (item: MaterialSpec) => string
  bead: (item: MaterialSpec) => string
  other: (item: MaterialSpec) => string
}

const zh: Style = {
  resistor: (ohms, pkg, tolerance) => `贴片电阻 ${formatOhms(ohms)} ${tolerance === '±5%' ? '±5%' : '1%'} ${pkg}`,
  zeroOhm: (pkg) => `零欧电阻 0Ω ${pkg}`,
  capacitor: (item) => item.name,
  inductor: (item) => item.name,
  powerInductor: (item) => item.name,
  bead: (item) => item.name,
  other: (item) => item.name,
}

// 英文描述里不写 MHz 与单独的字母（N 沟道、D 类）：会被参数提取或类别推断误读
const ENGLISH_NAMES: Record<string, string> = {
  'AWD-4148S': 'Switching Diode 100V 200mA SOD-123',
  'AWD-S340A': 'Schottky Diode 40V 3A SMA',
  'AWD-S560C': 'Schottky Diode 60V 5A SMC',
  'AWD-S210A': 'Schottky Diode 100V 2A SMA',
  'AWD-4007S': 'Rectifier Diode 1000V 1A SMA',
  'AWD-F210A': 'Fast Recovery Diode 100V 2A SMA',
  'AWT-5V0AS': 'TVS Diode 5V Uni SOD-123',
  'AWT-12ACA': 'TVS Diode 12V Bi-dir SMA',
  'AWT-3904S': 'NPN Transistor 40V 200mA SOT-23',
  'AWT-3906S': 'PNP Transistor 40V 200mA SOT-23',
  'AWM-7002S': 'MOSFET 60V 300mA SOT-23',
  'AWM-3205S': 'MOSFET 30V 5A SOT-23',
  'LOR-0603-RD': 'LED Red 0603',
  'LOR-0603-GN': 'LED Green 0603',
  'VMC-64K0L': 'MCU 32-bit 64KB Flash LQFP48',
  'VMC-32K0Q': 'MCU 32-bit 32KB Flash QFN32',
  'VMI-2241D': 'Op Amp Dual RRIO SOP-8',
  'VML-3R3A': 'LDO Regulator 3.3V 1A SOT-223',
  'VMB-2500': 'Voltage Reference 2.5V SOT-23',
  'VPM-2403S': 'DC-DC Buck 4.5-40V 3A SOP-8',
  'VGL-1404S': 'Hex Inverter SOP-14',
  'VGL-2405T': 'Logic Level Shifter SOT-23-6',
  'VME-2KBS': 'EEPROM 2Kbit I2C SOP-8',
  'VME-8MFS': 'Serial Flash 8Mbit SOP-8',
  'VNI-2051S': 'CAN Transceiver SOP-8',
  'VNI-4850S': 'RS-485 Transceiver SOP-8',
  'VDI-8833T': 'Stepper Motor Driver TSSOP16',
  'VAU-8003S': 'Audio Amplifier 3W SOP-8',
  'LOC-357S': 'Optocoupler SOP-4',
  'QZC-3225-08': 'Crystal 8MHz 3225',
  'QZC-2012-32': 'Crystal 32.768kHz 2012',
  'PCN-254-1X04': 'Pin Header 2.54mm 1x4',
  'PCN-254-2X05': 'Pin Header 2.54mm 2x5',
  'PCF-254-2X05': 'Female Header 2.54mm 2x5',
  'PCU-CC16': 'USB TypeC Receptacle 16Pin',
  'PTM-508-02': 'Terminal Block 5.08mm 2Pin 300V 15A',
  'PFC-05-08': 'FPC Connector 0.5mm 8Pin',
  'PBT-CR2032': 'Battery Holder CR2032',
  'PSW-3420': 'Tact Switch 3x4x2mm',
  'PDS-254-4B': 'DIP Switch 2.54mm 4-Bit',
  'PFT-0050': 'PTC Fuse 0.5A 60V 1206',
  'PBZ-9055': 'Buzzer 3.3V 9x5.5mm',
}

// 英文描述里不带 Ω：1000 以下写成 470R，以上写 10k、1M（只写一个 470 提取不出阻值）
const englishOhms = (ohms: number) => {
  const text = formatOhms(ohms).replace('Ω', '')
  return ohms < 1000 ? `${text}R` : text
}

const en: Style = {
  resistor: (ohms, pkg, tolerance) => `Chip Resistor ${englishOhms(ohms)} ${tolerance === '±5%' ? '5%' : '1%'} ${pkg}`,
  zeroOhm: (pkg) => `Zero-Ohm Resistor 0R ${pkg}`,
  capacitor: (item) => item.name.replace('贴片电容', 'MLCC'),
  inductor: (item) => item.name.replace('贴片电感', 'Inductor').replace('±', ''),
  powerInductor: (item) => item.name.replace('功率电感', 'Power Inductor').replace('±', ''),
  bead: (item) => item.name.replace('磁珠', 'Ferrite Bead'),
  other: (item) => ENGLISH_NAMES[item.manufacturerPN] ?? item.name,
}

const mustItem = (item: MaterialSpec | undefined, what: string) => {
  if (!item) throw new Error(`BOM 里引用了物料目录里没有的料：${what}`)
  return item
}

// 造 BOM 行的小工具：阻容感按数值与封装取物料，描述按客户的写法生成
class Tools {
  constructor(
    private catalog: MaterialSpec[],
    private style: Style,
  ) {}

  // 按料号取物料
  item(manufacturerPN: string): MaterialSpec {
    return mustItem(this.catalog.find((entry) => entry.manufacturerPN === manufacturerPN), manufacturerPN)
  }

  resistor(refdes: string, qty: number, ohms: number, pkg: string, options: { tolerance?: '±1%' | '±5%'; param?: boolean } = {}): BomLine {
    const tolerance = options.tolerance ?? '±1%'
    const item = findResistor(this.catalog, ohms, pkg, tolerance)
    return { refdes, qty, description: this.style.resistor(ohms, pkg, tolerance), item, expect: options.param ? 'param' : 'pn' }
  }

  // 只写参数、公差却与物料库里的料不一致（库里只有 1% 的值，客户写了 ±5%）：去掉公差那一档才找得到
  resistorLooseTolerance(refdes: string, qty: number, ohms: number, pkg: string): BomLine {
    const item = findResistor(this.catalog, ohms, pkg, '±1%')
    return { refdes, qty, description: this.style.resistor(ohms, pkg, '±5%'), item, expect: 'relaxed' }
  }

  zeroOhm(refdes: string, qty: number, pkg: string, param = false): BomLine {
    const item = findZeroOhm(this.catalog, pkg)
    return { refdes, qty, description: this.style.zeroOhm(pkg), item, expect: param ? 'param' : 'pn' }
  }

  capacitor(refdes: string, qty: number, microFarads: number, voltage: number, pkg: string, param = false): BomLine {
    const item = findCapacitor(this.catalog, microFarads, voltage, pkg)
    return { refdes, qty, description: this.style.capacitor(item), item, expect: param ? 'param' : 'pn' }
  }

  inductor(refdes: string, qty: number, microHenries: number, pkg: string, param = false): BomLine {
    const item = findInductor(this.catalog, microHenries, pkg)
    return { refdes, qty, description: this.style.inductor(item), item, expect: param ? 'param' : 'pn' }
  }

  powerInductor(refdes: string, qty: number, microHenries: number, param = false): BomLine {
    const item = findInductor(this.catalog, microHenries, '4020')
    return { refdes, qty, description: this.style.powerInductor(item), item, expect: param ? 'param' : 'pn' }
  }

  bead(refdes: string, qty: number, ohms: number, pkg: string, param = false): BomLine {
    const item = findBead(this.catalog, ohms, pkg)
    return { refdes, qty, description: this.style.bead(item), item, expect: param ? 'param' : 'pn' }
  }

  // 料号在物料库里的其余物料
  part(refdes: string, qty: number, manufacturerPN: string, extra: Pick<BomLine, 'note'> = {}): BomLine {
    const item = this.item(manufacturerPN)
    return { refdes, qty, description: this.style.other(item), item, expect: 'pn', ...extra }
  }

  // 不写料号、按给的描述靠参数匹配
  param(refdes: string, qty: number, manufacturerPN: string, description: string, extra: Pick<BomLine, 'note'> = {}): BomLine {
    return { refdes, qty, description, item: this.item(manufacturerPN), expect: 'param', ...extra }
  }

  // 不写料号，靠描述里的器件关键词回退
  rule(refdes: string, qty: number, description: string, manufacturerPN?: string): BomLine {
    return { refdes, qty, description, item: manufacturerPN ? this.item(manufacturerPN) : undefined, expect: 'rule' }
  }

  // 物料库里没有的行：结构件、还没选型的料，或者料号库里还没有（给了 pns）
  none(refdes: string, qty: number, description: string, extra: Pick<BomLine, 'pns' | 'note' | 'package'> = {}): BomLine {
    return { refdes, qty, description, expect: 'none', ...extra }
  }

  // 物料库里有这只料，这一行只有名称、没有料号（不带料号列的表里的 IC）：名称里带着封装和电压，参数够，靠参数匹配
  paramByName(refdes: string, qty: number, manufacturerPN: string, extra: Pick<BomLine, 'note'> = {}): BomLine {
    const item = this.item(manufacturerPN)
    return { refdes, qty, description: this.style.other(item), item, expect: 'param', ...extra }
  }

  // 物料库里有这只料，但这一行只有名称、没有料号：名称里除了封装没有别的参数，匹配不上
  noneByName(refdes: string, qty: number, manufacturerPN: string, extra: Pick<BomLine, 'note'> = {}): BomLine {
    const item = this.item(manufacturerPN)
    return { refdes, qty, description: this.style.other(item), item, expect: 'none', ...extra }
  }
}

// 一张工作表写成表格的行：各列按 roles 映射到表头。startIndex 是这张表第一行的序号（客户料号按它编）
export const sampleRows = (sample: BomSample, sheet: BomSheet, startIndex = 0): SheetRow[] =>
  sheet.lines.map((line, offset) => {
    const index = startIndex + offset
    const { roles } = sheet
    // 没有内容的格子写「/」而不留空：导入器把空格子当成合并单元格，往下填上一行的值
    // （留空的料号会继承上一行的料号，只写参数的行就不再是只写参数了）
    const row: SheetRow = { [roles.refdes]: line.refdes, [roles.qty]: line.qty, [roles.description]: line.description }
    const pns = line.pns ?? (line.expect === 'pn' && line.item ? [line.item.manufacturerPN] : [])
    roles.pn.forEach((header, column) => {
      row[header] = pns[column] ?? NOT_APPLICABLE
    })
    if (roles.package) {
      row[roles.package] = (line.package ?? (line.item && line.withPackage !== false ? line.package ?? line.item.package : '')) || NOT_APPLICABLE
    }
    if (roles.customerPN) row[roles.customerPN] = line.item ? `${sample.customerPNPrefix}-${1001 + index}` : NOT_APPLICABLE
    if (roles.manufacturer) row[roles.manufacturer] = line.item?.manufacturer ?? NOT_APPLICABLE
    if (roles.note) row[roles.note] = line.note ?? NOT_APPLICABLE
    for (const [header, read] of Object.entries(roles.extra ?? {})) row[header] = read(line, index)
    for (const [header, value] of Object.entries(line.cells ?? {})) row[header] = value
    return row
  })

// 结构件那一行：描述加材料、表面处理
const hardware = (headers: { material: string; finish: string; note?: string }) => (refdes: string, qty: number, description: string, material: string, finish: string, note?: string): BomLine => ({
  refdes,
  qty,
  description,
  expect: 'none',
  note,
  cells: { [headers.material]: material, [headers.finish]: finish },
})

const ZH_HARDWARE = { material: '材料', finish: '表面处理', note: '备注' }

// ExampleWorks 的控制板（第三版）：最常见的一套表头，带料号。只写参数的阻容在料号格子里写「/」；
// 结构件单独一张工作表。库中还没有的料号只有一只排针
const controlBoard = (catalog: MaterialSpec[]): BomSample => {
  const t = new Tools(catalog, zh)
  const mp = hardware(ZH_HARDWARE)
  return {
    file: 'ExampleWorks_ControlBoard_R03.xlsx',
    customer: 'ExampleWorks',
    customerPNPrefix: 'EW',
    sheets: [
      {
        sheetName: '客户BOM',
        headers: ['位号', '数量', '客户料号', '性能参数', '厂商PN列', '客户封装', '备注'],
        roles: { refdes: '位号', qty: '数量', customerPN: '客户料号', description: '性能参数', pn: ['厂商PN列'], package: '客户封装', note: '备注' },
        lines: [
          t.resistor('R1', 4, 10000, '0603'),
          t.resistor('R2', 4, 10000, '0603', { param: true }),
          t.resistor('R3', 2, 4700, '0603'),
          t.resistor('R4', 2, 4700, '0603'),
          t.resistor('R5', 2, 1000, '0603', { param: true }),
          t.resistor('R6', 2, 1000, '0603'),
          t.resistor('R7', 1, 100, '0603'),
          t.resistor('R8', 2, 22, '0603'),
          t.zeroOhm('R9', 2, '0603'),
          t.zeroOhm('R10', 1, '0603', true),
          t.resistor('R11', 2, 470, '0603'),
          t.resistor('R12', 2, 470, '0603', { param: true }),
          t.resistor('R13', 1, 2200, '0603'),
          t.resistor('R14', 1, 2200, '0603'),
          t.resistor('R15', 2, 10000, '0402'),
          t.resistor('R16', 2, 10000, '0402', { param: true }),
          t.resistor('R17', 1, 100000, '0603'),
          t.resistor('R18', 1, 100000, '0603'),
          t.resistor('R19', 1, 1_000_000, '0603'),
          t.resistor('R20', 2, 33, '0805'),
          t.resistor('R21', 2, 33, '0805', { param: true }),
          t.resistor('R22', 3, 10, '1206'),
          t.resistor('R23', 3, 10, '1206', { param: true }),
          t.resistor('R24', 1, 15, '0805', { tolerance: '±5%' }),
          t.resistor('R25', 1, 15, '0805', { tolerance: '±5%', param: true }),
          t.resistor('R26', 2, 150, '0805', { tolerance: '±5%' }),
          t.resistor('R27', 2, 150, '0805', { tolerance: '±5%', param: true }),
          t.resistor('R28', 2, 1000, '0805', { param: true }),

          t.capacitor('C1', 2, 0.1, 50, '0603'),
          t.capacitor('C2', 2, 0.1, 50, '0603'),
          t.capacitor('C3', 2, 0.1, 50, '0603', true),
          t.param('C4', 2, 'KPC-0603-104-X7R-50-K', '贴片电容 0.1uF 50V 0603'),
          t.capacitor('C5', 2, 10, 10, '0805'),
          t.capacitor('C6', 1, 10, 10, '0805', true),
          t.capacitor('C7', 1, 1, 25, '0603'),
          t.capacitor('C8', 1, 1, 25, '0603'),
          t.capacitor('C9', 1, 0.047, 50, '0603'),
          t.capacitor('C10', 1, 0.047, 50, '0603', true),
          t.capacitor('C11', 1, 0.0001, 50, '0402'),
          t.capacitor('C12', 1, 0.0001, 50, '0402', true),
          t.capacitor('C13', 1, 0.001, 50, '0603'),
          t.capacitor('C14', 1, 0.0047, 50, '0603', true),
          t.capacitor('C15', 2, 0.01, 50, '0402'),
          t.capacitor('C16', 2, 0.01, 50, '0402', true),
          t.capacitor('C17', 1, 2.2, 16, '0805'),
          t.capacitor('C18', 1, 4.7, 16, '0805', true),
          t.capacitor('C19', 1, 47, 10, '1206'),
          t.capacitor('C20', 1, 0.00022, 50, '0603'),

          t.inductor('L1', 1, 10, '0603'),
          t.inductor('L2', 1, 10, '0603', true),
          t.inductor('L3', 1, 22, '0805'),
          t.bead('FB1', 1, 600, '0603'),
          t.bead('FB2', 1, 600, '0603', true),
          t.bead('FB3', 1, 120, '0805'),

          t.part('D1', 2, 'AWD-4148S'),
          t.part('D2', 1, 'AWD-S340A'),
          t.part('D3', 1, 'AWZ-5V1S'),
          t.part('D4', 1, 'AWT-5V0AS'),
          t.part('D5', 1, 'AWD-F210A'),
          t.part('LED1', 1, 'LOR-0603-RD', { note: '电源指示' }),
          t.part('LED2', 1, 'LOR-0603-GN', { note: '运行指示' }),
          t.part('LED3', 1, 'LOR-0805-WT'),
          t.part('LED4', 1, 'LOR-0805-RD'),
          t.part('Q1', 1, 'AWT-3904S'),
          t.part('Q2', 1, 'AWT-3906S'),
          t.part('Q3', 2, 'AWM-7002S'),
          t.part('Q4', 1, 'AWM-3205S'),

          t.part('U1', 1, 'VMC-64K0L'),
          t.part('U2', 1, 'VMI-2241D'),
          t.part('U3', 1, 'VML-3R3A'),
          t.part('U4', 1, 'VML-1R8H'),
          t.part('U5', 1, 'VME-2KBS'),
          t.part('U6', 1, 'VNI-2051S'),
          t.part('U7', 1, 'VNI-4850S'),
          t.part('U8', 1, 'VPM-2403S'),
          t.part('U9', 1, 'VDI-2102S', { note: '新引进的料' }),
          t.part('U10', 1, 'VGL-1404S'),
          t.part('U11', 1, 'LOC-357S'),
          t.part('U12', 1, 'VAU-8003S', { note: '新引进的料' }),
          t.part('Y1', 1, 'QZC-3225-08'),
          t.part('Y2', 1, 'QZC-2012-32'),

          t.part('J1', 1, 'PCN-254-2X05'),
          t.part('J2', 1, 'PCU-CC16'),
          t.part('J3', 1, 'PTM-508-02'),
          t.part('J4', 1, 'PCN-254-1X04'),
          t.part('J5', 1, 'PFC-05-08'),
          t.part('J6', 1, 'PBT-CR2032'),
          // 别家的排针：料号与物料库里的都不像，模糊匹配也给不出候选
          t.none('J7', 2, '排针 2.54mm 1x6 直插', { pns: ['HDR-254-1X06'], package: '2.54mm-1x6', note: '新增的调试口，库里还没有' }),
        ],
      },
      {
        sheetName: '结构件',
        headers: ['位号', '数量', '描述', '材料', '表面处理', '备注'],
        roles: { refdes: '位号', qty: '数量', description: '描述', pn: [], note: '备注' },
        // 结构件：物料库里没有，留给人工处理
        lines: [
          mp('MP1', 4, '螺钉 十字槽盘头 M3x6', '不锈钢 304', '钝化'),
          mp('MP2', 4, '螺母 尼龙 锁紧 M3', '尼龙', '/'),
          mp('MP3', 1, '散热片 铝 20x20x10mm', '铝 6063', '阳极氧化 黑色'),
          mp('MP4', 2, '支架 塑胶 显示屏', 'ABS', '/'),
          mp('MP5', 2, '垫片 硅胶 10x10x2mm', '硅胶', '/'),
          mp('MP6', 1, '标签 资产标签 30x15mm', 'PET', '/', '印刷资产编号'),
        ],
      },
    ],
  }
}

// ExampleWorks 的电源板：客户没有给料号，整张表只有参数。阻容感靠参数对得上；
// 二极管、三极管靠封装加电压能分出大部分（分不出的留在复核里）；IC 里名称带了封装与电压的对得上，
// 名称里只有封装的参数不够，要对的人补料号；连接器都对不上
const powerBoard = (catalog: MaterialSpec[]): BomSample => {
  const t = new Tools(catalog, zh)
  const p = { param: true } as const
  return {
    file: 'ExampleWorks_PowerBoard_R01.xlsx',
    customer: 'ExampleWorks',
    customerPNPrefix: 'EW',
    sheets: [
      {
        sheetName: '客户BOM',
        headers: ['位号', '数量', '性能参数', '客户封装', '备注'],
        roles: { refdes: '位号', qty: '数量', description: '性能参数', pn: [], package: '客户封装', note: '备注' },
        lines: [
          t.resistor('R1', 2, 100000, '0603', p),
          t.resistor('R2', 2, 100000, '0603', p),
          t.resistor('R3', 4, 10000, '0603', p),
          t.resistor('R4', 4, 10000, '0603', p),
          t.resistor('R5', 2, 1000, '0603', p),
          t.resistor('R6', 2, 1000, '0603', p),
          t.resistorLooseTolerance('R7', 1, 4700, '0603'),
          t.resistor('R8', 1, 10, '1206', p),
          t.resistor('R9', 1, 10, '1206', p),
          t.resistor('R10', 1, 22, '0805', { tolerance: '±5%', ...p }),
          t.resistor('R11', 1, 22, '0805', { tolerance: '±5%', ...p }),
          t.resistor('R12', 1, 1_000_000, '0805', p),
          t.resistor('R13', 1, 2_200_000, '0603', p),
          t.resistor('R14', 2, 470000, '0603', p),
          t.resistor('R15', 2, 470000, '0603', p),
          t.resistor('R16', 2, 33000, '0603', p),
          t.resistor('R17', 2, 33000, '0603', p),
          t.zeroOhm('R18', 1, '1206', true),

          t.capacitor('C1', 2, 0.1, 50, '0603', true),
          t.capacitor('C2', 2, 0.1, 50, '0603', true),
          t.capacitor('C3', 2, 0.1, 50, '0603', true),
          t.capacitor('C4', 1, 47, 10, '1206', true),
          t.capacitor('C5', 2, 22, 10, '0805', true),
          t.capacitor('C6', 1, 22, 10, '0805', true),
          t.capacitor('C7', 1, 10, 25, '1206', true),
          t.capacitor('C8', 2, 10, 10, '0805', true),
          t.capacitor('C9', 1, 0.001, 50, '0805', true),
          t.capacitor('C10', 1, 0.0022, 50, '0603', true),
          t.capacitor('C11', 1, 0.01, 50, '0805', true),
          t.capacitor('C12', 1, 0.0001, 50, '0603', true),
          t.capacitor('C13', 1, 0.00022, 50, '0603', true),
          t.capacitor('C14', 1, 1, 25, '0805', true),
          t.capacitor('C15', 1, 1, 16, '0402', true),
          t.capacitor('C16', 1, 2.2, 16, '0603', true),
          t.capacitor('C17', 1, 4.7, 16, '1206', true),
          t.capacitor('C18', 1, 0.00047, 50, '0603', true),
          t.none('C19', 2, '贴片电容 100uF 10V X5R 0805', { note: '物料库里没有这个容量' }),
          // 参数齐全、物料库里却没有同一个电压的料。默认的匹配方案不开档位回退（档位查询要导入时手动打开），所以对不上
          t.none('C20', 2, '贴片电容 100nF 25V X7R 1206'),
          t.capacitor('C21', 1, 0.47, 50, '0805', true),
          t.capacitor('C22', 1, 0.0015, 50, '0603', true),

          t.powerInductor('L1', 1, 10, true),
          t.powerInductor('L2', 1, 47, true),
          t.powerInductor('L3', 1, 22, true),
          t.powerInductor('L4', 1, 22, true),
          t.powerInductor('L5', 1, 33, true),
          t.inductor('L6', 1, 4.7, '0805', true),

          t.param('D1', 2, 'AWD-S560C', '肖特基二极管 60V 5A SMC'),
          t.param('D2', 2, 'AWD-S560C', '肖特基二极管 60V 5A SMC'),
          t.param('D3', 1, 'AWD-4007S', '整流二极管 1000V 1A SMA'),
          // 快恢复与肖特基各有一只 100V 2A SMA：封装加电压分不出，留给复核
          t.param('D4', 1, 'AWD-F210A', '快恢复二极管 100V 2A SMA'),
          t.param('D5', 1, 'AWD-4148S', '开关二极管 100V 200mA SOD-123'),
          t.param('D6', 1, 'AWT-12ACA', '瞬态抑制二极管 12V 双向 SMA'),
          t.param('D7', 1, 'AWZ-12AS', '稳压二极管 12V 500mW SOD-123'),
          t.param('D8', 1, 'AWD-S340A', '肖特基二极管 40V 3A SMA'),
          // 两只 MOS 管在物料库里是停产状态：候选里看得到生命周期
          t.param('Q1', 2, 'AWM-1006T', 'MOS管 NMOS 100V 6A TO-252'),
          t.param('Q2', 1, 'AWM-1006T', 'MOS管 NMOS 100V 6A TO-252'),
          t.param('Q3', 1, 'AWM-4012T', 'MOS管 NMOS 40V 12A TO-252'),
          t.param('Q4', 2, 'AWM-3205S', 'MOS管 NMOS 30V 5A SOT-23'),
          // NPN 25V 与 PNP -25V 的电压提示相同：分不出，留给复核
          t.param('Q5', 1, 'AWT-8050S', 'NPN三极管 25V 1.5A SOT-23'),
          t.param('Q6', 1, 'AWT-8550S', 'PNP三极管 -25V -1.5A SOT-23'),

          t.param('U1', 1, 'VPM-2403S', 'DC-DC 降压 4.5-40V输入 3A SOP-8'),
          // 这三只 IC 的名称里带着封装与电压，参数够，按参数对得上库里自己的那只料
          t.paramByName('U2', 1, 'VPM-2802T', { note: '待补料号' }),
          t.paramByName('U3', 1, 'VPM-2402B'),
          t.noneByName('U4', 1, 'VDI-8833T', { note: '新引进的料，待补料号' }),
          t.noneByName('U5', 1, 'VNI-4850S'),
          t.noneByName('U6', 1, 'VMC-08K0T'),
          t.param('U7', 1, 'VMB-2500', '基准电压源 2.5V SOT-23'),
          t.param('U8', 1, 'VML-5R0A', 'LDO 线性稳压 5.0V 1A SOT-223'),
          t.paramByName('U9', 1, 'VML-3R3H', { note: '待补料号' }),
          t.param('U10', 1, 'VML-3R3A', 'LDO 线性稳压 3.3V 1A SOT-223'),

          // 两只自恢复保险丝的封装与电压相同：分不出，留给复核
          t.param('F1', 1, 'PFT-0110', 'PTC自恢复保险丝 1.1A 60V 1206'),
          t.param('F2', 1, 'PFT-0050', 'PTC自恢复保险丝 0.5A 60V 1206'),
          t.param('CN1', 1, 'PTM-508-03', '接线端子 5.08mm 3Pin 300V 15A'),
          t.noneByName('CN2', 1, 'PCN-254-2X10'),
          t.noneByName('CN3', 1, 'PCU-A4'),
          t.noneByName('LED1', 1, 'LOR-0603-BL'),
          t.none('MP1', 4, '螺钉 十字槽盘头 M3x8'),
          t.none('MP2', 4, '铜柱 六角 M3x8'),
          t.none('MP3', 1, '导线 22AWG 红色 100mm'),
          t.none('MP4', 1, '热缩管 3mm 黑色 1米'),
          t.none('MP5', 1, '保险丝座 5x20mm'),
        ],
      },
    ],
  }
}

// Fernwood Instruments 的 AVL：英文表头与英文描述，带行号与备注；线束与铜柱在没有料号列的第二张表里
const fernwoodAvl = (catalog: MaterialSpec[]): BomSample => {
  const t = new Tools(catalog, en)
  const hw = hardware({ material: 'Material', finish: 'Finish' })
  return {
    file: 'Fernwood_MainBoard_AVL_R02.xlsx',
    customer: 'Fernwood Instruments',
    customerPNPrefix: 'FW',
    sheets: [
      {
        sheetName: 'AVL',
        headers: ['Item', 'RefDes', 'Qty', 'Description', 'MPN', 'Mfr', 'Customer P/N', 'Package', 'Notes'],
        roles: {
          refdes: 'RefDes',
          qty: 'Qty',
          description: 'Description',
          pn: ['MPN'],
          package: 'Package',
          customerPN: 'Customer P/N',
          manufacturer: 'Mfr',
          note: 'Notes',
          extra: { Item: (_line, index) => index + 1 },
        },
        lines: [
          t.resistor('R1', 4, 10000, '0603'),
          t.resistor('R2', 4, 10000, '0603'),
          t.resistor('R3', 4, 10000, '0603', { param: true }),
          t.resistor('R4', 2, 4700, '0603'),
          t.resistor('R5', 2, 4700, '0603', { param: true }),
          t.resistor('R6', 2, 1000, '0603'),
          t.resistor('R7', 2, 1000, '0603', { param: true }),
          t.resistor('R8', 1, 100, '0603'),
          t.resistor('R9', 2, 22, '0603'),
          t.zeroOhm('R10', 1, '0603', true),
          t.resistor('R11', 2, 470, '0603', { param: true }),
          t.resistor('R12', 1, 2200, '0603'),
          t.resistor('R13', 1, 2200, '0603'),
          t.resistor('R14', 2, 10000, '0402'),
          t.resistor('R15', 2, 10000, '0402', { param: true }),
          t.resistor('R16', 1, 100000, '0603'),
          t.resistor('R17', 1, 100000, '0603', { param: true }),
          t.resistor('R18', 1, 1_000_000, '0603'),
          t.resistor('R19', 2, 33, '0805'),
          t.resistor('R20', 1, 12, '0805', { tolerance: '±5%' }),
          t.resistor('R21', 2, 150, '0805', { tolerance: '±5%', param: true }),
          t.resistor('R22', 3, 10, '1206'),
          t.resistor('R23', 1, 22, '0805', { tolerance: '±5%', param: true }),
          t.resistor('R24', 1, 470000, '0603'),

          t.capacitor('C1', 2, 0.1, 50, '0603'),
          t.capacitor('C2', 2, 0.1, 50, '0603'),
          t.capacitor('C3', 2, 0.1, 50, '0603', true),
          t.capacitor('C4', 2, 10, 10, '0805'),
          t.capacitor('C5', 1, 10, 10, '0805', true),
          t.capacitor('C6', 1, 1, 25, '0603'),
          t.capacitor('C7', 1, 1, 25, '0603', true),
          t.capacitor('C8', 1, 0.0001, 50, '0402'),
          t.capacitor('C9', 1, 0.0001, 50, '0402', true),
          t.capacitor('C10', 1, 0.001, 50, '0603'),
          t.capacitor('C11', 1, 0.0047, 50, '0603', true),
          t.capacitor('C12', 2, 0.01, 50, '0402'),
          t.capacitor('C13', 1, 2.2, 16, '0805'),
          t.capacitor('C14', 1, 4.7, 16, '0805', true),
          t.capacitor('C15', 1, 47, 10, '1206'),
          t.capacitor('C16', 1, 0.00022, 50, '0603'),
          t.capacitor('C17', 1, 0.00047, 50, '0603'),
          t.capacitor('C18', 1, 0.0022, 50, '0603', true),
          t.capacitor('C19', 2, 0.1, 50, '0402'),
          // 电解电容：物料库里只有贴片电容，这个料号不在库里
          t.none('C20', 1, 'Electrolytic Cap 470uF 35V 10x10.5mm', { pns: ['KEL-475-35'], package: '10x10.5mm', note: 'Not in library yet' }),

          t.inductor('L1', 1, 10, '0603'),
          t.inductor('L2', 1, 10, '0603', true),
          t.inductor('L3', 1, 22, '0805'),
          t.powerInductor('L4', 1, 10),
          t.bead('FB1', 1, 600, '0603'),
          t.bead('FB2', 1, 600, '0603', true),

          t.part('D1', 2, 'AWD-4148S'),
          t.param('D2', 1, 'AWD-S340A', 'Schottky Diode 40V 3A SMA'),
          t.part('D3', 2, 'AWD-S560C'),
          t.part('D4', 1, 'AWZ-5V1S'),
          t.part('D5', 1, 'AWD-4007S'),
          t.param('D6', 1, 'AWT-12ACA', 'TVS Diode 12V Bi-dir SMA'),
          t.part('D7', 1, 'AWT-5V0AS'),
          t.part('LED1', 1, 'LOR-0603-RD', { note: 'Power' }),
          t.part('LED2', 1, 'LOR-0603-GN', { note: 'Status' }),
          t.part('Q1', 1, 'AWT-3904S'),
          t.part('Q2', 1, 'AWT-3906S'),
          // 没有料号、也没有可比较的参数：靠描述里的 NPN 与封装找
          t.rule('Q3', 1, 'NPN Transistor SOT-23'),
          t.part('Q4', 2, 'AWM-3205S'),
          t.param('Q5', 1, 'AWM-7002S', 'MOSFET 60V 300mA SOT-23'),

          t.part('U1', 1, 'VMC-64K0L'),
          t.part('U2', 1, 'VMI-2241D'),
          t.param('U3', 1, 'VML-3R3A', 'LDO Regulator 3.3V 1A SOT-223'),
          t.part('U4', 1, 'VME-2KBS'),
          t.part('U5', 1, 'VNI-2051S'),
          t.part('U6', 1, 'VNI-4850S'),
          t.part('U7', 1, 'VPM-2403S'),
          t.rule('U8', 1, 'Gate Driver SOP-8', 'VDI-2102S'),
          t.part('U9', 1, 'VGL-1404S'),
          t.part('U10', 1, 'LOC-357S'),
          t.part('U11', 1, 'VMB-2500'),
          t.part('U12', 1, 'VDI-8833T', { note: 'New part' }),
          t.part('U13', 1, 'VGL-2405T'),
          t.part('U14', 1, 'VME-8MFS'),
          t.part('U15', 1, 'VAU-8003S', { note: 'New part' }),
          t.part('U16', 1, 'VMC-32K0Q'),
          t.part('Y1', 1, 'QZC-3225-08'),
          t.part('Y2', 1, 'QZC-2012-32'),

          t.part('J1', 1, 'PCN-254-1X04'),
          t.part('J2', 1, 'PCN-254-2X05'),
          t.part('J3', 1, 'PCF-254-2X05'),
          t.part('J4', 1, 'PCU-CC16'),
          t.part('J5', 1, 'PTM-508-02'),
          t.part('J6', 1, 'PFC-05-08'),
          t.part('J7', 1, 'PBT-CR2032'),

          t.part('SW1', 2, 'PSW-3420'),
          t.part('SW2', 1, 'PDS-254-4B'),
          t.part('F1', 1, 'PFT-0050'),
          t.part('BZ1', 1, 'PBZ-9055'),
        ],
      },
      {
        sheetName: 'Hardware',
        headers: ['RefDes', 'Qty', 'Description', 'Material', 'Finish', 'Notes'],
        roles: { refdes: 'RefDes', qty: 'Qty', description: 'Description', pn: [], note: 'Notes' },
        lines: [hw('P1', 1, 'Wire Harness 8Pin 200mm', 'PVC, 22AWG', '/', 'Made to drawing'), hw('MP1', 4, 'Standoff M3x8 Brass', 'Brass', 'Nickel plated')],
      },
    ],
  }
}

// Lakeshore Controls 的 IO 板：表头上方有一行合并的标题，一部分行写两个料号（两种封装均可、新旧品牌并存）。
// 不预置进演示环境，留着在上传页「用示例文件试一试」
const lakeshoreIoBoard = (catalog: MaterialSpec[]): BomSample => {
  const t = new Tools(catalog, zh)
  const mp = hardware(ZH_HARDWARE)
  // 客户的描述写得简短：只有种类、数值、精度、封装
  const one = (refdes: string, qty: number, description: string, manufacturerPN: string, note?: string): BomLine => ({
    refdes,
    qty,
    description,
    item: t.item(manufacturerPN),
    expect: 'pn',
    note,
  })
  // 两个料号分在两列的行：封装列写第一种料的封装
  const both = (refdes: string, qty: number, description: string, first: string, second: string, note?: string): BomLine => ({
    ...one(refdes, qty, description, first, note),
    pns: [first, second],
  })
  return {
    file: 'Lakeshore_IOBoard_MultiPN_R01.xlsx',
    customer: 'Lakeshore Controls',
    customerPNPrefix: 'LK',
    sheets: [
      {
        sheetName: 'BOM',
        caption: 'Lakeshore Controls   IO-Board   BOM R01',
        headers: ['位号', '数量', '描述', '封装', 'PN1', 'PN2', '备注'],
        roles: { refdes: '位号', qty: '数量', description: '描述', package: '封装', pn: ['PN1', 'PN2'], note: '备注' },
        lines: [
          both('R1', 4, '电阻 10K 1% 0603', 'NVR-0603-1002F', 'NVR-0805-1002F', '两种封装均可'),
          one('R2', 4, '电阻 4.7K 1% 0603', 'NVR-0603-4701F'),
          one('R3', 2, '电阻 1K 1% 0603', 'NVR-0603-1001F'),
          one('R4', 1, '电阻 100R 5% 0805', 'NVR-0805-1000J'),
          both('R5', 2, '电阻 0R 0603', 'NVR-0603-0000J', 'VLT-0603-J0', 'PN2 是旧品牌的料号'),
          one('R6', 1, '电阻 22K 1% 0402', 'NVR-0402-2202F'),
          one('R7', 2, '电阻 470K 1% 0603', 'NVR-0603-4703F'),
          both('R8', 2, '电阻 3.3K 1% 0603', 'NVR-0603-3301F', 'NVR-0805-3301F', '两种封装均可'),
          one('R9', 1, '电阻 150R 5% 1206', 'NVR-1206-1500J'),
          one('R10', 1, '电阻 1M 1% 0805', 'NVR-0805-1004F'),

          both('C1', 4, '电容 100nF 50V 0603', 'KPC-0603-104-X7R-50-K', 'KPC-0805-104-X7R-50-K', '两种封装均可'),
          one('C2', 2, '电容 10uF 10V 0805', 'KPC-0805-106-X5R-10-M'),
          one('C3', 1, '电容 1uF 25V 0603', 'KPC-0603-105-X7R-25-K'),
          // 别家的 22pF：料号与物料库里的都不像，库里也没有
          t.none('C4', 2, '电容 22pF 50V 0603', { pns: ['KLC-0603-220J-50'], package: '0603', note: '别家的料，库里还没有' }),
          one('C5', 1, '电容 100pF 50V 0402', 'KPC-0402-101-C0G-50-J'),
          one('C6', 2, '电容 10nF 50V 0603', 'KPC-0603-103-X7R-50-K'),
          one('C7', 1, '电容 4.7uF 16V 0805', 'KPC-0805-475-X5R-16-M'),
          one('C8', 1, '电容 1nF 50V 0603', 'KPC-0603-102-X7R-50-K'),
          one('C9', 1, '电容 2.2uF 16V 0603', 'KPC-0603-225-X5R-16-M'),
          one('C10', 1, '电容 220pF 50V 0603', 'KPC-0603-221-C0G-50-J'),

          one('L1', 1, '电感 10uH 0603', 'NVI-0603-103-K'),
          one('L2', 1, '电感 4.7uH 0805', 'NVI-0805-472-K'),
          one('FB1', 1, '磁珠 600R@100MHz 0603', 'NVF-0603-600'),
          one('D1', 2, '开关二极管 100V SOD-123', 'AWD-4148S'),
          one('D2', 1, '肖特基二极管 40V 3A SMA', 'AWD-S340A'),
          one('D3', 1, '稳压二极管 3.3V SOD-123', 'AWZ-3V3S'),
          one('D4', 1, 'TVS二极管 5V SOD-123', 'AWT-5V0AS'),
          both('LED1', 1, 'LED 红色 0603', 'LOR-0603-RD', 'LOR-0805-RD', '两种封装均可'),
          one('Q1', 1, 'NPN三极管 SOT-23', 'AWT-3904S'),
          one('Q2', 1, 'PNP三极管 SOT-23', 'AWT-3906S'),
          one('Q3', 1, 'MOS管 NMOS SOT-23', 'AWM-7002S'),

          one('U1', 1, '微控制器 LQFP48', 'VMC-64K0L'),
          one('U2', 1, 'LDO 3.3V SOT-223', 'VML-3R3A'),
          one('U3', 1, 'CAN收发器 SOP-8', 'VNI-2051S'),
          both('U4', 1, 'RS-485收发器 SOP-8', 'VNI-4850S', 'VNI-4851S', 'PN2 是旧料号'),
          both('U5', 1, '存储器 EEPROM SOP-8', 'VME-2KBS', 'VME-64KXS', '两种容量均可'),
          one('U6', 1, 'DC-DC 降压 SOP-8', 'VPM-2403S'),
          one('U7', 1, '步进电机驱动 TSSOP16', 'VDI-8833T'),
          one('U8', 1, '光耦 SOP-4', 'LOC-357S'),
          one('Y1', 1, '晶振 8MHz 3225', 'QZC-3225-08'),
          one('J1', 1, '排针 2.54mm 2x5', 'PCN-254-2X05'),
          one('J2', 1, 'USB TypeC 母座', 'PCU-CC16'),
          one('J3', 1, '接线端子 5.08mm 3Pin', 'PTM-508-03'),
          one('F1', 1, '保险丝 1.1A 1206', 'PFT-0110'),
          one('SW1', 1, '轻触按键', 'PSW-3420'),
        ],
      },
      {
        sheetName: '结构件',
        headers: ['位号', '数量', '描述', '材料', '表面处理', '备注'],
        roles: { refdes: '位号', qty: '数量', description: '描述', pn: [], note: '备注' },
        lines: [mp('MP1', 4, '螺钉 M3x6', '不锈钢 304', '钝化'), mp('MP2', 1, '散热片 15x15mm', '铝 6063', '阳极氧化 黑色'), mp('MP3', 2, '标签 丝印标签 10x8mm', 'PET', '/')],
      },
    ],
  }
}

// ExampleWorks 的控制板第四版（清单第 190 节）：拿第三版按一份改版单改出来的，给「换版对比」当演示，五种结果都有——
//   变更：数量变了（R1：4 → 2）、换了料（R5：1kΩ → 1.2kΩ，U9：SOP-8 的运放 → TSSOP-16 的步进驱动）、只写参数的行补上了料号（R16）
//   位号移动：R14 → R31（同一只料、同一个客户料号，只是位号变了）
//   删除：公差并列的 R24 / R25、LED3、结构件 MP5；新增：上拉 R29 / R30、电容 C21、脚垫 MP7；其余未变化
// 客户料号跟着料走、不跟着行序走：留用的行与挪了位号的行沿用第三版的料号，新加的行接着往后编
// （按行序编号的话删一行后面的全变，对比里全是「客户料号变了」；挪了位号的那一行也会被判成「删一行、加一行」而不是「位号移动」）。
// 备注不参与对比，所以没有只改备注的行。留在复核队列里（seed:demo 预置成 open）：
// 第三版里已经确认过的行在这里都是未变化，用来演示「把没变行的人工结论沿用到新版」
const controlBoardR04 = (catalog: MaterialSpec[]): BomSample => {
  const t = new Tools(catalog, zh)
  const mp = hardware(ZH_HARDWARE)
  const base = controlBoard(catalog)
  const [main, structure] = base.sheets
  const customerPN = main.roles.customerPN
  if (!customerPN) throw new Error('控制板的表头里没有客户料号一列')
  const pnOf = new Map(main.lines.map((line, index) => [line.refdes, line.item ? `${base.customerPNPrefix}-${1001 + index}` : NOT_APPLICABLE]))
  let next = 1001 + main.lines.length
  // 留用的行（或者 from 那一行）的客户料号照抄第三版
  const keep = (line: BomLine, from = line.refdes): BomLine => ({ ...line, cells: { ...line.cells, [customerPN]: pnOf.get(from) ?? NOT_APPLICABLE } })
  const added = (line: BomLine): BomLine => ({ ...line, cells: { ...line.cells, [customerPN]: `${base.customerPNPrefix}-${next++}` } })
  const removed = new Set(['R24', 'R25', 'LED3', 'R14'])
  const lines: BomLine[] = []
  for (const line of main.lines) {
    if (removed.has(line.refdes)) continue
    if (line.refdes === 'R1') lines.push(keep({ ...line, qty: 2 }))
    else if (line.refdes === 'R5') lines.push(keep(t.resistor('R5', 2, 1200, '0603', { param: true })))
    else if (line.refdes === 'R16') lines.push(keep(t.resistor('R16', 2, 10000, '0402')))
    else if (line.refdes === 'U9') lines.push(keep(t.part('U9', 1, 'VDI-8833T', { note: '改用 TSSOP 封装的步进驱动' })))
    else lines.push(keep(line))
  }
  // 新加的行与挪了位号的行跟在后面（客户改版时通常这样）
  lines.push(
    added(t.resistor('R29', 2, 10000, '0603')),
    added({ ...t.resistor('R30', 1, 4700, '0603', { param: true }), note: '新增上拉' }),
    added(t.capacitor('C21', 1, 0.1, 50, '0603')),
    keep(t.resistor('R31', 1, 2200, '0603'), 'R14'),
  )
  return {
    file: 'ExampleWorks_ControlBoard_R04.xlsx',
    customer: base.customer,
    customerPNPrefix: base.customerPNPrefix,
    sheets: [
      { ...main, lines },
      { ...structure, lines: [...structure.lines.filter((line) => line.refdes !== 'MP5'), mp('MP7', 4, '脚垫 硅胶 8x8x3mm', '硅胶', '/')] },
    ],
  }
}

// 五份示例：R03、电源板、AVL 与第四版预置进演示环境，顺序就是上传页置顶的顺序（第四版排在最后：演示库里前四份的位置不动）
export const buildBomSamples = (catalog: MaterialSpec[]): BomSample[] => [controlBoard(catalog), powerBoard(catalog), fernwoodAvl(catalog), lakeshoreIoBoard(catalog), controlBoardR04(catalog)]
