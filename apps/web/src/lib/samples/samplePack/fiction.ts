// 虚构示例数据包的「物料目录」：客户、制造商、料号全部是编的，描述沿用电子行业常见的写法，
// 让规则库与参数提取照常工作。这里只产出「规格」，标准化参数列由 parameters.ts 用导入器自己的提取函数算出来。
// 本模块是纯函数：不读文件、不依赖数据库，生成脚本与用例共用。

export type MaterialSpec = {
  // 本公司的物料编码（物料库的主键）：AB + 11 位顺序号，按类别分段（见下面的 SAMPLE_CODE_SEGMENTS）
  code: string
  // 标准名称
  name: string
  // 物料组（类别）：电阻、电容、电感、分立式、集成电路、连接器这些词要出现在里面，匹配时按它筛选
  category: string
  manufacturer: string
  // 制造商料号
  manufacturerPN: string
  package: string
  // 生命周期原文：批量生产 / 试产 / 停产
  lifecycle: '批量生产' | '试产' | '停产'
  // 参数列由它算出来（大多数物料就是名称本身）
  description: string
  // 决定公差、电压写进哪一列
  family: 'resistor' | 'capacitor' | 'inductor' | 'other'
}

// 虚构的制造商（都是编的名字）
export const FICTION_MANUFACTURERS = {
  norvolt: 'Norvolt Components',
  kestrel: 'Kestrel Passives',
  alderwood: 'Alderwood Semiconductor',
  vantage: 'Vantage Micro',
  quartzline: 'Quartzline Devices',
  pierpoint: 'Pierpoint Connectivity',
  lumenarc: 'Lumenarc Optoelectronics',
} as const

type MakerKey = keyof typeof FICTION_MANUFACTURERS

// 虚构的客户：名字要与真值表第一段、BOM 清单里的 customer 一致
export const FICTION_CUSTOMERS = [
  { name: 'ExampleWorks', note: '中文表格，表头是最常见的那一套' },
  { name: 'Fernwood Instruments', note: '客户 AVL 格式，英文表头与英文描述' },
  { name: 'Lakeshore Controls', note: '一个单元格里写多个料号' },
] as const

const E24 = [10, 11, 12, 13, 15, 16, 18, 20, 22, 24, 27, 30, 33, 36, 39, 43, 47, 51, 56, 62, 68, 75, 82, 91]
const E12 = E24.filter((_, index) => index % 2 === 0)

export const TOLERANCE_LETTER: Record<string, string> = { '±0.5%': 'D', '±1%': 'F', '±2%': 'G', '±5%': 'J', '±10%': 'K', '±20%': 'M' }

const log10Floor = (value: number) => Math.floor(Math.log10(value) + 1e-9)

// 电阻值的写法：0Ω、4.7Ω、10Ω、4.7kΩ、100kΩ、1MΩ
export const formatOhms = (ohms: number): string => {
  if (ohms === 0) return '0Ω'
  if (ohms < 10) return `${parseFloat(ohms.toFixed(2))}Ω`
  if (ohms < 1000) return `${parseFloat(ohms.toFixed(1))}Ω`
  if (ohms < 1_000_000) return `${parseFloat((ohms / 1000).toFixed(2))}kΩ`
  return `${parseFloat((ohms / 1_000_000).toFixed(2))}MΩ`
}

// 电阻料号里的代码：100Ω 起是三位有效数字加 10 的幂（100Ω 是 1000、470Ω 是 4700、1kΩ 是 1001、10kΩ 是 1002）；
// 100Ω 以下写成 R 作小数点（22Ω 是 22R0、4.7Ω 是 4R70），零欧是 0000
export const resistorCode = (ohms: number): string => {
  if (ohms === 0) return '0000'
  if (ohms < 100) {
    const [whole, decimals = ''] = (ohms < 10 ? ohms.toFixed(2) : ohms.toFixed(1)).split('.')
    return `${Number(whole)}R${decimals}`
  }
  const exponent = log10Floor(ohms) - 2
  return `${Math.round(ohms / 10 ** exponent)}${exponent}`
}

// 三位工程代码（前两位是有效数字、第三位是 10 的幂）：电容按 pF 计（100nF 是 104），电感按 nH 计（4.7uH 是 472）
export const threeDigitCode = (units: number): string => {
  const digits = log10Floor(units)
  return `${Math.round(units / 10 ** (digits - 1))}${digits - 1}`
}

