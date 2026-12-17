import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

import ts from 'typescript'
import { describe, expect, it } from 'vitest'

import { dictionaries } from '@/i18n/dictionaries'

import { PERMISSIONS, permissionCatalog } from '../access/permissions'
import { labelText } from './labels'
import { LABEL_SAME_AS_ENGLISH, LABEL_TRANSLATIONS } from './labelTranslations'

// 后台叫法的完整性守卫。集合、字段、分组的叫法写成 L('中文', 'English')，日、法、德、韩四种语言按英文在这一张表里查：
// 新写一个 L()（或集合的 N()、权限点的 entry()）而忘了在这里补一行时，后台切到这四种语言就把英文叫法露出来（中文、英文不受影响，走查时看不出来）。
// 另外查表里没有源码里已经不用的英文（改了 L() 的英文而没删旧条目，表会越来越臃肿）
const SOURCE_ROOT = path.resolve(process.cwd(), 'src')
// 后台叫法只出现在这几个目录里：各业务域的集合配置、平台层、后台组件
const DIRECTORIES = ['modules', 'lib', 'components/admin']

const walk = (dir: string, out: string[] = []): string[] => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(full)
  }
  return out
}

// 源码里参数都是字面量的三种调用，按英文归并：
//   L('中文', 'English')、集合的单复数叫法 N('中文', 'Singular', 'Plural')（第三个参数省略时复数是单数加 s）、
//   权限点 entry('中文', 'English', '中文说明', 'English description')（lib/access/permissions.ts：名称与说明各是一对叫法）
let cachedLabelCalls: Map<string, string> | null = null

const labelCalls = (): Map<string, string> => {
  if (cachedLabelCalls) return cachedLabelCalls
  const calls = new Map<string, string>()
  const add = (en: string, where: string) => {
    if (!calls.has(en)) calls.set(en, where)
  }
  for (const directory of DIRECTORIES) {
    for (const file of walk(path.join(SOURCE_ROOT, directory))) {
      const source = readFileSync(file, 'utf8')
      // 没有这三个调用名就不进 TypeScript 语法树解析，避免在覆盖率插桩 + 并行负载下逼近默认超时
      if (!/\b(?:L|N|entry)\s*\(/.test(source)) continue
      const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
      const relative = path.relative(SOURCE_ROOT, file).split(path.sep).join('/')
      const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.arguments.every(ts.isStringLiteralLike)) {
          const args = node.arguments
          const where = `${relative}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`
          const name = node.expression.text
          if (name === 'L' && args.length === 2) add(args[1].text, where)
          if (name === 'N' && args.length >= 2) {
            add(args[1].text, where)
            add(args.length >= 3 ? args[2].text : `${args[1].text}s`, where)
          }
          if (name === 'entry' && args.length === 4) {
            add(args[1].text, where)
            add(args[3].text, where)
          }
        }
        ts.forEachChild(node, visit)
      }
      visit(sf)
    }
  }
  cachedLabelCalls = calls
  return calls
}

const FOUR = ['ja', 'fr', 'de', 'ko'] as const

// 一句话的英文里点了哪个权限点的名字（「复核：四眼审批」这类）。叫法互为子串的（「规则：编辑」在「规则：编辑版本」里面）只认长的那一个
const permissionLabels = PERMISSIONS.map((permission) => ({ permission, en: permissionCatalog[permission].label.en })).sort((a, b) => b.en.length - a.en.length)
const namedPermissionOf = (text: string) =>
  permissionLabels.filter(({ en }) => text.includes(en)).find(({ en }) => !permissionLabels.some((other) => other.en !== en && other.en.includes(en) && text.includes(other.en)))

