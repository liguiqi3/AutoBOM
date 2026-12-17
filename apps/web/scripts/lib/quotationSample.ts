// 成本与报价的演示数据（阶段 9）：贴近企业批量场景的「复杂原始数据」——六个客户、八张价格表（含归档的旧版本、草稿、
// 只按制造商 PN 的条目、过了有效期的条目）、约一百二十天的五種汇率、二百多种物料（阻容感、二极管、晶体管、MCU、电源 IC、
// 连接器、晶振…）、六块板子的 BOM（标题栏、中英文混排、位号区间、DNP / NC 行、只有客户料号的行、替代料）。
// 全是编造的：公司名、料号之外的价格与型号参数都不可当真。生成是确定性的（固定种子的随机数），每次跑出来的数据一样。
// 这里不碰数据库：只产出结构与 Excel 文件；写库在 scripts/seed-quotation.ts
import { createHash } from 'node:crypto'
import path from 'node:path'

import ExcelJS from 'exceljs'

// ---------- 确定性随机数 ----------

export const randomOf = (seed: number) => {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = Math.imul(state ^ (state >>> 15), 1 | state)
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}
const pick = <T>(random: () => number, items: readonly T[]) => items[Math.floor(random() * items.length)]
const between = (random: () => number, min: number, max: number) => min + random() * (max - min)
const round = (value: number, decimals = 4) => Number(value.toFixed(decimals))

// ---------- 客户与商务条款 ----------

export type SampleCustomer = {
  code: string
  name: string
  aliases: string[]
  currency: 'CNY' | 'USD' | 'EUR' | 'HKD'
  markupPct: number
  taxRatePct: number
  validityDays: number
  incoterm: string
  paymentTerms: string
  // 协议价格表的编码（有协议价的客户）
  agreedListCode?: string
  boardName: string
  projectName: string
  language: 'zh' | 'en'
}

export const SAMPLE_CUSTOMERS: SampleCustomer[] = [
  {
    code: 'HRAC',
    name: '华润空调器有限公司',
    aliases: ['华润空调', 'Huarun AC'],
    currency: 'CNY',
    markupPct: 12,
    taxRatePct: 13,
    validityDays: 30,
    incoterm: 'DDP',
    paymentTerms: '月结 60 天',
    agreedListCode: 'CUS-HRAC-2026',
    boardName: 'HR-AC-MB-V3',
    projectName: 'W_C 系列挂机 主控板 V3',
    language: 'zh',
  },
  {
    code: 'JHWM',
    name: '晶海洗衣机事业部',
    aliases: ['晶海', 'Jinghai'],
    currency: 'CNY',
    markupPct: 15,
    taxRatePct: 13,
    validityDays: 30,
    incoterm: 'DDP',
    paymentTerms: '月结 45 天',
    boardName: 'JH-WM-Ctrl-V2',
    projectName: 'DD 直驱滚筒 控制板 V2',
    language: 'zh',
  },
  {
    code: 'TYPSU',
    name: '天源电源科技（深圳）有限公司',
    aliases: ['天源', 'Tianyuan Power'],
    currency: 'USD',
    markupPct: 18,
    taxRatePct: 0,
    validityDays: 15,
    incoterm: 'FOB SHENZHEN',
    paymentTerms: 'T/T 30% 定金，余款发货前付清',
    boardName: 'TY-PSU-650W-RevC',
    projectName: '650W 服务器电源 Rev C',
    language: 'en',
  },
  {
    code: 'KEPLC',
    name: '科尔工业控制（苏州）',
    aliases: ['科尔工控', 'Keer'],
    currency: 'EUR',
    markupPct: 22,
    taxRatePct: 0,
    validityDays: 45,
    incoterm: 'DAP',
    paymentTerms: 'Net 60',
    boardName: 'KE-PLC-CPU-V1',
    projectName: 'K200 系列 PLC CPU 模块 V1',
    language: 'en',
  },
  {
    code: 'XNEVSE',
    name: '新能充电技术有限公司',
    aliases: ['新能充电', 'Xinneng'],
    currency: 'CNY',
    markupPct: 10,
    taxRatePct: 13,
    validityDays: 30,
    incoterm: 'EXW',
    paymentTerms: '款到发货',
    agreedListCode: 'CUS-XN-2026',
    boardName: 'XN-EVSE-MB-7kW-A',
    projectName: '7kW 交流桩 主板 A',
    language: 'zh',
  },
  {
    code: 'ATINV',
    name: '奧泰逆變器（香港）有限公司',
    aliases: ['奥泰', 'Aotai'],
    currency: 'HKD',
    markupPct: 16,
    taxRatePct: 0,
    validityDays: 21,
    incoterm: 'CIP HONG KONG',
    paymentTerms: 'L/C 30 天',
    boardName: 'AT-INV-CTRL-5kW-B',
    projectName: '5kW 组串逆变器 控制板 B',
    language: 'zh',
  },
]

// ---------- 供应商价格表 ----------

export type SamplePriceList = {
  code: string
  name: string
  kind: 'supplier' | 'customer'
  supplier?: string
  customerCode?: string
  currency: 'CNY' | 'USD' | 'EUR' | 'HKD'
  effectiveFrom: string
  effectiveTo?: string
  status: 'active' | 'archived' | 'draft'
}