// 电容值的写法：100pF、2.2nF、100nF、10uF
export const formatCapacitance = (microFarads: number): string => {
  if (microFarads < 0.001) return `${parseFloat((microFarads * 1_000_000).toPrecision(3))}pF`
  if (microFarads < 1) return `${parseFloat((microFarads * 1000).toPrecision(3))}nF`
  return `${parseFloat(microFarads.toPrecision(3))}uF`
}

// 电感值的写法：4.7uH、220uH、1mH
export const formatInductance = (microHenries: number): string =>
  microHenries >= 1000 ? `${parseFloat((microHenries / 1000).toPrecision(3))}mH` : `${parseFloat(microHenries.toPrecision(3))}uH`

const RESISTOR_PACKAGES = [
  { package: '0402', power: '1/16W' },
  { package: '0603', power: '1/10W' },
  { package: '0805', power: '1/8W' },
  { package: '1206', power: '1/4W' },
] as const

// 物料编号的分段表：示例包的物料编号统一是 AB + 11 位顺序号（与真实物料库「AB + 11 位」的编号形状一致），
// 按类别分段，每段 SAMPLE_CODE_SEGMENT_SIZE 个号，段内从 1 起顺序编号，段与段之间不重叠：
//   贴片电阻          AB00000000001 起（000001–010000）
//   贴片电容          AB00000010001 起（010001–020000）
//   电感（叠层＋功率）  AB00000020001 起（020001–030000，两类共用一段，编号接着排）
//   磁珠              AB00000030001 起（030001–040000）
//   分立式            AB00000040001 起（040001–050000）
//   集成电路          AB00000050001 起（050001–060000）
//   晶振              AB00000060001 起（060001–070000）
//   连接器            AB00000070001 起（070001–080000）
//   保险丝            AB00000080001 起（080001–090000）
//   开关              AB00000090001 起（090001–100000）
//   蜂鸣器            AB00000100001 起（100001–110000）
// 制造商 PN 不参与分段：NVR-、KPC- 这些是制造商自己的料号，不是本公司的物料编码
export const SAMPLE_CODE_SEGMENT_SIZE = 10_000
export const SAMPLE_CODE_SEGMENTS = {
  resistor: 0,
  capacitor: 10_000,
  inductor: 20_000,
  bead: 30_000,
  discrete: 40_000,
  ic: 50_000,
  crystal: 60_000,
  connector: 70_000,
  fuse: 80_000,
  switch: 90_000,
  buzzer: 100_000,
} as const

export type SampleCodeSegment = keyof typeof SAMPLE_CODE_SEGMENTS

// 某段内第 index 只物料（index 从 1 起）的物料编号
export const sampleCode = (segment: SampleCodeSegment, index: number): string => `AB${String(SAMPLE_CODE_SEGMENTS[segment] + index).padStart(11, '0')}`

// 物料组 → 编号分段。分立式与集成电路、连接器各带子类，按开头认；认不出的返回 undefined，生成器里直接报错
export const codeSegmentOfCategory = (category: string): SampleCodeSegment | undefined => {
  const exact: Record<string, SampleCodeSegment> = {
    贴片电阻: 'resistor',
    贴片电容: 'capacitor',
    叠层电感: 'inductor',
    功率电感: 'inductor',
    磁珠电感: 'bead',
    晶振: 'crystal',
    保险丝: 'fuse',
    开关: 'switch',
    蜂鸣器: 'buzzer',
  }
  const exactSegment = exact[category]
  if (exactSegment) return exactSegment
  if (category.startsWith('分立式')) return 'discrete'
  if (category.startsWith('集成电路')) return 'ic'
  if (category.startsWith('连接器')) return 'connector'
  return undefined
}

const powerOfPackage = (pkg: string) => RESISTOR_PACKAGES.find((item) => item.package === pkg)?.power ?? '1/4W'

const resistor = (code: string, ohms: number, pkg: string, tolerance: '±1%' | '±5%'): MaterialSpec => {
  const letter = TOLERANCE_LETTER[tolerance]
  const valueCode = resistorCode(ohms)
  const power = powerOfPackage(pkg)
  const text = `贴片电阻 ${formatOhms(ohms)} ${tolerance} ${power} ${pkg}`
  return {
    code,
    name: text,
    category: '贴片电阻',
    manufacturer: FICTION_MANUFACTURERS.norvolt,
    manufacturerPN: `NVR-${pkg}-${valueCode}${letter}`,
    package: pkg,
    lifecycle: '批量生产',
    description: text,
    family: 'resistor',
  }
}

