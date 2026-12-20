/**
 * AutoBOM Headless 客户端 SDK（Node.js / TypeScript，零运行时依赖）。
 *
 * 让第三方 ERP / PLM（含 Odoo PLM）/ MES / CI 脚本无需打开浏览器，即可调用 AutoBOM 的
 * 7.3 万+ 标准化元器件库完成后台 BOM 自动转化。与 AutoBOM v0.30.0+ 的公共 API v1 契约一致
 * （convertAsync 需要 v0.34.0+，getUsage 需要 v0.41.0+，exportUsage 需要 v0.42.0+）。
 *
 * 快速开始：
 *
 * ```ts
 * import { AutoBOMClient } from './index.mjs'
 *
 * const client = new AutoBOMClient('https://autobom.example.com', { apiKey: 'abk_live_xxx' })
 * const result = await client.convert({
 *   customerCode: 'ACME',
 *   rows: [{ refdes: 'C1,C2', manufacturerPN: 'GRM188R71C104KAALD', qty: 2 }],
 * })
 * for (const row of result.rows) console.log(row.rowNo, row.matched, row.materialCode)
 *
 * // 密钥可以设每日转化额度：用量与额度用 getUsage 查，超限时抛 AutoBOMQuotaExceededError（SDK 不会自动重试）
 * const usage = await client.getUsage({ days: 7 })
 * console.log(usage.todayUsage.conversions, '/', usage.limits.dailyConversionQuota)
 * // 用量明细可以导出成 CSV 留档；额度用到提醒阈值时，密钥的主人会在站内与邮件里收到提醒
 * const csv = await client.exportUsage({ days: 30 })
 * ```
 *
 * 仅依赖 Node 18+ 内置的全局 fetch / FormData / Blob，不需要安装任何第三方包。
 */

/** 单行 BOM 的规范化输入（与 POST /api/v1/convert 的 rows 元素一致）。 */
export interface BomRow {
  rowNo?: number
  refdes?: string
  customerPartNumber?: string
  manufacturerPN?: string
  description?: string
  packageRaw?: string
  qty?: number | null
  layer?: string
  externalLineId?: string
}

export interface ConvertOptions {
  customerId?: string
  customerCode?: string
  versionLabel?: string
  matchingProfileId?: string | null
  topK?: number
  /** true 时落库并生成匹配运行与候选记录；必须配合 idempotencyKey（不传则自动生成）。 */
  persist?: boolean
  idempotencyKey?: string
  rows: BomRow[]
}

/** POST /api/v1/convert/async 的入参：与同步转化相比没有 persist / topK，多出整套转化方案、归属项目与换版沿用。 */
export interface ConvertAsyncOptions {
  customerId?: string
  customerCode?: string
  versionLabel?: string
  /** 转化方案（整套串联的导入 / 匹配 / 导出配置）。 */
  conversionProfileId?: string | null
  matchingProfileId?: string | null
  exportTemplateId?: string | null
  /** 归属项目，必须属于该客户。 */
  projectId?: string | null
  /** 换版沿用的基准 BOM：匹配完成后自动沿用其中未变化行的人工确认结论（需要人工确认权限）。 */
  carryOverFromBomId?: string | null
  idempotencyKey?: string
  rows: BomRow[]
}

/** POST /api/v1/convert/async 的返回：受理时带 statusUrl / rowCount / invalidRows，重复时带 jobStatus / bomFileId。 */
export interface ConvertAsyncResult {
  /** true 表示服务端没有重复受理，jobId 指向既有任务。 */
  duplicate: boolean
  jobId: string
  statusUrl?: string
  status?: string
  storedFileId?: string
  sha256?: string
  rowCount?: number
  /** 缺少可匹配字段（manufacturerPN / customerPartNumber / description）的行号，这些行不参与匹配。 */
  invalidRows?: number[]
  /** 重复时：既有任务的状态（queued / running / completed）与其结果 BOM（如有）。 */
  jobStatus?: string
  bomFileId?: string | null
  exportUrl?: string | null
}

/** 对比记录列表的筛选条件（AutoBOM v2.21.0+）。 */
export interface CompareSessionListOptions {
  /** 页码，从 1 开始。 */
  page?: number
  /** 每页条数，1 到 100，默认 20。 */
  limit?: number
  /** 按种类筛：version 两个版本的换版对比，conversion 一份 BOM 的转换前后，files 两个上传的文件。 */
  kind?: 'version' | 'conversion' | 'files'
  /** 按状态筛：open 进行中，finalized 已定稿。 */
  status?: 'open' | 'finalized'
  /** 只列这一份 BOM 作为旧版的记录。 */
  baseBomId?: string
  /** 只列这一份 BOM 作为新版的记录。 */
  targetBomId?: string
}

/** 文件库清单的筛选条件（AutoBOM v2.28.0+）。 */
export interface FileListOptions {
  /** 按种类筛：bom BOM 的原始文件，compare 对比记录里的两个上传文件。 */
  kind?: 'bom' | 'compare'
  /** 只看这个客户的文件。 */
  customerId?: string
  /** 入库时间从这里起（含边界，ISO 8601）。 */
  from?: string
  /** 入库时间到这里止（含边界，ISO 8601）。 */
  to?: string
  /** 按文件名搜（包含匹配）。 */
  q?: string
  /** 页码，从 1 开始。 */
  page?: number
  /** 每页条数，1 到 100，默认 20。 */
  limit?: number
}

/** 文件库的一项（AutoBOM v2.28.0+）。 */
export interface StoredFileItem {
  /** 文件库（stored-files）记录的编号；下载与删除都用它。 */
  id: string
  /** 种类：bom BOM 的原始文件；compare 对比记录里的上传文件（焊接板子的文件以后会有新的取值）。 */
  kind: 'bom' | 'compare'
  /** 原始文件名。 */
  filename: string
  mimeType?: string
  /** 字节数。 */
  size?: number
  sha256?: string
  /** 客户编号：取第一份引用它的 BOM 的客户；对比记录的左右文件与还没有引用的文件为空串。 */
  customerId?: string
  customerName?: string
  /** 入库时间（ISO 8601）。 */
  uploadedAt?: string
  /** 是不是这个调用者自己上传的。 */
  uploadedBySelf?: boolean
  /** 引用状态：还有记录引用着（删除会被拒绝）或已经没有（可以删）。 */
  status?: 'referenced' | 'unreferenced'
  references?: {
    boms: Array<{ id: string; versionLabel?: string; customerId?: string; customerName?: string }>
    compareSessions: Array<{ id: string; title?: string; side?: 'left' | 'right'; kind?: string; status?: string }>
  }
}

/** 二进制下载的结果（AutoBOM v2.28.0+）：字节与照服务端登记的文件名 / 类型。 */
export interface DownloadedFile {
  data: Uint8Array
  filename: string
  contentType: string
}

