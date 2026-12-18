// BOM 行的 PCB 贴装层（蓝图阶段 10；清单第 193 节）。
// 行上的层是一个文本字段（`layer`，导入配置里可以把某一列映射成它），客户文件里的写法五花八门：Top / Bottom / Both / T / B、
// 顶层 / 底层 / 顶面 / 反面 / 元件面 / 焊接面、1 / 2 / 3、第 3 层、L4、Layer 5、None / 不贴……这里把各种写法归成「第 N 层」的层号：
//   - 顶面一类的写法是第 1 层，底面一类是第 2 层（按贴装面的次序数，不按铜层数）；
//   - 直接写了数字的照数字（第 3 层、L4、5 ……），层号最多四位数（与按层筛选的参数同一上限）；
//   - 两面都有的行同时属于第 1 层与第 2 层；
//   - 明确写了不贴装的（None、不贴……）、写的是封装形式而不是层的（SMD、插件……）与认不出的写法，都不是任何一层（空数组）。
// 层号不落库：各处用到时按这里现算，旧数据自动适用。规范写法只有这一处，别的模块不要自己再写一份认法。

export const TOP_LAYER = 1
export const BOTTOM_LAYER = 2

const CN_DIGITS: Record<string, number> = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }

const chineseNumber = (text: string): number | null => {
  if (/^\d+$/.test(text)) return Number(text)
  if (text in CN_DIGITS) return CN_DIGITS[text]
  const tens = /^([一二三四五六七八九])?十([一二三四五六七八九])?$/.exec(text)
  if (tens) return (tens[1] ? CN_DIGITS[tens[1]] : 1) * 10 + (tens[2] ? CN_DIGITS[tens[2]] : 0)
  return null
}

const TOP_WORDS = new Set(['t', 'top', 'topside', 'front', 'primary', 'component', 'cs', 'fs', 'up', 'upper', 'a面', 'a侧', '顶', '顶层', '顶面', '顶部', '上', '上面', '上层', '正面', '元件面', '零件面', '元件侧'])
const BOTTOM_WORDS = new Set(['b', 'bottom', 'bottomside', 'back', 'rear', 'secondary', 'solder', 'ss', 'bs', 'down', 'lower', 'b面', 'b侧', '底', '底层', '底面', '底部', '下', '下面', '下层', '反面', '背面', '焊接面', '焊面', '焊接侧'])
const BOTH_WORDS = new Set(['both', 'bothside', 'bothsides', 'tb', 'double', 'twoside', 'twosides', '双面', '两面', '上下', '上下面', '上下两面', '两面都贴', '顶底', '顶底面'])

// 一段写法 → 层号；认不出给空数组
const tokenLayers = (token: string): number[] => {
  if (!token) return []
  // 第 3 层 / 3层 / L4 / Layer 5 / 3 / 三 / 十二 / 2nd
  const numbered = /^(?:第|layer|lvl|l)?([0-9]{1,4}|[一二两三四五六七八九十]{1,3})(?:层|面|侧|side|s|st|nd|rd|th)?$/i.exec(token)
  if (numbered) {
    const value = chineseNumber(numbered[1])
    return value !== null && value >= 1 ? [value] : []
  }
  if (TOP_WORDS.has(token)) return [TOP_LAYER]
  if (BOTTOM_WORDS.has(token)) return [BOTTOM_LAYER]
  if (BOTH_WORDS.has(token)) return [TOP_LAYER, BOTTOM_LAYER]
  return []
}

// 分段写法都没认出来时的退路：整格里带着「顶 / Top」或「底 / Bottom」字样的（顶层贴片、Bottom (SMD)、TOP侧……）
const substringLayers = (text: string): number[] => {
  const top = /top|front|primary|component|顶|正面|元件面/.test(text)
  const bottom = /bottom|back|rear|solder|底|反面|焊接面/.test(text)
  if (top && bottom) return [TOP_LAYER, BOTTOM_LAYER]
  if (top) return [TOP_LAYER]
  if (bottom) return [BOTTOM_LAYER]
  return []
}

// 一格里写的层号（去重、从小到大）；认不出是空数组
export const layerNumbersOf = (text: string | null | undefined): number[] => {
  const raw = String(text ?? '').normalize('NFKC').trim().toLowerCase()
  if (!raw) return []
  const tokens = raw
    // 分隔符与连接词都当空格：Top/Bottom、T & B、顶、底、Top and Bottom
    .replace(/[/\\|,，、;；+&()（）]/g, ' ')
    .replace(/\s(?:and|or)\s/g, ' ')
    .replace(/和|或|与/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
  const found = new Set<number>()
  for (const token of tokens) for (const layer of tokenLayers(token)) found.add(layer)
  if (found.size === 0) return substringLayers(tokens.join(' '))
  return [...found].sort((a, b) => a - b)
}

// 行与行按层先后的比较：层号小的在前，没有层号的排在最后；同一个起始层号的再比后面的层号。
// 返回 0 时由调用方按行号定先后（稳定排序）
export const compareLayerOrder = (a: readonly number[], b: readonly number[]): number => {
  if (a.length === 0 || b.length === 0) return a.length === b.length ? 0 : a.length === 0 ? 1 : -1
  const size = Math.max(a.length, b.length)
  for (let index = 0; index < size; index += 1) {
    const left = a[index]
    const right = b[index]
    if (left === undefined) return -1
    if (right === undefined) return 1
    if (left !== right) return left - right
  }
  return 0
}