const resistors = (): MaterialSpec[] => {
  const out: MaterialSpec[] = []
  // 编号按这里的生成顺序排：先是 ±1% 的 E24 各数量级（外加 1M–10M 四个值），再是 ±5% 的 E12，最后是各封装的零欧
  let seq = 0
  const nextCode = () => sampleCode('resistor', ++seq)
  const e24Values = [0, 1, 2, 3, 4].flatMap((decade) => E24.map((value) => value * 10 ** decade))
  for (const ohms of [...e24Values, 1_000_000, 2_200_000, 4_700_000, 10_000_000]) {
    for (const { package: pkg } of RESISTOR_PACKAGES) out.push(resistor(nextCode(), ohms, pkg, '±1%'))
  }
  // 5% 只备 0805 与 1206 两个封装的 E12 值
  for (const decade of [0, 1, 2, 3, 4]) {
    for (const value of E12) {
      out.push(resistor(nextCode(), value * 10 ** decade, '0805', '±5%'), resistor(nextCode(), value * 10 ** decade, '1206', '±5%'))
    }
  }
  for (const { package: pkg } of RESISTOR_PACKAGES) {
    const text = `零欧电阻 0Ω 1A ${pkg}`
    out.push({
      code: nextCode(),
      name: text,
      category: '贴片电阻',
      manufacturer: FICTION_MANUFACTURERS.norvolt,
      manufacturerPN: `NVR-${pkg}-0000J`,
      package: pkg,
      lifecycle: '批量生产',
      description: text,
      family: 'resistor',
    })
  }
  return out
}

type CapacitorLine = { microFarads: number; voltage: number; dielectric: string; tolerance: string; packages: string[] }

const CAPACITOR_LINES: CapacitorLine[] = [
  { microFarads: 0.0001, voltage: 50, dielectric: 'C0G', tolerance: '±5%', packages: ['0402', '0603'] },
  { microFarads: 0.00022, voltage: 50, dielectric: 'C0G', tolerance: '±5%', packages: ['0402', '0603'] },
  { microFarads: 0.00047, voltage: 50, dielectric: 'C0G', tolerance: '±5%', packages: ['0402', '0603'] },
  { microFarads: 0.001, voltage: 50, dielectric: 'X7R', tolerance: '±10%', packages: ['0402', '0603', '0805', '1206'] },
  { microFarads: 0.0015, voltage: 50, dielectric: 'X7R', tolerance: '±10%', packages: ['0603', '0805'] },
  { microFarads: 0.0022, voltage: 50, dielectric: 'X7R', tolerance: '±10%', packages: ['0402', '0603', '0805', '1206'] },
  { microFarads: 0.0033, voltage: 50, dielectric: 'X7R', tolerance: '±10%', packages: ['0603', '0805'] },
  { microFarads: 0.0047, voltage: 50, dielectric: 'X7R', tolerance: '±10%', packages: ['0402', '0603', '0805', '1206'] },
  { microFarads: 0.0068, voltage: 50, dielectric: 'X7R', tolerance: '±10%', packages: ['0603', '0805'] },
  { microFarads: 0.01, voltage: 50, dielectric: 'X7R', tolerance: '±10%', packages: ['0402', '0603', '0805', '1206'] },
  { microFarads: 0.015, voltage: 50, dielectric: 'X7R', tolerance: '±10%', packages: ['0603', '0805'] },
  { microFarads: 0.022, voltage: 50, dielectric: 'X7R', tolerance: '±10%', packages: ['0402', '0603', '0805', '1206'] },
  { microFarads: 0.033, voltage: 50, dielectric: 'X7R', tolerance: '±10%', packages: ['0603', '0805'] },
  { microFarads: 0.047, voltage: 50, dielectric: 'X7R', tolerance: '±10%', packages: ['0402', '0603', '0805', '1206'] },
  { microFarads: 0.068, voltage: 50, dielectric: 'X7R', tolerance: '±10%', packages: ['0603', '0805'] },
  { microFarads: 0.1, voltage: 50, dielectric: 'X7R', tolerance: '±10%', packages: ['0402', '0603', '0805', '1206'] },
  { microFarads: 0.15, voltage: 50, dielectric: 'X7R', tolerance: '±10%', packages: ['0603', '0805'] },
  { microFarads: 0.22, voltage: 50, dielectric: 'X7R', tolerance: '±10%', packages: ['0402', '0603', '0805', '1206'] },
  { microFarads: 0.33, voltage: 50, dielectric: 'X7R', tolerance: '±10%', packages: ['0603', '0805'] },
  { microFarads: 0.47, voltage: 50, dielectric: 'X7R', tolerance: '±10%', packages: ['0402', '0603', '0805', '1206'] },
  { microFarads: 0.68, voltage: 50, dielectric: 'X7R', tolerance: '±10%', packages: ['0603', '0805'] },
  { microFarads: 1, voltage: 16, dielectric: 'X5R', tolerance: '±20%', packages: ['0402'] },
  { microFarads: 1, voltage: 25, dielectric: 'X7R', tolerance: '±10%', packages: ['0603', '0805'] },
  { microFarads: 1, voltage: 50, dielectric: 'X7R', tolerance: '±10%', packages: ['1206'] },
  { microFarads: 2.2, voltage: 16, dielectric: 'X5R', tolerance: '±20%', packages: ['0603', '0805', '1206'] },
  { microFarads: 4.7, voltage: 16, dielectric: 'X5R', tolerance: '±20%', packages: ['0603', '0805', '1206'] },
  { microFarads: 10, voltage: 10, dielectric: 'X5R', tolerance: '±20%', packages: ['0805'] },
  { microFarads: 10, voltage: 25, dielectric: 'X5R', tolerance: '±20%', packages: ['1206'] },
  { microFarads: 22, voltage: 10, dielectric: 'X5R', tolerance: '±20%', packages: ['0805', '1206'] },
  { microFarads: 47, voltage: 10, dielectric: 'X5R', tolerance: '±20%', packages: ['0805', '1206'] },
]