/** 上传的文件：Blob（浏览器 / Node）或 { name, data } 形式的原始字节。 */
export type FileInput = Blob | { name: string; data: ArrayBuffer | Uint8Array | string }

/** 两个上传文件直接对比的选项（AutoBOM v2.28.0+）。 */
export interface FileCompareOptions {
  /** true 时另建一条对比记录（两个文件存进对象存储、结果与之后的取舍都保存），响应里带 sessionId 与 session。需要 boms:write。 */
  save?: boolean
  /** 'xlsx' 时回合并结果的 Excel（另需 deliveries:write）；decisions 里带定好的取舍，还有没定的差异时抛 AutoBOMError（422）。 */
  format?: 'json' | 'xlsx'
  /** 要 Excel 时的取舍：差异的行标识（diff 里 target.rowId 或 base.rowId）→ base 保留左侧 / target 采用右侧。 */
  decisions?: Record<string, 'base' | 'target'>
}

/** 焊接板的概要（AutoBOM v2.28.0+）。 */
export interface SolderBoardItem {
  id: string
  title: string
  /** 来源：pick-place+bom 贴装坐标带 BOM，pick-place 只有贴装坐标，ibom 别人导出的 InteractiveHtmlBom 网页。 */
  source: 'pick-place+bom' | 'pick-place' | 'ibom'
  createdAt: string
  customerId: string
  customerName: string
  components: number
  top: number
  bottom: number
  groups: number
  createdBy: string
}

/** 焊接板左表的一行（同一「值 + 封装」分组的位号们，查看器高亮按 ids 发）。 */
export interface SolderBoardRow {
  key: string
  value: string
  footprint: string
  refs: string[]
  /** 各位号在 pcbdata.footprints 里的下标；BOM 独有的位号没有（ids 为空、virtual 为 true）。 */
  ids: number[]
  qty: number
  layer: 'F' | 'B'
  virtual?: boolean
}

/** 焊接板的详情（AutoBOM v2.28.0+）：元数据、统计、左表行、位号清单、自己的进度与提示
 * （元器件数等统计在 stats 里，与列表概要分开）。 */
export interface SolderBoardDetail {
  id: string
  title: string
  /** 来源：pick-place+bom 贴装坐标带 BOM，pick-place 只有贴装坐标，ibom 别人导出的 InteractiveHtmlBom 网页。 */
  source: 'pick-place+bom' | 'pick-place' | 'ibom'
  createdAt: string
  customerId: string
  customerName: string
  stats: { components: number; top: number; bottom: number; groups: number; withPads: number }
  /** 板框（毫米）。 */
  bbox: { minx: number; miny: number; maxx: number; maxy: number }
  rows: SolderBoardRow[]
  refs: string[]
  doneRefs: string[]
  warnings: string[]
}

/** 焊接板的嵌入令牌（AutoBOM v2.28.0+）：拿 url 在 iframe 里嵌查看器。 */
export interface SolderEmbedToken {
  token: string
  /** 嵌入页地址 /embed/solder/{id}?token=…；配了 PAYLOAD_SERVER_URL 时是绝对地址。 */
  url: string
  expiresAt: string
}

/** 建焊接板的文件与选项（AutoBOM v2.28.0+）。 */
export interface SolderBoardInput {
  /** 贴装坐标（顶面一份；底面再传一份）——给了 ibomHtml 时可省。 */
  placements: FileInput[]
  /** 可选：焊接 BOM（.csv / .txt / .xlsx）。 */
  bom?: FileInput
  /** 可选：板框（ASCII DXF）。 */
  outline?: FileInput
  /** 可选：别人用 InteractiveHtmlBom 导出的网页（导出时不能开压缩）。 */
  ibomHtml?: FileInput
  title?: string
  customerId?: string
}

/** 焊接板列表的筛选（AutoBOM v2.28.0+）。 */
export interface SolderBoardListOptions {
  /** 按标题关键词筛（包含匹配）。 */
  q?: string
  page?: number
  /** 每页条数，1 到 100，默认 20。 */
  limit?: number
}

export interface SyncAllResult {
  total: number
  succeeded: number
  failed: number
  results: Array<{
    connectionId: string
    connectionName: string
    provider: string
    ok: boolean
    detail?: Record<string, unknown>
    error?: string
  }>
}

/** 某一天的开放 API 用量（v0.41.0+）。 */
export interface UsageDay {
  /** 自然日，YYYY-MM-DD（按 timeZone）。 */
  day: string
  /** 鉴权通过的请求数（getUsage 自己也算一次）。 */
  requests: number
  /** 受理的转化次数：幂等重放与失败的请求不计。 */
  conversions: number
  /** 受理的转化行数；Excel 文件导入受理时还不知道行数，按 0 计。 */
  convertedRows: number
  /** 被限流（429）的请求数。 */
  rateLimited: number
  /** 被拒绝的请求数：密钥已吊销或已过期、缺作用域、绑定账号停用或没有相应权限。 */
  denied: number
  /** 各接口的请求数，键是「方法 路径」，例如 POST /api/v1/convert。 */
  endpoints: Record<string, number>
}

/** GET /api/v1/usage 的返回（API 密钥鉴权）。 */
export interface UsageReport {
  /** 算自然日的时区（服务端环境变量 API_USAGE_TIMEZONE，默认 Asia/Shanghai）。 */
  timeZone: string
  today: string
  /** 下一个自然日的起点：每日转化额度在这时清零（ISO 8601）。 */
  quotaResetsAt: string
  /** 统计窗口的天数（含今天）。 */
  days: number
  limits: {
    rateLimitPerMinute: number
    /** 每日转化额度，null 表示不限。 */
    dailyConversionQuota: number | null
  }
  todayUsage: UsageDay
  /** 统计窗口内的合计。 */
  totals: Omit<UsageDay, 'day' | 'endpoints'>
  /** 从旧到新，没有记录的日子补 0。 */
  history: UsageDay[]
  /** 统计窗口内各接口的请求数。 */
  endpoints: Record<string, number>
}

/** Odoo mrp.bom 的一行（与 POST /api/v1/integrations/odoo/convert-bom 的 bom.lines 元素一致）。 */
export interface OdooBomLineInput {
  line_id?: string | number
  product_code?: string | null
  manufacturer_pn?: string | null
  description?: string | null
  package?: string | null
  product_qty?: number | string | null
  refdes?: string | null
  uom?: string | null
  layer?: string | null
}

/** Odoo mrp.bom 载荷（单次最多 500 行）。 */
export interface OdooBomInput {
  bom_code?: string
  product_code?: string
  product_name?: string
  version?: string
  type?: 'normal' | 'phantom'
  product_qty?: number
  eco_id?: string | number | null
  lines: OdooBomLineInput[]
}

/** AutoBOM 返回了非 2xx 响应，或响应体不符合约定。 */
export class AutoBOMError extends Error {
  readonly status: number
  readonly body: unknown

