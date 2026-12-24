import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { buildOpenApiSpec } from './spec'

// OpenAPI 契约守护：规范是手写的（spec.ts），磁盘上每新增一条 /api/v1 路由都要手工同步进来。
// 漏掉的后果是对外契约少一条接口（SDK 与代码生成用的都是这份规范），所以用测试守住：
//   1. 磁盘上每条路由的每个方法都在规范里；
//   2. 规范里没有磁盘上已不存在的路径或方法（不留过期契约）；
//   3. 每个操作都有 summary、operationId 与 responses（对外文档的最低要求）；
//   4. 每个操作声明的响应码与实现对得上（下面第二组）；
//   5. 每个操作都在文档站的开放 API 页里点名，中英同一份。

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const
type HttpMethod = (typeof HTTP_METHODS)[number]
type Operation = Record<string, unknown>

// Next.js 的动态段写成 [id] / [...slug]，OpenAPI 里是 {id} / {slug}
const toOpenApiPath = (segment: string) => segment.replace(/\[+/g, '{').replace(/\]+/g, '}').replace(/\.\.\./g, '')

const exportedMethodsOf = (source: string): HttpMethod[] =>
  HTTP_METHODS.filter((method) => {
    const name = method.toUpperCase()
    const pattern = new RegExp(
      String.raw`^export\s+(?:async\s+)?function\s+${name}\b|^export\s+const\s+${name}\s*=|^export\s*\{[^}]*\b${name}\b`,
      'm',
    )
    return pattern.test(source)
  })

const collectRoutes = (dir: string, prefix = ''): Array<{ path: string; methods: HttpMethod[]; file: string }> =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return collectRoutes(full, `${prefix}/${toOpenApiPath(entry.name)}`)
    if (entry.name !== 'route.ts') return []
    return [{ path: prefix || '/', methods: exportedMethodsOf(readFileSync(full, 'utf8')), file: full }]
  })

const routes = collectRoutes(path.resolve(process.cwd(), 'src/app/api/v1'))
const routeFileOf = new Map<string, string>(
  routes.flatMap((route) => route.methods.map((method) => [`${method} ${route.path}`, route.file] as const)),
)
const spec = buildOpenApiSpec('http://localhost:3000') as unknown as {
  paths: Record<string, Partial<Record<HttpMethod, Operation>>>
}

describe('OpenAPI 规范与 /api/v1 路由一致', () => {
  it('磁盘上确实找到了 /api/v1 路由（路径解析失效时下面几条会空转成全过）', () => {
    expect(routes.length).toBeGreaterThan(10)
    expect(routes.map((route) => route.path)).toEqual(expect.arrayContaining(['/convert', '/boms/import', '/integrations/sync-all']))
    expect(routes.every((route) => route.methods.length > 0)).toBe(true)
  })

  it('每条路由的每个方法都写进了规范', () => {
    const missing = routes.flatMap((route) =>
      route.methods.filter((method) => !spec.paths[route.path]?.[method]).map((method) => `${method.toUpperCase()} ${route.path}`),
    )
    expect(missing).toEqual([])
  })

  it('规范里没有磁盘上已不存在的路径或方法', () => {
    const onDisk = new Set(routes.flatMap((route) => route.methods.map((method) => `${method} ${route.path}`)))
    const stale = Object.entries(spec.paths).flatMap(([routePath, operations]) =>
      HTTP_METHODS.filter((method) => operations[method] && !onDisk.has(`${method} ${routePath}`)).map(
        (method) => `${method} ${routePath}`,
      ),
    )
    expect(stale).toEqual([])
  })

  it('每个操作都有 summary、operationId 与 responses', () => {
    const incomplete = Object.entries(spec.paths).flatMap(([routePath, operations]) =>
      HTTP_METHODS.filter((method) => {
        const operation = operations[method]
        return operation && (!operation.summary || !operation.operationId || !operation.responses)
      }).map((method) => `${method} ${routePath}`),
    )
    expect(incomplete).toEqual([])
  })
})