describe('后台叫法的四种语言', () => {
  it('每个 L() 的英文在日、法、德、韩里都有译文', () => {
    const calls = labelCalls()
    expect(calls.size, '源码里应当有后台叫法').toBeGreaterThan(500)
    const missing: string[] = []
    for (const [en, file] of calls) {
      const entry = LABEL_TRANSLATIONS[en]
      for (const locale of FOUR) if (!entry || typeof entry[locale] !== 'string' || entry[locale].trim() === '') missing.push(`${locale}  ${en}  (${file})`)
    }
    expect(missing).toEqual([])
  }, 30_000)

  it('表里没有源码里已经不用的英文', () => {
    const calls = labelCalls()
    const stray = Object.keys(LABEL_TRANSLATIONS).filter((en) => !calls.has(en))
    expect(stray).toEqual([])
  }, 30_000)

  it('译文不是没翻的英文，也不残留中文原文', () => {
    const problems: string[] = []
    for (const [en, entry] of Object.entries(LABEL_TRANSLATIONS)) {
      // 译文与英文相同，只有写进 LABEL_SAME_AS_ENGLISH 的才算核对过（同源词与专有名词，如德语的 Import、法语的 Note、产品名 Jira）；
      // 其余相同的当作没翻
      for (const locale of FOUR) if (entry[locale] === en && !LABEL_SAME_AS_ENGLISH[locale].includes(en)) problems.push(`${locale} 没翻：${en}`)
      // 英文里没有汉字而法语、德语、韩语的译文里有：多半是把中文原文抄了进去（日语用汉字是正常的，不查日语）
      if (!/[\u4e00-\u9fff]/.test(en)) {
        for (const locale of ['fr', 'de', 'ko'] as const) {
          if (/[\u4e00-\u9fff]/.test(entry[locale])) problems.push(`${locale} 里有汉字：${en} → ${entry[locale]}`)
        }
      }
    }
    // 清单要跟表保持一致：列进去的必须真的与英文相同（译文改了之后清单要跟着改）
    for (const locale of FOUR) {
      for (const en of LABEL_SAME_AS_ENGLISH[locale]) if (LABEL_TRANSLATIONS[en]?.[locale] !== en) problems.push(`${locale} 清单里的叫法并不与英文相同：${en}`)
    }
    expect(problems).toEqual([])
  })

  it('labelText 按后台的语言取：要的语言 → 英文 → 中文；不认识的语言按中文；纯字符串原样返回', () => {
    const label = { zh: '物料', en: 'Material', ja: '部品', fr: 'Composant', de: 'Material', ko: '자재' }
    expect(labelText(label, 'ja')).toBe('部品')
    expect(labelText(label, 'ko')).toBe('자재')
    expect(labelText(label, 'pt')).toBe('物料')
    expect(labelText(label, undefined)).toBe('物料')
    // 这种语言没有写：退回英文，再退回中文
    expect(labelText({ zh: '物料', en: 'Material' }, 'fr')).toBe('Material')
    expect(labelText({ zh: '物料' }, 'fr')).toBe('物料')
    expect(labelText('写死的字符串', 'ja')).toBe('写死的字符串')
    expect(labelText(undefined, 'ja')).toBe('')
  })

  it('同一个英文对应几个中文时只有一条：按英文查，四种语言各有一份', () => {
    const exported = LABEL_TRANSLATIONS['Export language']
    expect(exported).toMatchObject({ ja: expect.any(String), fr: expect.any(String), de: expect.any(String), ko: expect.any(String) })
    expect(new Set(Object.values(exported)).size).toBe(4)
  })

  // 工作台词典里凡是英文点了某个权限点名字的句子（「这个账号没有「复核：四眼审批」权限」这类），日、法、德、韩的译文点名的
  // 要是它在后台叫法表里的写法——角色表单里显示的就是那一个，别处另起一个说法就对不上
  it('词典里点名权限点的句子，在日、法、德、韩里与后台叫法表是同一个写法', () => {
    const problems: string[] = []
    let named = 0
    for (const [key, en] of Object.entries(dictionaries.en)) {
      const hit = namedPermissionOf(en)
      if (!hit) continue
      named += 1
      for (const locale of FOUR) {
        const name = labelText(permissionCatalog[hit.permission].label, locale)
        if (!dictionaries[locale][key]?.includes(name)) problems.push(`${locale} ${key}：英文点名「${hit.en}」，译文是「${dictionaries[locale][key]}」，其中没有「${name}」`)
      }
    }
    expect(named, 'NAMED_PERMISSION_ENTRIES').toBeGreaterThan(10)
    expect(problems).toEqual([])
  })
})