const capacitors = (): MaterialSpec[] => {
  // 编号按「容量行 × 封装」的生成顺序排
  let seq = 0
  return CAPACITOR_LINES.flatMap((line) =>
    line.packages.map((pkg): MaterialSpec => {
      const text = `贴片电容 ${formatCapacitance(line.microFarads)} ${line.voltage}V ${line.dielectric} ${pkg}`
      const valueCode = threeDigitCode(Math.round(line.microFarads * 1_000_000))
      return {
        code: sampleCode('capacitor', ++seq),
        name: text,
        category: '贴片电容',
        manufacturer: FICTION_MANUFACTURERS.kestrel,
        manufacturerPN: `KPC-${pkg}-${valueCode}-${line.dielectric}-${line.voltage}-${TOLERANCE_LETTER[line.tolerance]}`,
        package: pkg,
        lifecycle: '批量生产',
        description: text,
        family: 'capacitor',
      }
    }),
  )
}

// 叠层电感：封装越大能做到的电感量越大
const MULTILAYER_INDUTORS: Array<{ microHenries: number; packages: string[] }> = [
  { microHenries: 1, packages: ['0402', '0603', '0805', '1206'] },
  { microHenries: 2.2, packages: ['0402', '0603', '0805', '1206'] },
  { microHenries: 4.7, packages: ['0402', '0603', '0805', '1206'] },
  { microHenries: 6.8, packages: ['0402', '0603', '0805', '1206'] },
  { microHenries: 10, packages: ['0402', '0603', '0805', '1206'] },
  { microHenries: 15, packages: ['0603', '0805', '1206'] },
  { microHenries: 22, packages: ['0603', '0805', '1206'] },
  { microHenries: 33, packages: ['0603', '0805', '1206'] },
  { microHenries: 47, packages: ['0402', '0603', '0805', '1206'] },
  { microHenries: 68, packages: ['0805', '1206'] },
  { microHenries: 100, packages: ['0805', '1206'] },
  { microHenries: 220, packages: ['0603', '0805', '1206'] },
  { microHenries: 330, packages: ['1206'] },
  { microHenries: 470, packages: ['0805', '1206'] },
  { microHenries: 680, packages: ['1206'] },
  { microHenries: 1000, packages: ['1206'] },
]

const inductorTolerance = (microHenries: number) => (microHenries <= 10 ? '±10%' : '±20%')
const inductorLetter = (microHenries: number) => TOLERANCE_LETTER[inductorTolerance(microHenries)]
const inductorCodeOf = (microHenries: number) => threeDigitCode(Math.round(microHenries * 1000))

