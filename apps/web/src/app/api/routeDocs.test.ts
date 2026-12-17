import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// 文档覆盖守护：应用自己写的每个路由，文档站的 api/ 页面都要以「方法 + 路径」点名，中英各一份、同一批。
// 漏掉的后果是接口悄悄存在而文档里找不到，集成方只能读源码（清单第 150 节逐条核对时发现 155 个里只有转发没点名）。
// 不计入的几类，各有理由（见下面的 skip）：
//   /api/v1/*          开放接口在 open-api.md 里按 /api/v1 之下的相对路径写，由 lib/openapi/spec.test.ts 核对
//   读取交还 Payload   路由文件只是为了接管同一路径上的别的方法而存在，读取仍是 Payload 的 REST，文档按集合名说明
//   只导出 OPTIONS    跨域预检，不是业务接口
//   (payload) 目录     Payload 生成的转发
//
// 文档里点名的写法：行内代码或表格里以方法开头，例如 `GET /api/bom/{id}/comments`、"POST /api/projects"、
// GET /api/…（后面紧跟空格、反引号、引号、换行或句读）。路径参数不管叫什么名字（{id}、{bomId}、:id 都算同一段）

const API_DIR = path.resolve(process.cwd(), 'src/app/api')
const DOCS = {
  zh: path.resolve(process.cwd(), '../docs/docs/api'),
  en: path.resolve(process.cwd(), '../docs/i18n/en/docusaurus-plugin-content-docs/current/api'),
}
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']

// Next.js 的动态段 [id] / [[id]] 写成 {id}；去掉查询串与结尾的斜杠；比对时路径参数一律当成 {}
const comparable = (routePath: string) =>
  routePath
    .split('?')[0]!
    .split('#')[0]!
    .replace(/\[\[?([^\]]+)\]\]?/g, '{$1}')
    .split('/')
    .map((segment) => (/^\{.*\}$/.test(segment) || /^:[A-Za-z]/.test(segment) ? '{}' : segment))
    .join('/')

type Route = { key: string; shown: string; file: string; source: string }

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    return entry.isDirectory() ? walk(full) : entry.name === 'route.ts' ? [full] : []
  })

const routes: Route[] = walk(API_DIR).flatMap((file) => {
  const relative = path
    .relative(API_DIR, file)
    .split(path.sep)
    .join('/')
    .replace(/\/route\.ts$/, '')
  const routePath = `/api/${relative}`.replace(/\/$/, '')
  const source = readFileSync(file, 'utf8')
  const exported = new Set<string>()
  for (const match of source.matchAll(/export\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|PATCH|DELETE)\b/g)) exported.add(match[1]!)
  // export const { GET, POST } = …；export { GET } from '…'
  for (const match of source.matchAll(/export\s+(?:const\s+)?\{([^}]*)\}/g)) {
    for (const name of match[1]!.split(',')) {
      const clean = name.trim().split(/\s+as\s+/)[0]
      if (clean && METHODS.includes(clean)) exported.add(clean)
    }
  }
  return [...exported].map((method) => ({
    key: `${method} ${comparable(routePath)}`,
    shown: `${method} ${routePath.replace(/\[\[?([^\]]+)\]\]?/g, '{$1}')}`,
    file,
    source,
  }))
})

// 读取交还 Payload 的 REST：这类路由文件里 GET 是转发（restRead / restReadDoc），同一路径上别的方法是自己的业务路由
const handedBackToPayload = (route: Route) => route.key.startsWith('GET ') && /restRead(Doc)?\(/.test(route.source)

const skip = (route: Route): string | null => {
  if (route.file.includes(`${path.sep}(payload)${path.sep}`)) return 'Payload 生成的转发'
  const routePath = route.key.slice(route.key.indexOf(' ') + 1)
  if (routePath === '/api/v1' || routePath.startsWith('/api/v1/')) return '开放接口：由 lib/openapi/spec.test.ts 核对'
  if (route.key.startsWith('OPTIONS ')) return '跨域预检'
  if (handedBackToPayload(route)) return '读取交还 Payload 的 REST'
  return null
}

// 文档站点名的「方法 + 可比路径」
const namedIn = (dir: string): Set<string> => {
  const found = new Set<string>()
  const visit = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        visit(full)
        continue
      }
      if (!entry.name.endsWith('.md') && !entry.name.endsWith('.mdx')) continue
      for (const line of readFileSync(full, 'utf8').split('\n')) {
        for (const match of line.matchAll(/\b(GET|POST|PUT|PATCH|DELETE)\s+(\/api\/[^\s`"'|，。；、）)<]+)/g)) {
          // 路径在「（」或「<」前结束：「`GET /api/x`（要权限）」的括号不进路径；<集合名> 这类占位另算
          const clean = match[2]!.replace(/[（(<].*$/, '').split('?')[0]!.split('#')[0]!
          const routePath = /^<[^/]+>$/.test(clean.replace('/api/', '')) ? '/api/{}' : clean
          found.add(`${match[1]} ${comparable(routePath)}`)
        }
      }
    }
  }
  visit(dir)
  return found
}

describe('应用自己的路由都在文档站 api 页里点名', () => {
  const named = { zh: namedIn(DOCS.zh), en: namedIn(DOCS.en) }
  // 不计入的那几类，数量写在这里：哪一类突然变多，说明有路由被悄悄归进了例外
  const kept = routes.filter((route) => skip(route) === null)
  const skipped = routes.filter((route) => skip(route) !== null)

  it('确实读到了路由与文档（路径解析失效时下面会空转成全过）', () => {
    expect(routes.length).toBeGreaterThan(150)
    // 不计入开放接口（25 个）、交还 Payload 的读取（3 个）与跨域预检（3 个）之后，自己写的业务路由有一百三十多个
    expect(kept.length).toBeGreaterThan(130)
    for (const locale of ['zh', 'en'] as const) expect(named[locale].size, locale).toBeGreaterThan(150)
  })

  it.each(['zh', 'en'] as const)('%s 页以「方法 + 路径」点名了每个路由', (locale) => {
    const missing = kept.filter((route) => !named[locale].has(route.key)).map((route) => `${route.shown}（${path.relative(process.cwd(), route.file)}）`)
    expect(missing).toEqual([])
  })

  it('不计入的只有跨域预检、开放接口、交还 Payload 的读取与生成的转发', () => {
    const others = skipped.filter((route) => {
      const routePath = route.key.slice(route.key.indexOf(' ') + 1)
      const payloadForward = route.file.includes(`${path.sep}(payload)${path.sep}`)
      const openApi = routePath === '/api/v1' || routePath.startsWith('/api/v1/')
      const preflight = route.key.startsWith('OPTIONS ')
      const handedBack = handedBackToPayload(route)
      return !(payloadForward || openApi || preflight || handedBack)
    })
    expect(others.map((route) => route.shown)).toEqual([])
    // 交还 Payload 的读取只有规则版本与个人规则这三处（各自的路由文件接管了同一路径上的别的方法）
    expect(skipped.filter(handedBackToPayload).map((route) => route.shown).sort()).toEqual([
      'GET /api/rule-versions',
      'GET /api/user-regex-rules',
      'GET /api/user-regex-rules/{id}',
    ])
  })
})
