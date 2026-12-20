import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// 路由里的 handleRouteError(...) 一律把请求对象传进去（第三个参数）：意外错误落库时才知道是哪个接口（清单第 141 节）。
// 新写的路由漏了，这里就红；漏了的那几处列在失败信息里
const APP = path.resolve(import.meta.dirname, '../../app')

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) return walk(full)
    return name === 'route.ts' ? [full] : []
  })

// 从 open（左括号的下标）找到配对的右括号，按顶层逗号切开参数
const topLevelArgs = (text: string, open: number): string[] | null => {
  let depth = 0
  let quote: string | null = null
  let start = open + 1
  const args: string[] = []
  for (let i = open; i < text.length; i += 1) {
    const ch = text[i]
    if (quote) {
      if (ch === '\\') i += 1
      else if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch
    else if (ch === '(' || ch === '[' || ch === '{') depth += 1
    else if (ch === ')' || ch === ']' || ch === '}') {
      depth -= 1
      if (depth === 0) {
        if (text.slice(start, i).trim() !== '') args.push(text.slice(start, i).trim())
        return args
      }
    } else if (ch === ',' && depth === 1) {
      args.push(text.slice(start, i).trim())
      start = i + 1
    }
  }
  return null
}

describe('路由的失败出口都带着请求对象', () => {
  it('每个 route.ts 里的 handleRouteError(...) 至少有三个参数（错误、语言、请求对象）', () => {
    const missing: string[] = []
    let calls = 0
    for (const file of walk(APP)) {
      const text = readFileSync(file, 'utf8')
      for (const match of text.matchAll(/handleRouteError\(/g)) {
        // 行内注释里的不算
        const lineStart = text.lastIndexOf('\n', match.index) + 1
        if (text.slice(lineStart, match.index).includes('//')) continue
        calls += 1
        const args = topLevelArgs(text, match.index + 'handleRouteError'.length)
        const line = text.slice(0, match.index).split('\n').length
        if (args === null) missing.push(`${path.relative(APP, file)}:${line} 参数表找不到右括号`)
        else if (args.length < 3) missing.push(`${path.relative(APP, file)}:${line} 只有 ${args.length} 个参数`)
      }
    }
    // 守护本身要扫得到东西：一个调用都没有说明路径找错了
    expect(calls).toBeGreaterThan(100)
    expect(missing).toEqual([])
  })

  // jsonError 的第五个参数是响应头与额外顶层字段的对象（{ headers } / { headers, extra }）。
  // 把限流头记录本身当第五参传（headers 变量，或直接写 rateLimitHeaders(...)）类型检查不报错——
  // Record<string, string> 对可选属性的形状按索引签名兼容——运行时却取不到 init.headers，
  // 413 / 422 的响应丢掉限流头。boms/import、boms、boms/[id]、jobs/[id]、jobs/[id]/retry-auto-sync
  // 与 materials/[id]/usage 曾共 15 处这样丢过头；要传现成的对象就摊开写 { ...init }
  it('route.ts 里 jsonError(...) 的第五个实参必须是响应头对象字面量（{ headers } / { headers, extra }）', () => {
    const bad: string[] = []
    let calls = 0
    for (const file of walk(APP)) {
      const text = readFileSync(file, 'utf8')
      for (const match of text.matchAll(/jsonError\(/g)) {
        // 行内注释里的不算
        const lineStart = text.lastIndexOf('\n', match.index) + 1
        if (text.slice(lineStart, match.index).includes('//')) continue
        const args = topLevelArgs(text, match.index + 'jsonError'.length)
        if (args === null || args.length < 5) continue
        calls += 1
        const line = text.slice(0, match.index).split('\n').length
        if (!args[4].startsWith('{')) bad.push(`${path.relative(APP, file)}:${line} 第五个实参是 ${args[4].slice(0, 60)}`)
      }
    }
    // 守护本身要扫得到东西：带第五参的调用一个都没有说明路径找错或解析坏了
    expect(calls).toBeGreaterThan(20)
    expect(bad).toEqual([])
  })

  // 清单第 145 节：自己写的每一个路由处理文件都从统一出口出去（handleRouteError）。此前只查「已有的调用都带着请求对象」，
  // 一个路由完全不调用它就查不出来——单点登录的登录与状态、两个健康检查、OpenAPI 文档曾经就这样漏在外面，
  // 出了意外错误既没有追踪号，也不进接口错误记录。例外只有 Payload 生成的转发（文件头写着由 Payload 生成）
  it('自己写的每个 route.ts 里都有 handleRouteError(...) 的调用，例外只有 Payload 生成的转发', () => {
    const generated: string[] = []
    const missing: string[] = []
    let own = 0
    for (const file of walk(APP)) {
      const text = readFileSync(file, 'utf8')
      const relative = path.relative(APP, file).split(path.sep).join('/')
      if (text.includes('THIS FILE WAS GENERATED AUTOMATICALLY BY PAYLOAD')) {
        generated.push(relative)
        continue
      }
      own += 1
      const called = [...text.matchAll(/handleRouteError\(/g)].some((match) => {
        // 行内注释里的不算
        const lineStart = text.lastIndexOf('\n', match.index) + 1
        return !text.slice(lineStart, match.index).includes('//')
      })
      if (!called) missing.push(relative)
    }
    expect(own).toBeGreaterThan(100)
    // 例外只有这三个；Payload 重新生成路由时多了或少了，在这里过目
    expect(generated.sort()).toEqual(['(payload)/api/[...slug]/route.ts', '(payload)/api/graphql-playground/route.ts', '(payload)/api/graphql/route.ts'])
    expect(missing).toEqual([])
  })
})
