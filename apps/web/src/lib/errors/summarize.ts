// 意外错误的摘要（清单第 141 节，只有纯函数）：落库之前把错误对象与请求压成几段定长的文字，并抹掉里面可能带着的口令。
// 原始错误照旧整份进服务端日志；落库的只有这里的几段，运维台凭追踪号查出来给人看（只有管理员读得到）。
// 不取请求体、查询串与请求头：地址里有查询串时只留路径

export const ERROR_NAME_MAX = 64
export const ERROR_MESSAGE_MAX = 1000
export const ERROR_CODE_MAX = 64
export const ERROR_STACK_MAX = 4000
export const REQUEST_METHOD_MAX = 10
export const REQUEST_PATH_MAX = 200

export type ErrorSummary = {
  name: string
  message: string
  code: string | null
  stack: string | null
}

export type RequestContext = {
  method: string
  path: string | null
}

const clip = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`)
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

// 当成口令的键名（不分大小写）。命中之后等号或冒号后面的取值整段抹掉
const SECRET_KEY =
  '(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|signing[_-]?secret|authorization|cookie|set-cookie|口令|密码|密钥)'
const QUOTED_SECRET_DOUBLE = new RegExp(`(${SECRET_KEY}\\s*["']?\\s*[:=：]\\s*)"[^"]*"`, 'gi')
const QUOTED_SECRET_SINGLE = new RegExp(`(${SECRET_KEY}\\s*["']?\\s*[:=：]\\s*)'[^']*'`, 'gi')
const PAIR_SECRET = new RegExp(`(${SECRET_KEY}\\s*["']?\\s*[:=：]\\s*)([^\\s,;&}\\]"']+)`, 'gi')
const USERINFO_SECRET = /([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^@\s/]+)@/gi
const PASSWORD_ONLY_SECRET = /([a-z][a-z0-9+.-]*:\/\/):([^@\s/]+)@/gi
const BEARER_SECRET = /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/g
// Authorization 头是「方式 + 空格 + 凭据」两段（Basic、Digest、Bearer），两段一起抹掉
const AUTHORIZATION_SECRET = /(\bauthorization\s*["']?\s*[:=：]\s*)[^\s"',;]+(?:\s+[^\s"',;&}]*)?/gi

// 键值里的取值一直取到空白为止（宁可多抹）。末尾多出来的右括号不算口令——口令里的括号是成对的，多出来的是句子的标点：
// 「(password=hunter2)」抹成「(password=***)」，右括号不跟着吃掉
const countChar = (text: string, char: string): number => text.split(char).length - 1
const splitTrailingParens = (value: string): { value: string; tail: string } => {
  let rest = value
  let tail = ''
  while (rest.endsWith(')') && countChar(rest, ')') > countChar(rest, '(')) {
    rest = rest.slice(0, -1)
    tail += ')'
  }
  return { value: rest, tail }
}

// 抹掉口令：连接串里的 user:password@、password=… 与 "password": "…" 这类键值、Authorization 头、Bearer 令牌。
// 原因里常常直接带着上游给的连接串或整段请求；宁可多抹，也不要把口令写进库里
export const redactSecrets = (text: string): string =>
  text
    .replace(BEARER_SECRET, 'Bearer ***')
    .replace(QUOTED_SECRET_DOUBLE, '$1"***"')
    .replace(QUOTED_SECRET_SINGLE, "$1'***'")
    .replace(USERINFO_SECRET, '$1$2:***@')
    .replace(PASSWORD_ONLY_SECRET, '$1:***@')
    .replace(AUTHORIZATION_SECRET, '$1***')
    .replace(PAIR_SECRET, (_match, lead: string, value: string) => `${lead}***${splitTrailingParens(value).tail}`)

const messageOf = (error: unknown): string => {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  if (typeof error === 'object' && error !== null) {
    const record = error as { message?: unknown }
    if (typeof record.message === 'string') return record.message
    // 没有原因文字的对象（被直接抛出来的普通对象）只记键名，不展开取值
    return `[object] keys: ${Object.keys(error).slice(0, 20).join(',')}`
  }
  return String(error)
}

export const summarizeError = (error: unknown): ErrorSummary => {
  const name = error instanceof Error ? error.name || 'Error' : error === null ? 'null' : typeof error
  const rawCode = typeof error === 'object' && error !== null && 'code' in error ? (error as { code?: unknown }).code : undefined
  const rawStack = error instanceof Error && typeof error.stack === 'string' ? error.stack.replace(/\r\n/g, '\n') : null
  return {
    name: clip(redactSecrets(oneLine(name)), ERROR_NAME_MAX),
    message: clip(redactSecrets(oneLine(messageOf(error))), ERROR_MESSAGE_MAX),
    code: typeof rawCode === 'string' || typeof rawCode === 'number' ? clip(redactSecrets(String(rawCode)), ERROR_CODE_MAX) : null,
    stack: rawStack === null ? null : clip(redactSecrets(rawStack), ERROR_STACK_MAX),
  }
}

// 方法名大写；路径不带查询串，读不出地址时按没有处理
export const requestContextOf = (request: Request): RequestContext => {
  let path: string | null = null
  try {
    path = clip(new URL(request.url).pathname, REQUEST_PATH_MAX)
  } catch {
    path = null
  }
  return { method: clip(request.method.toUpperCase(), REQUEST_METHOD_MAX), path }
}
