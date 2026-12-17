import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

// 架构守护 R8：服务端组件不把函数传给客户端组件。
// React 只能把可序列化的值从服务端组件传给客户端组件，函数传不过去，运行时整页报错
// 「Functions cannot be passed directly to Client Components」。类型检查查不出来，只有真的打开那个页面才看得到
// （2026-12-11 踩过：真值表后台列表上方的客户切换条，条数文案从「带 {n} 的模板」改成取词函数之后，列表页整页打不开）。
// 做法是服务端先把文案取好（带数量的逐条算成字符串）再传下去，客户端只拿字符串。
// 这条守护按语法树扫：没有 'use client' 的 .tsx 文件里，渲染引入自 'use client' 文件的组件时，属性值是函数
// （箭头函数、function 表达式、本文件里定义的函数），或者对象、数组字面量里套着函数的，一律报出来。不设基线，出现即失败。
// 查不到的写法（只能靠端到端用例）：函数经别的模块引入再传、经调用取回（工厂函数、取词函数）、展开传递（{...props}）。

type FileSystem = {
  // 源码目录（绝对路径，正斜杠）：@/ 指向它，报出来的路径相对它
  root: string
  // 源码目录下全部 .ts / .tsx 文件的绝对路径（正斜杠）；只扫其中的 .tsx
  files: string[]
  read(file: string): string
  exists(file: string): boolean
}

const slash = (value: string) => value.split(path.sep).join('/')
// 先补扩展名再认原样：目录与同名文件并存时取文件，目录取它下面的 index
const EXTENSIONS = ['.ts', '.tsx', '/index.ts', '/index.tsx', '']
// 相对路径按正斜杠自己拼（不交给 path.resolve：Windows 上它会给样例里那种以 / 开头的路径加上盘符）
const resolveRelative = (fromFile: string, specifier: string): string => {
  const joined = `${fromFile.slice(0, fromFile.lastIndexOf('/'))}/${specifier}`
  const segments: string[] = []
  for (const segment of joined.split('/')) {
    if (segment === '..') segments.pop()
    else if (segment && segment !== '.') segments.push(segment)
  }
  return `${joined.startsWith('/') ? '/' : ''}${segments.join('/')}`
}

