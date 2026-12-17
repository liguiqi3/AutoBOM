// 封装键：行的封装与物料库的封装各算一次，按键比。物料库一侧的键另存在 material_parameters.package_key 里
// （导入时与集合钩子写入），行一侧在匹配时现算，早先导入的行不用重新导入。
//
// 写法上只差大小写与分隔符（空白、连字符、下划线）的是同一个封装：SOT-23 与 SOT23、sod323 与 SOD-323、_0603_ 与 0603。
// 「尺寸码 + 厚度码」按尺寸码算：有的客户在四位尺寸码后面用分隔符接一个厚度码（0603_06、1206_075、2520-10），库里只有尺寸码。
// 没有封装的写法键是空的：空白、只有符号（/、-）、0、no_package、数据缺失、n.v.、N/A 这类。键是空的封装不参与比较，也不算命中。
//
// 点号不当分隔符：尺寸式写法里点号是小数点（d(0.65)），去掉会把 l(1.0) 与 l(10) 并成一个。
// 规则里的封装别名不在这里：别名跟着规则版本走，匹配时在键上再套一层（simpleMatcher 的 packageKeyAliasesOf）。

const SEPARATORS = /[\s\-_]+/g
const LEADING_OR_TRAILING_SEPARATORS = /^[\s\-_]+|[\s\-_]+$/g
const SIZE_CODE_WITH_THICKNESS = /^(\d{4})(?:[\s\-_]+\d+(?:\.\d+)?)?$/
const NO_PACKAGE = new Set(['NOPACKAGE', 'N/A', 'NA', 'NONE', 'NULL', 'N.V.', '数据缺失', '无', '0'])
const HAS_LETTER_OR_DIGIT = /[\p{L}\p{N}]/u

export const packageKeyOf = (value: unknown): string => {
  let key = String(value ?? '').trim().toUpperCase()
  if (!key) return ''
  // 先去掉首尾的分隔符：_0603_ 这种写法两头带分隔符，不去掉就认不出尺寸码
  key = key.replace(LEADING_OR_TRAILING_SEPARATORS, '')
  const sized = SIZE_CODE_WITH_THICKNESS.exec(key)
  if (sized) return sized[1]
  key = key.replace(SEPARATORS, '')
  if (!HAS_LETTER_OR_DIGIT.test(key)) return ''
  return NO_PACKAGE.has(key) ? '' : key
}
