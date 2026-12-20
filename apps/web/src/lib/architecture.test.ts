import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

// 架构守护：按平台蓝图第 3.2 节的依赖规则扫描源码的 import，防止新代码把刚理顺的边界再弄乱。七条规则都不设基线，出现即失败。
//   R1 lib（平台基础设施）不得引用业务模块 src/modules
//   R2 领域核心包 packages/core 不得引用 payload / next / 应用代码 —— 目录还不存在时跳过
//   R3 业务模块之间只能经由对方的公开入口引用，不得深入对方内部
//   R4 页面、路由、Worker 与脚本引用业务模块时也只能走公开入口
//   R5 客户端组件（'use client'）不得引用业务模块的 index.ts，只能引用 client.ts
//   R6 业务模块与平台层不得在顶层静态引入 payload.config（配置只在用到时才加载，见 lib/payload.ts）
//   R7 业务模块之间的引用不成环（R3 让所有跨模块引用都走入口之后，入口之间一有环，初始化顺序就会出问题）
// 公开入口有两个：index.ts（服务端用，带着集合配置）与 client.ts（浏览器用，只放不依赖 Node 与数据库的部分）。
// R5 的来由：index.ts 带着 Payload，客户端组件一引用就把 fs、child_process 拉进浏览器包，整站编译报错（2026-11-26 踩过）。
// R3、R4 原先有一份「只减不增」的存量基线（architecture.baseline.json，最多时 71 条），2026-11-28 清零之后基线随之删除：
// 现在没有任何豁免，确有必要深入别的模块内部时，先给那个模块的 index.ts 补上导出。
// R6、R7 与下面「按任意顺序加载」那条用例是同一天加的：清基线时规则中心的服务经平台文件在顶层引入了配置，
// 先加载规则中心再去取配置，得到「Cannot access 'RuleVersions' before initialization」。

const HERE = import.meta.dirname
const APP_ROOT = path.resolve(HERE, '../..')
const SRC = path.join(APP_ROOT, 'src')
const CORE = path.resolve(APP_ROOT, '../../packages/core')
const SKIP_DIRS = ['node_modules', '.next', 'dist', 'public']

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) return SKIP_DIRS.includes(name) ? [] : walk(full)
    return /\.(ts|tsx|mts|mjs|cjs)$/.test(name) && !/\.d\.ts$/.test(name) ? [full] : []
  })