const createScanner = (fs: FileSystem) => {
  const parsed = new Map<string, ts.SourceFile>()
  const parse = (file: string): ts.SourceFile => {
    let source = parsed.get(file)
    if (!source) {
      source = ts.createSourceFile(file, fs.read(file), ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
      parsed.set(file, source)
    }
    return source
  }
  // 文件的第一条语句是不是 'use client'
  const isClientComponent = (file: string): boolean => {
    const first = parse(file).statements[0]
    return Boolean(first && ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression) && first.expression.text === 'use client')
  }
  // 引入与转出指向哪个文件：相对路径按所在目录解析，@/ 指向源码目录，补上扩展名与 index
  const resolveImport = (fromFile: string, specifier: string): string | null => {
    const base = specifier.startsWith('@/') ? `${fs.root}/${specifier.slice(2)}` : specifier.startsWith('.') ? resolveRelative(fromFile, specifier) : null
    if (!base) return null
    for (const suffix of EXTENSIONS) {
      const candidate = `${base}${suffix}`
      if (fs.exists(candidate)) return candidate
    }
    return null
  }

  // 组件是不是客户端组件：引入它的那个文件是；经转出（export { X } from、export * from）引入的，跟到真正定义它的文件
  const clientFileOf = (file: string, name: string, depth = 0): string | null => {
    if (depth > 3 || !fs.exists(file)) return null
    if (isClientComponent(file)) return file
    for (const statement of parse(file).statements) {
      if (!ts.isExportDeclaration(statement) || !statement.moduleSpecifier || !ts.isStringLiteral(statement.moduleSpecifier)) continue
      const named = statement.exportClause && ts.isNamedExports(statement.exportClause) ? statement.exportClause.elements.some((element) => element.name.text === name) : true
      if (!named) continue
      const target = resolveImport(file, statement.moduleSpecifier.text)
      const found = target ? clientFileOf(target, name, depth + 1) : null
      if (found) return found
    }
    return null
  }
  // 本地名 → 定义它的客户端组件文件
  const clientImportsOf = (file: string): Map<string, string> => {
    const clients = new Map<string, string>()
    const bind = (local: string, from: string, name: string) => {
      const client = clientFileOf(from, name)
      if (client) clients.set(local, client)
    }
    for (const statement of parse(file).statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue
      const target = resolveImport(file, statement.moduleSpecifier.text)
      if (!target) continue
      const clause = statement.importClause
      if (!clause) continue
      if (clause.name) bind(clause.name.text, target, 'default')
      const bindings = clause.namedBindings
      if (bindings && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) bind(element.name.text, target, (element.propertyName ?? element.name).text)
      }
    }
    return clients
  }

  const isFunctionLike = (node: ts.Expression): node is ts.ArrowFunction | ts.FunctionExpression => ts.isArrowFunction(node) || ts.isFunctionExpression(node)
  // 本文件里定义的函数：const f = () => …、const f = function () {}、function f() {}
  const localFunctionsOf = (source: ts.SourceFile): Set<string> => {
    const names = new Set<string>()
    const visit = (node: ts.Node): void => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && isFunctionLike(node.initializer)) names.add(node.name.text)
      if (ts.isFunctionDeclaration(node) && node.name) names.add(node.name.text)
      ts.forEachChild(node, visit)
    }
    visit(source)
    return names
  }
  const propertyNameOf = (property: ts.ObjectLiteralElementLike): string =>
    property.name && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) ? property.name.text : (property.name?.getText() ?? '')
  // 属性值里有没有函数：直接是函数、是本文件里定义的函数的名字，或者对象、数组里套着函数。
  // 没有时返回 null；有时长出一句话：直接传的（direct）是「函数」或「函数 名字」，套在里面的从「里的 …」说起
  const functionIn = (node: ts.Expression, localFunctions: Set<string>): { direct: boolean; text: string } | null => {
    if (isFunctionLike(node)) return { direct: true, text: '函数' }
    if (ts.isIdentifier(node)) return localFunctions.has(node.text) ? { direct: true, text: `函数 ${node.text}` } : null
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) return functionIn(node.expression, localFunctions)
    if (ts.isConditionalExpression(node)) return functionIn(node.whenTrue, localFunctions) ?? functionIn(node.whenFalse, localFunctions)
    if (ts.isObjectLiteralExpression(node)) {
      for (const property of node.properties) {
        const hit = ts.isPropertyAssignment(property)
          ? functionIn(property.initializer, localFunctions)
          : ts.isShorthandPropertyAssignment(property) && localFunctions.has(property.name.text)
            ? { direct: false, text: '函数' }
            : null
        if (hit) return { direct: false, text: `里的 ${propertyNameOf(property)} 是${hit.text}` }
      }
      return null
    }
    if (ts.isArrayLiteralExpression(node)) {
      for (const [index, element] of node.elements.entries()) {
        if (ts.isSpreadElement(element)) continue
        const hit = functionIn(element, localFunctions)
        if (hit) return { direct: false, text: `里的第 ${index + 1} 项是${hit.text}` }
      }
    }
    return null
  }
  // 渲染时写的是 <Chip … /> 或 <NS.Chip … />
  const tagNameOf = (tag: ts.JsxTagNameExpression): string | null =>
    ts.isIdentifier(tag) ? tag.text : ts.isPropertyAccessExpression(tag) && ts.isIdentifier(tag.expression) ? `${tag.expression.text}.${tag.name.text}` : null
  // 属性名多数是标识符，带命名空间的（xlink:href）原样取文字
  const attributeNameOf = (name: ts.JsxAttributeName): string => (ts.isIdentifier(name) ? name.text : name.getText())

  return {
    violations(): string[] {
      const found: string[] = []
      const relative = (file: string) => file.slice(fs.root.length + 1)
      for (const file of [...fs.files].sort()) {
        const source = parse(file)
        if (isClientComponent(file)) continue
        const clients = clientImportsOf(file)
        if (clients.size === 0) continue
        const localFunctions = localFunctionsOf(source)
        const visit = (node: ts.Node): void => {
          if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
            const tag = tagNameOf(node.tagName)
            const client = tag ? clients.get(tag) : undefined
            if (client) {
              for (const attribute of node.attributes.properties) {
                // 展开传递（{...props}）查不了
                if (!ts.isJsxAttribute(attribute)) continue
                const initializer = attribute.initializer
                if (!initializer || !ts.isJsxExpression(initializer) || !initializer.expression) continue
                const hit = functionIn(initializer.expression, localFunctions)
                if (!hit) continue
                const line = source.getLineAndCharacterOfPosition(attribute.getStart(source)).line + 1
                const what = hit.direct ? `传了${hit.text}` : `${attributeNameOf(attribute.name)} ${hit.text}`
                found.push(`${relative(file)}:${line} <${tag} ${attributeNameOf(attribute.name)}> ${what}（客户端组件在 ${relative(client)}）`)
              }
            }
          }
          ts.forEachChild(node, visit)
        }
        visit(source)
      }
      return found
    },
  }
}