  constructor(message: string, status = 0, body: unknown = null) {
    super(message)
    this.name = 'AutoBOMError'
    this.status = status
    this.body = body
  }
}

/** API 密钥无效、已吊销、已过期，或缺少所需作用域 / 权限。 */
export class AutoBOMAuthError extends AutoBOMError {
  constructor(message: string, status: number, body: unknown) {
    super(message, status, body)
    this.name = 'AutoBOMAuthError'
  }
}

/** 触发了限流；retryAfter 为服务端建议的重试等待秒数。 */
export class AutoBOMRateLimitError extends AutoBOMError {
  readonly retryAfter: number

  constructor(message: string, status: number, body: unknown, retryAfter = 0) {
    super(message, status, body)
    this.name = 'AutoBOMRateLimitError'
    this.retryAfter = retryAfter
  }
}

/**
 * 这把 API 密钥今天的转化额度已用完（响应体里 code = quota_exceeded，AutoBOM v0.41.0+）。
 * 幂等重放与失败的请求不占额度。额度要到下个自然日（resetsAt）才恢复，等下去没有意义，所以 SDK 遇到它不自动重试：
 * 要么等 resetsAt 之后再来，要么请管理员在 /admin/integrations 调整额度。用量见 getUsage。
 */
export class AutoBOMQuotaExceededError extends AutoBOMRateLimitError {
  /** 当天的每日转化额度。 */
  readonly limit: number | null
  /** 当天已受理的转化次数。 */
  readonly used: number | null
  /** 额度清零的时刻（ISO 8601）。 */
  readonly resetsAt: string | null

  constructor(message: string, status: number, body: unknown, retryAfter: number, details: Json) {
    super(message, status, body, retryAfter)
    this.name = 'AutoBOMQuotaExceededError'
    this.limit = typeof details.limit === 'number' ? details.limit : null
    this.used = typeof details.used === 'number' ? details.used : null
    this.resetsAt = typeof details.resetsAt === 'string' ? details.resetsAt : null
  }
}

// 响应体是不是「每日转化额度已用完」（顶层 code = quota_exceeded）；是的话返回它的 details
const quotaDetailsOf = (parsed: unknown): Json | null => {
  if (!parsed || typeof parsed !== 'object' || (parsed as Json).code !== 'quota_exceeded') return null
  const details = (parsed as Json).details
  return details && typeof details === 'object' ? (details as Json) : {}
}

/**
 * 上传的 Excel 与该客户已导入的某个文件完全相同（SHA-256 一致），服务端没有创建新任务。
 * bomFileId 指向既有的 BOM，可直接调用 exportBom 取结果。
 */
export class AutoBOMDuplicateError extends AutoBOMError {
  readonly bomFileId: string
  readonly data: Json

  constructor(message: string, data: Json) {
    super(message, 200, data)
    this.name = 'AutoBOMDuplicateError'
    this.data = data
    this.bomFileId = String(data.bomFileId || '')
  }
}

export interface ClientOptions {
  /** 在 /admin/integrations 签发的 API 密钥（abk_live_...）；不传则读取环境变量 AUTOBOM_API_KEY。 */
  apiKey?: string
  /** 单次请求超时毫秒数，默认 30000。 */
  timeoutMs?: number
  /** 遇到限流（429）时的最大自动重试次数，默认 3。 */
  maxRetries?: number
  /** 自定义 User-Agent，便于服务端审计识别来源系统。 */
  userAgent?: string
}

const VERSION = '0.1.0'
const TERMINAL_OK = new Set(['completed', 'succeeded'])
const TERMINAL_FAIL = new Set(['failed', 'cancelled', 'rolled_back'])

type Json = Record<string, unknown>

const envApiKey = (): string => {
  const env = typeof process !== 'undefined' ? (process as unknown as { env?: Record<string, string | undefined> }).env : undefined
  return String(env?.AUTOBOM_API_KEY || '')
}

export class AutoBOMClient {
  readonly baseUrl: string
  private readonly apiKey: string
  private readonly timeoutMs: number
  private readonly maxRetries: number
  private readonly userAgent: string

  constructor(baseUrl: string, options: ClientOptions = {}) {
    this.baseUrl = baseUrl.replace(/\/+$/, '')
    this.apiKey = options.apiKey || envApiKey()
    if (!this.apiKey) throw new Error('必须提供 apiKey，或设置环境变量 AUTOBOM_API_KEY。')
    this.timeoutMs = options.timeoutMs ?? 30_000
    this.maxRetries = options.maxRetries ?? 3
    this.userAgent = options.userAgent || `autobom-node-sdk/${VERSION}`
  }

  /** 取出统一响应包 { success: true, data: ... } 里的 data。 */
  private static unwrap(payload: unknown): unknown {
    if (payload && typeof payload === 'object' && 'data' in (payload as Json)) return (payload as Json).data
    return payload
  }