export const SAMPLE_PRICE_LISTS: SamplePriceList[] = [
  { code: 'SUP-LY-PASSIVE', name: '立贻电子 阻容感 2026 年框架价', kind: 'supplier', supplier: '立贻电子', currency: 'CNY', effectiveFrom: '2026-01-01', status: 'active' },
  { code: 'SUP-HX-PASSIVE', name: '鸿信元件 阻容感（香港交货）', kind: 'supplier', supplier: '鸿信元件（香港）', currency: 'HKD', effectiveFrom: '2026-03-01', status: 'active' },
  { code: 'SUP-AVNET-IC', name: 'Avnet Asia 半导体美元价', kind: 'supplier', supplier: 'Avnet Asia', currency: 'USD', effectiveFrom: '2026-02-15', status: 'active' },
  { code: 'SUP-XC-IC', name: '芯创半导体 国产替代与现货', kind: 'supplier', supplier: '深圳芯创半导体', currency: 'CNY', effectiveFrom: '2026-05-01', status: 'active' },
  { code: 'SUP-JG-MECH', name: '精工连接器与机电件', kind: 'supplier', supplier: '东莞精工连接器', currency: 'CNY', effectiveFrom: '2026-01-01', status: 'active' },
  // 旧版本：已归档，报价时不能再用它（但报价日设在 2025 年时它有效）
  { code: 'SUP-LY-PASSIVE-2025', name: '立贻电子 阻容感 2025 年框架价（已归档）', kind: 'supplier', supplier: '立贻电子', currency: 'CNY', effectiveFrom: '2025-01-01', effectiveTo: '2025-12-31', status: 'archived' },
  // 草稿：还没谈下来，不能参与计价
  { code: 'SUP-DRAFT-2027', name: '立贻电子 2027 年框架价（谈判中）', kind: 'supplier', supplier: '立贻电子', currency: 'CNY', effectiveFrom: '2027-01-01', status: 'draft' },
  // 两张协议价：华润空调与新能充电的阻容感按协议卖价
  { code: 'CUS-HRAC-2026', name: '华润空调 阻容感协议价 2026', kind: 'customer', customerCode: 'HRAC', currency: 'CNY', effectiveFrom: '2026-01-15', status: 'active' },
  { code: 'CUS-XN-2026', name: '新能充电 机电件协议价 2026', kind: 'customer', customerCode: 'XNEVSE', currency: 'CNY', effectiveFrom: '2026-04-01', status: 'active' },
]

// ---------- 物料目录（编造，但按真实料号的写法） ----------

export type SampleMaterial = {
  code: string
  name: string
  category: string
  manufacturer: string
  mpn: string
  pkg: string
  lifecycle: 'active' | 'trial' | 'eol' | 'unknown'
  // 基准单价（人民币），各供应商围绕它浮动
  basePrice: number
  // 阶梯：最低数量与折扣
  tiers: Array<[number, number]>
  unit?: string
  params?: Record<string, string | number>
}

type FamilyOptions = Partial<Omit<SampleMaterial, 'params'>> & { params?: (index: number) => Record<string, string | number> }

const family = (
  prefix: string,
  category: string,
  manufacturer: string,
  pkg: string,
  spec: string,
  count: number,
  basePrice: (index: number) => number,
  naming: (index: number) => string,
  options: FamilyOptions = {},
): SampleMaterial[] =>
  Array.from({ length: count }, (_, index) => ({
    code: `${prefix}${String(index + 1).padStart(4, '0')}`,
    name: `${category} ${spec}`,
    category,
    manufacturer,
    mpn: naming(index),
    pkg,
    lifecycle: 'active',
    basePrice: basePrice(index),
    tiers: [
      [1, 1],
      [100, 0.92],
      [1000, 0.84],
      [10000, 0.76],
    ],
    ...options,
    params: options.params?.(index),
  }))

const eSeries = [10, 22, 47, 100, 220, 470, 1000, 2200, 4700, 10000, 22000, 47000, 100000, 220000, 470000, 1000000]
const eSeriesLabel = (ohm: number) => (ohm >= 1000 ? `${ohm / 1000}kΩ` : `${ohm}Ω`)
const capSeries = [100, 220, 470, 1000, 2200, 4700, 10000, 22000, 100000]
const capLabel = (pf: number) => (pf >= 1000 ? `${pf / 1000}nF` : `${pf}pF`)

