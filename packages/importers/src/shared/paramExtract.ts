// 参数提示提取：内置工程记数提取器 + 运行期正则算子（regex_patterns）。
// 本模块不依赖 Node 与表格库：服务端的 BOM 导入和浏览器端的正则预览共用同一份实现，
// 预览里看到的提取结果就是导入时写入 parameterHints 的结果
import { isPlaceholderText, normalizeText } from './normalizers'
import { inferParamType, NORMALIZABLE_PARAM_TYPES, RAW_PARAM_TYPES } from './paramTypes'

// 类型推断与关键词表在这里再导出：这个入口不依赖 Node，浏览器端的正则预览只认它
export {
  inferParamType,
  NORMALIZABLE_PARAM_TYPES,
  PARAM_TYPE_KEYWORDS,
  RAW_PARAM_TYPES,
} from './paramTypes'

// 读一格文字：空白、换行并成「|」；占位符（/、无、N/A、- 这些）当作没有填
const cleanText = (value: unknown): string | undefined => {
  const text = normalizeText(value)
    ?.replace(/\t|\r?\n/g, '|')
    .replace(/^~\s*/, '')
    .replace(/\s*~$/, '')
    .trim()
  if (!text || isPlaceholderText(text)) return undefined
  return text
}

// 封装格原文的归一（显示与导出用）：认得出的封装名换成封装名，认不出的整格照留。
// 这里只认最常见的那几种；匹配用的封装提示另见 packageHintOf，认不得的写法不留
export const normalizePackage = (value?: string) => {
  const text = cleanText(value)
  if (!text) return undefined
  const threeDigit = text.match(/(^|\D)([2468]03|402|805)(\D|$)/)
  if (threeDigit) return `0${threeDigit[2]}`
  const smd = text.match(/\b(0201|0402|0603|0805|1206|1210|1812|2512)\b/i)?.[1]
  if (smd) return smd.toUpperCase()
  // SOT-23、SOT-223 的名字后面用连字符接的脚数是封装名的一部分（SOT-23-5 是五脚，SOT-23 是三脚，不是同一个封装）：
  // 先整体认下来，不然下面那条只认得 SOT-23，会把五脚的截成三脚的
  const withPins = text.match(/\bSOT-?(?:23|223)-?\d{1,2}L?\b/i)?.[0]
  if (withPins) return withPins.toUpperCase()
  const named = text.match(/\b(SOT-?23|SOT-?223|SOP-?\d+|TSSOP-?\d+|QFN-?\d+|DIP-?\d+)\b/i)?.[1]
  return named?.toUpperCase() ?? text
}

// 认得出的封装名：「家族 + 数字」的写法，取文字里最先出现的一个。数字后面可以跟最多三个字母（SOD-123FL、DO-214AC、
// TO-220AB、SO16N）；SOT、TSOT、TO 的数字后面可以用连字符或下划线接脚数（SOT-23-5、TO252-5、sot23_5），脚数后面只再认得出 L
// （SOT-23-5V 里的 5V 是电压，不算脚数）；库里对径向引线元件的写法是 RAD10、RADB15。连字符两边允许空白：
// 归一之后的文字会在连字符两边补空格。封装名前后不紧挨着字母或数字：NPNSOT-23 里的 SOT-23、INDRAD8.7 里的 RAD8 都不算；
// 数字后面紧跟小数点的也不算（SOT-230.1A 是 SOT-23 加 0.1A，不是 SOT-230）
const PACKAGE_FAMILY_SOURCE =
  '(?:(?:SOT|TSOT|TO)(?:\\s*[-_]\\s*)?\\d{1,4}(?:\\s*[-_]\\s*\\d{1,2}L?)?|(?:SOT|TSOT|TO|SOD|SO|SOIC|SOP|SSOP|TSSOP|MSOP|HSOP|HVSSOP|DIP|QFN|DFN|TDFN|QFP|LQFP|TQFP|PQFP|LGA|BGA|FBGA|SC|SMD|DO)(?:\\s*[-_]\\s*)?\\d{1,4}[A-Z]{0,3}|RAD[A-Z]?(?:\\s*[-_]\\s*)?\\d{1,3})'
// 不带数字的封装名：只认库里常见、写法又不会撞上别的词的几族——SMA 一族（SMA、SMB、SMC，后面的 F、J、G、FL、L、W、flat 是厂家的后缀）、
// DPAK 一族（DPAK、D-PAK、D2PAK、D3PAK）、MELF 一族（MELF、MINI-MELF、MINIMELF、MICRO-MELF）。
// 这几族来自规则里旧系统的封装名词表；词表里别的写法要么是「家族 + 数字」（上面已经认得），要么不是封装名（SMD、SAME、ME），不并进来。
// 只在认不出「家族 + 数字」的写法时才认这几族（见下）
const DIGITLESS_PACKAGE_SOURCE =
  'SM[ABC](?:(?:FL|F|J|G|flat)|(?:\\s*[-_]?\\s*)?(?:FL|L|W))?|D[23]?(?:\\s*[-_]?\\s*)?PAK|(?:MINI|MICRO)?(?:\\s*[-_]?\\s*)?MELF'