// 去掉「只取类型」的引入：编译后不留任何运行时引用，不参与依赖关系
const withoutTypeOnlyImports = (text: string) => text.replace(/\bimport\s+type\b[^'"]*from\s+['"][^'"]+['"]/g, '')

// 静态引入的说明符：from … 与不带绑定的是引入（import '…'）。它们在模块求值时立即触发被引入模块的求值
const staticSpecifiersOf = (text: string): string[] => {
  const found: string[] = []
  for (const pattern of [/\bfrom\s+['"]([^'"]+)['"]/g, /^\s*import\s+['"]([^'"]+)['"]/gm]) {
    for (const match of text.matchAll(pattern)) found.push(match[1])
  }
  return found
}

// 取出一个文件里全部模块说明符：静态导入、动态导入、vi.mock 与 require
const specifiersOf = (text: string): string[] => {
  const found: string[] = [...staticSpecifiersOf(text)]
  for (const pattern of [/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g, /\bvi\.mock\(\s*['"]([^'"]+)['"]/g, /\brequire\(\s*['"]([^'"]+)['"]\s*\)/g]) {
    for (const match of text.matchAll(pattern)) found.push(match[1])
  }
  return found
}

const slash = (value: string) => value.split(path.sep).join('/')

// 公开入口：index.ts（服务端）与 client.ts（浏览器）
const PUBLIC_ENTRIES = ['index', 'client']
const isClientComponent = (text: string) => /^\s*['"]use client['"]/.test(text.slice(0, 80))
// 别名与相对路径两种写法都归一成 modules/<域>/<内部路径>
const modulePathOf = (raw: string) => /^@\/modules\/(\w+)(?:\/(.+))?$/.exec(raw) ?? /(?:^|\/)src\/modules\/(\w+)(?:\/(.+))?$/.exec(raw)
const isConfigSpecifier = (raw: string) => raw === '@payload-config' || /(?:^|\/)payload\.config$/.test(raw)

// 在有向图里找一个环，返回环上的顶点（没有环时返回 null）
const findCycle = (edges: Map<string, Set<string>>): string[] | null => {
  const state = new Map<string, number>()
  const stack: string[] = []
  const visit = (node: string): string[] | null => {
    state.set(node, 1)
    stack.push(node)
    for (const next of edges.get(node) ?? []) {
      if (state.get(next) === 1) return [...stack.slice(stack.indexOf(next)), next]
      if (!state.has(next)) {
        const cycle = visit(next)
        if (cycle) return cycle
      }
    }
    stack.pop()
    state.set(node, 2)
    return null
  }
  for (const node of edges.keys()) {
    if (!state.has(node)) {
      const cycle = visit(node)
      if (cycle) return cycle
    }
  }
  return null
}

const scan = () => {
  const files = [...walk(SRC), ...walk(path.join(APP_ROOT, 'scripts'))]
  const r1: string[] = []
  const r5: string[] = []
  const r6: string[] = []
  const deep: string[] = []
  const edges = new Map<string, Set<string>>()
  // 等到全部文件扫描完再从 edges 里取（见 return 之前的那一行）
  const leafEdges: string[] = []

  for (const file of files) {
    const where = slash(path.relative(SRC, file))
    const text = readFileSync(file, 'utf8')
    const own = /^modules\/(\w+)\//.exec(where)?.[1]
    for (const raw of specifiersOf(text)) {
      const modulePath = modulePathOf(raw)
      if (modulePath) {
        const [, target, inner] = modulePath
        // 深入本模块内部不算违规（模块内部文件之间本来就允许直接引用）
        if (inner && !PUBLIC_ENTRIES.includes(inner) && (!own || own !== target)) deep.push(`${where} -> ${raw}`)
        // 客户端组件只能用 client.ts：index.ts 带着集合配置，会被拉进浏览器包
        if (isClientComponent(text) && (!inner || inner === 'index')) r5.push(`${where} -> ${raw}`)
      }
      if (where.startsWith('lib/') && /^@\/modules\//.test(raw)) r1.push(`${where} -> ${raw}`)
    }
    for (const raw of staticSpecifiersOf(withoutTypeOnlyImports(text))) {
      // 配置引用全部模块；模块与平台层在顶层引入它，就形成「模块 → 配置 → 模块」的环
      if (isConfigSpecifier(raw) && (own || (where.startsWith('lib/') && where !== 'lib/payload.config.ts'))) r6.push(`${where} -> ${raw}`)
      // 模块之间的引用方向（只记静态引入：动态引入不在求值时触发）
      const target = modulePathOf(raw)?.[1]
      if (own && target && target !== own) {
        if (!edges.has(own)) edges.set(own, new Set())
        edges.get(own)!.add(target)
      }
    }
  }

  const r2: string[] = []
  if (existsSync(CORE)) {
    for (const file of walk(CORE)) {
      for (const raw of specifiersOf(readFileSync(file, 'utf8'))) {
        if (/^(payload|next|@payloadcms\/|@autobom\/web|\.\.\/\.\.\/apps\/)/.test(raw)) r2.push(`${slash(path.relative(APP_ROOT, file))} -> ${raw}`)
      }
    }
  }

  for (const leaf of LEAF_MODULES) {
    for (const target of edges.get(leaf) ?? []) leafEdges.push(`${leaf} -> ${target}`)
  }
  return { r1, r2, r5, r6, deep: [...new Set(deep)].sort(), cycle: findCycle(edges), leafEdges: leafEdges.sort() }
}

// 叶子模块：不引用任何别的业务模块。platform（审计、媒体）被所有模块引用；notify（站内通知）被要发通知的模块引用，
// 通知的内容由调用方给——它们一旦反过来引用业务模块，引用关系很快就成环
const LEAF_MODULES = ['platform', 'notify']

describe('架构守护', () => {
  const found = scan()

  it('lib 不引用业务模块（R1）', () => {
    expect(found.r1).toEqual([])
  })

  it('领域核心包不依赖框架与应用（R2）', () => {
    expect(found.r2).toEqual([])
  })

  it('客户端组件只引用业务模块的 client.ts（R5）', () => {
    expect(
      found.r5,
      `客户端组件引用了业务模块的 index.ts（${found.r5.length} 处）。index.ts 带着集合配置，会把 Payload 拉进浏览器包；请改为引用 '@/modules/<域>/client'，模块没有 client.ts 就建一个，只导出浏览器能用的部分`,
    ).toEqual([])
  })

  it('对业务模块的引用一律走公开入口（R3、R4）', () => {
    expect(
      found.deep,
      `有 ${found.deep.length} 处深入了业务模块的内部。请改为从 '@/modules/<域>' 的公开入口导入；入口里没有要用的东西时，给那个模块的 index.ts 补上导出`,
    ).toEqual([])
  })

  it('业务模块与平台层不在顶层引入 payload.config（R6）', () => {
    expect(
      found.r6,
      `有 ${found.r6.length} 处在顶层静态引入了 payload.config。配置引用全部模块，这样会形成初始化顺序上的环；要 Payload 实例请用 lib/payload.ts 的 getPayloadClient（它在第一次用到时才加载配置）`,
    ).toEqual([])
  })

  it('业务模块之间的引用不成环（R7）', () => {
    expect(found.cycle, '业务模块的入口之间有环：互相引用的两个入口，先被加载的那个会在初始化到一半时被取导出').toBeNull()
  })

  it('叶子模块不引用别的业务模块（platform、notify）', () => {
    expect(
      found.leafEdges,
      `叶子模块引用了别的业务模块：${found.leafEdges.join('、')}。叶子模块被所有模块引用，通知与审计的内容应当由调用方给（平台蓝图 3.2 的依赖规则）`,
    ).toEqual([])
  })

  // 模块之间只能经由入口相互引用之后，加载顺序变得要紧。这里按几种顺序把各模块的入口加载一遍，并真的求值一次配置：
  // 静态规则（R3、R6、R7）漏掉的环，会在这里以「未初始化」的形式暴露
  it('业务模块的入口按任意顺序加载都不出错', async () => {
    const names = ['bom', 'conversion', 'matching', 'review', 'rules', 'customers', 'materials', 'identity', 'notify', 'platform', 'processingFee']
    const rest = (first: string) => [first, ...names.filter((name) => name !== first)]
    const orders = [rest('rules'), rest('conversion'), rest('identity'), rest('matching'), rest('review'), rest('platform'), [...names].reverse()]

    for (const order of orders) {
      vi.resetModules()
      for (const name of order) {
        const mod = (await import(`@/modules/${name}`)) as Record<string, unknown>
        const exported = Object.keys(mod)
        expect(exported.length, `${name} 的入口`).toBeGreaterThan(0)
        for (const key of exported) expect(mod[key], `按 ${order.join(' → ')} 的顺序加载时，${name}.${key}`).toBeDefined()
      }
      const config = await (await import('@/payload.config')).default
      expect(config.collections?.length, `按 ${order.join(' → ')} 的顺序加载后的 payload.config`).toBeGreaterThan(20)
    }
    // 七种顺序各把十个模块入口与配置重新求值一遍，空闲的机器上约 26 秒；机器负载高时会慢到三倍以上，
    // 60 秒的上限曾被超时打断过（断言本身没有失败），所以留足余量
  }, 180_000)
})