export const SAMPLE_MATERIALS: SampleMaterial[] = [
  // 0603 电阻 1%（16 种）
  ...family('RES0603', '贴片电阻', 'Yageo 国巨', '0603', '1% 1/10W', eSeries.length, (index) => 0.0042 + index * 0.0003, (index) => `RC0603FR-07${eSeries[index] >= 1000 ? `${eSeries[index] / 1000}K` : `${eSeries[index]}R`}L`, {
    params: (index) => ({ resistance: eSeriesLabel(eSeries[index]), tolerance: '±1%', package: '0603' }),
  }),
  // 0402 电阻（更便宜，降本建议的候选：同一 BOM 行的第二候选）
  ...family('RES0402', '贴片电阻', 'UNI-ROYAL 风华', '0402', '1% 1/16W', eSeries.length, (index) => 0.0031 + index * 0.0002, (index) => `0402WGF${String(eSeries[index]).padStart(4, '0')}TCE`, {
    params: (index) => ({ resistance: eSeriesLabel(eSeries[index]), tolerance: '±1%', package: '0402' }),
  }),
  // 0805 电阻（大功率）
  ...family('RES0805', '贴片电阻', 'Yageo 国巨', '0805', '1% 1/4W', 6, (index) => 0.011 + index * 0.001, (index) => `RC0805FR-07${[10, 100, 1000, 10000, 100000, 1000000][index] >= 1000 ? `${[10, 100, 1000, 10000, 100000, 1000000][index] / 1000}K` : `${[10, 100, 1000, 10000, 100000, 1000000][index]}R`}L`, {
    params: (index) => ({ resistance: eSeriesLabel([10, 100, 1000, 10000, 100000, 1000000][index]), tolerance: '±1%', package: '0805' }),
  }),
  // MLCC 0603 X7R 50V（9 种）
  ...family('CAP0603', '贴片电容', 'Murata 村田', '0603', 'X7R 50V ±10%', capSeries.length, (index) => 0.018 + index * 0.004, (index) => `GRM188R71H${String(capSeries[index]).padStart(4, '0')}KA93D`, {
    params: (index) => ({ capacitance: capLabel(capSeries[index]), voltage: '50V', package: '0603' }),
  }),
  // MLCC 0603 国产（更便宜的第二来源）
  ...family('CAP0603C', '贴片电容', 'Samsung 三星电机', '0603', 'X5R 25V ±10%', capSeries.length, (index) => 0.012 + index * 0.0025, (index) => `CL10B${String(capSeries[index]).padStart(5, '0')}KB8NNNC`, {
    params: (index) => ({ capacitance: capLabel(capSeries[index]), voltage: '25V', package: '0603' }),
  }),
  // 电解电容
  ...family('CAPELEC', '铝电解电容', 'Rubycon 红宝石', 'SMD 8x10', '400V 47µF', 2, () => 1.85, (index) => `63VX${index === 0 ? 470 : 1000}M${index === 0 ? '8x10' : '10x12.5'}`, { unit: 'PCS', tiers: [[1, 1], [50, 0.9], [200, 0.82]] }),
  // 功率电感
  ...family('IND', '功率电感', 'Sunlord 顺络', 'SMD 4020', '屏蔽 4.7µH 3A', 4, (index) => 0.35 + index * 0.08, (index) => `MWSA0403S-${[4, 10, 22, 47][index]}MT`, { params: (index) => ({ inductance: `${[4.7, 10, 22, 47][index]}µH` }) }),
  ...family('IND0603', '叠层电感', 'TDK', '0603', '4.7µH', 3, () => 0.06, (index) => `MLZ2012A${[1, 4, 10][index]}R7HT000`, { params: (index) => ({ inductance: `${[1, 4, 10][index]}µH` }) }),
  // 二极管
  ...family('DIODE', '二极管', 'MDD 微电', 'SMA', 'SS34 肖特基 40V 3A', 2, () => 0.09, (index) => `SS3${index === 0 ? '4' : '6'}`, {}),
  ...family('TVS', 'TVS 二极管', 'Littelfuse', 'SMAJ', '双向 24V', 2, () => 0.14, (index) => `SMAJ${index === 0 ? '24' : '33'}A`, {}),
  ...family('DIODEMINI', '开关二极管', 'Nexperia', 'SOT-23', 'BAV99 双管', 1, () => 0.05, () => 'BAV99,215'),
  ...family('SCHOTTKY', '肖特基二极管', 'Diodes', 'SMA', '40V 1A', 1, () => 0.07, () => '1N5819'),
  // 晶体管 / MOSFET
  ...family('MOS', 'MOSFET', 'AOS 万代', 'TO-252', '40V 50A', 1, () => 1.6, () => 'AOD4184A', { tiers: [[1, 1], [10, 0.95], [100, 0.88], [500, 0.8]] }),
  ...family('MOSN', 'MOSFET', 'Infineon', 'SOT-23', '60V 0.23A', 1, () => 0.18, () => '2N7002'),
  ...family('BJT', '晶体管', 'Changjiang', 'SOT-23', 'NPN 25V 0.5A', 1, () => 0.03, () => 'S8050'),
  ...family('BJTPNP', '晶体管', 'Changjiang', 'SOT-23', 'PNP', 1, () => 0.03, () => 'S8550'),
  // MCU 与数字 IC
  ...family('MCU', '微控制器', 'ST 意法半导体', 'LQFP48', 'Cortex-M3 72MHz 64KB', 1, () => 3.2, () => 'STM32F103C8T6', { tiers: [[1, 1], [30, 0.93], [100, 0.88], [500, 0.8]] }),
  ...family('MCUGD', '微控制器', 'GigaDevice 兆易', 'LQFP48', 'Cortex-M4 108MHz 128KB', 1, () => 1.9, () => 'GD32F303CBT6', { lifecycle: 'trial', tiers: [[1, 1], [30, 0.93], [100, 0.86]] }),
  ...family('MCUARM', '微控制器', 'NXP', 'LQFP48', 'Cortex-M0 50MHz', 1, () => 2.1, () => 'LPC11C14FBD48/301,'),
  ...family('MCUWIFI', '无线模块', 'Espressif 乐鑫', 'SMD', 'Wi-Fi + BLE', 1, () => 9.8, () => 'ESP32-WROOM-32E', { tiers: [[1, 1], [10, 0.95], [100, 0.9]] }),
  ...family('LOGIC', '逻辑 IC', 'TI', 'SOT-23-5', '74LVC1G14 单施密特反相器', 1, () => 0.12, () => '74LVC1G14DBVR'),
  ...family('EEPROM', '存储器', 'Microchip', 'SOP-8', 'I2C 256Kb', 1, () => 0.68, () => '24LC256-I/SN'),
  // 电源 IC
  ...family('REG', '电源 IC', 'TI', 'SOIC-8', '降压 3.5A 28V', 1, () => 0.95, () => 'TPS54331DR'),
  ...family('REGMPS', '电源 IC', 'MPS 芯源', 'SOIC-8', '降压 1.2A', 1, () => 0.42, () => 'MP2359DJ-LF-Z'),
  ...family('LDO', '线性稳压', 'AMS', 'SOT-223', '3.3V 1A', 1, () => 0.11, () => 'AMS1117-3.3'),
  ...family('LDO5', '线性稳压', 'ST', 'TO-252', '5V 1.5A', 1, () => 0.28, () => 'L7805CD2T-TR'),
  ...family('PWM', '电源 IC', 'ON Semi', 'SOP-8', '电流模式 PWM', 1, () => 0.55, () => 'NCP1236P100'),
  ...family('DRIVER', '栅极驱动', 'Infineon', 'SOIC-14', '半桥 600V', 1, () => 1.45, () => 'IR2110S'),
  ...family('MOTORDRV', '电机驱动', 'Toshiba', 'SSOP-24', '双 H 桥', 1, () => 2.3, () => 'TB6612FNG(O,EL)'),
  ...family('GATE DRV', '栅极驱动', 'TI', 'SOT-23-6', '低侧 2A', 1, () => 0.25, () => 'UCC27517DBVR'),
  // 光耦与隔离
  ...family('OPTO', '光耦', 'Sharp', 'SOP-4', '晶体管输出', 1, () => 0.22, () => 'PC817X2NSZ9F'),
  ...family('OPTOE', '光耦', 'Everlight', 'SOP-4', '晶体管输出', 1, () => 0.16, () => 'EL357N(A)(TA)-G'),
  ...family('ISO', '数字隔离器', 'Silicon Labs', 'SOIC-8', '双通道 2.5kV', 1, () => 3.6, () => 'Si8620EQ-B-IS'),
  // 连接器与机电
  ...family('CONN', '连接器', 'JST', '2.5mm', '卧贴 4 芯', 1, () => 0.19, () => 'B4B-XH-A(LF)(SN)', { tiers: [[1, 1], [100, 0.9], [1000, 0.8]] }),
  ...family('CONNUC', '连接器', 'Molex', '1.25mm', '卧贴 4 芯', 1, () => 0.24, () => '53261-0471', { tiers: [[1, 1], [100, 0.9], [1000, 0.8]] }),
  ...family('CONNTB', '端子', 'Phoenix', '5.08mm', '螺钉 2 位', 1, () => 0.95, () => '1755749', { tiers: [[1, 1], [50, 0.9], [200, 0.82]] }),
  ...family('CONNTE', '连接器', 'TE', '2.54mm', '排针 2x5', 1, () => 0.31, () => '1-1237497-3'),
  ...family('CONNUSB', '连接器', 'JK', 'USB', 'Type-C 16P 母座', 1, () => 0.42, () => 'USB-C-16P-SMD', { tiers: [[1, 1], [100, 0.88], [500, 0.78]] }),
  ...family('RELAY', '继电器', 'Hongfa 宏发', 'T73', '10A 250VAC 5V 线圈', 1, () => 1.25, () => 'HF32FA-G/005-HSL3', { tiers: [[1, 1], [50, 0.9], [200, 0.82]] }),
  ...family('FUSE', '保险丝', 'Littelfuse', '1206', '2A 63V 快断', 1, () => 0.08, () => '0451002.MRL'),
  ...family('NTC', '热敏电阻', 'Thinking', '0603', '10kΩ B=3950', 1, () => 0.07, () => 'NTC0603-103J'),
  // 晶振与 LED
  ...family('XTAL', '晶振', 'NDK', '3225', '8MHz 20pF ±10ppm', 1, () => 0.55, () => 'NX3225SA-8MHz', { tiers: [[1, 1], [100, 0.9], [1000, 0.78]] }),
  ...family('XTAL32', '晶振', 'Epson', '3215', '32.768kHz', 1, () => 0.42, () => 'FC-135 32.768KAAP3', { tiers: [[1, 1], [100, 0.9], [1000, 0.78]] }),
  ...family('LED', 'LED', 'Everlight', '0805', '红光', 1, () => 0.045, () => '17-21/R6C-F1Q2B/3T'),
  ...family('LEDG', 'LED', 'Everlight', '0805', '绿光', 1, () => 0.05, () => '17-21/G6C-F1Q2B/3T'),
  ...family('LEDB', 'LED', 'Everlight', '0402', '蓝光', 1, () => 0.06, () => '19-21/BHC-F1Q2B/3T'),
  ...family('BUZZER', '蜂鸣器', 'DB', 'SMD 9x5.5', '有源 3V', 1, () => 0.38, () => '9x5.5MM-3V-A', { tiers: [[1, 1], [100, 0.88], [500, 0.8]] }),
]