// 封装名前后不紧挨着字母或数字，数字后面不紧跟小数点（道理见上）
const packageNamePattern = (source: string) => new RegExp(`(?<![A-Za-z0-9])(?:${source})(?![A-Za-z0-9]|\\.\\d)`, 'i')
const PACKAGE_FAMILY_NAME = packageNamePattern(PACKAGE_FAMILY_SOURCE)
// 不带数字的封装名是补缺的：文字里有「家族 + 数字」的写法时用它，不带数字的不来顶替
// （「SMA, DO214AC」里的两个名字说的是同一个封装，认后面那个 DO214AC，与只写了 DO214AC 的行对得上）
const DIGITLESS_PACKAGE_NAME = packageNamePattern(DIGITLESS_PACKAGE_SOURCE)

const recognizePackageName = (text: string): string | undefined => {
  const threeDigit = text.match(/(^|\D)([2468]03|402|805)(\D|$)/)
  if (threeDigit) return `0${threeDigit[2]}`
  const smd = text.match(/\b(0201|0402|0603|0805|1206|1210|1812|2512)\b/i)?.[1]
  if (smd) return smd.toUpperCase()
  const name = PACKAGE_FAMILY_NAME.exec(text) ?? DIGITLESS_PACKAGE_NAME.exec(text)
  return name?.[0].replace(/\s+/g, '').toUpperCase()
}

// 像一个封装名的写法：不超过这么多个字符
const PACKAGE_NAME_MAX_LENGTH = 24

// 封装格里短短的一个写法，客户有自己的代号时也当成封装（relay_ld1、HWQFN(32)、SMB (DO-214AA)）；
// 再长的、或者像一句话的（空格隔开的词超过两个、带逗号或分号），是写错了位置的描述，不算封装
const isPackageNameLike = (text: string) =>
  text.length <= PACKAGE_NAME_MAX_LENGTH && text.split(/\s+/).length <= 2 && !/[,;，；]/.test(text)

// 匹配用的封装提示。封装格里短短的一个写法照原来的办法归一：认得出常见封装名的换成封装名，认不出的整格照留
// （客户自己的代号、SMB (DO-214AA) 这样的复合写法都留着——从里面再抠出 DO-214AA，库里写成 SMB(DO-214AA) 的就对不上了）。
// 封装格里是一句话、或者从描述里找的时候，只认得出封装名才算有，别的一概不留：整段描述带着去查，带封装的两档参数查询
// 对不上任何一条参数记录，还会把这一行的「全关参一致」拉成「非全关参」
export const packageHintOf = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined
  const text = cleanText(value)
  if (!text) return undefined
  return isPackageNameLike(text) ? normalizePackage(text) : recognizePackageName(text)
}

// 从一段文字（描述）里找封装：只认得出封装名才算有。认不出时返回空，整段描述留在描述里，不进封装
export const extractPackageFromDescription = (description?: string): string | undefined => {
  const text = cleanText(description)
  return text ? recognizePackageName(text) : undefined
}