const inductors = (): MaterialSpec[] => {
  const out: MaterialSpec[] = []
  // 叠层电感与功率电感共用「电感」一段，编号接着排
  let seq = 0
  for (const { microHenries, packages } of MULTILAYER_INDUTORS) {
    for (const pkg of packages) {
      seq += 1
      const text = `贴片电感 ${formatInductance(microHenries)} ${inductorTolerance(microHenries)} ${pkg}`
      out.push({
        code: sampleCode('inductor', seq),
        name: text,
        category: '叠层电感',
        manufacturer: FICTION_MANUFACTURERS.norvolt,
        manufacturerPN: `NVI-${pkg}-${inductorCodeOf(microHenries)}-${inductorLetter(microHenries)}`,
        package: pkg,
        lifecycle: '批量生产',
        description: text,
        family: 'inductor',
      })
    }
  }
  for (const microHenries of [1, 2.2, 4.7, 10, 22, 33, 47, 100]) {
    seq += 1
    const text = `功率电感 ${formatInductance(microHenries)} ±20% 3A 4020`
    out.push({
      code: sampleCode('inductor', seq),
      name: text,
      category: '功率电感',
      manufacturer: FICTION_MANUFACTURERS.norvolt,
      manufacturerPN: `NVI-4020-${inductorCodeOf(microHenries)}-M`,
      package: '4020',
      lifecycle: '批量生产',
      description: text,
      family: 'inductor',
    })
  }
  // 磁珠的阻抗写成 600R 而不是 600Ω：Ω 会被类别推断当成电阻
  let beadSeq = 0
  for (const ohms of [60, 120, 600, 1000]) {
    for (const pkg of ['0402', '0603', '0805']) {
      beadSeq += 1
      const text = `磁珠 ${ohms}R@100MHz 2A ${pkg}`
      out.push({
        code: sampleCode('bead', beadSeq),
        name: text,
        category: '磁珠电感',
        manufacturer: FICTION_MANUFACTURERS.norvolt,
        manufacturerPN: `NVF-${pkg}-${ohms}`,
        package: pkg,
        lifecycle: '批量生产',
        description: text,
        family: 'inductor',
      })
    }
  }
  return out
}

// 下列器件没有可比较的数值参数，主要靠料号精确匹配；类别里带着「肖特基」「稳压」「NPN」这些词，描述回退按它们找。
// 描述里不写 MHz 与单个的字母（N 沟道、D 类）：会被参数提取或类别推断误读。
// 物料编号不在这里手写：写进目录时按物料组分段顺序编（见 codedCatalog）
type CatalogLine = {
  category: string
  name: string
  pn: string
  pkg: string
  maker: MakerKey
  lifecycle?: MaterialSpec['lifecycle']
}

const line = (category: string, name: string, pn: string, pkg: string, maker: MakerKey, lifecycle?: MaterialSpec['lifecycle']): CatalogLine => ({
  category,
  name,
  pn,
  pkg,
  maker,
  lifecycle,
})

const DISCRETES: CatalogLine[] = [
  line('分立式-开关二极管', '开关二极管 100V 200mA SOD-123', 'AWD-4148S', 'SOD-123', 'alderwood'),
  line('分立式-开关二极管', '开关二极管 75V 150mA SOD-323', 'AWD-4148T', 'SOD-323', 'alderwood'),
  line('分立式-肖特基二极管', '肖特基二极管 40V 3A SMA', 'AWD-S340A', 'SMA', 'alderwood'),
  line('分立式-肖特基二极管', '肖特基二极管 60V 5A SMC', 'AWD-S560C', 'SMC', 'alderwood'),
  line('分立式-肖特基二极管', '肖特基二极管 100V 2A SMA', 'AWD-S210A', 'SMA', 'alderwood'),
  line('分立式-稳压二极管', '稳压二极管 3.3V 500mW SOD-123', 'AWZ-3V3S', 'SOD-123', 'alderwood'),
  line('分立式-稳压二极管', '稳压二极管 5.1V 500mW SOD-123', 'AWZ-5V1S', 'SOD-123', 'alderwood'),
  line('分立式-稳压二极管', '稳压二极管 12V 500mW SOD-123', 'AWZ-12AS', 'SOD-123', 'alderwood'),
  line('分立式-整流二极管', '整流二极管 1000V 1A SMA', 'AWD-4007S', 'SMA', 'alderwood'),
  line('分立式-整流二极管', '快恢复二极管 100V 2A SMA', 'AWD-F210A', 'SMA', 'alderwood'),
  line('分立式-瞬态抑制二极管', '瞬态抑制二极管 5V 单向 SOD-123', 'AWT-5V0AS', 'SOD-123', 'alderwood'),
  line('分立式-瞬态抑制二极管', '瞬态抑制二极管 12V 双向 SMA', 'AWT-12ACA', 'SMA', 'alderwood'),
  line('分立式-NPN三极管', 'NPN三极管 40V 200mA SOT-23', 'AWT-3904S', 'SOT-23', 'alderwood'),
  line('分立式-PNP三极管', 'PNP三极管 -40V -200mA SOT-23', 'AWT-3906S', 'SOT-23', 'alderwood'),
  line('分立式-NPN三极管', 'NPN三极管 25V 1.5A SOT-23', 'AWT-8050S', 'SOT-23', 'alderwood'),
  line('分立式-PNP三极管', 'PNP三极管 -25V -1.5A SOT-23', 'AWT-8550S', 'SOT-23', 'alderwood'),
  line('分立式-MOS管', 'MOS管 NMOS 60V 300mA SOT-23', 'AWM-7002S', 'SOT-23', 'alderwood'),
  line('分立式-MOS管', 'MOS管 NMOS 30V 5A SOT-23', 'AWM-3205S', 'SOT-23', 'alderwood'),
  line('分立式-MOS管', 'MOS管 PMOS 30V 4A SOT-23', 'AWM-3204S', 'SOT-23', 'alderwood'),
  line('分立式-MOS管', 'MOS管 NMOS 100V 6A TO-252', 'AWM-1006T', 'TO-252', 'alderwood', '停产'),
  line('分立式-MOS管', 'MOS管 NMOS 40V 12A TO-252', 'AWM-4012T', 'TO-252', 'alderwood', '停产'),
  line('分立式-发光二极管', '发光二极管 红色 0603', 'LOR-0603-RD', '0603', 'lumenarc'),
  line('分立式-发光二极管', '发光二极管 绿色 0603', 'LOR-0603-GN', '0603', 'lumenarc'),
  line('分立式-发光二极管', '发光二极管 蓝色 0603', 'LOR-0603-BL', '0603', 'lumenarc'),
  line('分立式-发光二极管', '发光二极管 红色 0805', 'LOR-0805-RD', '0805', 'lumenarc'),
  line('分立式-发光二极管', '发光二极管 白色 0805', 'LOR-0805-WT', '0805', 'lumenarc'),
]