// 哪些物料在哪些价格表里有价、相对基准价怎么浮动（人民币基准价 → 价格表币种）
export type Offer = { list: string; factor: number; tiers?: Array<[number, number]>; moq?: number; leadDays?: number; effectiveFrom?: string; effectiveTo?: string; mpnOnly?: boolean }

export const offersFor = (material: SampleMaterial, random: () => number): Offer[] => {
  const fx: Record<string, number> = { CNY: 1, HKD: 1.09, USD: 0.139, EUR: 0.128 }
  const offers: Offer[] = []
  const price = (list: SamplePriceList, factor: number, extra: Partial<Offer> = {}) => ({
    list: list.code,
    factor: round(factor / fx[list.currency], 4),
    ...extra,
  })
  const list = (code: string) => SAMPLE_PRICE_LISTS.find((item) => item.code === code) as SamplePriceList

  if (material.category === '贴片电阻' || material.category === '贴片电容' || material.category === '叠层电感') {
    offers.push(price(list('SUP-LY-PASSIVE'), between(random, 0.95, 1.08), { moq: 1000, leadDays: 7 }))
    offers.push(price(list('SUP-HX-PASSIVE'), between(random, 0.9, 1.12), { moq: 2000, leadDays: 14, tiers: [[1, 1.05], [1000, 0.9], [5000, 0.8], [20000, 0.7]] }))
    // 2025 旧版本（已归档）：价格高一些
    offers.push(price(list('SUP-LY-PASSIVE-2025'), between(random, 1.12, 1.25), { moq: 1000, leadDays: 7 }))
    // 2027 草稿：低得诱人但还没生效
    offers.push(price(list('SUP-DRAFT-2027'), 0.8, { moq: 5000 }))
    if (material.manufacturer.includes('国巨') || material.manufacturer.includes('村田')) {
      offers.push(price(list('CUS-HRAC-2026'), between(random, 1.35, 1.6), { moq: 500, tiers: [[1, 1], [500, 0.95], [2000, 0.9]] }))
    }
  }
  if (['微控制器', '逻辑 IC', '存储器', '数字隔离器', '无线模块', '栅极驱动'].includes(material.category) || material.code.startsWith('MCU')) {
    offers.push(price(list('SUP-AVNET-IC'), between(random, 0.98, 1.1), { moq: 1, leadDays: 21, tiers: material.tiers.map(([min, discount]) => [min, round(discount / 1.0, 2)]) }))
    if (!material.code.startsWith('MCUWIFI') && !material.code.startsWith('ISO')) offers.push(price(list('SUP-XC-IC'), between(random, 1.0, 1.12), { moq: 10, leadDays: 5 }))
  }
  if (['电源 IC', '线性稳压', '电机驱动', '光耦', 'PWM'].includes(material.category) || material.code.startsWith('PWM') || material.code.startsWith('REG')) {
    offers.push(price(list('SUP-XC-IC'), between(random, 0.95, 1.1), { moq: 10, leadDays: 5 }))
    if (random() < 0.7) offers.push(price(list('SUP-AVNET-IC'), between(random, 1.02, 1.15), { moq: 1, leadDays: 28 }))
  }
  if (['二极管', 'TVS 二极管', '开关二极管', '肖特基二极管', 'MOSFET', '晶体管', '热敏电阻', '保险丝'].includes(material.category)) {
    offers.push(price(list('SUP-XC-IC'), between(random, 0.92, 1.06), { moq: 100, leadDays: 4, tiers: [[1, 1], [100, 0.94], [1000, 0.88], [5000, 0.8]] }))
    if (random() < 0.4) offers.push(price(list('SUP-AVNET-IC'), between(random, 1.05, 1.2), { moq: 1, leadDays: 30 }))
  }
  if (['连接器', '端子', '继电器', '蜂鸣器', '晶振'].includes(material.category)) {
    offers.push(price(list('SUP-JG-MECH'), between(random, 0.97, 1.06), { moq: 50, leadDays: 10 }))
    if (random() < 0.5) offers.push(price(list('CUS-XN-2026'), between(random, 1.3, 1.5), { moq: 100 }))
  }
  if (material.category === '铝电解电容') offers.push(price(list('SUP-LY-PASSIVE'), between(random, 1.0, 1.05), { moq: 50, leadDays: 12 }))
  if (material.category === '功率电感') offers.push(price(list('SUP-JG-MECH'), between(random, 1.0, 1.05), { moq: 100, leadDays: 12 }))
  if (material.category === 'LED') offers.push(price(list('SUP-JG-MECH'), between(random, 0.95, 1.1), { moq: 500, leadDays: 8 }))
  return offers
}