const SRC = slash(path.resolve(import.meta.dirname, '..'))
const SKIP_DIRS = ['node_modules', '.next', 'dist', 'public']
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) return SKIP_DIRS.includes(name) ? [] : walk(full)
    return /\.tsx$/.test(name) && !/\.test\.tsx$/.test(name) ? [slash(full)] : []
  })

describe('架构守护：服务端组件不把函数传给客户端组件（R8）', () => {
  it('仓库里没有一处', () => {
    const scanner = createScanner({
      root: SRC,
      files: walk(SRC),
      read: (file) => readFileSync(file, 'utf8'),
      exists: (file) => existsSync(file),
    })
    expect(scanner.violations()).toEqual([])
  })

  it('认法对着样例源码核对：该报的报、不该报的不报', () => {
    const files: Record<string, string> = {
      '/src/Chip.tsx': `'use client'\nexport const Chip = (props: object) => null\n`,
      '/src/Wrap.tsx': `'use client'\nexport const Wrap = (props: object) => null\n`,
      '/src/barrel.ts': `export { Chip } from './Chip'\nexport * from './Wrap'\n`,
      '/src/Server.tsx': `export const Server = (props: object) => null\n`,
      '/src/clientPage.tsx': `'use client'\nimport { Chip } from './Chip'\nexport default () => <Chip onPick={() => 1} />\n`,
      '/src/page.tsx': [
        `import { Chip, Wrap } from './barrel'`,
        `import { Server } from './Server'`,
        `const pick = () => 1`,
        `export default function Page() {`,
        `  return (`,
        `    <>`,
        `      <Chip labels={{ count: (n) => String(n) }} />`,
        `      <Chip onPick={pick} />`,
        `      <Wrap rows={[() => 1]} />`,
        `      <Chip label={'n'} />`,
        `      <Chip count={count} />`,
        `      <Server onDone={() => 1} />`,
        `      <Chip {...props} />`,
        `    </>`,
        `  )`,
        `}`,
      ].join('\n'),
    }
    const scanner = createScanner({
      root: '/src',
      files: Object.keys(files),
      read: (file) => files[file],
      exists: (file) => file in files,
    })
    expect(scanner.violations()).toEqual([
      'page.tsx:7 <Chip labels> labels 里的 count 是函数（客户端组件在 Chip.tsx）',
      'page.tsx:8 <Chip onPick> 传了函数 pick（客户端组件在 Chip.tsx）',
      'page.tsx:9 <Wrap rows> rows 里的第 1 项是函数（客户端组件在 Wrap.tsx）',
    ])
  })
})
