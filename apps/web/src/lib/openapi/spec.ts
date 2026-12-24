// AutoBOM Public API v1 OpenAPI 3.1.0 规范（平台蓝图 3.7 / N8-01）
// 纯函数生成，无数据库连接依赖，供 GET /api/v1/openapi.json 与外部 SDK 代码生成使用。
//
// 每个操作声明的响应码要齐：成功的、这个接口自己会回的（404、422、413、502……），以及要认证的接口都可能回的
// 401 / 403 / 429 / 500。spec.test.ts 按路由的源码逐个核对（见那边的「操作声明的响应码与实现对得上」）。

// 失败响应的正文都是 ErrorResponse。几个操作共用的说明写成常量，某个接口在什么情况下回 404、422，写在那个操作里
const errorBody = { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } }
const failure = (description: string) => ({ description, content: errorBody })

// 五个转化接口（/convert、/convert/async、/boms/import、/integrations/odoo/convert-bom、/integrations/odoo/convert-bom/async）共用的说明（v0.41.0）
const CONVERSION_QUOTA_RESPONSE = failure(
  '超过每分钟限流（code = rate_limited），或这把密钥今天的转化额度已用完（code = quota_exceeded，details 带 limit / used / resetsAt）；两种都带 Retry-After：限流是建议等待的秒数，额度是距离重置的秒数；幂等重放与失败的请求不占额度',
)

// 没有带凭据，或凭据失效。Odoo 的两个接口另有一种 401（Odoo 拒绝了连接的凭据），写在它们自己的说明里
const UNAUTHORIZED = failure('没有带 API 密钥，也没有登录会话；或密钥无效、已吊销、已过期，绑定的账号已停用')
// 每个要认证的接口都按密钥（会话按账号）限流。转化接口的 429 另有额度用完一种，见 CONVERSION_QUOTA_RESPONSE
const RATE_LIMITED = failure('超过每分钟限流：code = rate_limited，details 带 limit / windowSec，Retry-After 是建议等待的秒数')
// 每个路由的意外失败都从统一错误出口回：不回服务端内部的原因，凭追踪号找
const INTERNAL_ERROR = failure('意外的失败：code = internal_error，带追踪号 requestId（与响应头 x-request-id 相同），不回服务端内部的原因')

// BOM 的解析状态（bom-files 集合 parseStatus 的取值；spec.test.ts 核对它与集合配置一致）
const BOM_STATUSES = ['uploaded', 'parsing', 'parsed', 'matching', 'completed', 'failed'] as const

// 探活的两种结果：全部通过是 200 / ok，有一项不通是 503 / degraded。回给调用方的只有通没通与原因归类，不带驱动的原始报错
const healthResponse = (status: 'ok' | 'degraded') => ({
  description: status === 'ok' ? '数据库、Redis、对象存储都通' : '数据库、Redis 或对象存储有一项不通：checks 里逐项给通没通与原因归类',
  content: {
    'application/json': {
      schema: {
        type: 'object',
        required: ['success', 'apiVersion', 'status', 'checks', 'timestamp'],
        properties: {
          success: { type: 'boolean', enum: [status === 'ok'] },
          apiVersion: { type: 'string', enum: ['v1'] },
          status: { type: 'string', enum: [status] },
          checks: {
            type: 'object',
            properties: {
              database: { $ref: '#/components/schemas/HealthCheck' },
              redis: { $ref: '#/components/schemas/HealthCheck' },
              objectStorage: { $ref: '#/components/schemas/HealthCheck' },
            },
          },
          timestamp: { type: 'string', format: 'date-time' },
        },
      },
    },
  },
})