// 库里原有的物料（匹配按性能参数选中的多半是它们，不在上面的样本目录里）：按类别名里的关键词粗估一个基准价（人民币），
// 归到样本目录的类别上，再套同一套价格表。顺序有讲究：压敏 / 热敏排在「电阻」前面，电解电容排在「电容」前面
const LIBRARY_PRICE_RULES: Array<[RegExp, string, [number, number]]> = [
  [/压敏|热敏/, '热敏电阻', [0.06, 0.45]],
  [/电阻/, '贴片电阻', [0.004, 0.09]],
  [/电解/, '铝电解电容', [0.35, 6.5]],
  [/安规|薄膜/, '贴片电容', [0.12, 1.4]],
  [/电容/, '贴片电容', [0.012, 0.32]],
  [/功率电感|共模/, '功率电感', [0.22, 1.6]],
  [/电感|磁珠/, '叠层电感', [0.03, 0.35]],
  [/瞬态|TVS/, 'TVS 二极管', [0.08, 0.45]],
  [/场效应|MOS|可控硅/, 'MOSFET', [0.15, 3.8]],
  [/三极管|晶体管/, '晶体管', [0.02, 0.32]],
  [/二极管/, '二极管', [0.03, 0.6]],
  [/光耦/, '光耦', [0.15, 1.3]],
  [/稳压|电源/, '电源 IC', [0.3, 3.2]],
  [/单片机|MCU|处理器|ARM/, '微控制器', [1.1, 26]],
  [/存储/, '存储器', [0.4, 6.5]],
  [/驱动/, '栅极驱动', [0.3, 3.2]],
  [/IC|逻辑|隔离|模块|显示/, '逻辑 IC', [0.3, 4.2]],
  [/晶振/, '晶振', [0.2, 1.3]],
  [/LED|数码管/, 'LED', [0.03, 0.55]],
  [/继电器/, '继电器', [0.8, 4.2]],
  [/保险/, '保险丝', [0.05, 0.42]],
  [/插座|插针|端子|连接器|按键|开关/, '连接器', [0.08, 3.2]],
  [/变压器/, '变压器', [1.2, 9]],
]