const ICS: CatalogLine[] = [
  line('集成电路-运算放大器', '运算放大器 双路 RRIO SOP-8', 'VMI-2241D', 'SOP-8', 'vantage'),
  line('集成电路-运算放大器', '运算放大器 单路 RRIO SOT-23-5', 'VMI-2241S', 'SOT-23-5', 'vantage'),
  line('集成电路-运算放大器', '运算放大器 双路 精密低失调 SOP-8', 'VMI-3331D', 'SOP-8', 'vantage'),
  line('集成电路-集成稳压', 'LDO 线性稳压 3.3V 1A SOT-223', 'VML-3R3A', 'SOT-223', 'vantage'),
  line('集成电路-集成稳压', 'LDO 线性稳压 5.0V 1A SOT-223', 'VML-5R0A', 'SOT-223', 'vantage'),
  line('集成电路-集成稳压', 'LDO 线性稳压 1.8V 500mA SOT-23-5', 'VML-1R8H', 'SOT-23-5', 'vantage'),
  line('集成电路-集成稳压', 'LDO 线性稳压 3.3V 500mA SOT-23-5', 'VML-3R3H', 'SOT-23-5', 'vantage'),
  line('集成电路-集成稳压', '基准电压源 2.5V SOT-23', 'VMB-2500', 'SOT-23', 'vantage'),
  line('集成电路-DC-DC', 'DC-DC 降压 4.5-40V输入 3A SOP-8', 'VPM-2403S', 'SOP-8', 'vantage'),
  line('集成电路-DC-DC', 'DC-DC 降压 4.5-28V输入 2A SOT-23-6', 'VPM-2802T', 'SOT-23-6', 'vantage'),
  line('集成电路-DC-DC', 'DC-DC 升压 2-24V输入 2A SOT-23-6', 'VPM-2402B', 'SOT-23-6', 'vantage'),
  line('集成电路-微控制器', '微控制器 32位 64KB Flash LQFP48', 'VMC-64K0L', 'LQFP48', 'vantage'),
  line('集成电路-微控制器', '微控制器 32位 32KB Flash QFN32', 'VMC-32K0Q', 'QFN32', 'vantage'),
  line('集成电路-微控制器', '微控制器 8位 8KB Flash TSSOP20', 'VMC-08K0T', 'TSSOP20', 'vantage'),
  line('集成电路-逻辑器件', '逻辑器件 六反相器 SOP-14', 'VGL-1404S', 'SOP-14', 'vantage'),
  line('集成电路-逻辑器件', '逻辑器件 双D触发器 SOP-14', 'VGL-1402S', 'SOP-14', 'vantage'),
  line('集成电路-逻辑器件', '逻辑器件 电平转换 双路 SOT-23-6', 'VGL-2405T', 'SOT-23-6', 'vantage'),
  line('集成电路-存储器', '存储器 EEPROM 2Kbit I2C SOP-8', 'VME-2KBS', 'SOP-8', 'vantage'),
  line('集成电路-存储器', '存储器 EEPROM 64Kbit SPI SOP-8', 'VME-64KXS', 'SOP-8', 'vantage'),
  line('集成电路-存储器', '存储器 FLASH 8Mbit SPI SOP-8', 'VME-8MFS', 'SOP-8', 'vantage'),
  line('集成电路-接口器件', '接口器件 CAN收发器 SOP-8', 'VNI-2051S', 'SOP-8', 'vantage'),
  line('集成电路-接口器件', '接口器件 RS-485收发器 SOP-8', 'VNI-4850S', 'SOP-8', 'vantage'),
  line('集成电路-接口器件', '接口器件 USB转串口 QFN24', 'VNI-2304Q', 'QFN24', 'vantage'),
  line('集成电路-驱动IC', '驱动IC 步进电机 双全桥 TSSOP16', 'VDI-8833T', 'TSSOP16', 'vantage', '试产'),
  line('集成电路-驱动IC', '驱动IC 栅极驱动器 双路 SOP-8', 'VDI-2102S', 'SOP-8', 'vantage', '试产'),
  line('集成电路-音频', '音频功放 3W 立体声 SOP-8', 'VAU-8003S', 'SOP-8', 'vantage', '试产'),
  line('集成电路-光耦', '光耦 晶体管输出 SOP-4', 'LOC-357S', 'SOP-4', 'vantage'),
]

