import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { dictionaries } from '@/i18n/dictionaries'
import { PERMISSIONS } from '@/lib/access/permissions'

// 文档规模守护：文档站里写的规模数字要与仓库里数出来的对得上，中文页与英文页各查一遍。
// 这些数字每一轮都在变，此前没有任何检查管它：v2.21.0 发版之后回头一扫，前端一页的列宽拖拽张数与端到端用例文件数、
// 系统架构一页目录树里的工作台页面数，都还是几版之前的数。
// 做法是先按仓库现数（只数文件与源码，不连数据库），再去每一页上找带着这些数的那句话——正则把数捕获出来比。
// 数变了、那句话删了或重新措辞，这里都会失败：前者改文档，后者把下面的正则跟着改。
// 只管「现在的规模」，不管历史记录（路线图里「已经做完的」那些行写的是当时的事，发布说明与验收清单也一样）。

const APP_ROOT = path.resolve(import.meta.dirname, '../..')
const REPO_ROOT = path.resolve(APP_ROOT, '../..')
const SRC = path.join(APP_ROOT, 'src')
const DOCS = {
  zh: path.join(REPO_ROOT, 'apps/docs/docs'),
  en: path.join(REPO_ROOT, 'apps/docs/i18n/en/docusaurus-plugin-content-docs/current'),
}
const SKIP_DIRS = ['node_modules', '.next', 'dist', 'public']

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return SKIP_DIRS.includes(entry.name) ? [] : walk(full)
    return [full]
  })
// 路径一律写成斜杠分隔，下面的判断不分操作系统
const slash = (value: string) => value.split(path.sep).join('/')
// 数源码里某一写法的处数（正则要带 g）
const count = (text: string, pattern: RegExp) => (text.match(pattern) ?? []).length

// ── 按仓库现数 ──
const modules = readdirSync(path.join(SRC, 'modules'), { withFileTypes: true }).filter((entry) => entry.isDirectory()).length