// 这个接口自己会回的失败：逐个对着路由与服务读出来的（清单第 150 节），每一条带着它在哪儿产生。
// 共通的那几种不写在这里，按路由的源码推出来：
//   500                 每个路由都从统一错误出口出去（handleRouteError）
//   401、429            路由调了 authenticateV1Request
//   403                 同上，并且要求的 scope 不是空数组（查用量的两个接口不要求作用域，回不了 403）
//   422                 路由里有参数校验（zod 的 parse）
//   400、413            路由经 readJsonBody 读请求体（不是合法的 JSON、超过体积上限）
// 改了路由或服务之后这里对不上时，先判断规范该改还是表该改，不要只把状态码抄过去
const ENDPOINT_SPECIFIC: Record<string, Array<[code: string, where: string]>> = {
  'get /health': [['503', '数据库、Redis 或对象存储有一项不通']],
  'get /boms': [['422', 'status 不是 BOM 的解析状态（路由里自己回的，不经参数校验）']],
  // 物料库与客户列表（清单第 206 节）
  'get /materials': [['422', 'libraryId 指定的物料库不存在（用不了是 403，已按作用域记上）']],
  'get /material-libraries': [],
  'post /material-libraries': [],
  'get /material-libraries/{id}': [['404', '物料库不存在或无权访问（集合读访问按库收窄，读不到按 404 回）']],
  'patch /material-libraries/{id}': [],
  'delete /material-libraries/{id}': [['422', '物料库不存在、系统物料库不能删、库里的物料仍被引用不能删（deleteLibrary）']],
  'post /material-libraries/{id}/import': [
    ['413', '文件超过大小上限（BOM_UPLOAD_MAX_BYTES，默认 200 MB）'],
    ['422', '请求体不是 multipart/form-data、缺少 file；扩展名不对、文件为空；物料库不存在或无权使用（jsonError 与 requestDataImport）'],
  ],
  // 物料库的成员共享、修订历史与导出，客户的写入与项目（清单第 207 节）
  'get /material-libraries/{id}/members': [['422', '物料库不存在（服务按 422 回）']],
  'post /material-libraries/{id}/members': [],
  'delete /material-libraries/{id}/members': [],
  'get /material-libraries/{id}/revisions': [['422', '物料库不存在（服务按 422 回）']],
  'post /material-libraries/{id}/revisions': [],
  'get /material-libraries/{id}/export': [['422', '物料库不存在（服务按 422 回）']],
  'get /customers': [],
  'post /customers': [],
  'get /customers/{id}': [['404', '客户不存在或不在密钥（账号）的客户范围内']],
  'patch /customers/{id}': [['404', '客户不存在或不在密钥（账号）的客户范围内（路由先按集合读访问查一次，读不到回 404）']],
  'get /projects': [],
  'post /projects': [],
  'post /boms/import': [
    ['404', '按 customerCode 找不到客户'],
    ['413', '文件超过大小上限'],
    ['422', '请求体不是表单、缺少字段、扩展名不对、文件为空、版本标识过长（路由里自己回的）'],
  ],
  'get /boms/{id}': [
    ['404', 'BOM 不存在或无权访问'],
    ['422', '查询参数 layer 给了却认不出：不是层号也不是 none（路由里自己回的）'],
  ],
  // 文件管理与对比的两个缺口（清单第 194 节）：失败都在服务里，按状态码回
  'get /files': [],
  'get /files/{id}': [['404', '文件不存在或不在可见范围里（getStoredFileForApi，格式不对的 ID 也按不存在回）']],
  'delete /files/{id}': [
    ['404', '文件不存在或不在可见范围里（deleteStoredFileForApi，格式不对的 ID 也按不存在回）'],
    ['422', '仍被 BOM 或对比记录引用（stored-files 集合的删除守卫 requireNoDependents）'],
  ],
  'get /files/{id}/download': [['404', '文件不存在或不在可见范围里；或对象已经不在存储里（downloadStoredFileForApi）']],
  'post /boms/compare/files': [['413', '文件超过大小上限（路由里自己回的）']],
  // BOM焊接经开放接口开放（清单第 194 节）：失败都在服务里，按状态码回
  'get /solder/boards': [],
  'post /solder/boards': [
    ['404', 'customerId 对应的客户不存在（路由里自己回的）'],
    ['413', '单个文件超过 10 MB（路由里自己回的）；位号总数超上限（createBoard，ibom 来源的板子不查这项）'],
    ['422', '请求体不是表单、没有 placements、文件为空（路由里自己回的）；贴装文件认不出或里面没有位号（createBoard）'],
  ],
  'get /solder/boards/{id}': [['404', '焊接板不存在或无权访问（boardOf，格式不对的 ID 也按不存在回）']],
  'delete /solder/boards/{id}': [['404', '焊接板不存在或无权访问（boardOf，格式不对的 ID 也按不存在回）']],
  'get /solder/boards/{id}/pcbdata': [
    ['404', '焊接板不存在或无权访问（boardOf）；或 pcbdata 文件已经不在存储里（loadPcbdataOfRecord，code = solder_pcbdata_missing）'],
  ],
  'get /solder/boards/{id}/progress': [['404', '焊接板不存在或无权访问（boardOf）']],
  'put /solder/boards/{id}/progress': [
    ['404', '焊接板不存在或无权访问（getBoardPcbdata → boardOf）'],
    ['422', 'done 不是位号数组（路由里自己回的，不经参数校验）'],
  ],
  'post /solder/boards/{id}/embed-token': [['404', '焊接板不存在或无权访问（issueEmbedTokenForBoard → boardOf）']],
  'get /boms/compare/sessions/{id}/export': [
    ['404', '对比记录不存在或无权访问（loadSession）'],
    ['422', '转换对比的记录没有 Excel 导出；或两个上传文件的记录还有没定的差异、引用的文件不在对象存储里（exportCompareSessionForApi）'],
  ],
  'post /boms/compare/sessions/{id}/decisions/revoke-batch': [['404', '对比记录不存在或无权访问（loadSession）']],
  'post /deliveries': [['404', 'BOM 或导出模板不存在']],
  'post /convert': [
    ['404', '客户不存在'],
    ['413', '超过 500 行（convertBomHeadless）'],
  ],
  'post /convert/async': [['404', '客户不存在']],
  'post /materials/match': [['413', '一次超过 100 条（matchMaterialsBatch）']],
  'get /boms/{id}/export': [['404', 'BOM 不存在或无权访问']],
  'get /jobs/{id}': [['404', '任务不存在或无权查看']],
  'post /jobs/{id}/retry-auto-sync': [
    ['400', '请求体不是合法的 JSON（路由里自己读的）'],
    ['404', '任务或关联 BOM 不存在'],
    ['409', '这份 BOM 正在执行另一个后台任务'],
  ],
  'post /integrations/odoo/convert-bom': [
    ['404', '客户或 Odoo 连接不存在'],
    ['413', '行数超过 500（convertOdooBomDirect）'],
    ['502', 'pushBack 调用 Odoo 失败'],
  ],
  'post /integrations/odoo/convert-bom/async': [['404', '客户或 Odoo 连接不存在']],
  'post /integrations/odoo/push': [
    ['404', '连接或 BOM 不存在'],
    ['502', '调用 Odoo 失败'],
  ],
  'post /integrations/odoo/eco-diff': [['404', '基准或目标 BOM 不存在']],
  'post /integrations/jira/issues': [
    ['404', '连接或 BOM 不存在'],
    ['502', '调用 Jira 失败'],
  ],
  'post /integrations/jira/webhook': [
    ['400', '载荷不是合法的 JSON 或没有 issue.key'],
    ['401', '签名或令牌校验失败'],
  ],
  'post /integrations/confluence/publish': [
    ['404', '连接、BOM 或基准 BOM 不存在'],
    ['502', '调用 Confluence 失败'],
  ],
  'post /integrations/sync-all': [['404', 'BOM 不存在或无权访问']],
  // 换版对比与取舍（清单第 192 节）：失败都在服务里，按状态码回
  'get /boms/compare': [
    ['404', '两份 BOM 里有不存在或无权访问的（compareBomVersions）'],
    ['422', '没有同时给两份 BOM、两份是同一份、不是同一个客户（compareBomVersions，路由里不校验参数）'],
  ],
  'get /boms/compare/sessions': [],
  'post /boms/compare/sessions': [['404', '两份 BOM 里有不存在或无权访问的（openVersionSession → compareBomVersions）']],
  'get /boms/compare/sessions/{id}': [['404', '对比记录不存在或无权访问（loadSession）']],
  'post /boms/compare/sessions/{id}/decisions': [['404', '对比记录不存在或无权访问（loadSession）；或复核时行、候选不存在']],
  'delete /boms/compare/sessions/{id}/decisions/{decisionId}': [
    ['404', '对比记录不存在或无权访问；或这条取舍不在这份记录里、本身是撤销'],
    ['422', '记录已定稿；或这一处之后已经有了新的取舍（路由里不校验路径参数）'],
  ],
  'post /boms/compare/sessions/{id}/finalize': [
    ['404', '对比记录不存在或无权访问（loadSession）'],
    ['422', '还有没定的行；记录已经定稿（没有请求体，路由里不校验参数）'],
  ],
  'post /boms/{id}/carry-over': [['404', '旧版或新版 BOM 不存在或无权访问（carryOverReviews）']],
  // 一只物料的使用记录（清单第 196 节）：读接口，只有物料不存在这一种自己的失败
  'get /materials/{id}/usage': [['404', '物料不存在（格式不对的 ID 也按不存在回）']],
}

const stripComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

// 一个路由文件里 GET 与 POST 可以各写各的（参数校验只在一边）：规则只看这个方法的处理函数那一段。
// 段的起点是这个方法的导出声明，终点是下一个方法的导出声明或文件末尾；写成转发（export const { GET } = …）时整份文件都算
const handlerOf = (source: string, method: HttpMethod): string => {
  const name = method.toUpperCase()
  const declarations = [...source.matchAll(/^export\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|PATCH|DELETE)\b/gm)]
  const mine = declarations.findIndex((declaration) => declaration[1] === name)
  if (mine < 0) return source
  return source.slice(declarations[mine]!.index, declarations[mine + 1]?.index ?? source.length)
}

const operationsOf = () =>
  Object.entries(spec.paths).flatMap(([routePath, pathItems]) =>
    HTTP_METHODS.filter((method) => pathItems[method]).map((method) => ({
      method,
      key: `${method} ${routePath}`,
      shown: `${method.toUpperCase()} ${routePath}`,
      operation: pathItems[method] as Operation,
    })),
  )

describe('操作声明的响应码与实现对得上', () => {
  const operations = operationsOf()

  it('表里登记的都是规范里有的操作（不留过期的条目）', () => {
    const known = new Set<string>(operations.map((operation) => operation.key))
    const stale = Object.keys(ENDPOINT_SPECIFIC).filter((key) => !known.has(key))
    expect(stale).toEqual([])
    // 空转成全过的防线：确实读到了操作，表也确实登记着东西
    expect(operations.length).toBeGreaterThan(20)
    expect(Object.keys(ENDPOINT_SPECIFIC).length).toBeGreaterThan(15)
  })

  it('声明的失败正好是「共通的几种 + 表里登记的」，不多也不少', () => {
    const problems: string[] = []
    for (const { method, key, shown, operation } of operations) {
      const file = routeFileOf.get(key)
      if (!file) {
        problems.push(`${shown}：找不到路由文件`)
        continue
      }
      const source = handlerOf(stripComments(readFileSync(file, 'utf8')), method)
      const expected = new Set((ENDPOINT_SPECIFIC[key] ?? []).map(([code]) => code))
      if (!source.includes('handleRouteError(')) problems.push(`${shown}：路由不从统一错误出口出去，500 的前提不成立`)
      expected.add('500')
      const authCalls = [...source.matchAll(/authenticateV1Request\(([^)]*)\)/g)]
      if (authCalls.length > 0) {
        expected.add('401')
        expected.add('429')
        if (authCalls.some((call) => !call[1]!.trim().endsWith('[]'))) expected.add('403')
      }
      if (/(?<!JSON)\.parse\(/.test(source)) expected.add('422')
      if (/readJsonBody\(/.test(source)) {
        expected.add('400')
        expected.add('413')
      }
      // 成功的状态码（200、201、202）由集成用例对着真实请求核对（tests/int/openApiContract.int.spec.ts），这里只管失败
      const declared = Object.keys(operation.responses as object)
        .filter((code) => code >= '400')
        .sort()
      const sorted = [...expected].sort()
      if (declared.join(',') !== sorted.join(',')) {
        const undeclared = sorted.filter((code) => !declared.includes(code))
        const extra = declared.filter((code) => !expected.has(code))
        problems.push(
          `${shown}：${undeclared.length > 0 ? `实现会回但没声明 ${undeclared.join('、')}` : ''}${undeclared.length > 0 && extra.length > 0 ? '；' : ''}${extra.length > 0 ? `声明了但实现回不了 ${extra.join('、')}` : ''}`,
        )
      }
    }
    expect(problems).toEqual([])
  })

  it('每个失败响应的正文都是 ErrorResponse（503 的探活与纯文本的 CSV 除外）', () => {
    const publicErrors: string[] = []
    for (const { shown, operation } of operations) {
      for (const [code, response] of Object.entries(operation.responses as Record<string, Record<string, unknown>>)) {
        if (code < '400' || (shown === 'GET /health' && code === '503')) continue
        const schema = (response.content as Record<string, { schema?: unknown }> | undefined)?.['application/json']?.schema
        if (JSON.stringify(schema) !== JSON.stringify({ $ref: '#/components/schemas/ErrorResponse' })) publicErrors.push(`${shown} ${code}`)
      }
    }
    expect(publicErrors).toEqual([])
  })

  it('BOM 状态的取值与集合配置一致（/boms 的 status 参数照它枚举）', () => {
    const collection = readFileSync(path.resolve(process.cwd(), 'src/modules/bom/collections/BomFiles.ts'), 'utf8')
    const field = collection.slice(collection.indexOf("name: 'parseStatus'"))
    const options = field.slice(0, field.indexOf('index: true'))
    const configured = [...options.matchAll(/value: '([a-z_]+)'/g)].map((match) => match[1])
    const documented = (
      (spec.paths['/boms']?.get as Operation).parameters as Array<{ name: string; schema?: { enum?: string[] } }>
    ).find((parameter) => parameter.name === 'status')?.schema?.enum
    expect(configured.length).toBeGreaterThan(4)
    expect(documented).toEqual(configured)
  })
})

// 文档站的开放 API 页：中英各一份，接口写成 `METHOD /path`（基地址 /api/v1 之下）
const OPEN_API_PAGES: Record<string, string> = {
  zh: path.resolve(process.cwd(), '../docs/docs/api/open-api.md'),
  en: path.resolve(process.cwd(), '../docs/i18n/en/docusaurus-plugin-content-docs/current/api/open-api.md'),
}

describe('规范里的每个操作都在文档站点名', () => {
  it('中英两页都以「方法 路径」写到每个操作', () => {
    for (const [locale, file] of Object.entries(OPEN_API_PAGES)) {
      const page = readFileSync(file, 'utf8')
      const missing = operationsOf()
        .filter(({ shown }) => !page.includes(`\`${shown}\``))
        .map(({ shown }) => shown)
      expect(missing, locale).toEqual([])
    }
  })
})

// 接口一览表（{#index} 那一节）：每一行的「成功」与「失败」两栏，就是这个接口可能回的状态码，和规范里声明的逐个操作一致。
// 表头按名字找列（中文是「成功」「失败」，英文是 Success、Failure），一行里可以写两个接口（用量的两个）
const indexOfSection = (page: string) => {
  const lines = page.split('\n')
  const start = lines.findIndex((line) => /^## .*\{#index\}\s*$/.test(line))
  expect(start, '找不到接口一览这一节（{#index}）').toBeGreaterThan(0)
  const end = lines.findIndex((line, index) => index > start && /^## /.test(line))
  return lines.slice(start, end < 0 ? undefined : end)
}
const codesOf = (cell: string) => [...new Set(cell.match(/\b[1-5]\d\d\b/g) ?? [])].sort()

describe('文档站接口一览表里的状态码与规范一致', () => {
  it.each([
    ['zh', '成功', '失败'],
    ['en', 'Success', 'Failure'],
  ] as const)('%s 页每一行的成功与失败两栏', (locale, successName, failureName) => {
    const section = indexOfSection(readFileSync(OPEN_API_PAGES[locale]!, 'utf8'))
    const rows = section.filter((line) => line.startsWith('| '))
    const header = rows[0]!.split('|').map((cell) => cell.trim())
    const columnOf = (name: string, english: string) => {
      const index = header.findIndex((cell) => cell === name || cell === english)
      expect(index, `表头里找不到「${name}」这一栏：${header.join(' | ')}`).toBeGreaterThan(0)
      return index
    }
    const pathColumn = columnOf('方法与路径', 'Method and path')
    const successColumn = columnOf(successName, successName)
    const failureColumn = columnOf(failureName, failureName)

    const declared = new Map(operationsOf().map(({ shown, operation }) => [shown, Object.keys(operation.responses as object)]))
    const seen = new Set<string>()
    const problems: string[] = []
    // 第一行是表头，第二行是分隔线
    for (const row of rows.slice(2)) {
      const cells = row.split('|').map((cell) => cell.trim())
      const operations = [...cells[pathColumn]!.matchAll(/`(GET|POST|PUT|PATCH|DELETE) ([^`?]+)`/g)].map((match) => `${match[1]} ${match[2]}`)
      if (operations.length === 0) {
        problems.push(`这一行没有写到接口：${row.slice(0, 60)}`)
        continue
      }
      const expected = { success: new Set<string>(), failure: new Set<string>() }
      for (const shown of operations) {
        seen.add(shown)
        const codes = declared.get(shown)
        if (!codes) {
          problems.push(`${shown}：规范里没有这个操作`)
          continue
        }
        for (const code of codes) (code < '400' ? expected.success : expected.failure).add(code)
      }
      const success = codesOf(cells[successColumn]!)
      const failure = codesOf(cells[failureColumn]!)
      if (success.join(',') !== [...expected.success].sort().join(',')) problems.push(`${operations.join('、')}：成功一栏是 ${success.join('、') || '（空）'}`)
      if (failure.join(',') !== [...expected.failure].sort().join(',')) problems.push(`${operations.join('、')}：失败一栏是 ${failure.join('、') || '（空）'}`)
    }
    expect(problems).toEqual([])
    // 空转成全过的防线：规范里的每个操作都在表里出现过
    expect([...declared.keys()].filter((shown) => !seen.has(shown))).toEqual([])
  })
})