// 晶振、连接器、保险丝、开关、蜂鸣器
const OTHERS: CatalogLine[] = [
  line('晶振', '晶振 8MHz ±20ppm 3225', 'QZC-3225-08', '3225', 'quartzline'),
  line('晶振', '晶振 12MHz ±20ppm 3225', 'QZC-3225-12', '3225', 'quartzline'),
  line('晶振', '晶振 16MHz ±20ppm 3225', 'QZC-3225-16', '3225', 'quartzline'),
  line('晶振', '晶振 24MHz ±20ppm 3225', 'QZC-3225-24', '3225', 'quartzline'),
  line('晶振', '晶振 32.768kHz 2012', 'QZC-2012-32', '2012', 'quartzline'),
  line('连接器-排针排母', '排针 2.54mm 1x4 直插', 'PCN-254-1X04', '2.54mm-1x4', 'pierpoint'),
  line('连接器-排针排母', '排针 2.54mm 1x5 直插', 'PCN-254-1X05', '2.54mm-1x5', 'pierpoint'),
  line('连接器-排针排母', '排针 2.54mm 2x5 直插', 'PCN-254-2X05', '2.54mm-2x5', 'pierpoint'),
  line('连接器-排针排母', '排针 2.54mm 2x10 直插', 'PCN-254-2X10', '2.54mm-2x10', 'pierpoint'),
  line('连接器-排针排母', '排母 2.54mm 1x4 直插', 'PCF-254-1X04', '2.54mm-1x4', 'pierpoint'),
  line('连接器-排针排母', '排母 2.54mm 2x5 直插', 'PCF-254-2X05', '2.54mm-2x5', 'pierpoint'),
  line('连接器-接线端子', '接线端子 5.08mm 2Pin 300V 15A', 'PTM-508-02', '5.08mm-2Pin', 'pierpoint'),
  line('连接器-接线端子', '接线端子 5.08mm 3Pin 300V 15A', 'PTM-508-03', '5.08mm-3Pin', 'pierpoint'),
  line('连接器-USB', 'USB TypeC 16Pin 母座 沉板', 'PCU-CC16', 'TypeC-16Pin', 'pierpoint'),
  line('连接器-USB', 'USB A型 4Pin 母座 贴片', 'PCU-A4', 'USB-A-4Pin', 'pierpoint'),
  line('连接器-FPC', 'FPC连接器 0.5mm 8Pin 下接', 'PFC-05-08', 'FPC-0.5-8Pin', 'pierpoint'),
  line('连接器-FPC', 'FPC连接器 0.5mm 12Pin 下接', 'PFC-05-12', 'FPC-0.5-12Pin', 'pierpoint'),
  line('连接器-电池座', '电池座 CR2032', 'PBT-CR2032', 'CR2032', 'pierpoint'),
  line('保险丝', 'PTC自恢复保险丝 0.5A 60V 1206', 'PFT-0050', '1206', 'norvolt'),
  line('保险丝', 'PTC自恢复保险丝 1.1A 60V 1206', 'PFT-0110', '1206', 'norvolt'),
  line('开关', '轻触按键 3x4x2mm 贴片', 'PSW-3420', '3x4mm', 'pierpoint'),
  line('开关', '拨码开关 2.54mm 4位 贴片', 'PDS-254-4B', '2.54mm-4B', 'pierpoint'),
  line('蜂鸣器', '蜂鸣器 有源 3.3V 9x5.5mm', 'PBZ-9055', '9x5.5mm', 'lumenarc'),
]