export const libraryPriceOf = (
  material: { category?: string | null; defaultPackage?: string | null },
  random: () => number,
): { sample: SampleMaterial; offers: Offer[] } => {
  const category = material.category || ''
  const rule = LIBRARY_PRICE_RULES.find(([pattern]) => pattern.test(category))
  const [sampleCategory, range] = rule ? [rule[1], rule[2]] : ['其它', [0.5, 8] as [number, number]]
  const sample: SampleMaterial = {
    code: 'LIB',
    name: category || '未分类',
    category: sampleCategory,
    manufacturer: '',
    mpn: '',
    pkg: material.defaultPackage || '',
    lifecycle: 'active',
    basePrice: round(between(random, range[0], range[1]), 4),
    tiers: [
      [1, 1],
      [100, 0.92],
      [1000, 0.84],
      [10000, 0.76],
    ],
  }
  const offers = offersFor(sample, random)
  // 变压器、按键之类没有专门的价格表：给一条机电件的来源
  if (offers.length === 0) offers.push({ list: 'SUP-JG-MECH', factor: round(between(random, 0.95, 1.08), 4), moq: 50, leadDays: 10 })
  return { sample, offers }
}

// 汇率：人民币 / 1 外币。120 天里的走势（编造）
export const RATE_WALK: Array<{ currency: 'USD' | 'EUR' | 'HKD' | 'JPY' | 'GBP'; start: number; drift: number; noise: number }> = [
  { currency: 'USD', start: 7.08, drift: 0.0016, noise: 0.012 },
  { currency: 'EUR', start: 7.62, drift: 0.0022, noise: 0.016 },
  { currency: 'HKD', start: 0.887, drift: 0.0003, noise: 0.003 },
  { currency: 'JPY', start: 0.0462, drift: 0.00003, noise: 0.0006 },
  { currency: 'GBP', start: 8.82, drift: 0.0025, noise: 0.02 },
]
export const RATE_DAYS = 120

export const sampleExchangeRates = (): Array<{ currency: 'USD' | 'EUR' | 'HKD' | 'JPY' | 'GBP'; rate: number; effectiveOn: string }> => {
  const random = randomOf(20261130)
  const today = new Date()
  const rows: Array<{ currency: 'USD' | 'EUR' | 'HKD' | 'JPY' | 'GBP'; rate: number; effectiveOn: string }> = []
  for (const walk of RATE_WALK) {
    let rate = walk.start
    for (let daysAgo = RATE_DAYS; daysAgo >= 0; daysAgo -= 1) {
      const date = new Date(today)
      date.setUTCDate(date.getUTCDate() - daysAgo)
      rate = rate * (1 + walk.drift + (random() - 0.5) * walk.noise)
      rows.push({ currency: walk.currency, rate: round(rate, 6), effectiveOn: date.toISOString().slice(0, 10) })
    }
  }
  return rows
}

// ---------- BOM（六块板子） ----------

export type BomRow = {
  refdes: string
  qty: number
  description: string
  manufacturer?: string
  mpn?: string
  customerPN: string
  pkg?: string
  layer?: string
  remark?: string
  // 没有对应物料的行（库里没有这个料）：用来演示「未匹配」
  unknown?: boolean
}

export type SampleBom = {
  customer: SampleCustomer
  sheetName: string
  rows: BomRow[]
}

// 位号区间展开后的个数：R101-R103 是 3 个，R101,R105,R108 是 3 个，RA101-RA108 是 8 个
const expandCount = (refdes: string) => {
  let total = 0
  for (const token of refdes.split(/[,,，\s]+/).filter(Boolean)) {
    // 捕获组：字母前缀、起始序号、可选的第二个前缀、结束序号
    const range = token.match(/^([A-Z]+)(\d+)(?:-([A-Z]*)(\d+))?$/)
    total += range && range[4] !== undefined ? Math.abs(Number(range[4]) - Number(range[2])) + 1 : 1
  }
  return total
}

const blocks = (
  random: () => number,
  prefix: string,
  materials: SampleMaterial[],
  count: number,
  start: number,
  zh: boolean,
  layer: 'Top' | 'Bottom' | '',
  customerCodeOf: (material: SampleMaterial, index: number) => string,
): BomRow[] =>
  Array.from({ length: count }, (_, index) => {
    const material = pick(random, materials)
    const size = pick(random, [1, 1, 1, 2, 2, 3, 4, 6, 8, 12, 20])
    const first = start + index * 10
    const refdes = size === 1 ? `${prefix}${first}` : `${prefix}${first}-${prefix}${first + size - 1}`
    return {
      refdes,
      qty: size * (pick(random, [1, 1, 1, 2]) as number),
      description: zh ? `${material.category} ${material.name.replace(`${material.category} `, '')}` : `${material.category} ${material.pkg} ${material.name.replace(`${material.category} `, '')}`,
      manufacturer: material.manufacturer,
      mpn: material.mpn,
      customerPN: customerCodeOf(material, index),
      pkg: material.pkg,
      layer,
      remark: random() < 0.04 ? pick(random, ['DNP', 'NC', '预留']) : undefined,
    }
  })

