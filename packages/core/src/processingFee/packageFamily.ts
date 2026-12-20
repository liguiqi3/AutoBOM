// 封装族：把一个封装写法（原文或封装键）归成「尺寸码」或「字母族」，给基线取费与 DFM 检查用。
// 输入先过 matching/packageKeyOf 的同一道归一（大小写与分隔符折掉、四位尺寸码后面接的厚度码吞掉、
// 没有封装的写法键是空的），所以喂原文与喂键是同一个结果。
//
// 尺寸码（kind: 'size'）只认整键就是一个尺寸码的写法：
//   - 英制（本仓的口径，基线按它分档）：01005、0201、0402、0603、0805、1206、1210、1812、2010、2512；
//   - 公制换成对应的英制档再返回（键存的是英制档名）。只收「不会撞上英制码」的公制码：
//     1005→0402（1.0×0.5mm）、1608→0603（1.6×0.8mm）、2012→0805（2.0×1.25mm）、3216→1206（3.2×1.6mm）、
//     3225→1210、4532→1812、5025→2010、6432→2512。
//     0402、0603 这类四位数按行业惯例当英制读（0603 = 1.6×0.8mm），不按公制折——它们先被上面的英制表认走。
//     注意 1005 是英制 0402、不是 0201——0.6×0.3mm 的英制 0201 对应的公制码是 0603；
//     需求读法里写的「1005 → 0201」按尺寸对照是笔误，这里按尺寸对照做（见测试）。
//
// 字母族（kind: 'family'）按键开头的字母认，长的在前（TSSOP 要抢在 SSOP 前面认，虽然前缀本身不撞，
// 但 TSOT/SOT 这类别名靠次序保证）；族名归一到基线里用的那几族，别名（SOIC、TSOT、TQFP 这些）
// 折到所属的族上，注释里写明折法。都认不出是 kind: 'none'。
// 没有封装的键（N/A、无、纯符号，packageKeyOf 已经给空）也是 'none'。
import { packageKeyOf } from '../matching/packageKey'

export type PackageFamily = { kind: 'size' | 'family' | 'none'; family: string }

// 英制尺寸码 → 基线分档用；键就是这个码
const IMPERIAL_SIZES = new Set(['01005', '0201', '0402', '0603', '0805', '1206', '1210', '1812', '2010', '2512'])

// 公制尺寸码 → 英制档名（按外形尺寸换算，见文件头注释）
const METRIC_TO_IMPERIAL: Record<string, string> = {
  '1005': '0402',
  '1608': '0603',
  '2012': '0805',
  '3216': '1206',
  '3225': '1210',
  '4532': '1812',
  '5025': '2010',
  '6432': '2512',
}

// 键的前缀 → 族名。别名折到所属族：TSOT 是 SOT 的薄型（SOT23 的薄型写法 TSOT23）、SOIC 与 TSOP、HSOP 是 SOP 一族、
// HVSSOP 折 SSOP、TQFP/PQFP 折 QFP、TQFN 折 QFN、FBGA 折 BGA、D3PAK 与 D2PAK 同族（TO-263 一类）、
// PDIP 折 DIP、MINI-MELF / MICRO-MELF 折 MELF。TO-252 / TO-263 这类封装按前缀归 TO——它们就是 DPAK / D2PAK，
// 基线里 TO 与 DPAK / D2PAK 同档（0.30 元），族名按 TO 记不影响取费。
const FAMILY_PREFIXES: ReadonlyArray<readonly [string, string]> = (
  [
    ['MICROMELF', 'MELF'],
    ['MINIMELF', 'MELF'],
    ['HVSSOP', 'SSOP'],
    ['TSSOP', 'TSSOP'],
    ['TSOT', 'SOT'],
    ['TSOP', 'SOP'],
    ['SOIC', 'SOP'],
    ['HSOP', 'SOP'],
    ['MSOP', 'MSOP'],
    ['SSOP', 'SSOP'],
    ['LQFP', 'LQFP'],
    ['TQFP', 'QFP'],
    ['PQFP', 'QFP'],
    ['TQFN', 'QFN'],
    ['FBGA', 'BGA'],
    ['D2PAK', 'D2PAK'],
    ['D3PAK', 'D2PAK'],
    ['DPAK', 'DPAK'],
    ['PDIP', 'DIP'],
    ['MELF', 'MELF'],
    ['SOP', 'SOP'],
    ['SOT', 'SOT'],
    ['SOD', 'SOD'],
    ['QFN', 'QFN'],
    ['QFP', 'QFP'],
    ['BGA', 'BGA'],
    ['LGA', 'LGA'],
    ['DFN', 'DFN'],
    ['DIP', 'DIP'],
    ['SIP', 'SIP'],
    ['TO', 'TO'],
  ] as ReadonlyArray<readonly [string, string]>
).slice().sort((a, b) => b[0].length - a[0].length)

// 封装写法（原文或键）→ 封装族；认不出给 { kind: 'none', family: '' }
export const packageFamilyOf = (packageKeyOrRaw: unknown): PackageFamily => {
  const key = packageKeyOf(packageKeyOrRaw)
  if (!key) return { kind: 'none', family: '' }
  if (IMPERIAL_SIZES.has(key)) return { kind: 'size', family: key }
  const metric = METRIC_TO_IMPERIAL[key]
  if (metric) return { kind: 'size', family: metric }
  for (const [prefix, family] of FAMILY_PREFIXES) {
    if (key.startsWith(prefix)) return { kind: 'family', family }
  }
  return { kind: 'none', family: '' }
}