const fromLine = (item: CatalogLine, code: string): MaterialSpec => ({
  code,
  name: item.name,
  category: item.category,
  manufacturer: FICTION_MANUFACTURERS[item.maker],
  manufacturerPN: item.pn,
  package: item.pkg,
  lifecycle: item.lifecycle ?? '批量生产',
  description: item.name,
  family: 'other',
})

// 目录清单里的物料按物料组分段编上物料编号：同一类在段内从 1 起顺序编，段与段不重叠（见 SAMPLE_CODE_SEGMENTS）
const codedCatalog = (lines: CatalogLine[]): MaterialSpec[] => {
  const seq = new Map<SampleCodeSegment, number>()
  return lines.map((item) => {
    const segment = codeSegmentOfCategory(item.category)
    if (!segment) throw new Error(`虚构物料目录里，物料组没有对应的编号分段：${item.category}`)
    const next = (seq.get(segment) ?? 0) + 1
    seq.set(segment, next)
    return fromLine(item, sampleCode(segment, next))
  })
}

// 完整的物料目录（每次调用都重新生成一份新数组）
export const buildMaterialCatalog = (): MaterialSpec[] => [...resistors(), ...capacitors(), ...inductors(), ...codedCatalog([...DISCRETES, ...ICS, ...OTHERS])]

// 按料号找物料（不分大小写）
export const indexByPN = (catalog: MaterialSpec[]): Map<string, MaterialSpec> => {
  const map = new Map<string, MaterialSpec>()
  for (const item of catalog) map.set(item.manufacturerPN.toUpperCase(), item)
  return map
}

const mustFind = (item: MaterialSpec | undefined, what: string) => {
  if (!item) throw new Error(`虚构物料目录里没有：${what}`)
  return item
}

// 下面几个查找函数给 BOM 用：按数值与封装取物料，取不到说明示例数据自己写错了，直接报错
export const findResistor = (catalog: MaterialSpec[], ohms: number, pkg: string, tolerance: '±1%' | '±5%' = '±1%'): MaterialSpec =>
  mustFind(
    catalog.find((item) => item.family === 'resistor' && item.package === pkg && item.description === `贴片电阻 ${formatOhms(ohms)} ${tolerance} ${powerOfPackage(pkg)} ${pkg}`),
    `电阻 ${ohms}Ω ${pkg} ${tolerance}`,
  )

export const findZeroOhm = (catalog: MaterialSpec[], pkg: string): MaterialSpec => mustFind(catalog.find((item) => item.manufacturerPN === `NVR-${pkg}-0000J`), `零欧电阻 ${pkg}`)

export const findCapacitor = (catalog: MaterialSpec[], microFarads: number, voltage: number, pkg: string): MaterialSpec =>
  mustFind(
    // 物料编号里不再带着容量与电压，按描述（含容量与电压）加封装找；同一个容量与电压只有一行，介质与公差跟着那一行走
    catalog.find((item) => item.family === 'capacitor' && item.package === pkg && item.description.startsWith(`贴片电容 ${formatCapacitance(microFarads)} ${voltage}V `)),
    `电容 ${formatCapacitance(microFarads)} ${voltage}V ${pkg}`,
  )

export const findInductor = (catalog: MaterialSpec[], microHenries: number, pkg: string): MaterialSpec =>
  mustFind(
    catalog.find(
      (item) => item.family === 'inductor' && item.package === pkg && item.description.startsWith(`${pkg === '4020' ? '功率电感' : '贴片电感'} ${formatInductance(microHenries)} ±`),
    ),
    `电感 ${formatInductance(microHenries)} ${pkg}`,
  )

export const findBead = (catalog: MaterialSpec[], ohms: number, pkg: string): MaterialSpec =>
  mustFind(catalog.find((item) => item.manufacturerPN === `NVF-${pkg}-${ohms}`), `磁珠 ${ohms}R ${pkg}`)