const unknownRows = (random: () => number, zh: boolean): BomRow[] => [
  // 库里没有的料：新的国产 MCU、专用的电流传感器、定制的变压器
  { refdes: 'U90', qty: 1, description: zh ? '微控制器 国产替代 待承认' : 'MCU domestic alternative, not approved yet', manufacturer: '国芯', mpn: 'GX32F303CBT6', customerPN: zh ? '待定-001' : 'TBD-001', pkg: 'LQFP48', remark: '待承认' },
  { refdes: 'U91', qty: 1, description: zh ? '电流传感器 50A 霍尔' : 'Current sensor 50A Hall', manufacturer: 'Allegro', mpn: 'ACS758LCB-050B-PFF-T', customerPN: zh ? '传感-50A' : 'SENS-50A', pkg: 'PSOF' },
  { refdes: 'T1', qty: 1, description: zh ? '高频变压器 定制 EE25' : 'HF transformer custom EE25', customerPN: zh ? '定制-T1' : 'CUSTOM-T1', pkg: 'EE25' },
  { refdes: 'U92', qty: 2, description: zh ? '运放 低失调 双路' : 'Op-amp dual low offset', manufacturer: 'TI', mpn: 'OPA2333AIDGKR', customerPN: zh ? '运放-2333' : 'OPAMP-2333', pkg: 'MSOP-8' },
]

const buildBom = (customer: SampleCustomer, seed: number, scale: number): SampleBom => {
  const random = randomOf(seed)
  const zh = customer.language === 'zh'
  const by = (codes: string[]) => SAMPLE_MATERIALS.filter((material) => codes.some((code) => material.code.startsWith(code)))
  const customerCodeOf = (material: SampleMaterial, index: number) =>
    `${customer.code}-${material.category.slice(0, 2)}-${String(index % 97).padStart(3, '0')}${material.code.slice(-2)}`
  const passives = by(['RES0603', 'RES0805'])
  const caps = by(['CAP0603', 'CAP0603C', 'CAPELEC'])
  const inductors = by(['IND', 'IND0603'])
  const semis = by(['DIODE', 'TVS', 'DIODEMINI', 'SCHOTTKY', 'MOS', 'MOSN', 'BJT', 'BJTPNP'])
  const ics = by(['MCU', 'MCUGD', 'MCUARM', 'MCUWIFI', 'LOGIC', 'EEPROM', 'REG', 'REGMPS', 'LDO', 'LDO5', 'PWM', 'DRIVER', 'MOTORDRV', 'GATE', 'OPTO', 'OPTOE', 'ISO'])
  const mech = by(['CONN', 'RELAY', 'FUSE', 'NTC', 'XTAL', 'LED', 'BUZZER'])
  const body = [
    ...blocks(random, 'R', passives, scale * 9, 101, zh, 'Top', customerCodeOf),
    ...blocks(random, 'R', passives, Math.round(scale * 2.5), 500, zh, 'Bottom', customerCodeOf),
    ...blocks(random, 'C', caps, scale * 8, 101, zh, 'Top', customerCodeOf),
    ...blocks(random, 'C', caps, Math.round(scale * 2), 600, zh, 'Bottom', customerCodeOf),
    ...blocks(random, 'L', inductors, scale * 2, 1, zh, 'Top', customerCodeOf),
    ...blocks(random, 'D', semis, scale * 4, 1, zh, 'Top', customerCodeOf),
    ...blocks(random, 'Q', semis.filter((material) => material.category.includes('MOSFET') || material.category === '晶体管'), scale * 3, 1, zh, 'Top', customerCodeOf),
    ...blocks(random, 'U', ics, scale * 4, 1, zh, 'Top', customerCodeOf),
    ...blocks(random, 'CN', mech, scale * 2, 1, zh, 'Top', customerCodeOf),
    ...blocks(random, 'Y', mech.filter((material) => material.category === '晶振'), 2, 1, zh, 'Top', customerCodeOf),
    ...blocks(random, 'LED', mech.filter((material) => material.category === 'LED'), scale * 2, 1, zh, 'Top', customerCodeOf),
    ...blocks(random, 'F', mech.filter((material) => material.category === '保险丝'), 2, 1, zh, 'Top', customerCodeOf),
    ...blocks(random, 'K', mech.filter((material) => material.category === '继电器'), 1, 1, zh, 'Top', customerCodeOf),
    ...blocks(random, 'RT', mech.filter((material) => material.category === '热敏电阻'), 2, 1, zh, 'Top', customerCodeOf),
  ]
  // 一些只有客户料号与描述、不写制造商料号的行（真实的客户 BOM 里很常见）：靠描述里的参数去找
  const descriptionOnly: BomRow[] = Array.from({ length: Math.round(scale * 2) }, (_, index) => {
    const material = pick(random, [...passives, ...caps])
    return {
      refdes: `R7${String(index).padStart(2, '0')}`,
      qty: 1,
      description: `${material.category} ${Object.values(material.params || {}).join(' ')}`,
      customerPN: `${customer.code}-NP-${String(index).padStart(3, '0')}`,
      pkg: material.pkg,
      layer: 'Top' as const,
    }
  })
  // 库里没有的料：定制的变压器不写制造商料号，其余三行写着
  const unknown = unknownRows(random, zh)
  const withoutMpn = (row: BomRow) => !row.mpn
  // 导入器按「列」排列解析时会把空单元格填成上一格的值（为合并单元格准备的）。
  // 不写制造商料号的行放在最前面，带备注的行放在最后面——否则空白行会继承上一行的制造商料号或备注，
  // 一行「DNP」会把它后面的行全标成不贴。这里刻意这样排序，导入之后的每一行才是样本本来的样子
  const rows: BomRow[] = [
    ...descriptionOnly,
    ...unknown.filter(withoutMpn),
    ...body.filter((row) => !row.remark),
    ...unknown.filter((row) => row.mpn && !row.remark),
    ...body.filter((row) => row.remark),
    ...unknown.filter((row) => row.mpn && row.remark),
  ]
  return { customer, sheetName: zh ? 'BOM 清单' : 'BOM', rows }
}

