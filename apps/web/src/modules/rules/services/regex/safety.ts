// 正则的静态检查：可编译性与「量词嵌套」程度估计。浏览器端预览与服务端保存校验共用，不依赖任何运行环境。
// 真正的回溯拦截靠服务端的实测（lib/regex/performance），这里只给出提示

export type PatternCompile = { ok: true } | { ok: false; error: string }

export const compilePattern = (pattern: string, flags: string): PatternCompile => {
  try {
    void new RegExp(pattern, flags)
    return { ok: true }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

// 星高（star height）的粗略估计：量词作用的分组内部已经有量词时记为 2，是回溯爆炸的典型形态，如 (a+)+、(\w+[ ]*)+。
// 它不是精确判断——(?:\d+\.)+ 这类常见且无害的写法也会得到 2——所以只用于提示，不用于拦截
export const regexStarHeight = (pattern: string): number => {
  // frames[i]：第 i 层分组内出现过的最高「带量词的项」的高度；frames[0] 是整条表达式
  const frames = [0]
  // 把一个项的高度记入当前层
  const raise = (height: number) => {
    frames[frames.length - 1] = Math.max(frames[frames.length - 1], height)
  }
  // 最近一个完整原子的高度；null 表示还没有可被量词修饰的原子（如紧随左括号之后）
  let atom: number | null = null
  let inClass = false
  let escaped = false
  // 最近一个原子是否已经被量词修饰：其后的 ? 是懒惰修饰符，不再重复计数
  let quantified = false

  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]

    if (escaped) {
      escaped = false
      atom = 0
      quantified = false
      continue
    }
    if (char === '\\') {
      escaped = true
      continue
    }
    if (inClass) {
      if (char === ']') {
        inClass = false
        atom = 0
        quantified = false
      }
      continue
    }
    if (char === '[') {
      inClass = true
      continue
    }
    if (char === '(') {
      frames.push(0)
      atom = null
      quantified = false
      continue
    }
    if (char === ')') {
      const inner = frames.length > 1 ? (frames.pop() as number) : 0
      atom = inner
      quantified = false
      // 不带量词的分组本身也是外层的一个项，高度原样带入
      raise(inner)
      continue
    }
    if (char === '*' || char === '+' || char === '?') {
      if (quantified || atom === null) continue
      raise(atom + 1)
      quantified = true
      continue
    }
    if (char === '{') {
      const range = pattern.slice(index).match(/^\{\d+(,\d*)?\}/)
      if (range && atom !== null && !quantified) {
        raise(atom + 1)
        quantified = true
        index += range[0].length - 1
        continue
      }
    }
    if (char === '|') {
      atom = null
      quantified = false
      continue
    }
    // 其余都是普通原子：字符、. ^ $ 等
    atom = 0
    quantified = false
  }
  // 未闭合的括号（编译会报错）：把各层高度逐层带出，避免留下看着合理的错误结果
  while (frames.length > 1) raise(frames.pop() as number)
  return frames[0]
}