export const normalizeLegacyParameterText = (value?: string) =>
  cleanText(value)
    ?.replace(/_/g, '   ')
    .replace(/±/g, ' ±')
    .replace(/[，,]/g, ' , ')
    .replace(/[；;]/g, ' ; ')
    .replace(/[（）]/g, (item) => (item === '（' ? ' ( ' : ' ) '))
    .replace(/[()]/g, (item) => ` ${item} `)
    .replace(/-/g, ' - ')
    .replace(/W\//gi, 'W /')
    .replace(/&/g, ' & ')
    .replace(/\s+/g, ' ')
    .trim()

const toEngineeringNumber = (raw: string, unit: string) => {
  const value = Number(raw.replace(',', '.'))
  if (!Number.isFinite(value)) return undefined
  const normalizedUnit = unit.toLowerCase()
  if (['g', 'gohm', 'gω'].includes(normalizedUnit)) return value * 1_000_000_000
  if (['m', 'mohm', 'mω'].includes(normalizedUnit)) return value * 1_000_000
  if (['k', 'kohm', 'kω'].includes(normalizedUnit)) return value * 1_000
  if (normalizedUnit === 'mohm_low') return value / 1000
  return value
}

const extractResistance = (text: string) => {
  const inline = text.match(/\b(\d+(?:[.,]\d+)?)(R|K|M|G)(\d*)\b/i)
  if (inline) {
    const number = inline[3] ? `${inline[1]}.${inline[3]}` : inline[1]
    const value = toEngineeringNumber(number, inline[2])
    return value === undefined ? undefined : `${value.toFixed(6)}R`
  }

  // 注意结尾用负向前瞻而非 \b：Ω 等符号单位属于非 ASCII 字符，其后跟 ±/&/空格时 \b 永远不成立
  const explicit = text.match(/\b(\d+(?:[.,]\d+)?)\s*(m\s?ohm|mΩ|Ω|ohm|R|K\s?ohm|KΩ|K|M\s?ohm|MΩ|M|G\s?ohm|GΩ|G)(?![A-Za-z0-9])/i)
  if (!explicit) return undefined
  const rawUnit = explicit[2].replace(/\s+/g, '').toLowerCase()
  const unit = rawUnit === 'mohm' || rawUnit === 'mω' ? 'mohm_low' : rawUnit.replace('Ω', 'ω')
  const value = toEngineeringNumber(explicit[1], unit)
  return value === undefined ? undefined : `${value.toFixed(6)}R`
}

const extractCapacitance = (text: string) => {
  // 工程记数容值（2N2=2.2nF / 4U7=4.7µF / 22N=22nF）：字母作小数点，N/P/U 对应 nF/pF/µF
  const inline = text.match(/\b(\d+)(N|P|U)(\d*)\b/i)
  if (inline) {
    const number = inline[3] ? `${inline[1]}.${inline[3]}` : inline[1]
    const value = Number(number)
    if (Number.isFinite(value)) {
      const uf = inline[2].toUpperCase() === 'P' ? value / 1_000_000 : inline[2].toUpperCase() === 'N' ? value / 1000 : value
      return `${uf.toFixed(9)}uf`
    }
  }

  // 单位不分大小写：客户表里常把微法整格写成大写（2.2UF、100UF），只写了大写单位的行原先读不出容值
  const match = text.match(/\b(\d+(?:[.,]\d+)?)\s*(pf|nf|uf|µf|μf|mf)\b/i)
  if (!match) return undefined
  const value = Number(match[1].replace(',', '.'))
  if (!Number.isFinite(value)) return undefined
  const unit = match[2].toLowerCase()
  const uf = unit.startsWith('p') ? value / 1_000_000 : unit.startsWith('n') ? value / 1000 : unit.startsWith('m') ? value * 1000 : value
  return `${uf.toFixed(9)}uf`
}

const extractInductance = (text: string) => {
  // 单位不分大小写，道理同容值（10UH、4.7NH）
  const match = text.match(/\b(\d+(?:[.,]\d+)?)\s*(nh|uh|µh|μh|mh)\b/i)
  if (!match) return undefined
  const value = Number(match[1].replace(',', '.'))
  if (!Number.isFinite(value)) return undefined
  const unit = match[2].toLowerCase()
  const mh = unit.startsWith('n') ? value / 1_000_000 : unit.startsWith('u') || unit.startsWith('µ') || unit.startsWith('μ') ? value / 1000 : value
  return `${mh.toFixed(12)}mH`
}

const extractTolerance = (text: string) => {
  const percent = text.match(/±\s*(0\.5|1|2|5|10|20|30)\s*%/)
  if (percent) return ({ '0.5': 'D', '1': 'F', '2': 'G', '5': 'J', '10': 'K', '20': 'M', '30': 'N' } as Record<string, string>)[percent[1]]
  return text.match(/\b(E|L|P|W|B|C|D|F|G|H|J|K|M|N)\b/)?.[1]?.toUpperCase()
}

// 交流耐压的写法：VAC、V AC、V-AC，或者 AC 写在数字前面（AC 250V、AC250V）。
// 数字前面紧挨着字母也认：客户表里安规电容的描述常把字母与数字连着写（…470N M 305VAC、…K275VAC），
// 交流单位写得很明确，不会与料号里的数字混起来；直流的写法仍然要求数字前面是一个完整的词
const acVoltagePattern = /(?<![0-9.,])(\d+(?:[.,]\d+)?)\s*V\s*-?\s*AC\b|\bAC\s*-?\s*(\d+(?:[.,]\d+)?)\s*V\b/i

const extractVoltage = (text: string) => {
  // 工程记数电压（3V3=3.3V / 5V0=5.0V）：字母作小数点，须前后都是数字避免误吞 220V 等显式单位
  const inline = text.match(/\b(\d+)V(\d+)\b/i)
  if (inline) {
    const value = Number(`${inline[1]}.${inline[2]}`)
    if (Number.isFinite(value)) return `${value.toFixed(4)}VDC`
  }

  const ofNumber = (raw: string | undefined, unit: string) => {
    if (!raw) return undefined
    const value = Number(raw.replace(',', '.'))
    return Number.isFinite(value) ? `${value.toFixed(4)}${unit}` : undefined
  }

  // 交流耐压归 VAC：交流与直流是两个量，275VAC 的安规电容不是 275VDC 的电容（匹配时按单位分开比）
  const ac = text.match(acVoltagePattern)
  const alternating = ofNumber(ac?.[1] ?? ac?.[2], 'VAC')
  if (alternating) return alternating

  // 写了 VRRM 的照留（库里半导体的耐压就这么记），匹配时与 VDC 当同一种参数比；其余的写法（100V、100VDC）与不带单位的电压都归 VDC
  const match = text.match(/\b(\d+(?:[.,]\d+)?)\s*(V|VDC|VRRM|VAC)\b/i)
  if (!match) return undefined
  const unit = match[2].toUpperCase()
  return ofNumber(match[1], unit === 'V' ? 'VDC' : unit)
}

const extractPower = (text: string) => {
  const fraction = text.match(/\b1\s*\/\s*(2|4|8|10|16)\s*W(S)?\b/i)
  if (fraction) return `${(1 / Number(fraction[1])).toFixed(6)}W${fraction[2] ? 'S' : ''}`
  const match = text.match(/\b(\d+(?:[.,]\d+)?)\s*W(S)?\b/i)
  if (!match) return undefined
  const value = Number(match[1].replace(',', '.'))
  return Number.isFinite(value) ? `${value.toFixed(6)}W${match[2] ? 'S' : ''}` : undefined
}

export const extractParameterHints = (input: {
  text?: string
  category?: string
  packageRaw?: string
  patterns?: ParameterPattern[]
}) => {
  const text = normalizeLegacyParameterText([input.packageRaw, input.text].filter(Boolean).join(' ')) || ''
  const hints = {
    category: input.category,
    // 封装格先给；封装格里没有可用的封装时，再从整段文字里认封装名（认不出就没有）
    package: packageHintOf(input.packageRaw) ?? extractPackageFromDescription(text),
    resistance: extractResistance(text),
    capacitance: extractCapacitance(text),
    tolerance: extractTolerance(text),
    voltage: extractVoltage(text),
    power: extractPower(text),
    inductance: extractInductance(text),
  }
  if (input.patterns && input.patterns.length > 0) applyParameterPatterns(hints, text, input.patterns)
  return hints
}

// 运行期参数算子（regex_patterns，v0.5.2）：内置提取未覆盖的类型，用库内算子找片段
// 片段优先取首个捕获组（算子通常用分组圈定参数本体），再交给对应内置归一化器；
// 无归一化器的类型（电流/温度特性/寿命/工作温度）按原文保留。
export type ParameterPattern = { name?: string; pattern: string; flags?: string }

const applyParameterPatterns = (
  hints: Record<string, unknown>,
  text: string,
  patterns: ParameterPattern[],
) => {
  const byType = new Map<string, ParameterPattern[]>()
  for (const item of patterns) {
    const type = inferParamType(item.name || '')
    if (type === 'regex') continue
    const list = byType.get(type) || []
    list.push(item)
    byType.set(type, list)
  }

  for (const [type, list] of byType) {
    if (hints[type] !== undefined && hints[type] !== '') continue
    for (const item of list) {
      let regex: RegExp
      try {
        regex = new RegExp(item.pattern, item.flags || 'i')
      } catch {
        continue
      }
      const match = regex.exec(text)
      if (!match) continue
      // 用完整匹配而非首个捕获组：遗留算子的组1常是分隔符（空格/斜杠），参数本体在整体命中里
      const segment = String(match[0] ?? '').trim()
      if (!segment) continue

      if (NORMALIZABLE_PARAM_TYPES.includes(type as never)) {
        const normalized = normalizeSegmentByType(type, segment)
        if (normalized !== undefined && normalized !== '') {
          hints[type] = normalized
          break
        }
      } else if (RAW_PARAM_TYPES.includes(type as never)) {
        hints[type] = segment
        break
      }
    }
  }
}

const normalizeSegmentByType = (type: string, segment: string): string | undefined => {
  switch (type) {
    case 'resistance':
      return extractResistance(segment)
    case 'capacitance':
      return extractCapacitance(segment)
    case 'inductance':
      return extractInductance(segment)
    case 'tolerance':
      return extractTolerance(segment)
    case 'voltage':
      return extractVoltage(segment)
    case 'power':
      return extractPower(segment)
    case 'package':
      return normalizePackage(segment) ?? undefined
    default:
      return undefined
  }
}