const appFiles = walk(path.join(SRC, 'app')).map(slash)
const pageFiles = appFiles.filter((file) => file.endsWith('/page.tsx'))
const inGroup = (group: string) => pageFiles.filter((file) => file.includes(`/app/(${group})/`)).length
const pages = {
  total: pageFiles.length,
  site: inGroup('site'),
  auth: inGroup('auth'),
  workbench: inGroup('workbench'),
  admin: inGroup('payload'),
  forceDynamic: pageFiles.filter((file) => /export const dynamic = ['"]force-dynamic['"]/.test(readFileSync(file, 'utf8'))).length,
}

const routeFiles = appFiles.filter((file) => file.endsWith('/route.ts'))
const openRoutes = routeFiles.filter((file) => file.includes('/app/api/v1/')).length
const payloadRoutes = routeFiles.filter((file) => file.includes('/app/(payload)/')).length
const routes = { total: routeFiles.length, open: openRoutes, payload: payloadRoutes, rest: routeFiles.length - openRoutes - payloadRoutes }

const queues = count(readFileSync(path.join(SRC, 'lib/queue/queues.ts'), 'utf8'), /buildQueue\('/g)
const migrationNames = readdirSync(path.join(SRC, 'migrations'))
const migrations = count(readFileSync(path.join(SRC, 'migrations/index.ts'), 'utf8'), /\n\s+name: '/g)
const migrationFiles = migrationNames.filter((name) => name.endsWith('.ts') && name !== 'index.ts').length
const snapshots = migrationNames.filter((name) => name.endsWith('.json')).length
// 样例文件里列出的环境变量：启用的与注释掉的可选项都算
const envVars = count(readFileSync(path.join(APP_ROOT, '.env.example'), 'utf8'), /^#?[A-Z][A-Z0-9_]*=/gm)
const dictionary = {
  keys: Object.keys(dictionaries.zh).length,
  languages: Object.keys(dictionaries).length,
  singular: Object.keys(dictionaries.en).filter((key) => key.endsWith('.one')).length,
}
// 内置角色定义在 identity 模块里（平台层的文件不引入业务模块，这里按源码数：每个角色有一行「code:」）
const roles = count(readFileSync(path.join(SRC, 'modules/identity/services/builtInRoles.ts'), 'utf8'), /^ {4}code: '/gm)

// 用例文件：数法与三份配置的 include 一致（verify:fixtures = 导入器包与核心包的 *.test.ts 加 src 下的 *.test.ts；
// 集成 = tests/int 下的 *.int.spec.ts；端到端 = tests/e2e 下 Playwright 认的 *.spec / *.test 文件）
const isUnitTestFile = (file: string) => /\.test\.ts$/.test(file)
const tests = {
  unit:
    walk(SRC).filter(isUnitTestFile).length +
    ['core', 'importers'].reduce((sum, name) => sum + walk(path.join(REPO_ROOT, 'packages', name, 'src')).filter(isUnitTestFile).length, 0),
  int: walk(path.join(APP_ROOT, 'tests/int')).filter((file) => /\.int\.spec\.ts$/.test(file)).length,
  e2e: walk(path.join(APP_ROOT, 'tests/e2e')).filter((file) => /\.(spec|test)\.[cm]?[jt]sx?$/.test(file)).length,
}

// 接了列宽拖拽的表：每一处 <ResizableTable> 带一个写死的 storageKey，数法与 components/resizableTables.test.ts 相同
const storageKeys = walk(SRC)
  .filter((file) => file.endsWith('.tsx'))
  .flatMap((file) => [...readFileSync(file, 'utf8').matchAll(/\bstorageKey="([^"]*)"/g)].map((match) => match[1]!))
const adminTables = storageKeys.filter((key) => key.startsWith('admin.')).length
const tables = { total: storageKeys.length, admin: adminTables, workbench: storageKeys.length - adminTables }

// 已经整体接好词典的界面文件：i18n/wiredText.test.ts 里 WIRED_FILES 清单的条数
const wiredList = /const WIRED_FILES = \[([\s\S]*?)\n\]/.exec(readFileSync(path.join(SRC, 'i18n/wiredText.test.ts'), 'utf8'))?.[1]
if (!wiredList) throw new Error('i18n/wiredText.test.ts 里找不到 WIRED_FILES 清单')
const wiredFiles = count(wiredList, /^\s+'/gm)

// Payload 自带的内部集合：不算业务集合
const PAYLOAD_INTERNAL = new Set(['payload-kv', 'payload-locked-documents', 'payload-preferences', 'payload-migrations'])
// explicit = 直接写明 slug 的业务集合（工厂生成的暂存集合除外）
type Collections = { business: number; internal: number; staging: number; explicit: number; globals: number }

// ── 每一页上带着这些数的句子：正则里的捕获组依次与 expect 比。expect 里可以写集合数的名字，在用例里换成数出来的值 ──
type Fact = number | keyof Collections
type Check = { label: string; pattern: RegExp; expect: Fact[] }
const check = (label: string, pattern: RegExp, ...expect: Fact[]): Check => ({ label, pattern, expect })

const roadmap = {
  zh: [
    check('业务模块', /^\| 业务模块 \| (\d+) 个/m, modules),
    check('业务集合', /^\| 业务集合 \| (\d+) 个（另有 (\d+) 个 Payload 自带的内部集合与 (\d+) 个全局配置）/m, 'business', 'internal', 'globals'),
    check('路由处理文件', /^\| 路由处理文件 \| (\d+) 个（开放 API (\d+)、页面用的公共 API (\d+)、Payload 自带 (\d+)）/m, routes.total, routes.open, routes.rest, routes.payload),
    check('页面', /^\| 页面 \| (\d+) 个（官网 (\d+)、登录注册 (\d+)、工作台 (\d+)、后台 (\d+)）/m, pages.total, pages.site, pages.auth, pages.workbench, pages.admin),
    check('队列', /^\| 队列 \| (\d+) 条/m, queues),
    check('权限点 / 内置角色', /^\| 权限点 \/ 内置角色 \| (\d+) 个 \/ (\d+) 个/m, PERMISSIONS.length, roles),
    check('数据库迁移', /^\| 数据库迁移 \| (\d+) 条/m, migrations),
    check('环境变量', /^\| 环境变量 \| (\d+) 个/m, envVars),
    check('界面词典', /^\| 界面词典 \| ([\d,]+) 个键 × (\d+) 种语言（英、法、德另有 (\d+) 条/m, dictionary.keys, dictionary.languages, dictionary.singular),
    check('测试文件', /^\| 测试文件 \| 单元与回归 (\d+)、集成 (\d+)、端到端 (\d+)/m, tests.unit, tests.int, tests.e2e),
  ],
  en: [
    check('Business modules', /^\| Business modules \| (\d+) \(/m, modules),
    check('Business collections', /^\| Business collections \| (\d+) \(plus (\d+) Payload internal collections and (\d+) global config\)/m, 'business', 'internal', 'globals'),
    check('Route handler files', /^\| Route handler files \| (\d+) \(open API (\d+), public APIs for the pages (\d+), Payload's own (\d+)\)/m, routes.total, routes.open, routes.rest, routes.payload),
    check('Pages', /^\| Pages \| (\d+) \(website (\d+), login and registration (\d+), workbench (\d+), admin panel (\d+)\)/m, pages.total, pages.site, pages.auth, pages.workbench, pages.admin),
    check('Queues', /^\| Queues \| (\d+) \|/m, queues),
    check('Permission points / built-in roles', /^\| Permission points \/ built-in roles \| (\d+) \/ (\d+) \|/m, PERMISSIONS.length, roles),
    check('Database migrations', /^\| Database migrations \| (\d+) \|/m, migrations),
    check('Environment variables', /^\| Environment variables \| (\d+) \(/m, envVars),
    check('Interface dictionary', /^\| Interface dictionary \| ([\d,]+) keys in (\d+) languages \(plus (\d+) singular forms/m, dictionary.keys, dictionary.languages, dictionary.singular),
    check('Test files', /^\| Test files \| Unit and regression (\d+), integration (\d+), end to end (\d+) \|/m, tests.unit, tests.int, tests.e2e),
  ],
}

const architecture = {
  zh: [
    check(
      '规模句',
      /规模（[^）]*）：(\d+) 个业务模块、(\d+) 个业务集合、(\d+) 个路由处理文件、(\d+) 个页面、(\d+) 条队列、(\d+) 个权限点、(\d+) 条迁移；测试方面有 (\d+) 个单元与回归用例文件、(\d+) 个集成用例文件、(\d+) 个端到端用例文件/,
      modules, 'business', routes.total, pages.total, queues, PERMISSIONS.length, migrations, tests.unit, tests.int, tests.e2e,
    ),
    check('技术选型', /数据建模（(\d+) 个业务集合、(\d+) 个全局配置）/, 'business', 'globals'),
    check('目录树', /(\d+) 个业务模块：collections\//, modules),
    check('目录树', /工作台的 (\d+) 个页面/, pages.workbench),
  ],
  en: [
    check(
      'Scale',
      /Scale \([^)]*\): (\d+) business modules, (\d+) business collections, (\d+) route handler files, (\d+) pages, (\d+) queues, (\d+) permission points, (\d+) migrations; on the test side (\d+) unit and regression spec files, (\d+) integration spec files and (\d+) end-to-end spec files/,
      modules, 'business', routes.total, pages.total, queues, PERMISSIONS.length, migrations, tests.unit, tests.int, tests.e2e,
    ),
    check('Technology', /data modelling \((\d+) business collections, (\d+) global config\)/, 'business', 'globals'),
    check('Repository layout', /(\d+) business modules: collections\//, modules),
    check('Repository layout', /the (\d+) workbench pages/, pages.workbench),
  ],
}

const backend = {
  zh: [
    check('模块目录', /全仓库共 (\d+) 个业务集合加 (\d+) 个全局配置/, 'business', 'globals'),
    check('模块目录', /其中 (\d+) 个 `staging-\*` 暂存集合/, 'staging'),
    check('三层接口', /`src\/app` 下共 (\d+) 个路由处理文件/, routes.total),
    check('权限', /共 \*\*(\d+) 个权限点\*\*/, PERMISSIONS.length),
    check('Worker 与队列', /(\d+) 个消费者对应 (\d+) 条队列/, queues, queues),
    check('已知限制', /（(\d+) 条迁移，`pnpm migrate`）/, migrations),
    check('延伸阅读', /(\d+) 个业务集合按域分组/, 'business'),
  ],
  en: [
    check('Module layout', /The repository has (\d+) business collections plus (\d+) global config/, 'business', 'globals'),
    check('Module layout', /\((\d+) of them are `staging-\*` staging collections/, 'staging'),
    check('Three API tiers', /`src\/app` contains (\d+) route handler files/, routes.total),
    check('Permissions', /\*\*(\d+) permissions\*\*/, PERMISSIONS.length),
    check('Workers and queues', /with (\d+) consumers for (\d+) queues/, queues, queues),
    check('Known limits', /\((\d+) migrations, `pnpm migrate`\)/, migrations),
    check('See also', /the (\d+) business collections grouped by domain/, 'business'),
  ],
}

const frontend = {
  zh: [
    check('渲染模式', /(\d+) 个页面里 (\d+) 个写了/, pages.total, pages.forceDynamic),
    check('侧栏导航', /（(\d+) 个权限点的清单见/, PERMISSIONS.length),
    check('表格', /（共 (\d+) 张：工作台 (\d+) 张，后台 (\d+) 张）/, tables.total, tables.workbench, tables.admin),
    check('国际化', /一个文件里六个语言块，([\d,]+) 个带命名空间的键/, dictionary.keys),
    check('端到端', /`tests\/e2e\/` 下 (\d+) 个用例文件/, tests.e2e),
  ],
  en: [
    check('Rendering', /(\d+) of the (\d+) pages declare/, pages.forceDynamic, pages.total),
    check('Sidebar navigation', /the (\d+) permission points in/, PERMISSIONS.length),
    check('Tables', /\((\d+) in all: (\d+) in the workbench, (\d+) in the admin panel\)/, tables.total, tables.workbench, tables.admin),
    check('Internationalization', /one file, six language blocks, ([\d,]+) namespaced keys/, dictionary.keys),
    check('End-to-end', /(\d+) spec files under `tests\/e2e\/`/, tests.e2e),
  ],
}

const i18n = {
  zh: [check('守护用例', /清单里的文件（现在 (\d+) 个）/, wiredFiles)],
  en: [check('Guard spec', /Files on the list \((\d+) today\)/, wiredFiles)],
}

const dataModel = {
  zh: [
    check('description', /description: (\d+) 个业务集合与 (\d+) 个全局配置按域分组/, 'business', 'globals'),
    check('口径', /共定义 \*\*(\d+) 个业务集合\*\*：(\d+) 个直接写明 slug 的集合，加 (\d+) 个由工厂函数生成的 `staging-\*` 暂存集合[\s\S]*?此外还有 Payload 自带的 (\d+) 个内部集合与 (\d+) 个全局配置/, 'business', 'explicit', 'staging', 'internal', 'globals'),
    check('集合口径', /- \*\*业务集合 (\d+) 个\*\*：(\d+) 个直接写名的 \+ (\d+) 个 `staging-\*`/, 'business', 'explicit', 'staging'),
    check('集合口径', /- \*\*Payload 内部集合 (\d+) 个\*\*/, 'internal'),
    check('集合口径', /- \*\*全局配置 (\d+) 个\*\*/, 'globals'),
    check('迁移', /`index\.ts` 里登记了 (\d+) 条迁移（[^）]*），目录里是 (\d+) 个迁移文件与 (\d+) 份 Payload 生成的结构快照/, migrations, migrationFiles, snapshots),
  ],
  en: [
    check('description', /description: The (\d+) business collections and (\d+) global config grouped by domain/, 'business', 'globals'),
    check('Inventory', /defines \*\*(\d+) business collections\*\*: (\d+) collections with an explicit slug plus (\d+) `staging-\*` staging collections[\s\S]*?On top of that come (\d+) Payload-internal collections and (\d+) global config/, 'business', 'explicit', 'staging', 'internal', 'globals'),
    check('Inventory', /- \*\*(\d+) business collections\*\*: (\d+) with an explicit slug \+ (\d+) `staging-\*`/, 'business', 'explicit', 'staging'),
    check('Inventory', /- \*\*(\d+) Payload-internal collections\*\*/, 'internal'),
    check('Inventory', /- \*\*(\d+) global config\*\*/, 'globals'),
    check('Migrations', /with (\d+) migrations registered in `index\.ts` \([^)]*\) — (\d+) migration files and (\d+) Payload-gen/, migrations, migrationFiles, snapshots),
  ],
}

const accessControl = {
  zh: [check('权限点', /权限点全集（(\d+) 个）/, PERMISSIONS.length)],
  en: [check('Permission points', /complete set of permission points \((\d+)\)/, PERMISSIONS.length)],
}

describe('文档站里的规模数字与仓库对得上', () => {
  it('中英两份的规模表、规模句与各页上的数字都是仓库里数出来的', async () => {
    // 集合数从求值过的配置里取：按源码数 slug 行会漏掉工厂生成的暂存集合。配置只在用到时加载（见 lib/payload.ts）
    const config = await (await import('@/payload.config')).default
    const slugs = config.collections.map((collection) => collection.slug)
    const staging = slugs.filter((slug) => slug.startsWith('staging-')).length
    const business = slugs.filter((slug) => !PAYLOAD_INTERNAL.has(slug)).length
    const collections: Collections = {
      business,
      internal: slugs.filter((slug) => PAYLOAD_INTERNAL.has(slug)).length,
      staging,
      explicit: business - staging,
      globals: (config.globals ?? []).length,
    }
    const valueOf = (fact: Fact) => (typeof fact === 'number' ? fact : collections[fact])

    const pagesToCheck: Array<[keyof typeof DOCS, string, Check[]]> = [
      ['zh', 'dev/status-roadmap.md', roadmap.zh],
      ['en', 'dev/status-roadmap.md', roadmap.en],
      ['zh', 'dev/architecture.md', architecture.zh],
      ['en', 'dev/architecture.md', architecture.en],
      ['zh', 'dev/backend.md', backend.zh],
      ['en', 'dev/backend.md', backend.en],
      ['zh', 'dev/frontend.md', frontend.zh],
      ['en', 'dev/frontend.md', frontend.en],
      ['zh', 'dev/data-model.md', dataModel.zh],
      ['en', 'dev/data-model.md', dataModel.en],
      ['zh', 'dev/access-control.md', accessControl.zh],
      ['en', 'dev/access-control.md', accessControl.en],
      ['zh', 'dev/i18n.md', i18n.zh],
      ['en', 'dev/i18n.md', i18n.en],
      ['zh', 'api/overview.md', accessControl.zh],
      ['en', 'api/overview.md', accessControl.en],
    ]

    const problems: string[] = []
    for (const [locale, page, list] of pagesToCheck) {
      const text = readFileSync(path.join(DOCS[locale], page), 'utf8')
      for (const entry of list) {
        const label = `${locale} ${page}「${entry.label}」`
        const match = entry.pattern.exec(text)
        if (!match) {
          problems.push(`${label}：找不到这句话（数字变了要改文档；句子重新措辞了要把守护里的正则跟着改）`)
          continue
        }
        const expected = entry.expect.map(valueOf)
        const found = match.slice(1).map((group) => Number(group!.replace(/,/g, '')))
        if (found.join('/') !== expected.join('/')) problems.push(`${label}：文档里是 ${found.join(' / ')}，仓库里数出来是 ${expected.join(' / ')}`)
      }
    }
    expect(problems, problems.join('\n')).toEqual([])
    // 文档里一共查了这几处：哪一页加了一句带规模数字的话，就在上面补一条
    expect(pagesToCheck.reduce((sum, [, , list]) => sum + list.length, 0)).toBeGreaterThan(60)
  }, 60_000)
})
