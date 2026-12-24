import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// 守卫：认证页的表单一律 method="post"（账号、口令不进地址栏、历史记录与服务端访问日志），
// 并由 (auth) 布局里先于 bundle 执行的内联脚本拦住加载完成前的原生提交。
// 2026-12-24 之前这些表单没有 method：脚本还没加载完就回车时，浏览器会发一次
// GET /login?identifier=…&password=…，把口令写进服务器访问日志与浏览器历史。
const AUTH_DIR = import.meta.dirname

const listTsx = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return listTsx(full)
    return entry.name.endsWith('.tsx') ? [full] : []
  })

describe('认证页表单的提交方式', () => {
  it('每个 <form> 都写了 method="post"', () => {
    const problems: string[] = []
    for (const file of listTsx(AUTH_DIR)) {
      const text = readFileSync(file, 'utf8')
      for (const match of text.matchAll(/<form\b([\s\S]*?)>/g)) {
        const tag = match[0]
        if (!/\bmethod="post"/.test(tag)) problems.push(`${path.relative(AUTH_DIR, file)}：${tag.replace(/\s+/g, ' ').slice(0, 90)}`)
      }
    }
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('认证布局挂上了表单守卫脚本，脚本拦下 method="post" 的原生提交', () => {
    const layout = readFileSync(path.join(AUTH_DIR, 'layout.tsx'), 'utf8')
    expect(layout).toContain('<AuthFormGuard />')
    const guard = readFileSync(path.join(import.meta.dirname, '../../components/auth/AuthFormGuard.tsx'), 'utf8')
    expect(guard).toContain("addEventListener(\n    'submit'")
    expect(guard).toContain("getAttribute('method')")
    expect(guard).toContain('preventDefault()')
  })
})