  private async request(
    method: string,
    path: string,
    init: {
      json?: unknown
      body?: BodyInit
      headers?: Record<string, string>
      responseType?: 'json' | 'text' | 'bytes'
      // 二进制响应的文件名与类型在响应头里（Content-Disposition / Content-Type）：要的人用一个回调带走
      onHeaders?: (headers: Headers) => void
    } = {},
  ): Promise<unknown> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      Accept: 'application/json',
      'User-Agent': this.userAgent,
      ...(init.headers || {}),
    }
    let body: BodyInit | undefined
    if (init.json !== undefined) {
      body = JSON.stringify(init.json)
      headers['Content-Type'] = 'application/json'
    } else if (init.body !== undefined) {
      body = init.body
    }

    let attempt = 0
    for (;;) {
      attempt += 1
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), this.timeoutMs)
      let res: Response
      try {
        res = await fetch(this.baseUrl + path, { method, headers, body, signal: controller.signal })
      } catch (err) {
        throw new AutoBOMError(`请求 AutoBOM 失败：${err instanceof Error ? err.message : String(err)}`, 0, null)
      } finally {
        clearTimeout(timer)
      }
      if (init.onHeaders) init.onHeaders(res.headers)
      // 二进制响应（Excel 下载）：成功时按字节回；失败时照下面的统一错误映射走（按文本读错误正文）
      if (res.ok && init.responseType === 'bytes') return new Uint8Array(await res.arrayBuffer())
      const text = await res.text()
      let parsed: unknown = null
      if (text) {
        try {
          parsed = JSON.parse(text)
        } catch {
          parsed = null
        }
      }
      // 文本类响应（如 CSV）不做 JSON 解析，原样返回并去掉开头的 BOM；其余响应解析失败时得到 null，由调用方按契约判断
      if (res.ok) return init.responseType === 'text' ? text.replace(/^\uFEFF/, '') : parsed

      // 额度超限也是 429，但要等到下个自然日才恢复：不重试，直接抛出去
      if (res.status === 429 && attempt <= this.maxRetries && quotaDetailsOf(parsed) === null) {
        const retryAfter = Number(res.headers.get('retry-after') || '1')
        await new Promise((resolve) => setTimeout(resolve, Math.max(500, retryAfter * 1000)))
        continue
      }
      throw AutoBOMClient.toError(res.status, parsed, text, res.headers.get('retry-after'))
    }
  }

  private static toError(status: number, parsed: unknown, text: string, retryAfterHeader: string | null): AutoBOMError {
    const message =
      parsed && typeof parsed === 'object' && 'message' in (parsed as Json)
        ? String((parsed as Json).message)
        : (text || `HTTP ${status}`).slice(0, 300)
    if (status === 401 || status === 403) return new AutoBOMAuthError(message, status, parsed)
    if (status === 429) {
      const quotaDetails = quotaDetailsOf(parsed)
      if (quotaDetails !== null) return new AutoBOMQuotaExceededError(message, status, parsed, Number(retryAfterHeader || 0), quotaDetails)
      return new AutoBOMRateLimitError(message, status, parsed, Number(retryAfterHeader || 0))
    }
    return new AutoBOMError(message, status, parsed)
  }

  /** 获取 OpenAPI 3.1.0 规范（无需认证）。 */
  async openapi(): Promise<Json> {
    const res = await fetch(`${this.baseUrl}/api/v1/openapi.json`, { headers: { 'User-Agent': this.userAgent } })
    return (await res.json()) as Json
  }

  // ------------------------------------------------------------------ BOM 转化

  /** 结构化 JSON 实时 / 落库转化（POST /api/v1/convert）。persist=false 为无状态实时匹配，单次最多 500 行。 */
  async convert(options: ConvertOptions): Promise<Json> {
    if (!options.customerId && !options.customerCode) throw new Error('必须提供 customerId 或 customerCode。')
    if (!options.rows?.length) throw new Error('rows 不能为空。')
    const headers: Record<string, string> = {}
    if (options.persist) headers['Idempotency-Key'] = options.idempotencyKey || crypto.randomUUID()
    return AutoBOMClient.unwrap(
      await this.request('POST', '/api/v1/convert', {
        json: {
          customerId: options.customerId,
          customerCode: options.customerCode,
          versionLabel: options.versionLabel,
          matchingProfileId: options.matchingProfileId,
          topK: options.topK,
          persist: options.persist ?? false,
          rows: options.rows,
        },
        headers,
      }),
    ) as Json
  }

  /**
   * 把结构化 JSON 行交给后台异步转化（POST /api/v1/convert/async，单次最多 10000 行，AutoBOM v0.34.0+）。
   * 与 convert 的区别：不在请求里等匹配结果。服务端受理后（HTTP 202）由后台跑与 Excel 上传相同的流水线
   * （暂存 → 匹配 → 自动导出 → 复核队列）；返回 { jobId, statusUrl, rowCount, invalidRows }，
   * 之后用 waitForJob 等待完成——返回的任务对象里 result 是结果摘要，bomFileId 可直接传给 exportBom。
   * 幂等：同一客户下同一个 idempotencyKey（不论内容是否变化）只受理一次，不带键时按内容去重。
   * 重复请求不抛异常：返回的对象里 duplicate 为 true，jobId / jobStatus 指向既有任务。
   */
  async convertAsync(options: ConvertAsyncOptions): Promise<ConvertAsyncResult> {
    if (!options.customerId && !options.customerCode) throw new Error('必须提供 customerId 或 customerCode。')
    if (!options.rows?.length) throw new Error('rows 不能为空。')
    const headers: Record<string, string> = {}
    if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey
    const payload = (await this.request('POST', '/api/v1/convert/async', {
      // 没传的可选参数不发（JSON.stringify 会丢掉 undefined）
      json: {
        customerId: options.customerId,
        customerCode: options.customerCode,
        versionLabel: options.versionLabel,
        conversionProfileId: options.conversionProfileId ?? undefined,
        matchingProfileId: options.matchingProfileId ?? undefined,
        exportTemplateId: options.exportTemplateId ?? undefined,
        projectId: options.projectId ?? undefined,
        carryOverFromBomId: options.carryOverFromBomId ?? undefined,
        rows: options.rows,
      },
      headers,
    })) as Json
    return { duplicate: payload.duplicate === true, ...(AutoBOMClient.unwrap(payload) as Json) } as ConvertAsyncResult
  }

  /** 批量元器件标准化推荐（POST /api/v1/materials/match，单次最多 100 条）。 */
  async matchMaterials(
    items: Json[],
    options: { customerId?: string; customerCode?: string; topK?: number } = {},
  ): Promise<Json> {
    return AutoBOMClient.unwrap(
      await this.request('POST', '/api/v1/materials/match', {
        json: { ...options, items },
      }),
    ) as Json
  }

  /**
   * 上传原始 Excel BOM 并异步入队（POST /api/v1/boms/import）。
   * 返回 { jobId, statusUrl, ... }。同一文件对同一客户重复上传时服务端不会创建新任务，
   * 而是抛出 AutoBOMDuplicateError（其 bomFileId 指向既有 BOM）。
   * 入参 file 可为 Blob（浏览器 / Node）或 { name, data } 形式的原始字节。
   */
  async importExcel(
    file: Blob | { name: string; data: ArrayBuffer | Uint8Array | string },
    options: {
      customerId?: string
      customerCode?: string
      versionLabel?: string
      arrangement?: string
      matchMode?: string
      extraFields?: Record<string, string>
    },
  ): Promise<Json> {
    if (!options.customerId && !options.customerCode) throw new Error('必须提供 customerId 或 customerCode。')
    const form = new FormData()
    const blob =
      file instanceof Blob
        ? file
        : new Blob([file.data as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
    const filename = file instanceof Blob ? (file as unknown as { name?: string }).name || 'bom.xlsx' : file.name
    form.append('file', blob, filename)
    const fields: Record<string, string | undefined> = {
      customerId: options.customerId,
      customerCode: options.customerCode,
      versionLabel: options.versionLabel,
      arrangement: options.arrangement,
      matchMode: options.matchMode,
      ...(options.extraFields || {}),
    }
    for (const [key, value] of Object.entries(fields)) {
      if (value !== undefined && value !== null && value !== '') form.append(key, String(value))
    }
    // FormData 自带正确的 Content-Type（含 boundary），这里不能手动设置
    const payload = (await this.request('POST', '/api/v1/boms/import', { body: form as unknown as BodyInit })) as Json
    if (payload && payload.duplicate === true) {
      const data = (payload.data && typeof payload.data === 'object' ? payload.data : payload) as Json
      throw new AutoBOMDuplicateError(
        `该文件此前已导入过（内容完全相同），未创建新任务；既有 BOM：${data.bomFileId}`,
        data,
      )
    }
    return AutoBOMClient.unwrap(payload) as Json
  }

  /** 查询异步任务状态（GET /api/v1/jobs/{jobId}）。 */
  async getJob(jobId: string): Promise<Json> {
    return AutoBOMClient.unwrap(await this.request('GET', `/api/v1/jobs/${encodeURIComponent(jobId)}`)) as Json
  }

  /** 轮询直到任务进入终态；失败终态与超时都抛出 AutoBOMError，成功返回完整任务对象。 */
  async waitForJob(
    jobId: string,
    options: { timeoutMs?: number; pollIntervalMs?: number } = {},
  ): Promise<Json> {
    const timeoutMs = options.timeoutMs ?? 600_000
    const pollIntervalMs = options.pollIntervalMs ?? 2_000
    const deadline = Date.now() + timeoutMs
    let last: Json = {}
    while (Date.now() < deadline) {
      last = await this.getJob(jobId)
      const status = String(last.status || '')
      if (TERMINAL_OK.has(status)) return last
      if (TERMINAL_FAIL.has(status)) throw new AutoBOMError(`任务 ${jobId} 进入失败终态：${status}`, 0, last)
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs))
    }
    throw new AutoBOMError(`等待任务 ${jobId} 超时（${Math.round(timeoutMs / 1000)} 秒）。`, 0, last)
  }

  /** 重试任务中失败的外部自动联动连接（POST /api/v1/jobs/{jobId}/retry-auto-sync）。需要 deliveries:write。 */
  async retryAutoSync(jobId: string, options: { connectionIds?: string[] } = {}): Promise<Json> {
    const json: Record<string, unknown> = {}
    if (options.connectionIds) json.connectionIds = options.connectionIds
    return AutoBOMClient.unwrap(
      await this.request('POST', `/api/v1/jobs/${encodeURIComponent(jobId)}/retry-auto-sync`, { json }),
    ) as Json
  }

  /** 导出标准化结果（GET /api/v1/boms/{bomFileId}/export）。format=json / odoo_json 返回对象，odoo_csv 返回 CSV 文本。 */
  async exportBom(bomFileId: string, options: { format?: 'json' | 'odoo_json' | 'odoo_csv' } = {}): Promise<Json | string> {
    const format = options.format ?? 'json'
    const payload = await this.request('GET', `/api/v1/boms/${encodeURIComponent(bomFileId)}/export?format=${format}`, {
      responseType: format === 'odoo_csv' ? 'text' : 'json',
    })
    return AutoBOMClient.unwrap(payload) as Json | string
  }

  // ------------------------------------------------------------------ 用量与额度

  /**
   * 查这把密钥的开放 API 用量（GET /api/v1/usage，AutoBOM v0.41.0+）。
   * limits.dailyConversionQuota 是每日转化额度（null 表示不限），todayUsage.conversions 是今天已受理的转化次数
   * （幂等重放与失败的请求不计），quotaResetsAt 是额度清零的时刻。超过额度时转化接口抛 AutoBOMQuotaExceededError，SDK 不自动重试。
   */
  async getUsage(options: { days?: number } = {}): Promise<UsageReport> {
    const days = options.days ?? 7
    if (!Number.isInteger(days) || days < 1 || days > 90) throw new Error('days 必须是 1 到 90 之间的整数。')
    return AutoBOMClient.unwrap(await this.request('GET', `/api/v1/usage?days=${days}`)) as unknown as UsageReport
  }

  /**
   * 把用量导出成 CSV（GET /api/v1/usage/export，AutoBOM v0.42.0+）：这把密钥逐日的用量，各接口的请求数每个接口一列。
   * 返回 CSV 文本（已去掉开头的 BOM，换行是 CRLF）；以 = + - @ 开头的文本服务端已补单引号，不会被表格软件当成公式。
   * 要用 Excel 直接打开：写文件时把 BOM 加回去，例如 fs.writeFileSync('usage.csv', '\uFEFF' + csv)。
   */
  async exportUsage(options: { days?: number } = {}): Promise<string> {
    const days = options.days ?? 7
    if (!Number.isInteger(days) || days < 1 || days > 90) throw new Error('days 必须是 1 到 90 之间的整数。')
    return String(await this.request('GET', `/api/v1/usage/export?days=${days}`, { responseType: 'text' }))
  }

  // ------------------------------------------------------------------ 外部系统集成

  /** 一键把 BOM 同步到该客户全部启用的 Odoo / Jira / Confluence 连接（POST /api/v1/integrations/sync-all）。 */
  async syncAll(bomFileId: string): Promise<SyncAllResult> {
    return AutoBOMClient.unwrap(
      await this.request('POST', '/api/v1/integrations/sync-all', { json: { bomFileId } }),
    ) as unknown as SyncAllResult
  }

  /** 把已转化的 BOM 推送至 Odoo mrp.bom（POST /api/v1/integrations/odoo/push）。 */
  async pushToOdoo(connectionId: string, bomFileId: string): Promise<Json> {
    return AutoBOMClient.unwrap(
      await this.request('POST', '/api/v1/integrations/odoo/push', { json: { connectionId, bomFileId } }),
    ) as Json
  }

  /** 直接接收 Odoo mrp.bom JSON 做一步式转化（POST /api/v1/integrations/odoo/convert-bom）。BOM 放在请求体的 bom 字段。 */
  async convertOdooBom(
    bom: OdooBomInput,
    options: {
      customerId?: string
      customerCode?: string
      matchingProfileId?: string | null
      persist?: boolean
      idempotencyKey?: string
      connectionId?: string
      pushBack?: boolean
    } = {},
  ): Promise<Json> {
    // 与异步接口同一个口径：服务端对「开了 pushBack 却没给 connectionId」回 422（此前会落库回 200，但什么都没有推送）
    if (options.pushBack && !options.connectionId) throw new Error('开启 pushBack 时必须提供 connectionId。')
    const headers: Record<string, string> = {}
    if (options.persist && options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey
    const { idempotencyKey: _idempotencyKey, ...rest } = options
    void _idempotencyKey
    return AutoBOMClient.unwrap(
      await this.request('POST', '/api/v1/integrations/odoo/convert-bom', {
        json: { ...rest, bom },
        headers,
      }),
    ) as Json
  }

  /**
   * 把 Odoo mrp.bom JSON 交给后台异步转化（POST /api/v1/integrations/odoo/convert-bom/async，单次最多 10000 行）。
   * 入参与 convertOdooBom 的 bom 相同；行一定落库（需要 boms:write）。返回 { jobId, statusUrl, rowCount, invalidRows }，
   * 之后用 waitForJob 等待完成，再用任务里的 bomFileId 调 exportBom(…, { format: 'odoo_json' })：
   * 得到的 products_to_upsert / bom_line_ids / summary 与 convertOdooBom 返回的 odooBom 同形状，
   * 清单行的 line_id 出现在每行的 external_line_id 里。
   * 传 pushBack: true 且提供 connectionId 时（另需 deliveries:write），转化完成后由后台自动推送到指定 Odoo 连接，结果见任务的 autoSync 字段。
   * 重复请求不抛异常：返回的对象里 duplicate 为 true、jobId 指向既有任务。
   */
  async convertOdooBomAsync(
    bom: OdooBomInput,
    options: {
      customerId?: string
      customerCode?: string
      matchingProfileId?: string | null
      pushBack?: boolean
      connectionId?: string
      idempotencyKey?: string
    } = {},
  ): Promise<ConvertAsyncResult> {
    if (!options.customerId && !options.customerCode) throw new Error('必须提供 customerId 或 customerCode。')
    if (options.pushBack && !options.connectionId) throw new Error('开启 pushBack 时必须提供 connectionId。')
    const headers: Record<string, string> = {}
    if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey
    const json: Record<string, unknown> = {
      customerId: options.customerId,
      customerCode: options.customerCode,
      matchingProfileId: options.matchingProfileId ?? undefined,
      bom,
    }
    if (options.pushBack) {
      json.pushBack = true
      json.connectionId = options.connectionId
    }
    const payload = (await this.request('POST', '/api/v1/integrations/odoo/convert-bom/async', {
      json,
      headers,
    })) as Json
    return { duplicate: payload.duplicate === true, ...(AutoBOMClient.unwrap(payload) as Json) } as ConvertAsyncResult
  }

  /** 计算两版 BOM 的 Odoo mrp.eco 变更差异（POST /api/v1/integrations/odoo/eco-diff）。 */
  async ecoDiff(baseBomId: string, targetBomId: string): Promise<Json> {
    return AutoBOMClient.unwrap(
      await this.request('POST', '/api/v1/integrations/odoo/eco-diff', { json: { baseBomId, targetBomId } }),
    ) as Json
  }

  /** 把 BOM 的未匹配 / 待补库清单建成 Jira 工单（POST /api/v1/integrations/jira/issues）。 */
  async createJiraIssue(connectionId: string, bomFileId: string): Promise<Json> {
    return AutoBOMClient.unwrap(
      await this.request('POST', '/api/v1/integrations/jira/issues', { json: { connectionId, bomFileId } }),
    ) as Json
  }

  /** 把 BOM 转化交付报告发布或增量更新至 Confluence（POST /api/v1/integrations/confluence/publish）。 */
  async publishToConfluence(
    connectionId: string,
    bomFileId: string,
    options: { compareBaseBomId?: string; title?: string } = {},
  ): Promise<Json> {
    return AutoBOMClient.unwrap(
      await this.request('POST', '/api/v1/integrations/confluence/publish', {
        json: { connectionId, bomFileId, ...options },
      }),
    ) as Json
  }

  // ------------------------------------------------------------------ 换版对比与取舍（AutoBOM v2.21.0+）

  /** 换版对比：对比同一客户下的两份 BOM（GET /api/v1/boms/compare）。需要 boms:read。报告的每一行带 rowKey，取舍时用它指定是哪一行。 */
  async compareBomVersions(baseBomId: string, targetBomId: string): Promise<Json> {
    const query = new URLSearchParams({ baseBomId, targetBomId })
    return AutoBOMClient.unwrap(await this.request('GET', `/api/v1/boms/compare?${query}`)) as Json
  }

  /** 整批沿用旧版的人工结论到新版，引用的子 BOM 一起带过去，并记进对比记录（POST /api/v1/boms/{id}/carry-over）。需要 reviews:write。 */
  async carryOverReviews(targetBomId: string, baseBomId: string, options: { includeRefdesMoved?: boolean } = {}): Promise<Json> {
    return AutoBOMClient.unwrap(
      await this.request('POST', `/api/v1/boms/${encodeURIComponent(targetBomId)}/carry-over`, { json: { baseBomId, ...options } }),
    ) as Json
  }

  /** 对比记录的列表（GET /api/v1/boms/compare/sessions）。需要 boms:read。返回 { data, pagination }。 */
  async listCompareSessions(options: CompareSessionListOptions = {}): Promise<{ data: Json[]; pagination: Json }> {
    const query = new URLSearchParams()
    for (const [key, value] of Object.entries(options)) if (value !== undefined && value !== '') query.set(key, String(value))
    // 判空用 toString()，不用 URLSearchParams.size：那个属性 Node 19.6 才有，Node 18 上是 undefined，筛选条件会整个丢掉
    return (await this.request('GET', `/api/v1/boms/compare/sessions${query.toString() ? `?${query}` : ''}`)) as {
      data: Json[]
      pagination: Json
    }
  }

  /** 为一对版本建对比记录（已经有了就回那一条），连此刻的对比报告一起回（POST /api/v1/boms/compare/sessions）。需要 reviews:write。 */
  async createCompareSession(baseBomId: string, targetBomId: string): Promise<{ session: Json; report: Json }> {
    return AutoBOMClient.unwrap(await this.request('POST', '/api/v1/boms/compare/sessions', { json: { baseBomId, targetBomId } })) as {
      session: Json
      report: Json
    }
  }

  /** 一份对比记录：应定的行、每一行最新的取舍与全部取舍的历史（GET /api/v1/boms/compare/sessions/{id}）。需要 boms:read。 */
  async getCompareSession(sessionId: string): Promise<Json> {
    return AutoBOMClient.unwrap(await this.request('GET', `/api/v1/boms/compare/sessions/${encodeURIComponent(sessionId)}`)) as Json
  }

  /** 一处取舍（POST /api/v1/boms/compare/sessions/{id}/decisions）。choice：keep 保留原始，accept 确认更改。需要 reviews:write。 */
  async decideCompareRow(
    sessionId: string,
    rowKey: string,
    choice: 'keep' | 'accept',
    options: { candidateId?: string; comment?: string } = {},
  ): Promise<Json> {
    return AutoBOMClient.unwrap(
      await this.request('POST', `/api/v1/boms/compare/sessions/${encodeURIComponent(sessionId)}/decisions`, { json: { rowKey, choice, ...options } }),
    ) as Json
  }

  /** 撤销一处取舍（DELETE /api/v1/boms/compare/sessions/{id}/decisions/{decisionId}）。只有这一行最新的一条取舍能撤销。需要 reviews:write。 */
  async revertCompareDecision(sessionId: string, decisionId: string): Promise<Json> {
    return AutoBOMClient.unwrap(
      await this.request('DELETE', `/api/v1/boms/compare/sessions/${encodeURIComponent(sessionId)}/decisions/${encodeURIComponent(decisionId)}`),
    ) as Json
  }

  /** 定稿一份对比记录（POST /api/v1/boms/compare/sessions/{id}/finalize）。应定的都定了才成。需要 reviews:write。 */
  async finalizeCompareSession(sessionId: string): Promise<Json> {
    return AutoBOMClient.unwrap(await this.request('POST', `/api/v1/boms/compare/sessions/${encodeURIComponent(sessionId)}/finalize`)) as Json
  }

  // ------------------------------------------------------------------ 物料复用统计（AutoBOM v2.25.0+）

  /**
   * 一只物料的使用记录（GET /api/v1/materials/{id}/usage）。需要 materials:read。
   * 返回值里 bomCount（用过它的 BOM 份数，即复用次数）、projectCount（客户 + 项目名去重）、firstUsedAt、lastUsedAt 是使用汇总；
   * items 每一条是一次使用或撤销（kind = add / remove），带 projectName、customerName、bomFileId、bomLabel、
   * quantity、refdesCount、source（sync / backfill / mock）与 occurredAt；pagination 是 items 的分页。
   */
  async getMaterialUsage(materialId: string, options: { page?: number; limit?: number } = {}): Promise<Json> {
    const query = new URLSearchParams()
    for (const [key, value] of Object.entries(options)) if (value !== undefined) query.set(key, String(value))
    // 判空用 toString()，不用 URLSearchParams.size：那个属性 Node 19.6 才有，Node 18 上筛选条件会整个丢掉
    const payload = (await this.request('GET', `/api/v1/materials/${encodeURIComponent(materialId)}/usage${query.toString() ? `?${query}` : ''}`)) as Json
    // 服务端把使用日志（items）与分页（pagination）放在统一响应包的顶层、不在 data 里：
    // unwrap 只取 data 会把它们丢掉，这里摊平成并列字段一起回。
    return { ...(AutoBOMClient.unwrap(payload) as Json), items: payload.items, pagination: payload.pagination }
  }
  /** 按批次整批撤销（POST /api/v1/boms/compare/sessions/{id}/decisions/revoke-batch，AutoBOM v2.28.0+）。需要 reviews:write。
   * 会话鉴权要求的权限点按记录的种类算：换版对比与转换对比的记录要「BOM：人工确认」（bom.review），
   * 两个上传文件的记录要「BOM：上传转化」（bom.import）——绑定账号缺对应权限点时抛 AutoBOMError（403），原因点名缺的那个。
   * 批次号是取舍上的 reviewBatchId（整批沿用与批量处理写出的取舍一批共用一个）；只追加撤销记录、不改历史、不动结论——
   * 那一批写出的结论要先经复核模块重新打开。一批里没有可撤销的取舍时抛 AutoBOMError（422）。返回撤销之后的记录与撤销了几处。 */
  async revokeCompareDecisionBatch(sessionId: string, reviewBatchId: string): Promise<{ session: Json; revokedCount: number }> {
    return AutoBOMClient.unwrap(
      await this.request('POST', `/api/v1/boms/compare/sessions/${encodeURIComponent(sessionId)}/decisions/revoke-batch`, {
        json: { reviewBatchId },
      }),
    ) as { session: Json; revokedCount: number }
  }

  /** 一份对比记录的 Excel 导出（GET /api/v1/boms/compare/sessions/{id}/export，AutoBOM v2.28.0+）。
   * 需要 boms:read 与 deliveries:write。换版对比回「差异汇总 / 物料汇总 / 逐行差异」的工作簿，
   * 两个上传文件的记录回按保存的取舍合并的结果；转换对比的记录没有 Excel 导出（422）。 */
  async exportCompareSession(sessionId: string): Promise<DownloadedFile> {
    return this.requestBinary('GET', `/api/v1/boms/compare/sessions/${encodeURIComponent(sessionId)}/export`)
  }

  // ------------------------------------------------------------------ 文件管理（AutoBOM v2.28.0+）

  /** 文件库清单（GET /api/v1/files）。需要 boms:read：列出这个密钥所属账号上传的、或按其数据范围有权看的文件
   * （BOM 的原始文件与对比记录里的上传文件）。返回 { data, pagination }。 */
  async listFiles(options: FileListOptions = {}): Promise<{ data: StoredFileItem[]; pagination: Json }> {
    const query = new URLSearchParams()
    for (const [key, value] of Object.entries(options)) if (value !== undefined && value !== '') query.set(key, String(value))
    // 判空用 toString()，不用 URLSearchParams.size：那个属性 Node 19.6 才有，Node 18 上是 undefined，筛选条件会整个丢掉
    return (await this.request('GET', `/api/v1/files${query.toString() ? `?${query}` : ''}`)) as {
      data: StoredFileItem[]
      pagination: Json
    }
  }

  /** 一份文件的元数据（GET /api/v1/files/{id}）。需要 boms:read。看不见的按 AutoBOMError 404 抛出。 */
  async getStoredFile(fileId: string): Promise<StoredFileItem> {
    return AutoBOMClient.unwrap(await this.request('GET', `/api/v1/files/${encodeURIComponent(fileId)}`)) as StoredFileItem
  }

  /** 下载原件（GET /api/v1/files/{id}/download）。需要 boms:read。返回字节与照服务端登记的文件名 / 类型。 */
  async downloadStoredFile(fileId: string): Promise<DownloadedFile> {
    return this.requestBinary('GET', `/api/v1/files/${encodeURIComponent(fileId)}/download`)
  }

  /** 删除一条文件库记录（DELETE /api/v1/files/{id}）。需要 files:write。被 BOM 或对比记录引用的拒绝：
   * AutoBOMError（422），原因里带引用条数；只有不再被引用的才能删。 */
  async deleteStoredFile(fileId: string): Promise<Json> {
    return AutoBOMClient.unwrap(await this.request('DELETE', `/api/v1/files/${encodeURIComponent(fileId)}`)) as Json
  }

  /** 两个上传文件的直接对比（POST /api/v1/boms/compare/files，AutoBOM v2.28.0+）。需要 boms:write；要 Excel 另需 deliveries:write。
   * JSON 结果与应用接口回的结构一致（left / right 的元信息加 diff，统计在 diff.summary）；options.save 为 true 时
   * 另建一条对比记录（响应里带 sessionId 与 session）；options.format 为 'xlsx' 时回合并结果的 Excel（decisions 带取舍）。 */
  async compareBomFiles(left: FileInput, right: FileInput, options: FileCompareOptions = {}): Promise<Json | Uint8Array> {
    const form = new FormData()
    for (const file of [left, right]) {
      const blob = file instanceof Blob ? file : new Blob([file.data as BlobPart])
      const filename = file instanceof Blob ? (file as unknown as { name?: string }).name || 'bom.xlsx' : file.name
      form.append(file === left ? 'left' : 'right', blob, filename)
    }
    if (options.save) form.append('save', '1')
    if (options.decisions) form.append('decisions', JSON.stringify(options.decisions))
    const query = options.format === 'xlsx' ? '?format=xlsx' : ''
    if (options.format === 'xlsx') {
      return (await this.request('POST', `/api/v1/boms/compare/files${query}`, { body: form as unknown as BodyInit, responseType: 'bytes' })) as Uint8Array
    }
    return AutoBOMClient.unwrap(await this.request('POST', `/api/v1/boms/compare/files${query}`, { body: form as unknown as BodyInit })) as Json
  }

  // ------------------------------------------------------------------ BOM 焊接（AutoBOM v2.28.0+）

  /** 建焊接板（POST /api/v1/solder/boards）。需要 solder:write：multipart 传贴装坐标（顶面必传、底面可选多份）
   * 与可选的 BOM、板框、ibom 网页，解析在请求里做完，限制与页面相同（单文件 10 MB、位号 20,000）。
   * 建立人是密钥所属的账号；返回 { id }，元数据与视图数据用 getSolderBoard / getSolderBoardPcbdata 取。 */
  async createSolderBoard(input: SolderBoardInput): Promise<{ id: string }> {
    if (!input.ibomHtml && input.placements.length === 0) throw new Error('必须提供 placements（贴装坐标），或改传 ibomHtml。')
    const form = new FormData()
    const appendFile = (field: string, file: FileInput) => {
      const blob = file instanceof Blob ? file : new Blob([file.data as BlobPart])
      const filename = file instanceof Blob ? (file as unknown as { name?: string }).name || `${field}.txt` : file.name
      form.append(field, blob, filename)
    }
    for (const placement of input.placements) appendFile('placements', placement)
    if (input.bom) appendFile('bom', input.bom)
    if (input.outline) appendFile('outline', input.outline)
    if (input.ibomHtml) appendFile('ibomHtml', input.ibomHtml)
    if (input.title) form.append('title', input.title)
    if (input.customerId) form.append('customerId', input.customerId)
    return AutoBOMClient.unwrap(
      await this.request('POST', '/api/v1/solder/boards', { body: form as unknown as BodyInit }),
    ) as { id: string }
  }

  /** 焊接板的分页列表（GET /api/v1/solder/boards）。需要 solder:read：按密钥（账号）的数据范围，新的在前。
   * 返回 { data, pagination }。 */
  async listSolderBoards(options: SolderBoardListOptions = {}): Promise<{ data: SolderBoardItem[]; pagination: Json }> {
    const query = new URLSearchParams()
    for (const [key, value] of Object.entries(options)) if (value !== undefined && value !== '') query.set(key, String(value))
    // 判空用 toString()，不用 URLSearchParams.size：那个属性 Node 19.6 才有，Node 18 上筛选条件会整个丢掉
    return (await this.request('GET', `/api/v1/solder/boards${query.toString() ? `?${query}` : ''}`)) as { data: SolderBoardItem[]; pagination: Json }
  }

  /** 一块焊接板的详情（GET /api/v1/solder/boards/{id}）。需要 solder:read：元数据、统计、左表行、位号清单、
   * 自己的进度与提示；不含 pcbdata 本体（走 getSolderBoardPcbdata）。看不见的按 AutoBOMError 404 抛出。 */
  async getSolderBoard(boardId: string): Promise<SolderBoardDetail> {
    const payload = AutoBOMClient.unwrap(await this.request('GET', `/api/v1/solder/boards/${encodeURIComponent(boardId)}`)) as { board: SolderBoardDetail }
    return payload.board
  }

  /** 一块焊接板的视图数据（GET /api/v1/solder/boards/{id}/pcbdata）。需要 solder:read：结构与
   * InteractiveHtmlBom 的 pcbdata 一致（另带固定列序的 bom.fields），自己画图或接别的查看器用。 */
  async getSolderBoardPcbdata(boardId: string): Promise<Json> {
    return AutoBOMClient.unwrap(await this.request('GET', `/api/v1/solder/boards/${encodeURIComponent(boardId)}/pcbdata`)) as Json
  }

  /** 自己在一块焊接板上的焊接进度（GET /api/v1/solder/boards/{id}/progress）。需要 solder:read：done 是密钥
   * 所属账号自己已焊的位号数组，别人的进度看不到。 */
  async getSolderProgress(boardId: string): Promise<string[]> {
    const payload = AutoBOMClient.unwrap(await this.request('GET', `/api/v1/solder/boards/${encodeURIComponent(boardId)}/progress`)) as { done: string[] }
    return payload.done
  }

  /** 整行更新自己在一块焊接板上的进度（PUT /api/v1/solder/boards/{id}/progress）。需要 solder:read：
   * done 整个数组覆盖（不认识的位号服务端丢掉），回保存后的清单。 */
  async putSolderProgress(boardId: string, done: string[]): Promise<string[]> {
    const payload = AutoBOMClient.unwrap(
      await this.request('PUT', `/api/v1/solder/boards/${encodeURIComponent(boardId)}/progress`, { json: { done } }),
    ) as { done: string[] }
    return payload.done
  }

  /** 删焊接板（DELETE /api/v1/solder/boards/{id}）。需要 solder:write：只能删自己建立的板子
   * （范围「全部」的角色例外）；不是自己建立的抛 AutoBOMAuthError（403）。板子名下的进度一起删。 */
  async deleteSolderBoard(boardId: string): Promise<Json> {
    return AutoBOMClient.unwrap(await this.request('DELETE', `/api/v1/solder/boards/${encodeURIComponent(boardId)}`)) as Json
  }

  /** 给一块焊接板签嵌入令牌（POST /api/v1/solder/boards/{id}/embed-token）。需要 solder:read：
   * 回 { token, url, expiresAt }——url 是嵌入页地址 /embed/solder/{id}?token=…，别的系统用 iframe 嵌它；
   * hours 是有效期（小时），不给默认 12 小时，最长 7 天（168）。 */
  async createSolderEmbedToken(boardId: string, options: { hours?: number } = {}): Promise<SolderEmbedToken> {
    return AutoBOMClient.unwrap(
      await this.request('POST', `/api/v1/solder/boards/${encodeURIComponent(boardId)}/embed-token`, { json: { hours: options.hours } }),
    ) as SolderEmbedToken
  }

  /** 二进制下载（Excel 与原件）：按字节回，文件名与类型取自响应头。失败时照统一的错误映射抛出。 */
  private async requestBinary(method: string, path: string): Promise<DownloadedFile> {
    const headers: Record<string, string> = {}
    const data = (await this.request(method, path, {
      responseType: 'bytes',
      onHeaders: (res) => {
        headers['content-type'] = res.get('content-type') || 'application/octet-stream'
        headers['content-disposition'] = res.get('content-disposition') || ''
      },
    })) as Uint8Array
    return { data, filename: filenameFromDisposition(headers['content-disposition']), contentType: headers['content-type'] }
  }
}

// Content-Disposition 里的文件名：先认 RFC 5987 的 filename*=UTF-8''…，退回普通的 filename="…"
const filenameFromDisposition = (disposition: string): string => {
  if (!disposition) return ''
  const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(disposition)
  if (utf8) {
    try {
      return decodeURIComponent(utf8[1])
    } catch {
      return utf8[1]
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(disposition)
  return plain ? plain[1] : ''
}

export default AutoBOMClient
