// 正则里的捕获组名称（按组序号排列；未命名组为 null）。用于预览里给每个分组标注名称
export const captureGroupNames = (pattern: string): Array<string | null> => {
  const names: Array<string | null> = []
  let inClass = false
  let escaped = false
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]
    if (escaped) {
      escaped = false
      continue
    }
    if (char === '\\') {
      escaped = true
      continue
    }
    if (inClass) {
      if (char === ']') inClass = false
      continue
    }
    if (char === '[') {
      inClass = true
      continue
    }
    if (char !== '(') continue
    if (pattern[index + 1] !== '?') {
      names.push(null)
      continue
    }
    const named = pattern.slice(index + 2).match(/^<([A-Za-z][A-Za-z0-9]*)>/)
    // (?: (?= (?! (?<= (?<! 都不是捕获组
    if (named) names.push(named[1])
  }
  return names
}
