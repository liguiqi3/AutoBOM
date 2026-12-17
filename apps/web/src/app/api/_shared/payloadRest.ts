import { REST_GET, REST_OPTIONS } from '@payloadcms/next/routes'

import config from '@payload-config'

// 与 Payload REST 同路径的自定义路由会遮住该路径上其余 HTTP 方法（Next 以更具体的路由为准）。
// 例如 api/customers 只导出 POST 时，GET /api/customers 会变成 405——Payload 后台的客户列表因此打不开，
// 任何按 REST 读取客户的调用也会失败。
// 在这类自定义路由文件里用本工具把「读取」交还 Payload 的 REST 处理器；访问控制仍由集合的权限把关。
// 只恢复读取（GET / OPTIONS），写入继续由自定义路由接管，语义不变

type RestHandler = (request: Request, context: { params: Promise<{ slug: string[] }> }) => Promise<Response>
type RouteContext = { params: Promise<Record<string, string | string[] | undefined>> }

const withSlug =
  (handler: RestHandler, segments: (params: Record<string, string | string[] | undefined>) => string[]) =>
  async (request: Request, context: RouteContext): Promise<Response> =>
    handler(request, { params: Promise.resolve({ slug: segments(await context.params) }) })

// 集合路径（如 /api/customers）
export const restRead = (collection: string) => ({
  GET: withSlug(REST_GET(config) as RestHandler, () => [collection]),
  OPTIONS: withSlug(REST_OPTIONS(config) as RestHandler, () => [collection]),
})

// 单条记录路径（如 /api/customs/[id]）：从动态参数里取记录 id
export const restReadDoc = (collection: string) => ({
  GET: withSlug(REST_GET(config) as RestHandler, (params) => [collection, String(params.id)]),
  OPTIONS: withSlug(REST_OPTIONS(config) as RestHandler, (params) => [collection, String(params.id)]),
})

// Payload 后台的关系字段下拉不走 GET，而是「POST + 方法改写头 + 表单编码的查询参数」（避开 GET 的地址长度限制），
// 由 Payload 自己的 REST 层还原成 GET 再处理。这几个集合的 POST 被业务接口接管后，这类查询会被当成创建请求，
// 下拉一点开就报「发生了一个错误」——后台里给用户选客户范围、给规则选版本时选不到任何记录。
// 在自定义 POST 的开头调用：识别出这类查询就还原成 GET 交给 Payload 的 REST 处理器（访问控制仍由集合把关），否则返回 null
const isQueryOverride = (request: Request) => {
  const override = request.headers.get('X-Payload-HTTP-Method-Override') ?? request.headers.get('X-HTTP-Method-Override')
  return request.method === 'POST' && override?.toLowerCase() === 'get'
}

export const relayRestQuery = async (request: Request, collection: string): Promise<Response | null> => {
  if (!isQueryOverride(request)) return null
  const url = new URL(request.url)
  if ((request.headers.get('content-type') || '').startsWith('application/x-www-form-urlencoded')) {
    url.search = await request.text()
  }
  const relayed = new Request(url, { headers: request.headers, method: 'GET', signal: request.signal })
  return restRead(collection).GET(relayed, { params: Promise.resolve({}) })
}
