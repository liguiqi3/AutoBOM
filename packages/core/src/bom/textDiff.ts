// 格子里的逐字高亮（纯函数，零依赖）：并排差异表里一个格子两侧的文字按「词」比，找出两边各自多出来的那几个词，
// 像 Git Diff 里一行之内变了的那一段——左侧多出来的标红、右侧多出来的标绿，没变的部分照常显示。
// 词的切法：连续的字母与数字是一个词（10k、0402、1002F），连字符、百分号这类符号各算一个，汉字与非 ASCII 的字符每个字一个词；
// 比较时不分大小写、不管空白的多少。两段文字差得太远时不标（整格上色就够了，标出来全是碎块）
export type TextDiffSegment = { type: 'same' | 'del' | 'ins'; text: string }

export type CellTextDiff = {
  // 左侧：没变的与左侧多出来的
  left: TextDiffSegment[]
  // 右侧：没变的与右侧多出来的
  right: TextDiffSegment[]
  // 没变的词（不计空白）占较短一段的比例
  ratio: number
}

// 每一侧最多比多少个词；再长的（异常长的备注）退回只比公共的前后缀
const MAX_TOKENS = 160
const DEFAULT_MIN_RATIO = 0.4

export const tokenizeCellText = (text: string): string[] => {
  const tokens: string[] = []
  let run = ''
  const flush = () => {
    if (run) tokens.push(run)
    run = ''
  }
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    if (char === ' ' || char === '\t' || char === '\u00a0' || char === '\u3000') {
      flush()
      if (tokens[tokens.length - 1] !== ' ') tokens.push(' ')
    } else if (code < 0x80 && /[A-Za-z0-9]/.test(char)) {
      run += char
    } else {
      flush()
      tokens.push(char)
    }
  }
  flush()
  return tokens
}

// 比较时用的键：空白都算同一个，字母不分大小写
const keyOf = (token: string) => (token === ' ' ? ' ' : token.toLowerCase())

const push = (segments: TextDiffSegment[], type: TextDiffSegment['type'], text: string) => {
  if (!text) return
  const last = segments[segments.length - 1]
  if (last && last.type === type) last.text += text
  else segments.push({ type, text })
}

const isSpace = (token: string) => token === ' '

const totalChars = (segments: TextDiffSegment[], types: TextDiffSegment['type'][]) => segments.filter((segment) => types.includes(segment.type)).reduce((sum, segment) => sum + segment.text.length, 0)

// 最长公共子序列（词为单位）。返回两侧各自的段，以及没变的词（不计空白）占较短一段的比例
const diffTokens = (a: string[], b: string[]): { left: TextDiffSegment[]; right: TextDiffSegment[]; ratio: number } => {
  const n = a.length
  const m = b.length
  // lcs[i][j]：a 的后 i 个与 b 的后 j 个的最长公共长度；用一维数组按行存，行宽 m + 1
  const width = m + 1
  const table = new Uint16Array((n + 1) * width)
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      table[i * width + j] = keyOf(a[i]) === keyOf(b[j]) ? table[(i + 1) * width + j + 1] + 1 : Math.max(table[(i + 1) * width + j], table[i * width + j + 1])
    }
  }
  const left: TextDiffSegment[] = []
  const right: TextDiffSegment[] = []
  let i = 0
  let j = 0
  let same = 0
  while (i < n && j < m) {
    if (keyOf(a[i]) === keyOf(b[j])) {
      push(left, 'same', a[i])
      push(right, 'same', b[j])
      if (!isSpace(a[i])) same += 1
      i += 1
      j += 1
    } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
      push(left, 'del', a[i])
      i += 1
    } else {
      push(right, 'ins', b[j])
      j += 1
    }
  }
  while (i < n) push(left, 'del', a[i++])
  while (j < m) push(right, 'ins', b[j++])
  const words = (tokens: string[]) => tokens.filter((token) => !isSpace(token)).length
  return { left, right, ratio: same / Math.max(1, Math.min(words(a), words(b))) }
}

// 太长时的退路：只比公共的前缀与后缀，中间整段算换掉了（比例按字符数算）
const diffByEdges = (a: string, b: string): { left: TextDiffSegment[]; right: TextDiffSegment[]; ratio: number } => {
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1
  const left: TextDiffSegment[] = []
  const right: TextDiffSegment[] = []
  push(left, 'same', a.slice(0, head))
  push(right, 'same', b.slice(0, head))
  push(left, 'del', a.slice(head, a.length - tail))
  push(right, 'ins', b.slice(head, b.length - tail))
  push(left, 'same', a.slice(a.length - tail))
  push(right, 'same', b.slice(b.length - tail))
  return { left, right, ratio: (head + tail) / Math.max(1, Math.min(a.length, b.length)) }
}

// 两侧文字的逐词差异。两边一样、有一边是空白、或差得太远（没变的词不到较短一段的 minRatio）时回 null，调用处照常显示原文
export const diffCellText = (before: string, after: string, options: { minRatio?: number } = {}): CellTextDiff | null => {
  const minRatio = options.minRatio ?? DEFAULT_MIN_RATIO
  const a = String(before ?? '')
  const b = String(after ?? '')
  if (!a.trim() || !b.trim()) return null
  const aTokens = tokenizeCellText(a)
  const bTokens = tokenizeCellText(b)
  const sameTokens = aTokens.length === bTokens.length && aTokens.every((token, index) => keyOf(token) === keyOf(bTokens[index]))
  if (sameTokens) return null
  const diff = aTokens.length > MAX_TOKENS || bTokens.length > MAX_TOKENS ? diffByEdges(a, b) : diffTokens(aTokens, bTokens)
  const { left, right, ratio } = diff
  if (ratio < minRatio) return null
  if (totalChars(left, ['del']) === 0 && totalChars(right, ['ins']) === 0) return null
  return { left, right, ratio }
}