export const buildOpenApiSpec = (serverUrl?: string) => ({
  openapi: '3.1.0',
  info: {
    title: 'AutoBOM Public API',
    version: '1.0.0',
    description:
      'AutoBOM 公共开放接口 v1（Headless）：通过 API Key（Authorization: Bearer abk_... 或 X-API-Key）或已登录会话，以 JSON 行实时或落库转化 BOM、把大批 JSON 行、Odoo 清单或 Excel 文件交给后台异步转化、批量匹配标准化元器件、导出 JSON 与 Odoo 格式结果，并把结果一键同步到 Odoo PLM / Jira / Confluence；另提供 BOM、物料库、交付台账与统计报表查询、两版 BOM 的换版对比与取舍（沿用旧版的结论、在对比记录上逐行取舍与定稿）、两个上传文件的直接对比（JSON 结果或合并后的 Excel）与对比记录的 Excel 导出、按批次整批撤销、文件库的管理（列出、查看、下载与删除这个账号上传的、或按数据范围有权看的文件）、BOM焊接（建板子、读视图数据、读写焊接进度、删除板子与签发可嵌入查看器的短期令牌）、开放 API 用量与每日转化额度（GET /usage、GET /usage/export 导出 CSV），以及带 HMAC-SHA256 签名与重试的出站 Webhook 订阅（任务完成 / 失败、导出完成、外部同步等事件）。',
  },
  servers: [{ url: serverUrl ? `${serverUrl.replace(/\/+$/, '')}/api/v1` : '/api/v1' }],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'AutoBOM API Key (abk_live_...)',
      },
      apiKeyHeader: {
        type: 'apiKey',
        in: 'header',
        name: 'X-API-Key',
      },
      // 没有带 API 密钥时接受已登录的会话（浏览器里的页面自己调接口用；脚本调用要同时带 Origin 与同站标记）
      sessionCookie: {
        type: 'apiKey',
        in: 'cookie',
        name: 'payload-token',
        description: '已登录的会话 Cookie，按登录账号的权限点判断',
      },
    },
    schemas: {
      ErrorResponse: {
        type: 'object',
        required: ['success', 'message'],
        properties: {
          success: { type: 'boolean', enum: [false] },
          message: { type: 'string', description: '给调用方看的原因。意外的失败（500）只回通用文案，不回服务端内部的原文' },
          code: {
            type: 'string',
            description:
              '机器可读的错误码：quota_exceeded（每日转化额度已用完）、rate_limited（超过每分钟限流）、upstream_error（外部系统不可用，502）、internal_error（意外的失败，500）；带 code 的错误才有',
          },
          details: { type: 'object', description: '带 code 的错误附带的明细；额度超限时是 limit / used / day / timeZone / resetsAt / retryAfterSec，限流时是 limit / windowSec；参数不合法（422）时是 { formErrors, fieldErrors }' },
          requestId: { type: 'string', description: '追踪号，只在 code = internal_error 时出现；与响应头 x-request-id 相同，报障时凭它在服务端日志里找到原始错误' },
        },
      },
      HealthCheck: {
        description: '一项依赖的探测结果：通，或者不通与原因归类',
        oneOf: [
          {
            type: 'object',
            required: ['ok'],
            properties: { ok: { type: 'boolean', enum: [true] } },
          },
          {
            type: 'object',
            required: ['ok', 'reason'],
            properties: {
              ok: { type: 'boolean', enum: [false] },
              reason: { type: 'string', enum: ['timeout', 'unreachable', 'dns', 'tls', 'auth', 'misconfigured', 'unknown'] },
            },
          },
        ],
      },
      PaginationMeta: {
        type: 'object',
        properties: {
          page: { type: 'integer' },
          limit: { type: 'integer' },
          totalDocs: { type: 'integer' },
          totalPages: { type: 'integer' },
        },
      },
      BomSummary: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          versionLabel: { type: 'string' },
          customerId: { type: 'string' },
          customerName: { type: 'string' },
          parseStatus: { type: 'string' },
          lifecycleStatus: { type: 'string' },
          rowCount: { type: 'integer' },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
      MaterialSummary: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          materialCode: { type: 'string' },
          normalizedName: { type: 'string' },
          category: { type: 'string' },
          manufacturer: { type: 'string' },
          manufacturerPN: { type: 'string' },
          defaultPackage: { type: 'string' },
          lifecycleStatus: { type: 'string' },
          isActive: { type: 'boolean' },
          libraryId: { type: 'string', description: '物料所属的物料库（ID）' },
        },
      },
      MaterialLibrarySummary: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          name: { type: 'string' },
          description: { type: 'string' },
          kind: { type: 'string', enum: ['system', 'private'], description: 'system 是平台自带的系统物料库，private 是账号自建的私有库' },
          revision: { type: 'integer', description: '每成功导入一次加一；匹配运行记着当时用的是第几版' },
          materialCount: { type: 'integer' },
          updatedAt: { type: 'string' },
        },
      },
      CustomerSummary: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          name: { type: 'string' },
          code: { type: 'string' },
          status: { type: 'string' },
          aliases: { type: 'array', items: { type: 'string' } },
          updatedAt: { type: 'string' },
        },
      },
      LibraryMember: {
        type: 'object',
        properties: {
          userId: { type: 'string', format: 'uuid' },
          email: { type: 'string' },
          username: { type: 'string' },
          role: { type: 'string', enum: ['viewer', 'importer', 'manager'], description: 'viewer 只读；importer 可导入与回滚；manager 还可改名、管理成员' },
          addedAt: { type: 'string' },
        },
      },
      LibraryRevisionSummary: {
        type: 'object',
        properties: {
          revision: { type: 'integer' },
          kind: { type: 'string', enum: ['import', 'restore'], description: 'import 正常导入产生；restore 回滚产生（写成新的修订，不删历史）' },
          restoredFrom: { type: 'integer', nullable: true, description: '回滚自第几版；导入产生的修订为 null' },
          sourceHash: { type: 'string' },
          sourceFilename: { type: 'string' },
          summary: {
            type: 'object',
            nullable: true,
            properties: {
              total: { type: 'integer' },
              added: { type: 'integer' },
              changed: { type: 'integer' },
              unchanged: { type: 'integer' },
              removed: { type: 'integer' },
              deactivated: { type: 'integer', nullable: true },
              baseline: { type: 'boolean' },
              truncated: { type: 'boolean' },
              changes: {
                type: 'object',
                properties: {
                  added: { type: 'array', items: { type: 'string' } },
                  changed: {
                    type: 'array',
                    items: { type: 'object', properties: { code: { type: 'string' }, fields: { type: 'array', items: { type: 'string' } } } },
                  },
                  removed: { type: 'array', items: { type: 'string' } },
                  deactivated: { type: 'array', items: { type: 'string' } },
                },
              },
            },
          },
          createdBy: { type: 'string' },
          createdByLabel: { type: 'string' },
          createdAt: { type: 'string' },
        },
      },
      ProjectSummary: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          name: { type: 'string' },
          code: { type: 'string' },
          customerId: { type: 'string', format: 'uuid' },
          customerName: { type: 'string' },
          status: { type: 'string', enum: ['active', 'on_hold', 'archived'] },
          notes: { type: 'string' },
          updatedAt: { type: 'string' },
        },
      },
      MaterialUsageEvent: {
        type: 'object',
        description: '一条使用记录：某一时刻「这份 BOM 用了这只料」（add）或不再算用了（remove）。',
        properties: {
          id: { type: 'string', format: 'uuid' },
          kind: { type: 'string', enum: ['add', 'remove'], description: 'add 记一次使用；remove 撤销使用（行被重新打开或换了料）' },
          source: { type: 'string', enum: ['sync', 'backfill', 'mock'], description: 'sync 定时同步推导；backfill 第一次全量回填；mock 演示数据' },
          projectName: { type: 'string', description: '项目名称（BOM 上归属的项目；mock 记录是虚构的项目名）' },
          customerName: { type: 'string' },
          bomFileId: { type: 'string', format: 'uuid' },
          bomLabel: { type: 'string', description: 'BOM 的版本标识；BOM 已不在时是它的 ID' },
          quantity: { type: 'number', nullable: true },
          refdesCount: { type: 'number', nullable: true, description: '这一行的位号数' },
          occurredAt: { type: 'string', format: 'date-time', description: '结论写出（或撤销）的时刻，不是同步跑到的时刻' },
        },
      },
      HeadlessBomRow: {
        type: 'object',
        description: '结构化 BOM 行：manufacturerPN / customerPartNumber / description 至少给一个，否则该行只进暂存、不参与匹配',
        properties: {
          rowNo: { type: 'integer', minimum: 1, description: '行号；缺省按数组顺序从 1 开始，同一请求里不能重复（补出来的行号与显式给的相同也算重复，返回 422）' },
          refdes: { type: 'string', description: '位号，多个用逗号分隔' },
          customerPartNumber: { type: 'string' },
          manufacturerPN: { type: 'string' },
          description: { type: 'string' },
          packageRaw: { type: 'string' },
          qty: { type: 'number', nullable: true, default: 1 },
          layer: { type: 'string' },
          externalLineId: { type: 'string', description: '外部系统的行引用（如 Odoo mrp.bom.line 的 id），导出结果里原样带回' },
        },
      },
      OdooBomInput: {
        type: 'object',
        required: ['lines'],
        description: 'Odoo mrp.bom 载荷（convert-bom 与 convert-bom/async 共用同一入参）',
        properties: {
          bom_code: { type: 'string' },
          product_code: { type: 'string' },
          product_name: { type: 'string' },
          version: { type: 'string' },
          type: { type: 'string', enum: ['normal', 'phantom'] },
          product_qty: { type: 'number', exclusiveMinimum: 0, description: '成品数量' },
          eco_id: { type: 'string', nullable: true, description: 'Odoo mrp.eco 的 id（字符串或数字）' },
          lines: {
            type: 'array',
            minItems: 1,
            maxItems: 10000,
            description: '清单行；同步接口 convert-bom 最多 500 行',
            items: {
              type: 'object',
              properties: {
                line_id: { type: 'string', description: 'Odoo mrp.bom.line 的 id（字符串或数字）；结果的 bom_line_ids 里作为 external_line_id 原样带回' },
                product_code: { type: 'string', nullable: true, description: '客户料号（Odoo 物料的 default_code）' },
                manufacturer_pn: { type: 'string', nullable: true, description: '厂商料号' },
                description: { type: 'string', nullable: true },
                package: { type: 'string', nullable: true },
                product_qty: { type: 'number', nullable: true, description: '用量（数字或数字字符串）' },
                refdes: { type: 'string', nullable: true },
                uom: { type: 'string', nullable: true },
                layer: { type: 'string', nullable: true },
              },
            },
          },
        },
      },
      JobResult: {
        type: 'object',
        nullable: true,
        description: '任务完成后的转化结果摘要；任务未完成时为 null',
        properties: {
          bomFileId: { type: 'string', format: 'uuid' },
          rowCount: { type: 'integer', description: '进入正式表的行数' },
          matchedRows: { type: 'integer', description: '自动匹配上的行数' },
          pendingRows: { type: 'integer', description: '待人工确认的行数' },
          conversionFileId: { type: 'string', nullable: true, description: '按导出模板生成的转化结果文件（stored-files）' },
          conversionFilename: { type: 'string', nullable: true },
        },
      },
      AutoSyncSummary: {
        type: 'object',
        nullable: true,
        description: '转化完成后的外部系统自动联动状态与逐项结果（v0.36.0）；未触发自动联动时为 null',
        properties: {
          status: { type: 'string', enum: ['queued', 'completed', 'partial', 'failed'] },
          total: { type: 'integer' },
          succeeded: { type: 'integer' },
          failed: { type: 'integer' },
          queuedAt: { type: 'string', format: 'date-time', nullable: true },
          finishedAt: { type: 'string', format: 'date-time', nullable: true },
          results: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                connectionId: { type: 'string' },
                connectionName: { type: 'string' },
                provider: { type: 'string' },
                source: { type: 'string', enum: ['connection', 'push_back'] },
                ok: { type: 'boolean' },
                action: { type: 'string', enum: ['created', 'updated'], nullable: true },
                externalKey: { type: 'string', nullable: true },
                externalUrl: { type: 'string', nullable: true },
                error: { type: 'string', nullable: true },
              },
            },
          },
        },
      },
      DeliveryRecord: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          deliveryNo: { type: 'string' },
          bomFileId: { type: 'string' },
          customerId: { type: 'string' },
          status: { type: 'string', enum: ['generated', 'delivered', 'revoked'] },
          recipient: { type: 'string', nullable: true },
          packageFileId: { type: 'string' },
          deliveredAt: { type: 'string', format: 'date-time' },
          summary: { type: 'object' },
        },
      },
      UsageTotals: {
        type: 'object',
        properties: {
          requests: { type: 'integer' },
          conversions: { type: 'integer' },
          convertedRows: { type: 'integer' },
          rateLimited: { type: 'integer' },
          denied: { type: 'integer' },
        },
      },
      UsageDay: {
        type: 'object',
        description: '某一天的用量（v0.41.0）',
        properties: {
          day: { type: 'string', description: '自然日，YYYY-MM-DD（按 timeZone）' },
          requests: { type: 'integer', description: '鉴权通过的请求数（GET /usage 自己也算一次）' },
          conversions: { type: 'integer', description: '受理的转化次数：POST /convert、/convert/async、/boms/import、/integrations/odoo/convert-bom、/integrations/odoo/convert-bom/async 各受理一次记一次；幂等重放与失败的请求不计' },
          convertedRows: { type: 'integer', description: '受理的转化行数；Excel 文件导入受理时还不知道行数，按 0 计' },
          rateLimited: { type: 'integer', description: '被限流（429）的请求数' },
          denied: { type: 'integer', description: '被拒绝的请求数：密钥已吊销或已过期、缺作用域、绑定账号停用或没有相应权限' },
          endpoints: { type: 'object', additionalProperties: { type: 'integer' }, description: '各接口的请求数，键是「方法 路径」（例如 POST /api/v1/convert）；认不出来的一律记在 other' },
        },
      },
      ApiKeyUsageReport: {
        type: 'object',
        description: 'API Key 鉴权时 GET /usage 的 data：这把密钥的用量',
        properties: {
          timeZone: { type: 'string', description: '算自然日的时区（环境变量 API_USAGE_TIMEZONE，默认 Asia/Shanghai）' },
          today: { type: 'string' },
          quotaResetsAt: { type: 'string', format: 'date-time', description: '下一个自然日的起点：每日转化额度在这时清零' },
          days: { type: 'integer', description: '统计窗口的天数（含今天）' },
          limits: {
            type: 'object',
            properties: {
              rateLimitPerMinute: { type: 'integer' },
              dailyConversionQuota: { type: 'integer', nullable: true, description: '每日转化额度，null 表示不限' },
            },
          },
          todayUsage: { $ref: '#/components/schemas/UsageDay' },
          totals: { $ref: '#/components/schemas/UsageTotals', description: '统计窗口内的合计' },
          history: { type: 'array', description: '从旧到新，没有记录的日子补 0', items: { $ref: '#/components/schemas/UsageDay' } },
          endpoints: { type: 'object', additionalProperties: { type: 'integer' }, description: '统计窗口内各接口的请求数' },
        },
      },
      OwnedApiKeyUsage: {
        type: 'object',
        properties: {
          keyId: { type: 'string', format: 'uuid' },
          name: { type: 'string' },
          keyPrefix: { type: 'string' },
          isActive: { type: 'boolean' },
          dailyConversionQuota: { type: 'integer', nullable: true },
          todayUsage: { $ref: '#/components/schemas/UsageDay' },
          totals: { $ref: '#/components/schemas/UsageTotals' },
        },
      },
      OwnedApiKeysUsageReport: {
        type: 'object',
        description: '登录后 GET /usage 的 data：这个人名下全部密钥的用量（没有用量的密钥也列出来）',
        properties: {
          timeZone: { type: 'string' },
          today: { type: 'string' },
          quotaResetsAt: { type: 'string', format: 'date-time' },
          days: { type: 'integer' },
          totals: { $ref: '#/components/schemas/UsageTotals', description: '名下全部密钥的合计' },
          history: { type: 'array', items: { $ref: '#/components/schemas/UsageDay' } },
          keys: { type: 'array', items: { $ref: '#/components/schemas/OwnedApiKeyUsage' } },
        },
      },
      // 换版对比与取舍（v2.21.0）
      CompareVersionRef: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          versionLabel: { type: 'string' },
          customerId: { type: 'string' },
          customerName: { type: 'string' },
          projectId: { type: 'string' },
          projectName: { type: 'string' },
          parseStatus: { type: 'string' },
          rowCount: { type: 'integer' },
          createdAt: { type: 'string' },
        },
      },
      CompareReviewSnapshot: {
        type: 'object',
        nullable: true,
        description: '这一行最近一次的人工结论；没有结论时为 null',
        properties: {
          action: { type: 'string', enum: ['confirm_candidate', 'manual_bind', 'reject_all', 'mark_pending', 'ignore_row', 'reopen'] },
          selectedMaterialId: { type: 'string' },
          selectedMaterialCode: { type: 'string' },
          selectedMaterialName: { type: 'string' },
          comment: { type: 'string' },
          reviewedAt: { type: 'string' },
        },
      },
      CompareRowSide: {
        type: 'object',
        nullable: true,
        description: '差异一侧的行，连同它此刻的状态与最近一次的人工结论；这一侧没有行时为 null',
        properties: {
          rowId: { type: 'string' },
          rowNo: { type: 'integer' },
          refdes: { type: 'string' },
          customerPartNumber: { type: 'string' },
          manufacturerPN: { type: 'string' },
          description: { type: 'string' },
          packageRaw: { type: 'string' },
          qty: { type: 'number', nullable: true },
          layer: { type: 'string' },
          currentStatus: { type: 'string' },
          review: { $ref: '#/components/schemas/CompareReviewSnapshot' },
        },
      },
      CompareRow: {
        type: 'object',
        required: ['rowKey', 'kind'],
        properties: {
          rowKey: { type: 'string', description: '取舍时用它指定是哪一行：新版有的行是新版的行，被删除的行是旧版的行' },
          kind: { type: 'string', enum: ['unchanged', 'refdes_moved', 'changed', 'added', 'removed'] },
          base: { $ref: '#/components/schemas/CompareRowSide', description: '旧版的行；新增的行没有' },
          target: { $ref: '#/components/schemas/CompareRowSide', description: '新版的行；被删除的行没有' },
          changes: {
            type: 'array',
            description: '变更与位号移动的行：哪些字段变了',
            items: {
              type: 'object',
              properties: { field: { type: 'string' }, before: { type: 'string' }, after: { type: 'string' } },
            },
          },
          addedRefdes: { type: 'array', items: { type: 'string' }, description: '位号移动的行：新版多出来的位号' },
          removedRefdes: { type: 'array', items: { type: 'string' }, description: '位号移动的行：新版没有了的位号' },
          canCarryOver: { type: 'boolean', description: '未变化的行可以直接沿用旧版的结论：旧版有结论、新版这一行还没有' },
          canCarryOverIfMoved: { type: 'boolean', description: '位号移动的行，给 includeRefdesMoved 时可以一并沿用' },
          layerNos: {
            type: 'array',
            items: { type: 'integer' },
            description: '贴装层的层号，从小到大：新旧两版里任一版把这一行写在哪些层上（位号从顶层挪到底层的行两个层里都有）。层号是从行上「层」一栏归出来的：Top / 顶层是第 1 层，Bottom / 底层是第 2 层，直接写了数字的照数字；两版都没有写层是空数组',
          },
        },
      },
      CompareReport: {
        type: 'object',
        properties: {
          base: { $ref: '#/components/schemas/CompareVersionRef', description: '旧版' },
          target: { $ref: '#/components/schemas/CompareVersionRef', description: '新版' },
          summary: {
            type: 'object',
            properties: {
              baseRowCount: { type: 'integer' },
              targetRowCount: { type: 'integer' },
              unchanged: { type: 'integer' },
              refdesMoved: { type: 'integer' },
              changed: { type: 'integer' },
              added: { type: 'integer' },
              removed: { type: 'integer' },
              carryEligibleUnchanged: { type: 'integer', description: '可以直接沿用结论的未变化行数' },
              carryEligibleMoved: { type: 'integer', description: '给 includeRefdesMoved 时可以一并沿用的位号移动行数' },
            },
          },
          rows: { type: 'array', items: { $ref: '#/components/schemas/CompareRow' } },
          materials: {
            type: 'object',
            description: '按物料归组的两版对比：每个物料的用量、位号与换料。summary 是各种物料的条数，entries 每个物料一条',
            properties: {
              summary: { type: 'object', additionalProperties: { type: 'integer' } },
              entries: { type: 'array', items: { type: 'object', additionalProperties: true } },
            },
          },
        },
      },
      CompareDecision: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          rowKey: { type: 'string' },
          rowKind: { type: 'string' },
          choice: { type: 'string', enum: ['keep', 'accept', 'revert'] },
          origin: { type: 'string', enum: ['manual', 'carry', 'batch'], description: 'manual 逐行取舍；carry 整批沿用之后补记；batch 批量处理' },
          comment: { type: 'string' },
          reviewBatchId: { type: 'string', description: '这一处取舍写出的复核结论的批次号；没有写结论时为空串' },
          reviewAction: { type: 'string' },
          createdByName: { type: 'string' },
          createdAt: { type: 'string' },
          reverts: { type: 'string', description: '撤销时指向被撤销的那一条取舍；不是撤销时为空串' },
        },
      },
      CompareSession: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          kind: { type: 'string', enum: ['version', 'conversion', 'files'] },
          status: { type: 'string', enum: ['open', 'finalized'] },
          createdAt: { type: 'string' },
          createdByName: { type: 'string' },
          finalizedAt: { type: 'string', description: '定稿时间；没有定稿时为空串' },
          finalizedByName: { type: 'string' },
          customerId: { type: 'string' },
          customerName: { type: 'string' },
          baseBomId: { type: 'string' },
          targetBomId: { type: 'string' },
          bomFileId: { type: 'string', description: '转换对比的那一份 BOM；换版对比时为空串' },
          summary: { type: 'object', additionalProperties: { type: 'integer' }, description: '建立记录时的汇总数字（换版对比：五类差异）' },
          keys: { type: 'array', items: { type: 'string' }, description: '此刻应定的行（差异的键）' },
          toDecide: { type: 'integer' },
          decided: { type: 'integer' },
          openRows: { type: 'integer', description: '转换对比：此刻这份 BOM 还待定的行数；换版对比时为 0' },
          stale: { type: 'boolean', description: '记录建立之后行或匹配运行变过：能看，取舍以现在的数据为准' },
          missing: { type: 'boolean', description: '引用的 BOM 已经不在：只能看' },
          canDecide: { type: 'boolean' },
          decisions: { type: 'object', additionalProperties: { $ref: '#/components/schemas/CompareDecision' }, description: '每一行最新的一条取舍，键是行标识' },
          history: { type: 'array', items: { $ref: '#/components/schemas/CompareDecision' }, description: '全部取舍，新的在前' },
          files: { type: 'object', nullable: true, description: '两个上传文件的对比记录：保存下来的那一份对比结果；其余记录为 null' },
        },
      },
      SubBomCarryReferences: {
        type: 'object',
        description: '沿用结论时被沿用那一行引用的子 BOM 带得怎么样',
        properties: {
          carried: {
            type: 'array',
            description: '带到新版的引用：新版的行',
            items: {
              type: 'object',
              properties: { rowId: { type: 'string' }, rowNo: { type: 'integer' }, sheet: { type: 'string' }, subBomId: { type: 'string' } },
            },
          },
          notCarried: {
            type: 'array',
            description: '没带过去的引用：旧版的行与原因。结论照常沿用，不受影响',
            items: {
              type: 'object',
              properties: {
                rowId: { type: 'string' },
                rowNo: { type: 'integer' },
                sheet: { type: 'string' },
                subBomId: { type: 'string' },
                reason: {
                  type: 'string',
                  enum: ['noRow', 'ambiguous', 'alreadySet', 'locked', 'missing', 'customer', 'cycle', 'tooDeep', 'other'],
                  description: 'alreadySet 新版这一行上已经设了别的引用；locked 新版已冻结、已交付或已归档；missing 子 BOM 已不存在；customer 不是同一个客户的 BOM；cycle 带过去会成环；tooDeep 层数会超限',
                },
              },
            },
          },
          failed: { type: 'boolean', description: '带引用的那一步出了意外（结论已经沿用好了）：原因记在服务器日志里，引用要在新版上手工设置' },
        },
      },
      CarryOverResult: {
        type: 'object',
        properties: {
          batchId: { type: 'string', description: '这一次沿用写出的复核结论共用的批次号' },
          baseBomId: { type: 'string' },
          targetBomId: { type: 'string' },
          carriedCount: { type: 'integer' },
          skippedCount: { type: 'integer' },
          carriedRowIds: { type: 'array', items: { type: 'string' }, description: '沿用到新版的行（新版的行 ID）' },
          carriedPairs: { type: 'array', items: { type: 'object', properties: { baseRowId: { type: 'string' }, targetRowId: { type: 'string' } } } },
          openRows: { type: 'integer', description: '沿用之后新版还有多少行待定' },
          completedAt: { type: 'string', nullable: true },
          subBomReferences: { $ref: '#/components/schemas/SubBomCarryReferences' },
        },
      },
      // 文件管理（v2.28.0）
      ApiFileBomReference: {
        type: 'object',
        description: '引用这份文件的一份 BOM（只有调用者看得见的那些）',
        properties: {
          id: { type: 'string', format: 'uuid' },
          versionLabel: { type: 'string' },
          customerId: { type: 'string' },
          customerName: { type: 'string' },
        },
      },
      ApiFileSessionReference: {
        type: 'object',
        description: '引用这份文件的对比记录（两个上传文件的记录；只有调用者看得见的那些）',
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          side: { type: 'string', enum: ['left', 'right'], description: '这份文件在记录里是左侧还是右侧' },
          kind: { type: 'string' },
          status: { type: 'string', enum: ['open', 'finalized'] },
        },
      },
      ApiFileItem: {
        type: 'object',
        required: ['id', 'kind', 'filename', 'size', 'sha256', 'status', 'references'],
        properties: {
          id: { type: 'string', format: 'uuid', description: '文件库（stored-files）记录的编号' },
          kind: {
            type: 'string',
            enum: ['bom', 'compare'],
            description: '种类：bom BOM 的原始文件（包括自己上传了还没有 BOM 引用的）；compare 两个上传文件的对比记录里的文件。按调用者看得见的引用算；焊接板子的文件以后会有新的取值',
          },
          filename: { type: 'string', description: '原始文件名' },
          mimeType: { type: 'string' },
          size: { type: 'integer', description: '字节数' },
          sha256: { type: 'string' },
          customerId: { type: 'string', description: '客户的编号：取第一份引用它的 BOM 的客户；对比记录的左右文件与还没有引用的文件为空串' },
          customerName: { type: 'string' },
          uploadedAt: { type: 'string', format: 'date-time', description: '入库时间' },
          uploadedBySelf: { type: 'boolean', description: '是不是这个调用者（密钥所属账号）自己上传的' },
          status: { type: 'string', enum: ['referenced', 'unreferenced'], description: '引用状态：还有 BOM 或对比记录引用着（删除会被拒绝）或已经没有（可以删）' },
          references: {
            type: 'object',
            properties: {
              boms: { type: 'array', items: { $ref: '#/components/schemas/ApiFileBomReference' } },
              compareSessions: { type: 'array', items: { $ref: '#/components/schemas/ApiFileSessionReference' } },
            },
          },
        },
      },
      // BOM焊接（v2.28.0）
      SolderBoardItem: {
        type: 'object',
        description: '焊接板的概要（列表里的一项；不含 pcbdata 本体）',
        required: ['id', 'title', 'source', 'createdAt', 'customerId', 'customerName', 'components', 'top', 'bottom', 'groups', 'createdBy'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          title: { type: 'string' },
          source: { type: 'string', enum: ['pick-place+bom', 'pick-place', 'ibom'], description: '来源：贴装坐标（带或不带 BOM 表），或别人导出的 InteractiveHtmlBom 网页' },
          createdAt: { type: 'string', format: 'date-time' },
          customerId: { type: 'string', description: '客户的编号；没有客户归属时为空串' },
          customerName: { type: 'string' },
          components: { type: 'integer', description: '元器件数（跳过的不计）' },
          top: { type: 'integer', description: '顶面的元器件数' },
          bottom: { type: 'integer', description: '底面的元器件数' },
          groups: { type: 'integer', description: 'BOM 分组数' },
          createdBy: { type: 'string', description: '建立人账号的编号' },
        },
      },
      SolderBoardRow: {
        type: 'object',
        description: '焊接板左表的一行（值、封装、位号、数量、面）：从 pcbdata 还原',
        properties: {
          key: { type: 'string' },
          value: { type: 'string' },
          footprint: { type: 'string' },
          refs: { type: 'array', items: { type: 'string' } },
          qty: { type: 'integer' },
          layer: { type: 'string', enum: ['F', 'B'] },
          virtual: { type: 'boolean', description: 'BOM 独有的位号（坐标文件里没有的）：没有位置可焊，说明行见 warnings' },
          ids: { type: 'array', items: { type: 'integer' }, description: 'pcbdata.footprints 的下标（查看器高亮用）' },
        },
      },
      SolderBoardDetail: {
        type: 'object',
        description: '焊接板的详情：元数据、统计、左表的 BOM 行、位号清单与提示（不含 pcbdata 本体，走 /pcbdata）',
        required: ['id', 'title', 'source', 'createdAt', 'customerId', 'customerName', 'stats', 'bbox', 'rows', 'refs', 'doneRefs', 'warnings'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          title: { type: 'string' },
          source: { type: 'string', enum: ['pick-place+bom', 'pick-place', 'ibom'] },
          createdAt: { type: 'string', format: 'date-time' },
          customerId: { type: 'string' },
          customerName: { type: 'string' },
          stats: {
            type: 'object',
            properties: {
              components: { type: 'integer' },
              top: { type: 'integer' },
              bottom: { type: 'integer' },
              groups: { type: 'integer' },
              withPads: { type: 'integer', description: '带焊盘的元器件数（列表概要里没有这一项）' },
            },
          },
          bbox: {
            type: 'object',
            description: '板框（毫米）；没有板框时是元器件占位框的包络',
            properties: { minx: { type: 'number' }, miny: { type: 'number' }, maxx: { type: 'number' }, maxy: { type: 'number' } },
          },
          rows: { type: 'array', items: { $ref: '#/components/schemas/SolderBoardRow' } },
          refs: { type: 'array', items: { type: 'string' }, description: '全部位号（BOM 独有的位号也在里面，用 doneRefs 对账）' },
          doneRefs: { type: 'array', items: { type: 'string' }, description: '调用方（密钥所属账号）自己在这块板子上已焊的位号' },
          warnings: { type: 'array', items: { type: 'string' }, description: '上传与解析时的提示（封装名认不出尺寸码的占位、BOM 独有位号等）' },
        },
      },
      SolderEmbedToken: {
        type: 'object',
        description: '嵌入令牌：拿它把查看器嵌进别的系统（iframe）',
        required: ['token', 'url', 'expiresAt'],
        properties: {
          token: { type: 'string', description: '带到期时间的签名串（HMAC，绑定板子 ID 与签发账号）；不放回读，只在签发响应里出现' },
          url: { type: 'string', description: '嵌入页地址（带令牌）：/embed/solder/{id}?token=…；配了 PAYLOAD_SERVER_URL 时是绝对地址，否则是相对路径' },
          expiresAt: { type: 'string', format: 'date-time', description: '到期时刻（签发那一刻起算）；默认 12 小时，最长 7 天' },
        },
      },
    },
  },
  security: [{ bearerAuth: [] }, { apiKeyHeader: [] }, { sessionCookie: [] }],
  paths: {
    '/health': {
      get: {
        summary: '服务健康检查',
        operationId: 'getHealth',
        security: [],
        responses: {
          '200': healthResponse('ok'),
          '503': healthResponse('degraded'),
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/openapi.json': {
      get: {
        summary: '获取 OpenAPI 3.1.0 机器可读文档',
        operationId: 'getOpenApiSpec',
        security: [],
        responses: {
          '200': {
            description: 'OpenAPI 3.1.0 JSON',
            content: { 'application/json': { schema: { type: 'object' } } },
          },
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/boms': {
      get: {
        summary: '分页查询 BOM 清单（按账号或 API Key 客户范围隔离）',
        operationId: 'listBoms',
        parameters: [
          { name: 'customerId', in: 'query', schema: { type: 'string' }, description: '只看这个客户；不给时是密钥（账号）范围内的全部客户' },
          { name: 'status', in: 'query', schema: { type: 'string', enum: BOM_STATUSES }, description: 'BOM 的解析状态；取值不在列表里回 422' },
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 20, maximum: 100 }, description: '超过 100 时按 100 算，不报错' },
        ],
        responses: {
          '200': {
            description: 'BOM 列表',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: { type: 'array', items: { $ref: '#/components/schemas/BomSummary' } },
                    pagination: { $ref: '#/components/schemas/PaginationMeta' },
                  },
                },
              },
            },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少 boms:read 作用域，或绑定账号（登录账号）没有「BOM：查看」权限点'),
          '422': failure('status 不是 BOM 的解析状态：details.fieldErrors.status 里列出可以填的取值'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/boms/import': {
      post: {
        summary: 'Headless 上传原始 Excel BOM 异步转化（经事务外箱入队，返回 202 Accepted 与任务轮询地址）',
        operationId: 'importBomFileAsync',
        requestBody: {
          required: true,
          content: {
            'multipart/form-data': {
              schema: {
                type: 'object',
                required: ['file'],
                properties: {
                  file: { type: 'string', format: 'binary', description: 'Excel BOM（.xlsx 或 .xlsm），不超过 BOM_UPLOAD_MAX_BYTES（默认 50 MB）' },
                  customerId: { type: 'string', description: '与 customerCode 二选一' },
                  customerCode: { type: 'string', description: '与 customerId 二选一' },
                  versionLabel: { type: 'string', maxLength: 200, description: '版本标识；不给时用原始文件名。不参与去重（去重只看文件内容的哈希与客户）' },
                  conversionProfileId: { type: 'string', description: '整套转化方案（串联的导入、匹配、导出配置）' },
                  importProfileId: { type: 'string', description: '导入配置' },
                  matchingProfileId: { type: 'string', description: '匹配方案' },
                  exportTemplateId: { type: 'string', description: '导出模板' },
                  projectId: { type: 'string', description: '归属项目' },
                  arrangement: { type: 'string', description: '导入配置的布局，照原样传这几个中文值：列（默认）、行、列，有合并' },
                  matchMode: { type: 'string', description: '匹配方式，照原样传这两个中文值：性能优先（默认）、MPN优先' },
                  needGearQuery: { type: 'string', description: '要查档位表时传 true（勾选框的值是 on 也认）' },
                },
              },
            },
          },
        },
        responses: {
          '202': { description: '已受理入队，返回 jobId 与 /api/v1/jobs/{jobId}' },
          '200': { description: '同 hash 幂等命中既有 BOM' },
          '401': UNAUTHORIZED,
          '403': failure('缺少 boms:write 作用域、绑定账号（登录账号）没有「BOM：上传转化」权限点，或客户不在密钥（账号）的客户范围内'),
          '404': failure('按 customerCode 找不到客户'),
          '413': failure('文件超过大小上限（环境变量 BOM_UPLOAD_MAX_BYTES，默认 50 MB）'),
          '422': failure('请求体不是 multipart/form-data 或缺少 file；customerId 与 customerCode 都没给；扩展名不是 .xlsx / .xlsm；文件是空的；versionLabel 超过 200 个字符'),
          '429': CONVERSION_QUOTA_RESPONSE,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/boms/{id}': {
      get: {
        summary: '查询单份 BOM 详情及分页行明细',
        operationId: 'getBomDetail',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 50, maximum: 200 }, description: '超过 200 时按 200 算，不报错' },
          {
            name: 'layer',
            in: 'query',
            schema: { type: 'string' },
            description:
              '按贴装层筛行：层号（顶面是 1、底面是 2，层号最多四位数）或 none（没有写层的行）。给了就只回这一层的行，分页按筛出来的行算；认不出的写法回 422。行上的 layer 是导入时「层」一栏的原文，layerNos 是归出来的层号（Top / 顶层是第 1 层，Bottom / 底层是第 2 层，直接写了数字的照数字；写在几个层上就有几个）',
          },
        ],
        responses: {
          '200': { description: 'BOM 详情与行明细；每一行带 layer（层的原文）与 layerNos（层号，从小到大，没有层是空数组）' },
          '401': UNAUTHORIZED,
          '403': failure('缺少 boms:read 作用域，或绑定账号（登录账号）没有「BOM：查看」权限点'),
          '404': failure('BOM 不存在或无权访问（格式不对的 ID 也按不存在回）'),
          '422': failure('查询参数 layer 给了却认不出：不是 1 起的整数层号（最多四位数），也不是 none'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    // 文件管理（v2.28.0）
    '/files': {
      get: {
        summary: '文件库的清单：这个密钥所属账号上传的、或按角色的数据范围有权看的文件',
        operationId: 'listStoredFiles',
        description:
          '作用域：boms:read（会话鉴权要求 bom.read 权限）。清单里只有 BOM 的原始文件（含自己上传了还没有 BOM 引用的）与两个上传文件的对比记录里的左右文件（转化结果与导出文件不在这里）。kind 是枚举（bom / compare，按调用者看得见的引用算；焊接板子的文件以后会有新的取值）。每一项带编号、种类、文件名、大小、哈希、客户、上传时间、引用它的记录（哪份 BOM、哪条对比记录）与引用状态（被引用的删除接口会拒绝）。新的在前',
        parameters: [
          { name: 'kind', in: 'query', schema: { type: 'string', enum: ['bom', 'compare'] }, description: '按种类筛' },
          { name: 'customerId', in: 'query', schema: { type: 'string', format: 'uuid' }, description: '只看这个客户的文件；格式不对回 422' },
          { name: 'from', in: 'query', schema: { type: 'string', format: 'date-time' }, description: '入库时间从这里起（含边界）' },
          { name: 'to', in: 'query', schema: { type: 'string', format: 'date-time' }, description: '入库时间到这里止（含边界）' },
          { name: 'q', in: 'query', schema: { type: 'string', maxLength: 200 }, description: '按文件名搜（原始文件名或存储文件名的包含匹配）' },
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 20, maximum: 100 }, description: '最大 100，超出回 422' },
        ],
        responses: {
          '200': {
            description: '文件清单与分页',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: { type: 'array', items: { $ref: '#/components/schemas/ApiFileItem' } },
                    pagination: { $ref: '#/components/schemas/PaginationMeta' },
                  },
                },
              },
            },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少 boms:read 作用域，或绑定账号（登录账号）没有「BOM：查看」权限点'),
          '422': failure('查询参数不合法：kind 不是种类、customerId 不是 UUID、from / to 不是 ISO 8601 时间、q 超过 200 个字符、page / limit 不是范围内的整数；details.fieldErrors 里有逐字段的错误'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/files/{id}': {
      get: {
        summary: '一份文件的元数据：种类、文件名、大小、哈希、客户、上传时间、引用它的记录与引用状态',
        operationId: 'getStoredFile',
        description: '作用域：boms:read（会话鉴权要求 bom.read 权限）。可见范围与清单同一条：自己上传的、按数据范围看得见的 BOM 原始文件、看得见的对比记录里的文件。看不见的一律 404',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' }, description: '文件库记录的编号' }],
        responses: {
          '200': {
            description: '文件的元数据',
            content: { 'application/json': { schema: { type: 'object', properties: { success: { type: 'boolean' }, data: { $ref: '#/components/schemas/ApiFileItem' } } } } },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少 boms:read 作用域，或绑定账号（登录账号）没有「BOM：查看」权限点'),
          '404': failure('文件不存在或不在可见范围里（格式不对的 ID 也按不存在回）'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
      delete: {
        summary: '删除一条文件库记录（被 BOM 或对比记录引用的拒绝）',
        operationId: 'deleteStoredFile',
        description:
          '作用域：files:write（会话鉴权要求「数据：维护」权限点，与应用里删文件库一致）。删除的规矩与应用一致：仍被 BOM 或对比记录引用的拒绝（422，原因里带引用条数），保证追溯；只有不再被引用的才能删。对象留在存储里，由数据维护的存储对账与孤儿清理回收。成功记审计。看不见的按 404 回',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' }, description: '文件库记录的编号' }],
        responses: {
          '200': { description: '已删除：回编号与文件名' },
          '401': UNAUTHORIZED,
          '403': failure('缺少 files:write 作用域，或绑定账号（登录账号）没有「数据：维护」权限点'),
          '404': failure('文件不存在或不在可见范围里（格式不对的 ID 也按不存在回）'),
          '422': failure('这份文件仍被 BOM 或对比记录引用：原因里带是哪一类记录与条数，先处理那些关联记录'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/files/{id}/download': {
      get: {
        summary: '下载原件：文件名与类型照文件库里的登记，正文是对象存储里的原件字节',
        operationId: 'downloadStoredFile',
        description:
          '作用域：boms:read（会话鉴权要求 bom.read 权限）。响应头 Content-Disposition 带 UTF-8 的原始文件名，Content-Type 用登记的 MIME。对象已经不在（存储被清理过，记录还在）时回 404 与一句读得懂的说明。下载记审计',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' }, description: '文件库记录的编号' }],
        responses: {
          '200': { description: '原件的字节', content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } },
          '401': UNAUTHORIZED,
          '403': failure('缺少 boms:read 作用域，或绑定账号（登录账号）没有「BOM：查看」权限点'),
          '404': failure('文件不存在或不在可见范围里（格式不对的 ID 也按不存在回）；或文件的内容已经不在对象存储里（文件库里的记录还在），请联系管理员做一次存储对账'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    // BOM焊接（v2.28.0）
    '/solder/boards': {
      get: {
        summary: '焊接板的分页列表：元数据与统计，新的在前（不含 pcbdata）',
        operationId: 'listSolderBoards',
        description:
          '作用域：solder:read（会话鉴权要求「BOM焊接：查看」权限点）。按调用者（密钥所属账号）的数据范围只列看得见的板子：范围「按客户」的看客户范围内的，「只看自己」的看自己建立的；没有客户归属的板子只有建立人（与范围「全部」的角色）看得到。q 按标题包含匹配',
        parameters: [
          { name: 'q', in: 'query', schema: { type: 'string', maxLength: 200 }, description: '按标题关键词筛（包含匹配）' },
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 20, maximum: 100 }, description: '每页条数，1 到 100' },
        ],
        responses: {
          '200': {
            description: '焊接板概要的列表与分页',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: { type: 'array', items: { $ref: '#/components/schemas/SolderBoardItem' } },
                    pagination: { $ref: '#/components/schemas/PaginationMeta' },
                  },
                },
              },
            },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少 solder:read 作用域，或绑定账号（登录账号）没有「BOM焊接：查看」权限点'),
          '422': failure('查询参数不合法：page / limit 不是范围内的整数，或 q 超过 200 个字符；details.fieldErrors 里有逐字段的错误'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
      post: {
        summary: '建焊接板：multipart 传贴装坐标（顶面必传、底面可选多份）与可选的 BOM、板框、ibom 网页，解析在请求里做完',
        operationId: 'createSolderBoard',
        description:
          '作用域：solder:write（会话鉴权要求「BOM焊接：上传与删除」权限点）。字段与页面用的上传接口同名。建立人 = 密钥所属的账号；给 customerId 时按密钥（账号）的客户范围核对。限制与页面相同：单个文件 10 MB、位号总数 20,000。响应回新板子的编号；解析失败（贴装文件认不出、没有位号、板子是空的）回 422，原因读得懂',
        requestBody: {
          required: true,
          content: {
            'multipart/form-data': {
              schema: {
                type: 'object',
                required: ['placements'],
                properties: {
                  placements: { type: 'string', format: 'binary', description: '贴装坐标（顶面必传；底面再传一份）：支持 KiCad / Altium / Eagle 等导出的 CSV / TXT，表头认 Designator 与 X、Y 列' },
                  bom: { type: 'string', format: 'binary', description: '可选：焊接 BOM（.csv / .txt / .xlsx），行里要有位号列' },
                  outline: { type: 'string', format: 'binary', description: '可选：板框（ASCII DXF）' },
                  ibomHtml: { type: 'string', format: 'binary', description: '可选：别人用 InteractiveHtmlBom 导出的网页（给了它就不看贴装坐标；导出时不能开压缩）' },
                  title: { type: 'string', description: '标题；不给时按贴装文件名（ibom 来源按页面标题）' },
                  customerId: { type: 'string', format: 'uuid', description: '归属客户；不给时板子只有建立人自己看得到' },
                },
              },
            },
          },
        },
        responses: {
          '201': { description: '已建板：回 { id }；元数据与视图数据用 GET /solder/boards/{id} 与 GET /solder/boards/{id}/pcbdata 取' },
          '401': UNAUTHORIZED,
          '403': failure('缺少 solder:write 作用域、绑定账号（登录账号）没有「BOM焊接：上传与删除」权限点，或客户不在密钥（账号）的客户范围内'),
          '404': failure('customerId 对应的客户不存在'),
          '413': failure('单个文件超过 10 MB；或贴装坐标建的板子位号总数超过 20,000'),
          '422': failure('请求体不是 multipart/form-data；没有 placements；文件是空的；贴装文件认不出、里面没有位号；ibom 网页取不出数据'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/solder/boards/{id}': {
      get: {
        summary: '一块焊接板的详情：元数据、统计、左表的 BOM 行、位号清单、自己的进度与提示',
        operationId: 'getSolderBoard',
        description:
          '作用域：solder:read（会话鉴权要求「BOM焊接：查看」权限点）。不含 pcbdata 本体（走 GET /solder/boards/{id}/pcbdata）。看不见的板子按 404 回',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          '200': {
            description: '焊接板详情',
            content: { 'application/json': { schema: { type: 'object', properties: { success: { type: 'boolean' }, data: { type: 'object', properties: { board: { $ref: '#/components/schemas/SolderBoardDetail' } } } } } } },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少 solder:read 作用域，或绑定账号（登录账号）没有「BOM焊接：查看」权限点'),
          '404': failure('焊接板不存在或无权访问（格式不对的 ID 也按不存在回）'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
      delete: {
        summary: '删除一块焊接板：板子与它名下的全部进度一起删',
        operationId: 'deleteSolderBoard',
        description:
          '作用域：solder:write（会话鉴权要求「BOM焊接：上传与删除」权限点）。只能删自己建立的板子（数据范围「全部」的角色例外，与应用里删除焊接板同一条归属判断）；不是自己建立的 403。原始文件与 pcbdata 的对象留在存储里，由数据维护的存储对账与孤儿清理回收（别的板子可能还引用同一个对象）。成功记审计。看不见的板子按 404 回',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          '200': { description: '已删除：回编号' },
          '401': UNAUTHORIZED,
          '403': failure('缺少 solder:write 作用域、绑定账号（登录账号）没有「BOM焊接：上传与删除」权限点，或板子不是自己建立的'),
          '404': failure('焊接板不存在或无权访问（格式不对的 ID 也按不存在回）'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/solder/boards/{id}/pcbdata': {
      get: {
        summary: '一块焊接板的视图数据（pcbdata）：元器件坐标、分组、板框与尺寸这一整套 JSON',
        operationId: 'getSolderBoardPcbdata',
        description:
          '作用域：solder:read（会话鉴权要求「BOM焊接：查看」权限点）。结构与 InteractiveHtmlBom 的 pcbdata 一致（另带固定列序的 bom.fields），自己画图或接别的查看器用。响应不缓存——进度与板子的增删要立刻反映。pcbdata 文件已经不在存储里（被回收过）时回 404 并带 code = solder_pcbdata_missing。看不见的板子按 404 回',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          '200': {
            description: 'pcbdata JSON（结构见 InteractiveHtmlBom 的 DATAFORMAT.md）',
            content: { 'application/json': { schema: { type: 'object', properties: { success: { type: 'boolean' }, data: { type: 'object' } } } } },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少 solder:read 作用域，或绑定账号（登录账号）没有「BOM焊接：查看」权限点'),
          '404': failure('焊接板不存在或无权访问（格式不对的 ID 也按不存在回）；或 pcbdata 文件已经不在存储里'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/solder/boards/{id}/progress': {
      get: {
        summary: '调用方（密钥所属账号）自己在一块焊接板上的焊接进度',
        operationId: 'getSolderProgress',
        description:
          '作用域：solder:read（会话鉴权要求「BOM焊接：查看」权限点）。进度一行一个人一块板：done 是这个账号自己已焊的位号数组，别人的进度看不到。看不见的板子按 404 回',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          '200': { description: '自己的进度：{ done: [位号…] }' },
          '401': UNAUTHORIZED,
          '403': failure('缺少 solder:read 作用域，或绑定账号（登录账号）没有「BOM焊接：查看」权限点'),
          '404': failure('焊接板不存在或无权访问（格式不对的 ID 也按不存在回）'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
      put: {
        summary: '整行更新调用方自己在一块焊接板上的焊接进度',
        operationId: 'putSolderProgress',
        description:
          '作用域：solder:read（会话鉴权要求「BOM焊接：查看」权限点）。形状与页面用的接口相同：{ done: [位号…] }，done 整个数组覆盖——勾了就是勾了，回滚单个位号就是把它从数组里去掉（进度不是业务凭证，不追加历史）。提交上来的位号先按板子的位号清单取交集再存：不认识的、重复的与格式不对的丢掉。看不见的板子按 404 回',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['done'],
                properties: { done: { type: 'array', items: { type: 'string' }, description: '已焊位号的数组（整行覆盖）' } },
              },
            },
          },
        },
        responses: {
          '200': { description: '保存后的清单（按板子位号取过交集）：{ done: [位号…] }' },
          '401': UNAUTHORIZED,
          '403': failure('缺少 solder:read 作用域，或绑定账号（登录账号）没有「BOM焊接：查看」权限点'),
          '404': failure('焊接板不存在或无权访问（格式不对的 ID 也按不存在回）'),
          '422': failure('请求体不是合法的 JSON，或 done 不是数组'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/solder/boards/{id}/embed-token': {
      post: {
        summary: '给一块焊接板签一枚短期的嵌入令牌，把查看器（只有查看器的一页）嵌进别的系统',
        operationId: 'createSolderEmbedToken',
        description:
          '作用域：solder:read（会话鉴权要求「BOM焊接：查看」权限点）。回 { token, url, expiresAt }：token 是带到期时间的签名串（HMAC，绑定这块板子的 ID 与签发账号，默认 12 小时、请求体可选 hours 1 到 168，超过按 7 天夹住）；url 是嵌入页地址 /embed/solder/{id}?token=…（配了 PAYLOAD_SERVER_URL 时是绝对地址），别的系统用 iframe 嵌它。没有登录态的浏览器凭有效令牌打开嵌入页与查看器；令牌无效或过期按 404 回（不透露板子在不在），嵌入页里写进度照令牌绑定的账号记。签发前按板子的可见范围核对，看不见的板子按 404 回',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        requestBody: {
          required: false,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { hours: { type: 'integer', minimum: 1, description: '有效期（小时）；不给时默认 12 小时；超过 168 也接受，按 7 天夹住' } },
              },
            },
          },
        },
        responses: {
          '200': {
            description: '嵌入令牌与嵌入页地址',
            content: { 'application/json': { schema: { type: 'object', properties: { success: { type: 'boolean' }, data: { $ref: '#/components/schemas/SolderEmbedToken' } } } } },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少 solder:read 作用域，或绑定账号（登录账号）没有「BOM焊接：查看」权限点'),
          '404': failure('焊接板不存在或无权访问（格式不对的 ID 也按不存在回）'),
          '400': failure('请求体不是合法的 JSON'),
          '413': failure('请求体超过 64 KB'),
          '422': failure('hours 不是 1 起的整数'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/materials': {
      get: {
        summary: '检索物料主数据',
        operationId: 'listMaterials',
        parameters: [
          { name: 'q', in: 'query', schema: { type: 'string' }, description: '按编码、名称、品牌、制造商料号做包含匹配' },
          { name: 'category', in: 'query', schema: { type: 'string' }, description: '精确匹配' },
          { name: 'libraryId', in: 'query', schema: { type: 'string' }, description: '只列这个物料库里的物料（用不了 403、不存在 422）；不给时按账号的读权限范围（系统物料库与自己的私有库）' },
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 20, maximum: 100 }, description: '超过 100 时按 100 算，不报错' },
        ],
        responses: {
          '200': {
            description: '物料分页结果',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: { type: 'array', items: { $ref: '#/components/schemas/MaterialSummary' } },
                    pagination: { $ref: '#/components/schemas/PaginationMeta' },
                  },
                },
              },
            },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少 materials:read 作用域；绑定账号（登录账号）没有「物料：查看」权限点；或 libraryId 指定的物料库用不了'),
          '422': failure('libraryId 指定的物料库不存在'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/materials/{id}/usage': {
      get: {
        summary: '查询一只物料的使用记录',
        operationId: 'getMaterialUsage',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' }, description: '物料的 ID' },
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 20, maximum: 100 }, description: '超过 100 时按 100 算，不报错' },
        ],
        responses: {
          '200': {
            description:
              '使用汇总与分页的使用日志。汇总：bomCount（用过它的 BOM 份数，即复用次数）、projectCount（客户 + 项目名去重的项目数）、firstUsedAt、lastUsedAt；items 每一条是一次使用或撤销（kind = add / remove），带 projectName、customerName、bomFileId、bomLabel、quantity、refdesCount、source（sync / backfill / mock）与 occurredAt',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: {
                      type: 'object',
                      properties: {
                        id: { type: 'string' },
                        materialCode: { type: 'string' },
                        bomCount: { type: 'integer', description: '用过它的 BOM 份数（复用次数）' },
                        projectCount: { type: 'integer', description: '用过它的项目数（客户 + 项目名去重）' },
                        firstUsedAt: { type: 'string', nullable: true },
                        lastUsedAt: { type: 'string', nullable: true },
                      },
                    },
                    items: { type: 'array', items: { $ref: '#/components/schemas/MaterialUsageEvent' } },
                    pagination: { $ref: '#/components/schemas/PaginationMeta' },
                  },
                },
              },
            },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少 materials:read 作用域，或绑定账号（登录账号）没有「物料：查看」权限点'),
          '404': failure('物料不存在（格式不对的 ID 也按不存在回）'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    // 物料库与客户列表（清单第 206 节）
    '/material-libraries': {
      get: {
        summary: '列出可用的物料库（系统物料库与自己建的私有库）',
        operationId: 'listMaterialLibraries',
        responses: {
          '200': {
            description: '可用的物料库清单（系统物料库在前，私有库按最近改动在前）',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: { type: 'array', items: { $ref: '#/components/schemas/MaterialLibrarySummary' } },
                  },
                },
              },
            },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少 libraries:read 作用域，或绑定账号（登录账号）没有「物料：查看」权限点'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
      post: {
        summary: '新建自己的私有物料库',
        operationId: 'createMaterialLibrary',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name'],
                properties: {
                  name: { type: 'string', minLength: 1, maxLength: 60, description: '物料库名称，同一个人不能同名' },
                  description: { type: 'string', maxLength: 500 },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: '建好的私有物料库（修订号 1，物料数 0）',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { success: { type: 'boolean' }, data: { $ref: '#/components/schemas/MaterialLibrarySummary' } },
                },
              },
            },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少 libraries:write 作用域，或绑定账号（登录账号）没有「物料库：自建维护」权限点'),
          '422': failure('请求体不合法（名称必填、不超过 60 个字符）；同名；达到每个账号 20 个物料库的上限'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/material-libraries/{id}': {
      get: {
        summary: '查询一个物料库',
        operationId: 'getMaterialLibrary',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' }, description: '物料库的 ID' }],
        responses: {
          '200': {
            description: '物料库的信息',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { success: { type: 'boolean' }, data: { $ref: '#/components/schemas/MaterialLibrarySummary' } },
                },
              },
            },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少 libraries:read 作用域，或绑定账号（登录账号）没有「物料：查看」权限点'),
          '404': failure('物料库不存在或无权访问（格式不对的 ID 也按不存在回）'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
      patch: {
        summary: '修改物料库的名称或说明',
        operationId: 'updateMaterialLibrary',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' }, description: '物料库的 ID' }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  name: { type: 'string', minLength: 1, maxLength: 60, description: '不给就不改' },
                  description: { type: 'string', maxLength: 500, description: '不给就不改' },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: '改好之后的物料库',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { success: { type: 'boolean' }, data: { $ref: '#/components/schemas/MaterialLibrarySummary' } },
                },
              },
            },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少 libraries:write 作用域，或绑定账号（登录账号）没有维护这个物料库的权限'),
          '422': failure('请求体不合法；物料库不存在（服务按 422 回）；同名或名称过长'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
      delete: {
        summary: '删除自己的物料库（连同库里的物料、参数与别名）',
        operationId: 'deleteMaterialLibrary',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' }, description: '物料库的 ID' }],
        responses: {
          '200': {
            description: '已删除：返回库的 ID、名称与删掉的物料数',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: {
                      type: 'object',
                      properties: { id: { type: 'string' }, name: { type: 'string' }, materials: { type: 'integer' } },
                    },
                  },
                },
              },
            },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少 libraries:write 作用域，或绑定账号（登录账号）没有维护这个物料库的权限'),
          '422': failure('物料库不存在；系统物料库不能删；库里的物料仍被匹配候选、复核结论、价格或真值记录引用时不能删'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/material-libraries/{id}/import': {
      post: {
        summary: '往物料库导入物料表（Excel 异步导入，经队列与 Worker；同一个库按物料编码更新、修订号加一）',
        operationId: 'importMaterialLibrary',
        description:
          '作用域：libraries:write。只有「物料库：自建维护」的账号只能导自己的私有库；有「数据导入」权限的账号（管理员、物料工程师）可以导任意库。私有库保留工作簿自己的物料编码，系统物料库换成 AB 编号。同一个文件在队列保留期内重复提交不重复执行，回 200 与上一次的任务',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' }, description: '目标物料库的 ID' }],
        requestBody: {
          required: true,
          content: {
            'multipart/form-data': {
              schema: {
                type: 'object',
                required: ['file'],
                properties: {
                  file: { type: 'string', format: 'binary', description: '物料表工作簿（.xlsx 或 .xlsm），至少要有物料编码与物料名称两列' },
                },
              },
            },
          },
        },
        responses: {
          '202': {
            description: '已受理入队，返回 jobId（用 GET /jobs/{jobId} 查进度）',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: {
                      type: 'object',
                      properties: {
                        jobId: { type: 'string' },
                        storedFileId: { type: 'string' },
                        status: { type: 'string' },
                        duplicate: { type: 'boolean' },
                      },
                    },
                  },
                },
              },
            },
          },
          '200': { description: '同一个文件在队列保留期内已经提交过：不重复执行，返回上一次的任务（duplicate 为 true）' },
          '401': UNAUTHORIZED,
          '403': failure('缺少 libraries:write 作用域；绑定账号（登录账号）没有对应权限点；或只有「物料库：自建维护」却要导别的库'),
          '413': failure('文件超过大小上限（环境变量 BOM_UPLOAD_MAX_BYTES，默认 200 MB）'),
          '422': failure('请求体不是 multipart/form-data 或缺少 file；扩展名不是 .xlsx / .xlsm；文件为空；物料库不存在或无权使用'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    // 物料库的成员共享、修订历史与导出（清单第 207 节）
    '/material-libraries/{id}/members': {
      get: {
        summary: '列出物料库的成员',
        operationId: 'listMaterialLibraryMembers',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' }, description: '物料库的 ID' }],
        responses: {
          '200': {
            description: '成员清单（按加入先后）',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { success: { type: 'boolean' }, data: { type: 'array', items: { $ref: '#/components/schemas/LibraryMember' } } } },
              },
            },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少 libraries:read 作用域、绑定账号（登录账号）没有「物料：查看」权限点，或无权使用这个物料库'),
          '422': failure('物料库不存在（服务按 422 回）'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
      post: {
        summary: '添加成员或修改成员角色',
        operationId: 'setMaterialLibraryMember',
        description: '按 userId 或 email 认人；同一个人只有一个角色，已有成员就改角色。只有建立人、manager 成员或范围是「全部」的「物料：维护」能管成员；系统物料库不共享',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' }, description: '物料库的 ID' }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['role'],
                properties: {
                  email: { type: 'string', description: '按邮箱或用户名认人；与 userId 至少给一个' },
                  userId: { type: 'string', description: '按账号 ID 认人；与 email 至少给一个' },
                  role: { type: 'string', enum: ['viewer', 'importer', 'manager'] },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: '设好的成员（含账号的邮箱、用户名与角色）',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { success: { type: 'boolean' }, data: { $ref: '#/components/schemas/LibraryMember' } } },
              },
            },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少 libraries:write 作用域、绑定账号（登录账号）没有对应权限点，或无权管理这个物料库的成员'),
          '422': failure('请求体不合法；没给 email 或 userId；物料库不存在；系统物料库不能共享；账号不存在或已停用；不能加建立人；成员数达到 50 上限'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
      delete: {
        summary: '移除物料库成员',
        operationId: 'removeMaterialLibraryMember',
        description: '移出后这个账号立即不能再读这个库、不能再用它匹配',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' }, description: '物料库的 ID' }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { type: 'object', required: ['userId'], properties: { userId: { type: 'string' } } },
            },
          },
        },
        responses: {
          '200': {
            description: '已移除',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { success: { type: 'boolean' }, data: { type: 'object', properties: { userId: { type: 'string' }, removed: { type: 'boolean' } } } },
                },
              },
            },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少 libraries:write 作用域、绑定账号（登录账号）没有对应权限点，或无权管理这个物料库的成员'),
          '422': failure('请求体不合法；物料库不存在；系统物料库不能共享；这个账号不是该物料库的成员'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/material-libraries/{id}/revisions': {
      get: {
        summary: '列出物料库的修订历史',
        operationId: 'listMaterialLibraryRevisions',
        description: '从新到旧，每条带差异摘要（新增、修改、删除的物料编码与条数；快照正文不下发）',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' }, description: '物料库的 ID' }],
        responses: {
          '200': {
            description: '修订记录清单',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { success: { type: 'boolean' }, data: { type: 'array', items: { $ref: '#/components/schemas/LibraryRevisionSummary' } } } },
              },
            },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少 libraries:read 作用域、绑定账号（登录账号）没有「物料：查看」权限点，或无权使用这个物料库'),
          '422': failure('物料库不存在（服务按 422 回）'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
      post: {
        summary: '把物料库回滚到某个修订',
        operationId: 'restoreMaterialLibraryRevision',
        description: '把库里的物料、参数与别名恢复成那一版的样子，写成新的一个修订（修订号加一，kind 为 restore），不删历史。仍被引用而不能删的物料会停用（反激活、生命周期置为 eol）',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' }, description: '物料库的 ID' }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { type: 'object', required: ['revision'], properties: { revision: { type: 'integer', minimum: 1 } } },
            },
          },
        },
        responses: {
          '200': {
            description: '回滚结果：新的修订号、回滚自第几版与这一次变化的摘要',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: {
                      type: 'object',
                      properties: {
                        revision: { type: 'integer' },
                        restoredFrom: { type: 'integer' },
                        summary: { $ref: '#/components/schemas/LibraryRevisionSummary/properties/summary' },
                      },
                    },
                  },
                },
              },
            },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少 libraries:write 作用域、绑定账号（登录账号）没有回滚这个物料库的权限（不是建立人、不是 importer / manager 成员、也不是范围是全部的「物料：维护」）'),
          '422': failure('请求体不合法；物料库不存在；没有这个修订版本；已经是当前修订'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/material-libraries/{id}/export': {
      get: {
        summary: '导出物料库为 Excel 工作簿',
        operationId: 'exportMaterialLibrary',
        description: '列与导入用的物料表一致，可以再导回同一个库',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' }, description: '物料库的 ID' }],
        responses: {
          '200': {
            description: '物料表工作簿（.xlsx 附件）',
            content: {
              'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': {
                schema: { type: 'string', format: 'binary' },
              },
            },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少 libraries:read 作用域、绑定账号（登录账号）没有「物料：查看」权限点，或无权使用这个物料库'),
          '422': failure('物料库不存在（服务按 422 回）'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/customers': {
      get: {
        summary: '列出客户（按密钥或账号的客户范围）',
        operationId: 'listCustomers',
        parameters: [
          { name: 'q', in: 'query', schema: { type: 'string' }, description: '按名称、编码或别名做包含匹配' },
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 20, maximum: 100 }, description: '超过 100 时按 100 算，不报错' },
        ],
        responses: {
          '200': {
            description: '客户分页结果',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: { type: 'array', items: { $ref: '#/components/schemas/CustomerSummary' } },
                    pagination: { $ref: '#/components/schemas/PaginationMeta' },
                  },
                },
              },
            },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少 customers:read 作用域，或绑定账号（登录账号）没有「客户：查看」权限点'),
          '422': failure('查询参数不合法（q 超过 200 个字符，或 page、limit 不是正整数）'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
      post: {
        summary: '新建客户',
        operationId: 'createCustomer',
        description: '作用域：customers:write（对应「客户：维护」权限点）。编码没给就按名称生成（与后台同一个规则）；客户名不允许与已有客户大小写不敏感地重复',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name'],
                properties: {
                  name: { type: 'string', minLength: 1, maxLength: 200 },
                  code: { type: 'string', maxLength: 60, description: '不给就按名称生成' },
                  status: { type: 'string', enum: ['active', 'inactive'], default: 'active' },
                  aliases: { type: 'array', items: { type: 'string', maxLength: 200 } },
                  contactInfo: { type: 'object' },
                  notes: { type: 'string', maxLength: 2000 },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: '建好的客户',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { success: { type: 'boolean' }, data: { $ref: '#/components/schemas/CustomerSummary' } } },
              },
            },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少 customers:write 作用域，或绑定账号（登录账号）没有「客户：维护」权限点'),
          '422': failure('请求体不合法；客户名与已有客户重复；客户编码重复'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/customers/{id}': {
      get: {
        summary: '查询一个客户',
        operationId: 'getCustomer',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' }, description: '客户的 ID' }],
        responses: {
          '200': {
            description: '客户的信息',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { success: { type: 'boolean' }, data: { $ref: '#/components/schemas/CustomerSummary' } },
                },
              },
            },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少 customers:read 作用域，或绑定账号（登录账号）没有「客户：查看」权限点'),
          '404': failure('客户不存在或不在密钥（账号）的客户范围内（格式不对的 ID 也按不存在回）'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
      patch: {
        summary: '修改客户',
        operationId: 'updateCustomer',
        description: '作用域：customers:write。只改客户范围里读得到的客户（读不到按不存在回 404），没带的字段不动',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' }, description: '客户的 ID' }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  name: { type: 'string', minLength: 1, maxLength: 200 },
                  code: { type: 'string', minLength: 1, maxLength: 60 },
                  status: { type: 'string', enum: ['active', 'inactive'] },
                  aliases: { type: 'array', items: { type: 'string', maxLength: 200 } },
                  contactInfo: { type: 'object' },
                  notes: { type: 'string', maxLength: 2000 },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: '改好之后的客户',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { success: { type: 'boolean' }, data: { $ref: '#/components/schemas/CustomerSummary' } } },
              },
            },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少 customers:write 作用域，或绑定账号（登录账号）没有「客户：维护」权限点'),
          '404': failure('客户不存在或不在密钥（账号）的客户范围内（格式不对的 ID 也按不存在回）'),
          '422': failure('请求体不合法；客户编码重复'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/projects': {
      get: {
        summary: '列出客户范围内的项目',
        operationId: 'listProjects',
        description: '作用域：projects:read（对应「客户：查看」权限点）；按客户范围收窄，最多 200 条，按最近改动在前',
        parameters: [
          { name: 'customerId', in: 'query', schema: { type: 'string' }, description: '只看某个客户的项目' },
          { name: 'status', in: 'query', schema: { type: 'string', enum: ['active', 'on_hold', 'archived'] }, description: '认不出的值忽略' },
          { name: 'q', in: 'query', schema: { type: 'string' }, description: '按名称或编码做包含匹配' },
        ],
        responses: {
          '200': {
            description: '项目清单',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { success: { type: 'boolean' }, data: { type: 'array', items: { $ref: '#/components/schemas/ProjectSummary' } } } },
              },
            },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少 projects:read 作用域，或绑定账号（登录账号）没有「客户：查看」权限点'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
      post: {
        summary: '新建项目',
        operationId: 'createProject',
        description: '作用域：projects:write（对应「客户：维护」权限点）；所属客户要在账号的客户范围内。编码缺省按名称自动生成，同一客户下不区分大小写唯一',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name', 'customerId'],
                properties: {
                  name: { type: 'string', minLength: 1, maxLength: 100 },
                  customerId: { type: 'string' },
                  code: { type: 'string', maxLength: 32, description: '不给就按名称生成' },
                  status: { type: 'string', enum: ['active', 'on_hold', 'archived'], default: 'active' },
                  notes: { type: 'string', maxLength: 2000 },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: '建好的项目',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { success: { type: 'boolean' }, data: { $ref: '#/components/schemas/ProjectSummary' } } },
              },
            },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少 projects:write 作用域，或绑定账号（登录账号）没有「客户：维护」权限点，或所属客户不在账号的客户范围内'),
          '422': failure('请求体不合法；项目名称过长；所属客户不存在；同一客户下项目编码重复'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/deliveries': {
      get: {
        summary: '查询交付台账',
        operationId: 'listDeliveries',
        parameters: [
          { name: 'customerId', in: 'query', schema: { type: 'string' } },
          { name: 'bomFileId', in: 'query', schema: { type: 'string' } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 50, maximum: 200 }, description: '超过 200 时按 200 算，不报错' },
        ],
        responses: {
          '200': {
            description: '交付台账记录列表，另带 total',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: { type: 'array', items: { $ref: '#/components/schemas/DeliveryRecord' } },
                    total: { type: 'integer' },
                  },
                },
              },
            },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少 deliveries:read 作用域、绑定账号（登录账号）没有「BOM：查看」权限点，或 customerId 不在密钥（账号）的客户范围内'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
      post: {
        summary: '生成三页交付包并写入交付台账（受四眼审批门禁约束）',
        operationId: 'createDeliveryPackage',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['bomFileId'],
                properties: {
                  bomFileId: { type: 'string', format: 'uuid' },
                  templateId: { type: 'string', nullable: true, description: "导出模板的 ID；'legacy' 走系统默认的 30 列；不给（或 null）时按客户偏好、客户默认、全局默认的顺序解析" },
                  recipient: { type: 'string', maxLength: 200 },
                  notes: { type: 'string', maxLength: 1000 },
                  markDelivered: { type: 'boolean', description: '为 true 时同时把 BOM 标为已交付' },
                },
              },
            },
          },
        },
        responses: {
          '201': { description: '交付包生成成功' },
          '401': UNAUTHORIZED,
          '403': failure('缺少 deliveries:write 作用域、绑定账号（登录账号）没有「BOM：导出」权限点、客户不在范围内，或客户要求交付前审批而 BOM 还没有通过审批'),
          '404': failure('BOM 不存在，或 templateId 指向的导出模板不存在'),
          '422': failure('请求体不合法（bomFileId 必填、recipient 最长 200、notes 最长 1000），或导出模板已归档、属于别的客户'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/reports/analytics': {
      get: {
        summary: '查询运营、质量与人员三类统计指标',
        operationId: 'getAnalyticsReport',
        parameters: [
          { name: 'days', in: 'query', schema: { type: 'integer', default: 30, minimum: 1, maximum: 365 }, description: '不是数字时按 30 天，超出 1 到 365 时夹到边界，不报错' },
          { name: 'customerId', in: 'query', schema: { type: 'string' }, description: '只看这个客户；不在密钥（账号）的客户范围内回 403，ID 的格式不对时回零统计' },
        ],
        responses: {
          '200': { description: '三类统计指标报表' },
          '401': UNAUTHORIZED,
          '403': failure('缺少 reports:read 作用域、绑定账号（登录账号）没有「BOM：查看」权限点，或 customerId 不在密钥（账号）的客户范围内'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/usage': {
      get: {
        summary: '查自己的开放 API 用量（请求数、转化次数与行数、被限流与被拒绝的次数、各接口的请求数）与每日转化额度',
        operationId: 'getApiUsage',
        description:
          '作用域：任何作用域都可以查。API Key 鉴权时返回这把密钥的用量与限额；登录后返回自己名下全部密钥的。别人的密钥不会出现在结果里。「一天」按环境变量 API_USAGE_TIMEZONE 的自然日（默认 Asia/Shanghai）；幂等重放与失败的转化不占额度；超限时转化接口返回 429、code = quota_exceeded。',
        parameters: [{ name: 'days', in: 'query', schema: { type: 'integer', default: 7, minimum: 1, maximum: 90 }, description: '统计窗口的天数（含今天）；超出 1 到 90 时夹到边界，不是数字时按 7，不报错' }],
        responses: {
          '200': {
            description: '密钥鉴权是 ApiKeyUsageReport，登录是 OwnedApiKeysUsageReport',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: { oneOf: [{ $ref: '#/components/schemas/ApiKeyUsageReport' }, { $ref: '#/components/schemas/OwnedApiKeysUsageReport' }] },
                  },
                },
              },
            },
          },
          '401': UNAUTHORIZED,
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/usage/export': {
      get: {
        summary: '把自己的开放 API 用量导出成 CSV',
        operationId: 'exportApiUsage',
        description:
          '作用域：任何作用域都可以。API Key 鉴权导出这把密钥逐日的用量（各接口的请求数每个接口一列，没有记录的日子补 0）；登录后导出自己名下全部密钥的（每个有记录的日子一行）。UTF-8 带 BOM、CRLF 换行，Excel 可以直接打开；以 = + - @ 开头的文本前面补了单引号，不会被表格软件当成公式。额度用到提醒阈值（默认 80% 与 100%，环境变量 API_USAGE_QUOTA_ALERT_THRESHOLDS）时，会给密钥的主人发站内通知与邮件。',
        parameters: [{ name: 'days', in: 'query', schema: { type: 'integer', default: 7, minimum: 1, maximum: 90 }, description: '导出的天数（含今天）；超出 1 到 90 时夹到边界，不报错' }],
        responses: {
          '200': {
            description: 'CSV 文本，响应头 Content-Disposition 带文件名 autobom-api-usage-<scope>-<days>d.csv',
            content: { 'text/csv': { schema: { type: 'string' } } },
          },
          '401': UNAUTHORIZED,
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/convert': {
      post: {
        summary: 'Headless JSON BOM 后台自动转化（支持无状态实时匹配或落库持久化 + Idempotency-Key 幂等去重）',
        operationId: 'convertBomHeadless',
        parameters: [{ name: 'Idempotency-Key', in: 'header', schema: { type: 'string', maxLength: 200 }, description: '落库模式下的幂等去重键' }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['rows'],
                properties: {
                  customerId: { type: 'string', description: '与 customerCode 二选一' },
                  customerCode: { type: 'string', description: '与 customerId 二选一' },
                  versionLabel: { type: 'string', maxLength: 200 },
                  matchingProfileId: { type: 'string', nullable: true },
                  materialLibraryId: { type: 'string', nullable: true, description: '对着哪个物料库匹配（系统库，或接口密钥绑定账号自己的私有库）；不给时是系统库' },
                  topK: { type: 'integer', minimum: 1, maximum: 10, default: 3 },
                  persist: { type: 'boolean', default: false, description: '为 true 时落库（另需 boms:write）；幂等重放与首次落库的区别看 data.idempotentReplay' },
                  rows: { type: 'array', maxItems: 500, items: { $ref: '#/components/schemas/HeadlessBomRow' }, description: '超过 500 行回 413，改用 /convert/async 或 /boms/import' },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: '实时转化结果，或幂等重放返回既有的落库结果' },
          '201': { description: '落库转化完成（首次）' },
          '401': UNAUTHORIZED,
          '403': failure('缺少作用域（persist: false 要 boms:read，persist: true 要 boms:write）、绑定账号（登录账号）没有对应的权限点，或客户不在密钥（账号）的客户范围内'),
          '404': failure('customerId 或 customerCode 对应的客户不存在'),
          '413': failure('超过 500 行：请改用 POST /convert/async（JSON 行）或 POST /boms/import（Excel 文件）'),
          '422': failure('请求体不是合法的 JSON，或字段不合法（rows 至少 1 行；customerId 与 customerCode 至少给一个；qty 是数字；topK 在 1 到 10 之间）；details.fieldErrors 里有逐字段的错误。rows 里的行号（rowNo）重复也是 422'),
          '429': CONVERSION_QUOTA_RESPONSE,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/convert/async': {
      post: {
        summary:
          'Headless 异步 JSON BOM 转化（单次最多 10000 行；受理后由后台跑与 Excel 上传相同的流水线：暂存 → 匹配 → 自动导出 → 复核队列，并发出站 Webhook bom.import.completed）',
        operationId: 'convertBomAsync',
        parameters: [
          {
            name: 'Idempotency-Key',
            in: 'header',
            schema: { type: 'string', maxLength: 200 },
            description:
              '幂等键：同一客户下同一个键（不论内容是否变化）只受理一次，重复请求返回 200 与既有任务；不带时按请求内容去重；内容与既有任务完全相同（同一客户、同一 versionLabel、同样的行）时即使换了键也返回既有任务——要用相同内容重新转化请换 versionLabel',
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['rows'],
                properties: {
                  customerId: { type: 'string', description: '与 customerCode 二选一' },
                  customerCode: { type: 'string', description: '与 customerId 二选一' },
                  versionLabel: { type: 'string', maxLength: 200, description: 'BOM 版本标识；缺省为 API-BOM-<日期>' },
                  conversionProfileId: { type: 'string', nullable: true, description: '转化方案（整套串联的导入 / 匹配 / 导出配置）' },
                  matchingProfileId: { type: 'string', nullable: true },
                  materialLibraryId: { type: 'string', nullable: true, description: '对着哪个物料库匹配（系统库，或接口密钥绑定账号自己的私有库）；不给时是系统库' },
                  exportTemplateId: { type: 'string', nullable: true },
                  projectId: { type: 'string', nullable: true, description: '归属项目，必须属于该客户' },
                  carryOverFromBomId: {
                    type: 'string',
                    nullable: true,
                    description: '换版沿用的基准 BOM：匹配完成后自动沿用其中未变化行的人工确认结论（需要 bom.review 权限，且系统设置未关闭自动沿用）',
                  },
                  rows: { type: 'array', minItems: 1, maxItems: 10000, items: { $ref: '#/components/schemas/HeadlessBomRow' } },
                },
              },
            },
          },
        },
        responses: {
          '202': {
            description: '已受理：返回 jobId、statusUrl、行数与不参与匹配的行号（invalidRows）；轮询 GET /jobs/{jobId} 或订阅 bom.import.completed',
          },
          '200': { description: '重复请求：duplicate = true，返回既有任务（jobId、jobStatus）及其结果 BOM（如有）' },
          '400': failure('请求体不是合法的 JSON'),
          '401': UNAUTHORIZED,
          '403': failure('缺少 boms:write 作用域、绑定账号（登录账号）没有「BOM：上传转化」权限点、客户不在范围内，或无权沿用旧版结论（要「人工确认」权限）'),
          '404': failure('customerId 或 customerCode 对应的客户不存在'),
          '413': failure('超过行数或请求体大小限制'),
          '422': failure('行都缺少可匹配字段、行号（rowNo）重复、项目 / 方案不存在或不属于该客户、系统设置关闭了自动沿用'),
          '429': CONVERSION_QUOTA_RESPONSE,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/materials/match': {
      post: {
        summary: '单条或批量元器件实时标准化推荐（直查全量 7.3 万+ 物料库）',
        operationId: 'matchMaterialsBatch',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['items'],
                properties: {
                  topK: { type: 'integer', minimum: 1, maximum: 10, description: '每条输入返回的候选数，默认 5' },
                  materialLibraryId: { type: 'string', nullable: true, description: '对着哪个物料库推荐（系统库，或接口密钥绑定账号自己的私有库）；不给时是系统库' },
                  items: {
                    type: 'array',
                    minItems: 1,
                    maxItems: 100,
                    description: '一次最多 100 条，超过回 413',
                    items: {
                      type: 'object',
                      properties: {
                        refdes: { type: 'string' },
                        manufacturerPN: { type: 'string' },
                        customerPartNumber: { type: 'string', description: '没给 manufacturerPN 时用它去查' },
                        description: { type: 'string' },
                        packageRaw: { type: 'string' },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: '每条输入的 Top-K 标准化物料候选' },
          '401': UNAUTHORIZED,
          '403': failure('缺少 materials:read 作用域，或绑定账号（登录账号）没有「物料：查看」权限点'),
          '413': failure('一次最多 100 条元器件'),
          '422': failure('请求体不是合法的 JSON，或字段不合法（items 要有 1 到 100 条、topK 在 1 到 10 之间）；details.fieldErrors 里有逐字段的错误'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/boms/{id}/export': {
      get: {
        summary: '按指定国际标准格式导出 BOM 标准化结果（json / odoo_json / odoo_csv）',
        operationId: 'exportBomFormat',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          { name: 'format', in: 'query', schema: { type: 'string', enum: ['json', 'odoo_json', 'odoo_csv'], default: 'json' }, description: '不认识的值按 json 处理，不报错' },
        ],
        responses: {
          '200': { description: '标准化结果 JSON 或 Odoo 导入 CSV' },
          '401': UNAUTHORIZED,
          '403': failure('缺少 boms:read 作用域，或绑定账号（登录账号）没有「BOM：查看」权限点'),
          '404': failure('BOM 不存在或无权访问（格式不对的 ID 也按不存在回）'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/jobs/{id}': {
      get: {
        summary: '查询异步导入 / 转化任务的进度与结果（Excel 上传与异步 JSON 转化共用；inputFormat 区分 excel / json）',
        operationId: 'getJobStatus',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          '200': {
            description: '任务状态、来源格式与版本标识；完成后 data.result 是结果摘要，data.autoSync 是转化完成后外部自动联动结果（如有），bomFileId 可直接用于导出接口',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: {
                      type: 'object',
                      properties: {
                        id: { type: 'string', format: 'uuid' },
                        jobType: { type: 'string' },
                        status: { type: 'string', enum: ['queued', 'running', 'completed', 'failed', 'cancelled', 'skipped'] },
                        bomFileId: { type: 'string', format: 'uuid', nullable: true },
                        bomStatus: { type: 'string', nullable: true },
                        inputFormat: { type: 'string', nullable: true },
                        versionLabel: { type: 'string', nullable: true },
                        result: { $ref: '#/components/schemas/JobResult' },
                        autoSync: { $ref: '#/components/schemas/AutoSyncSummary' },
                        updatedAt: { type: 'string', format: 'date-time' },
                        createdAt: { type: 'string', format: 'date-time' },
                      },
                    },
                  },
                },
              },
            },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少 boms:read 作用域，或绑定账号（登录账号）没有「BOM：查看」权限点'),
          '404': failure('任务不存在或无权查看（格式不对的 ID 也按不存在回）'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/jobs/{id}/retry-auto-sync': {
      post: {
        summary: '重试导入任务中失败的外部自动联动连接（保留已成功目标，仅重跑失败连接）',
        operationId: 'retryJobAutoSync',
        description:
          '作用域：deliveries:write（会话鉴权要求 bom.export 权限）。以当前调用者身份重新执行上次自动联动中失败的连接（可传 connectionIds 指定子集），保留已经成功的连接结果，写回任务 autoSync 摘要并留审计。',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        requestBody: {
          required: false,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  connectionIds: {
                    type: 'array',
                    maxItems: 50,
                    items: { type: 'string' },
                    description: '可选：仅重试指定的失败连接 ID 列表（最多 50 个）；省略则重试全部失败连接',
                  },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: '重试完成，返回 retriedCount 与更新后的 autoSync summary' },
          '400': failure('请求体不是合法的 JSON'),
          '401': UNAUTHORIZED,
          '403': failure('缺少 deliveries:write 作用域，或绑定账号（登录账号）没有「BOM：导出」权限点'),
          '404': failure('任务或关联 BOM 不存在或无权访问'),
          '409': failure('这份 BOM 正在执行另一个后台任务：等锁 15 秒仍未拿到'),
          '422': failure('请求体不合法（connectionIds 最多 50 个）；任务未完成、没有关联 BOM、没有失败的自动联动记录，或指定的连接里没有需要重试的失败记录'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/integrations/odoo/convert-bom': {
      post: {
        summary:
          'Odoo PLM mrp.bom 一步式后台转化（接收 Odoo JSON，输出 Odoo mrp.bom + product.product 标准化载荷，可选 JSON-RPC 回写；单次最多 500 行）',
        operationId: 'convertOdooBom',
        description:
          '作用域：只转化需要 boms:read；persist 或 pushBack 需要 boms:write；pushBack 把 BOM 内容写出站到 Odoo，另需 deliveries:write，并且必须给 connectionId。同步转化要在请求里等匹配跑完，单次最多 500 行；行数更多时用 /integrations/odoo/convert-bom/async。',
        parameters: [{ name: 'Idempotency-Key', in: 'header', schema: { type: 'string', maxLength: 200 }, description: '落库（persist 或 pushBack）时的幂等去重键，口径同 POST /convert 的 persist: true' }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['bom'],
                properties: {
                  customerId: { type: 'string', description: '与 customerCode 二选一' },
                  customerCode: { type: 'string', description: '与 customerId 二选一' },
                  matchingProfileId: { type: 'string', nullable: true },
                  persist: { type: 'boolean', default: false, description: '为 true 时落库（另需 boms:write）；pushBack 时一定落库' },
                  pushBack: { type: 'boolean', default: false, description: '为 true 时转化完成后把结果推送到 connectionId 指定的 Odoo 连接（必须同时给 connectionId；另需 deliveries:write）' },
                  connectionId: { type: 'string', description: 'pushBack 的目标 Odoo 连接 ID' },
                  bom: { $ref: '#/components/schemas/OdooBomInput' },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Odoo 标准化 BOM 载荷与可选回写结果' },
          '401': failure('没有带 API 密钥，也没有登录会话；密钥无效、已吊销、已过期，或绑定的账号已停用。pushBack 时 Odoo 拒绝了连接的凭据（db / username / API Key）也是 401'),
          '403': failure('缺少作用域（只转化要 boms:read，persist 要 boms:write，pushBack 要 boms:write 与 deliveries:write）、绑定账号（登录账号）没有对应的权限点，或客户、连接不在允许的范围内'),
          '404': failure('customerId 或 customerCode 对应的客户不存在，或 pushBack 指定的 Odoo 连接不存在'),
          '413': failure('行数超过同步接口的 500 行上限：改用 /integrations/odoo/convert-bom/async'),
          '422': failure('请求体不是合法的 JSON 或参数不合法（customerId 与 customerCode 至少给一个；lines 不能为空；type 只能是 normal 或 phantom；开了 pushBack 没给 connectionId；行号重复）；连接已停用或类型不是 Odoo，或连接缺少 config.db / config.username'),
          '429': CONVERSION_QUOTA_RESPONSE,
          '500': INTERNAL_ERROR,
          '502': failure('pushBack 调用 Odoo 失败或没有应答（域名解析不了、连不上、超时）：code = upstream_error'),
        },
      },
    },
    '/integrations/odoo/convert-bom/async': {
      post: {
        summary:
          'Odoo PLM mrp.bom 异步转化（入参同 convert-bom，单次最多 10000 行；受理后由后台跑与 Excel 上传相同的流水线，返回 202 与任务地址，支持完成后自动回写 Odoo）',
        operationId: 'convertOdooBomAsync',
        description:
          '作用域：boms:write（行一定落库）；开启 pushBack 时另需 deliveries:write 且必须提供 connectionId（任务完成后自动经事务外箱推送到该 Odoo 连接）。Odoo 的 line_id 作为 externalLineId 随行保存：任务完成后取 GET /boms/{bomFileId}/export?format=odoo_json，就是与 convert-bom 的 odooBom 同形状的结果（products_to_upsert / bom_line_ids / summary）。幂等与去重同 /convert/async。',
        parameters: [
          {
            name: 'Idempotency-Key',
            in: 'header',
            schema: { type: 'string', maxLength: 200 },
            description: '幂等键：同一客户下同一个键（不论内容是否变化）只受理一次，重复请求返回 200 与既有任务',
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['bom'],
                properties: {
                  customerId: { type: 'string', description: '与 customerCode 二选一' },
                  customerCode: { type: 'string', description: '与 customerId 二选一' },
                  matchingProfileId: { type: 'string', nullable: true },
                  pushBack: { type: 'boolean', default: false, description: '为 true 时转化完成后自动推送到 connectionId 指定的 Odoo 连接（需 deliveries:write）' },
                  connectionId: { type: 'string', nullable: true, description: '开启 pushBack 时必填：目标 Odoo 连接 ID' },
                  bom: { $ref: '#/components/schemas/OdooBomInput' },
                },
              },
            },
          },
        },
        responses: {
          '202': {
            description:
              '已受理：返回 jobId、statusUrl、行数与不参与匹配的行号（invalidRows）；轮询 GET /jobs/{jobId}（完成后可看 result 与 autoSync）并可取 exportUrl（Odoo JSON）',
          },
          '200': { description: '重复请求：duplicate = true，返回既有任务（jobId、jobStatus）及其结果 BOM（如有）' },
          '400': failure('请求体不是合法的 JSON'),
          '401': UNAUTHORIZED,
          '403': failure('缺少 boms:write（或 pushBack 时的 deliveries:write）作用域，或没有相应权限'),
          '404': failure('customerId 或 customerCode 对应的客户不存在，或 pushBack 指定的 Odoo 连接不存在'),
          '413': failure('超过行数或请求体大小限制'),
          '422': failure('请求体字段不合法（开了 pushBack 没给 connectionId）、行都缺少可匹配字段、pushBack 指向已停用或类型不对的连接、连接限定了别的客户，或匹配方案不存在'),
          '429': CONVERSION_QUOTA_RESPONSE,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/integrations/odoo/push': {
      post: {
        summary: '通过 Odoo JSON-RPC 2.0 将已转化 BOM 同步至 Odoo PLM（mrp.bom + product.template + product.product）',
        operationId: 'pushBomToOdoo',
        description:
          '按连接幂等：同一份 BOM 第一次推送新建成品模板、子件与 mrp.bom（action=created）；再次推送原地更新 mrp.bom 的行（action=updated），不会在 Odoo 里产生重复 BOM。子件按 Odoo 17 / 18 的合法取值 consu 建立；未匹配的行没有物料，不写入 Odoo。',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['connectionId', 'bomFileId'],
                properties: {
                  connectionId: { type: 'string', description: '外部连接（类型为 Odoo）的 ID' },
                  bomFileId: { type: 'string', format: 'uuid', description: '已转化完成的 BOM' },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'action（created / updated）、Odoo 记录 ID 与追溯链接' },
          '401': failure('没有带 API 密钥，也没有登录会话；密钥无效、已吊销、已过期，或绑定的账号已停用。Odoo 拒绝了连接的凭据（db / username / API Key）也是 401'),
          '403': failure('缺少 deliveries:write 作用域，或绑定账号（登录账号）没有「BOM：导出」权限点'),
          '404': failure('连接或 BOM 不存在（或无权访问）'),
          '422': failure('请求体不合法（connectionId 与 bomFileId 必填）；连接已停用或类型不是 Odoo；连接缺少 config.db / config.username，或凭据的环境变量没有设置；BOM 没有产品编码'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
          '502': failure('调用 Odoo 失败或没有应答（域名解析不了、连不上、超时）：code = upstream_error'),
        },
      },
    },
    '/integrations/odoo/eco-diff': {
      post: {
        summary: '生成两版 BOM 之间的 Odoo mrp.eco 工程变更差异明细',
        operationId: 'buildOdooEcoDiff',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['baseBomId', 'targetBomId'],
                properties: {
                  baseBomId: { type: 'string', format: 'uuid', description: '基准版本' },
                  targetBomId: { type: 'string', format: 'uuid', description: '目标版本；两份必须是同一个客户的不同 BOM' },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'ECO 变更明细（add / remove / update / refdes_move）' },
          '401': UNAUTHORIZED,
          '403': failure('缺少 boms:read 作用域，或绑定账号（登录账号）没有「BOM：查看」权限点'),
          '404': failure('基准或目标 BOM 不存在或无权访问'),
          '422': failure('请求体不合法（两个 ID 都要给）；两份是同一份 BOM，或不属于同一个客户'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/integrations/jira/issues': {
      post: {
        summary: '从 BOM 未匹配与待补库异常创建或更新 Jira 工程工单（REST v3 ADF）',
        operationId: 'createJiraIssueForBom',
        description:
          '按连接幂等：同一份 BOM 已有未关闭工单时原地更新标题与正文（200，action=updated），没有或远端已关闭时新建（201，action=created）。需要 deliveries:write 作用域。',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['connectionId', 'bomFileId'],
                properties: {
                  connectionId: { type: 'string', description: '外部连接（类型为 Jira）的 ID' },
                  bomFileId: { type: 'string', format: 'uuid' },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: '更新了已有工单，返回工单编号与 action=updated' },
          '201': { description: '新建了工单，返回工单编号与 action=created' },
          '401': UNAUTHORIZED,
          '403': failure('缺少 deliveries:write 作用域，或绑定账号（登录账号）没有「BOM：导出」权限点'),
          '404': failure('连接或 BOM 不存在（或无权访问）'),
          '422': failure('请求体不合法（connectionId 与 bomFileId 必填）；连接已停用或类型不是 Jira，或凭据的环境变量没有设置'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
          '502': failure('调用 Jira 失败或没有应答（域名解析不了、连不上、超时）：code = upstream_error'),
        },
      },
    },
    '/integrations/jira/webhook': {
      post: {
        summary: '接收 Jira 状态变更入站 Webhook（支持 HMAC-SHA256 / Token 验签）并同步外部追溯状态',
        operationId: 'receiveJiraWebhook',
        security: [],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['issue'],
                properties: {
                  webhookEvent: { type: 'string' },
                  issue: {
                    type: 'object',
                    required: ['key'],
                    properties: {
                      key: { type: 'string' },
                      fields: { type: 'object', properties: { status: { type: 'object', properties: { name: { type: 'string' } } }, summary: { type: 'string' } } },
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: '已处理并更新关联追溯记录' },
          '400': failure('请求体不是合法的 JSON，或载荷里没有 issue.key'),
          '401': failure('设了环境变量 JIRA_WEBHOOK_SECRET 时，请求头 X-Hub-Signature 的签名或 X-Jira-Webhook-Token 的令牌校验失败'),
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/integrations/confluence/publish': {
      post: {
        summary: '将 BOM 转化交付报告与 ECO 差异发布或增量更新至 Confluence 知识库（REST v2 Storage XHTML）',
        operationId: 'publishConfluenceReport',
        description:
          '按连接幂等：首次发布新建页面（201，action=created），再次发布原地更新并把版本号加一（200，action=updated）。需要 deliveries:write 作用域。',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['connectionId', 'bomFileId'],
                properties: {
                  connectionId: { type: 'string', description: '外部连接（类型为 Confluence）的 ID' },
                  bomFileId: { type: 'string', format: 'uuid' },
                  compareBaseBomId: { type: 'string', format: 'uuid', description: '可选：带上与这份基准 BOM 的 ECO 差异；两份必须是同一个客户的不同 BOM' },
                  title: { type: 'string', maxLength: 255 },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: '已更新：Confluence 页面 ID、版本号、链接与 action=updated' },
          '201': { description: '已新建：Confluence 页面 ID、版本号、链接与 action=created' },
          '401': UNAUTHORIZED,
          '403': failure('缺少 deliveries:write 作用域，或绑定账号（登录账号）没有「BOM：导出」权限点'),
          '404': failure('连接、BOM 或 compareBaseBomId 指向的基准 BOM 不存在（或无权访问）'),
          '422': failure('请求体不合法（connectionId 与 bomFileId 必填、title 最长 255）；compareBaseBomId 与 bomFileId 是同一份 BOM 或不属于同一个客户；连接已停用或类型不是 Confluence，或凭据的环境变量没有设置'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
          '502': failure('调用 Confluence 失败或没有应答（域名解析不了、连不上、超时）：code = upstream_error'),
        },
      },
    },
    '/integrations/sync-all': {
      post: {
        summary: '一键全链路：把 BOM 依次同步到该客户全部启用的 Odoo / Jira / Confluence 连接，逐项返回结果（单个失败不中断其余连接）',
        operationId: 'syncBomToAllExternalSystems',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['bomFileId'],
                properties: { bomFileId: { type: 'string', description: '已转化完成的 BOM 文件 ID' } },
              },
            },
          },
        },
        responses: {
          '200': { description: '逐连接结果汇总（total / succeeded / failed / results）；单个连接的失败在 results[].error 里，不改变状态码' },
          '401': UNAUTHORIZED,
          '403': failure('缺少 deliveries:write 作用域，或绑定账号（登录账号）没有「BOM：导出」权限点'),
          '404': failure('BOM 不存在或无权访问'),
          '422': failure('请求体不是合法的 JSON，或没有给 bomFileId'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    // 换版对比与取舍（v2.21.0）
    '/boms/compare': {
      get: {
        summary: '换版对比：对比同一客户下的两份 BOM（旧版与新版），标出五类差异与可以沿用结论的行',
        operationId: 'compareBomVersions',
        description:
          '作用域：boms:read（会话鉴权要求 bom.read 权限）。报告与工作台对比页上的是同一份：五类差异（未变化、位号移动、变更、新增、删除），每一行两侧此刻的状态与最近一次人工结论，可以沿用结论的行数，以及按物料归组的汇总。每一行带 rowKey，取舍时用它指定是哪一行。只读，不建对比记录',
        parameters: [
          { name: 'baseBomId', in: 'query', required: true, schema: { type: 'string' }, description: '旧版（基准）BOM 的 ID' },
          { name: 'targetBomId', in: 'query', required: true, schema: { type: 'string' }, description: '新版（目标）BOM 的 ID' },
        ],
        responses: {
          '200': {
            description: '对比报告',
            content: { 'application/json': { schema: { type: 'object', properties: { success: { type: 'boolean' }, data: { $ref: '#/components/schemas/CompareReport' } } } } },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少 boms:read 作用域，或绑定账号（登录账号）没有「BOM：查看」权限点'),
          '404': failure('两份 BOM 里有不存在或无权访问的（格式不对的 ID 也按不存在回）'),
          '422': failure('没有同时给 baseBomId 与 targetBomId；两份是同一份 BOM；或两份 BOM 不属于同一个客户'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    // 两个上传文件的对比经开放接口（v2.28.0）
    '/boms/compare/files': {
      post: {
        summary: '两份上传的文件直接对比：回逐行结果的 JSON，或按取舍合并后的 Excel',
        operationId: 'compareBomFiles',
        description:
          '作用域：boms:write（会话鉴权要求「BOM：上传转化」权限点，与页面上的两个文件对比同一口径：先判权限再看内容）；要 Excel（format=xlsx 或 Accept 头要表格 MIME）时另需 deliveries:write。multipart/form-data：left（旧 / 原始）与 right（新 / 转换后）两个 Excel。校验与解析走导入器自己的实现：不像 BOM、没有数据行、打不开时回 422 并在 details.side 里说明是哪一侧。JSON 结果与应用接口回的结构一致（left / right 的元信息加 diff，统计在 diff.summary；每条差异的键 target.rowId 或 base.rowId，取舍时用它）。save=1 时另建一条对比记录（两个文件存进对象存储、结果与之后的取舍都保存），响应里带 sessionId 与 session。format=xlsx（或 Accept 头带表格 MIME）时回合并结果的 Excel：decisions 是 JSON 字符串（行标识 → base 保留左侧 / target 采用右侧），还有没定的差异时 422',
        parameters: [
          { name: 'format', in: 'query', schema: { type: 'string', enum: ['json', 'xlsx'], default: 'json' }, description: 'xlsx 时回 Excel（另需 deliveries:write）；Accept 头带表格 MIME 也算' },
        ],
        requestBody: {
          required: true,
          content: {
            'multipart/form-data': {
              schema: {
                type: 'object',
                required: ['left', 'right'],
                properties: {
                  left: { type: 'string', format: 'binary', description: '左侧（旧 / 原始）Excel BOM（.xlsx 或 .xlsm），不超过 BOM_UPLOAD_MAX_BYTES（默认 50 MB）' },
                  right: { type: 'string', format: 'binary', description: '右侧（新 / 转换后）Excel BOM' },
                  save: { type: 'string', description: "传 '1' 时另建一条对比记录，响应里带 sessionId 与 session" },
                  decisions: { type: 'string', description: '要 Excel 时的取舍：JSON 字符串，对象，键是差异的行标识，值只有 base（保留左侧）/ target（采用右侧）' },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'format=json：逐行结果（left / right 的元信息加 diff，统计在 diff.summary；save=1 另带 sessionId 与 session）。format=xlsx：合并结果的 Excel',
            content: {
              'application/json': { schema: { type: 'object', properties: { success: { type: 'boolean' }, data: { type: 'object', properties: { left: { type: 'object' }, right: { type: 'object' }, diff: { type: 'object' }, sessionId: { type: 'string' }, session: { $ref: '#/components/schemas/CompareSession' } } } } } },
              'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': { schema: { type: 'string', format: 'binary' } },
            },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少作用域（JSON 要 boms:write，Excel 另需 deliveries:write），或绑定账号（登录账号）没有对应的权限点'),
          '413': failure('文件超过大小上限（环境变量 BOM_UPLOAD_MAX_BYTES，默认 50 MB）'),
          '422': failure('请求体不是 multipart/form-data 或缺少 left / right；扩展名不是 .xlsx / .xlsm；文件是空的；某一侧不像 BOM、没有可对比的数据行或打不开（details.side 说明是哪一侧）；要 Excel 时取舍不合法，或还有没定的差异'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/boms/compare/sessions': {
      get: {
        summary: '换版对比的对比记录列表：做过取舍的对比存成记录，按当前调用者的数据范围，新的在前',
        operationId: 'listCompareSessions',
        description: '作用域：boms:read（会话鉴权要求 bom.read 权限）。列表里的是每份记录的概要，取舍在 GET /boms/compare/sessions/{id} 里',
        parameters: [
          { name: 'page', in: 'query', required: false, schema: { type: 'integer', minimum: 1, default: 1 } },
          { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
          { name: 'kind', in: 'query', required: false, schema: { type: 'string', enum: ['version', 'conversion', 'files'] }, description: '按种类筛：version 两个版本的换版对比，conversion 一份 BOM 的转换前后，files 两个上传的文件' },
          { name: 'status', in: 'query', required: false, schema: { type: 'string', enum: ['open', 'finalized'] } },
          { name: 'baseBomId', in: 'query', required: false, schema: { type: 'string' }, description: '只列这一份 BOM 作为旧版的记录' },
          { name: 'targetBomId', in: 'query', required: false, schema: { type: 'string' }, description: '只列这一份 BOM 作为新版的记录' },
        ],
        responses: {
          '200': {
            description: '记录概要的列表与分页',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    data: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: {
                          id: { type: 'string' },
                          title: { type: 'string' },
                          kind: { type: 'string' },
                          status: { type: 'string' },
                          createdAt: { type: 'string' },
                          createdByName: { type: 'string' },
                          finalizedAt: { type: 'string' },
                          toDecide: { type: 'integer' },
                          decided: { type: 'integer' },
                          customerId: { type: 'string' },
                          customerName: { type: 'string' },
                          baseBomId: { type: 'string' },
                          targetBomId: { type: 'string' },
                          bomFileId: { type: 'string' },
                        },
                      },
                    },
                    pagination: { $ref: '#/components/schemas/PaginationMeta' },
                  },
                },
              },
            },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少 boms:read 作用域，或绑定账号（登录账号）没有「BOM：查看」权限点'),
          '422': failure('page、limit 不是范围内的整数；kind、status 不是认可的取值；或 baseBomId、targetBomId 的格式不对'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
      post: {
        summary: '为一对版本建换版对比的记录（已经开始取舍的对比存下来），连此刻的对比报告一起回',
        operationId: 'createCompareSession',
        description:
          '作用域：reviews:write（会话鉴权要求 bom.review 权限）。同一对版本进行中的记录只有一条：已经有了就回那一条，不另建。之后在这份记录上逐行取舍、撤销、定稿',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['baseBomId', 'targetBomId'],
                properties: { baseBomId: { type: 'string', description: '旧版 BOM 的 ID' }, targetBomId: { type: 'string', description: '新版 BOM 的 ID' } },
              },
            },
          },
        },
        responses: {
          '200': {
            description: '记录（新建的或进行中的那一条）与此刻的对比报告',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { success: { type: 'boolean' }, data: { type: 'object', properties: { session: { $ref: '#/components/schemas/CompareSession' }, report: { $ref: '#/components/schemas/CompareReport' } } } } },
              },
            },
          },
          '400': failure('请求体不是合法的 JSON'),
          '401': UNAUTHORIZED,
          '403': failure('缺少 reviews:write 作用域，或绑定账号（登录账号）没有「BOM：人工确认」权限点'),
          '404': failure('两份 BOM 里有不存在或无权访问的'),
          '413': failure('请求体超过 64 KB'),
          '422': failure('请求体不合法（baseBomId 与 targetBomId 必填）；两份是同一份 BOM，或不属于同一个客户'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/boms/compare/sessions/{id}': {
      get: {
        summary: '一份对比记录：应定的行、每一行最新的取舍与全部取舍的历史',
        operationId: 'getCompareSession',
        description: '作用域：boms:read（会话鉴权要求 bom.read 权限）。换版对比按现在的数据重算、套上保存的取舍；行或匹配运行在记录建立之后变过时 stale 为 true',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': {
            description: '对比记录',
            content: { 'application/json': { schema: { type: 'object', properties: { success: { type: 'boolean' }, data: { $ref: '#/components/schemas/CompareSession' } } } } },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少 boms:read 作用域，或绑定账号（登录账号）没有「BOM：查看」权限点'),
          '404': failure('对比记录不存在或无权访问（格式不对的 ID 也按不存在回）'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/boms/compare/sessions/{id}/decisions': {
      post: {
        summary: '一处取舍：保留原始（keep，旧版怎么定、新版这一行就怎么定）或确认更改（accept，新版这一行按新的来）',
        operationId: 'decideCompareRow',
        description:
          '作用域：reviews:write（会话鉴权要求 bom.review 权限）。取舍经人工确认的入口写结论，取舍记录上带着结论的批次号；只追加，改主意是再记一条。保留原始是沿用旧版这一行的结论，旧版这一行引用的子 BOM 也一起带到新版的同一行，带得怎么样放在 data.subBomReferences 里（没有可带的就没有这一项）',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['rowKey', 'choice'],
                properties: {
                  rowKey: { type: 'string', description: '对比报告里这一行的 rowKey' },
                  choice: { type: 'string', enum: ['keep', 'accept'] },
                  candidateId: { type: 'string', description: '确认更改时可以指定候选；不给就用排第一的候选（并列的、没有候选的回 422）' },
                  comment: { type: 'string', maxLength: 1000 },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: '取舍之后这份记录此刻的样子',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { success: { type: 'boolean' }, data: { allOf: [{ $ref: '#/components/schemas/CompareSession' }], properties: { subBomReferences: { $ref: '#/components/schemas/SubBomCarryReferences' } } } },
                },
              },
            },
          },
          '400': failure('请求体不是合法的 JSON'),
          '401': UNAUTHORIZED,
          '403': failure('缺少 reviews:write 作用域，或绑定账号（登录账号）没有「BOM：人工确认」权限点'),
          '404': failure('对比记录不存在或无权访问'),
          '413': failure('请求体超过 64 KB'),
          '422': failure('请求体不合法；这一行不需要取舍（未变化的行）或不在应定的行里；记录已定稿；保留原始时旧版这一行还没有结论，或新版这一行已经有了结论；确认更改时没有候选或首选并列'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    // 对比记录的导出与按批撤销（v2.28.0）
    '/boms/compare/sessions/{id}/export': {
      get: {
        summary: '一份对比记录的 Excel 导出',
        operationId: 'exportCompareSession',
        description:
          '作用域：boms:read 与 deliveries:write（会话鉴权要求「BOM：查看」与「BOM：导出」，与应用里发起对比导出的两个权限点一致）。换版对比回「差异汇总 / 物料汇总 / 逐行差异」那份工作簿（按现在的数据现算，与页面的导出服务同一份）；两个上传文件的记录回按保存的取舍合并的结果（还有没定的差异时 422）；转换对比的记录没有 Excel 导出（422）。导出记审计',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': {
            description: 'Excel 工作簿，Content-Disposition 带文件名',
            content: { 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': { schema: { type: 'string', format: 'binary' } } },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少 boms:read 或 deliveries:write 作用域，或绑定账号（登录账号）没有「BOM：查看」/「BOM：导出」权限点'),
          '404': failure('对比记录不存在或无权访问（格式不对的 ID 也按不存在回）'),
          '422': failure('转换对比的记录没有 Excel 导出；或两个上传文件的记录还有没定的差异、引用的文件已经不在对象存储里'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/boms/compare/sessions/{id}/decisions/revoke-batch': {
      post: {
        summary: '按批次整批撤销：给挂在一个复核批次上的取舍各追加一条「撤销」，只追加、不改历史',
        operationId: 'revokeCompareDecisionBatch',
        description:
          '作用域：reviews:write（会话鉴权要求的权限点按记录的种类算：换版对比与转换对比的记录要「BOM：人工确认」（bom.review），两个上传文件的记录要「BOM：上传转化」（bom.import））。批次号是取舍上的 reviewBatchId：整批沿用（origin = carry）与批量处理（origin = batch）写出的取舍一批共用一个批次号；逐行的取舍一处一个批次号，撤单处用 DELETE /boms/compare/sessions/{id}/decisions/{decisionId}。与页面「撤销这一批」同一个语义：只撤记录、不动结论——那一批写出的结论由调用方先经复核模块重新打开。一批里没有可撤销的取舍（批次号不存在，或这一批已经撤销过）回 422。响应带撤销之后的记录与撤销了几处',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['reviewBatchId'],
                properties: { reviewBatchId: { type: 'string', maxLength: 100, description: '要撤销的那一批的复核结论批次号' } },
              },
            },
          },
        },
        responses: {
          '200': {
            description: '撤销之后的记录与撤销了几处',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { success: { type: 'boolean' }, data: { type: 'object', properties: { session: { $ref: '#/components/schemas/CompareSession' }, revokedCount: { type: 'integer' } } } } },
              },
            },
          },
          '400': failure('请求体不是合法的 JSON'),
          '401': UNAUTHORIZED,
          '403': failure(
            '缺少 reviews:write 作用域；或绑定账号（登录账号）没有记录种类对应的权限点——换版对比与转换对比的记录要「BOM：人工确认」，两个上传文件的记录要「BOM：上传转化」',
          ),
          '404': failure('对比记录不存在或无权访问'),
          '413': failure('请求体超过 64 KB'),
          '422': failure('请求体不合法（reviewBatchId 必填）；记录已定稿；或这一批里没有可撤销的取舍（批次号不存在，或这一批已经撤销过）'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/boms/compare/sessions/{id}/decisions/{decisionId}': {
      delete: {
        summary: '撤销一处取舍：追加一条「撤销」指向被撤销的那一条，不是删记录',
        operationId: 'revertCompareDecision',
        description:
          '作用域：reviews:write（会话鉴权要求 bom.review 权限）。只有这一行最新的一条取舍能撤销。逐行取舍写出的结论只属于这一行时，把这一行的结论一起重新打开；整批沿用之后补记的取舍只撤记录、不动结论（那一批里还有别的行）',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: '对比记录的 ID' },
          { name: 'decisionId', in: 'path', required: true, schema: { type: 'string' }, description: '要撤销的那一条取舍的 ID' },
        ],
        responses: {
          '200': {
            description: '撤销之后这份记录此刻的样子',
            content: { 'application/json': { schema: { type: 'object', properties: { success: { type: 'boolean' }, data: { $ref: '#/components/schemas/CompareSession' } } } } },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少 reviews:write 作用域，或绑定账号（登录账号）没有「BOM：人工确认」权限点'),
          '404': failure('对比记录不存在或无权访问；或这条取舍不在这份记录里、本身是撤销'),
          '422': failure('记录已定稿；或这一处之后已经有了新的取舍，不能撤销这一条'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/boms/compare/sessions/{id}/finalize': {
      post: {
        summary: '定稿一份对比记录：应定的都定了才成，定稿之后不再改动',
        operationId: 'finalizeCompareSession',
        description: '作用域：reviews:write（会话鉴权要求 bom.review 权限）。没有请求体',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': {
            description: '定稿后的记录',
            content: { 'application/json': { schema: { type: 'object', properties: { success: { type: 'boolean' }, data: { $ref: '#/components/schemas/CompareSession' } } } } },
          },
          '401': UNAUTHORIZED,
          '403': failure('缺少 reviews:write 作用域，或绑定账号（登录账号）没有「BOM：人工确认」权限点'),
          '404': failure('对比记录不存在或无权访问'),
          '422': failure('还有没定的行（文案里带着还差几处）；记录已经定稿'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
    '/boms/{id}/carry-over': {
      post: {
        summary: '整批沿用旧版的人工结论到新版：未变化的行逐行沿用，引用的子 BOM 一起带过去，并记进对比记录',
        operationId: 'carryOverBomReviews',
        description:
          '作用域：reviews:write（会话鉴权要求 bom.review 权限）。{id} 是新版。未变化的行（旧版有结论、新版这一行还没有）逐行沿用，同一次沿用的结论共用一个批次号；带不过去的行只计数、不沿用。沿用的行同时记进这一对版本的对比记录（没有就建）；记录建不成或记不上不影响已经沿用好的结论，这时 session 是 null',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: '新版 BOM 的 ID' }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['baseBomId'],
                properties: {
                  baseBomId: { type: 'string', description: '旧版 BOM 的 ID' },
                  includeRefdesMoved: { type: 'boolean', description: '位号移动的行（旧版有结论、新版还没有）要不要一并沿用，默认 false' },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: '沿用结果与这一对版本的对比记录',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { success: { type: 'boolean' }, data: { type: 'object', properties: { carryOver: { $ref: '#/components/schemas/CarryOverResult' }, session: { $ref: '#/components/schemas/CompareSession', nullable: true } } } },
                },
              },
            },
          },
          '400': failure('请求体不是合法的 JSON'),
          '401': UNAUTHORIZED,
          '403': failure('缺少 reviews:write 作用域，或绑定账号（登录账号）没有「BOM：人工确认」权限点'),
          '404': failure('旧版或新版 BOM 不存在或无权访问'),
          '413': failure('请求体超过 64 KB'),
          '422': failure('请求体不合法（baseBomId 必填）；两份是同一份 BOM，或不属于同一个客户；新版还没有匹配运行，或正在解析、匹配中'),
          '429': RATE_LIMITED,
          '500': INTERNAL_ERROR,
        },
      },
    },
  },
})