export const SAMPLE_BOMS: SampleBom[] = [
  buildBom(SAMPLE_CUSTOMERS[0], 11, 7),
  buildBom(SAMPLE_CUSTOMERS[1], 22, 9),
  buildBom(SAMPLE_CUSTOMERS[2], 33, 5),
  buildBom(SAMPLE_CUSTOMERS[3], 44, 6),
  buildBom(SAMPLE_CUSTOMERS[4], 55, 4),
  buildBom(SAMPLE_CUSTOMERS[5], 66, 5),
]

// BOM 的 Excel：像真实客户文件那样有标题栏、版本、日期，然后是表头与数据
export const bomWorkbook = (bom: SampleBom) => {
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'AutoBOM sample'
  const sheet = workbook.addWorksheet(bom.sheetName, { views: [{ state: 'frozen', ySplit: 9 }] })
  const zh = bom.customer.language === 'zh'
  const info: Array<[string, string, string, string]> = [
    [zh ? '项目' : 'Project', bom.customer.projectName, zh ? '板名' : 'Board', bom.customer.boardName],
    [zh ? '版本' : 'Revision', 'V1.3', zh ? '日期' : 'Date', '2026-11-18'],
    [zh ? '客户' : 'Customer', bom.customer.name, zh ? '联系人' : 'Contact', zh ? '王工' : 'J. Meyer'],
    [zh ? '设计' : 'Designed by', zh ? '硬件部' : 'Hardware team', zh ? '页' : 'Sheet', '1 / 1'],
  ]
  info.forEach((row, rowIndex) => {
    sheet.getCell(`A${rowIndex + 1}`).value = row[0]
    sheet.getCell(`B${rowIndex + 1}`).value = row[1]
    sheet.getCell(`E${rowIndex + 1}`).value = row[2]
    sheet.getCell(`F${rowIndex + 1}`).value = row[3]
    sheet.getCell(`A${rowIndex + 1}`).font = { bold: true }
    sheet.getCell(`E${rowIndex + 1}`).font = { bold: true }
  })
  sheet.getCell('A6').value = zh ? '说明：本文件为客户 BOM，位号区间表示同一物料的多个位置；DNP / NC 表示不贴。' : 'Notes: customer BOM. Designator ranges denote multiple placements; DNP / NC rows are not fitted.'
  const headerRow = 9
  // 列头用导入器内置认得的别名；客户用自己的叫法（如「制造商料号」）时要配导入配置
  const headers = zh
    ? ['序号', '位号', '数量', '描述', '制造商', '制造商PN', '客户料号', '封装', '层', '备注']
    : ['Item', 'Designator', 'Quantity', 'Description', 'Manufacturer', 'MPN', 'CustomerPN', 'Package', 'Layer', 'Notes']
  headers.forEach((header, index) => {
    const cell = sheet.getCell(headerRow, index + 1)
    cell.value = header
    cell.font = { bold: true }
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDDEBF7' } }
  })
  bom.rows.forEach((row, index) => {
    const line = headerRow + 1 + index
    const qty = expandCount(row.refdes) * row.qty
    // 自检：数量必须是正整数。第一版展开区间时取错了捕获组，算出 NaN，写进 Excel 成了空值，整批数据看着都对、数量全是空
    if (!Number.isInteger(qty) || qty <= 0) throw new Error(`样本 BOM 的数量不对：${row.refdes} × ${row.qty} = ${qty}`)
    sheet.getCell(line, 1).value = index + 1
    sheet.getCell(line, 2).value = row.refdes
    sheet.getCell(line, 3).value = qty
    sheet.getCell(line, 4).value = row.description
    sheet.getCell(line, 5).value = row.manufacturer || ''
    sheet.getCell(line, 6).value = row.mpn || ''
    sheet.getCell(line, 7).value = row.customerPN
    sheet.getCell(line, 8).value = row.pkg || ''
    sheet.getCell(line, 9).value = row.layer || ''
    sheet.getCell(line, 10).value = row.remark || ''
  })
  sheet.columns.forEach((column) => {
    column.width = 16
  })
  sheet.getColumn(2).width = 22
  sheet.getColumn(4).width = 40
  sheet.getColumn(6).width = 28
  sheet.getColumn(7).width = 24
  sheet.getColumn(10).width = 12
  return workbook
}

export const bomFileLabel = (bom: SampleBom) => `${bom.customer.boardName}-${bom.customer.code}.xlsx`

// 稳定的内容哈希：按行文本算（不依赖 Excel 文件字节），同一份数据每次一样
export const bomContentHash = (bom: SampleBom) =>
  createHash('sha256')
    .update(bom.rows.map((row) => [row.refdes, row.qty, row.description, row.mpn || '', row.customerPN, row.remark || ''].join('|')).join('\n'))
    .digest('hex')

export const SAMPLE_DIR = path.resolve(process.cwd(), 'storage/quotation-samples')
