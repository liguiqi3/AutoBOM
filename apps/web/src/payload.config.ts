import { postgresAdapter } from '@payloadcms/db-postgres'
import { lexicalEditor } from '@payloadcms/richtext-lexical'
import { de } from '@payloadcms/translations/languages/de'
import { en } from '@payloadcms/translations/languages/en'
import { fr } from '@payloadcms/translations/languages/fr'
import { ja } from '@payloadcms/translations/languages/ja'
import { ko } from '@payloadcms/translations/languages/ko'
import { zh } from '@payloadcms/translations/languages/zh'
import path from 'path'
import { buildConfig } from 'payload'
import { fileURLToPath } from 'url'
import sharp from 'sharp'

import { PAYLOAD_CONNECT_TIMEOUT_MS, PAYLOAD_POOL_MAX } from '@/lib/db/pool'
import { assertRequiredEnv, schemaPushEnabled } from '@/lib/env'
import { messagingEmailAdapter } from '@/lib/messaging/payloadAdapter'

// 集合按业务域定义在 src/modules/<域>/collections，这里只做汇总
import * as bom from '@/modules/bom'
import * as conversion from '@/modules/conversion'
import * as customers from '@/modules/customers'
import * as identity from '@/modules/identity'
import * as integrations from '@/modules/integrations'
import * as matching from '@/modules/matching'
import * as materials from '@/modules/materials'
import * as notify from '@/modules/notify'
import * as platform from '@/modules/platform'
import * as processingFee from '@/modules/processingFee'
import * as quotation from '@/modules/quotation'
import * as review from '@/modules/review'
import * as rules from '@/modules/rules'
import * as solder from '@/modules/solder'

const filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(filename)

// P2-06：必需环境变量缺失时启动即失败，避免带空配置静默运行
assertRequiredEnv()

export default buildConfig({
  admin: {
    user: identity.Users.slug,
    // 自定义组件的路径相对于 src（下面写成 /components/…）；改动组件路径后要执行 pnpm generate:importmap
    importMap: {
      baseDir: path.resolve(dirname),
    },
    meta: {
      titleSuffix: '- AutoBOM',
    },
    dateFormat: 'yyyy-MM-dd HH:mm',
    components: {
      graphics: {
        Icon: '/components/admin/BrandIcon#BrandIcon',
      },
      views: {
        // 首页换成自己的总览：待办、关键数量、系统健康、最近任务与最近活动
        dashboard: {
          Component: '/components/admin/Overview#Overview',
        },
        // 基准与规则质量（蓝图阶段 4）：黄金基准闸门、最近运行质量趋势与规则有效性。键名就是路径 /admin/benchmark
        benchmark: {
          Component: '/components/admin/BenchmarkView#BenchmarkView',
          path: '/benchmark',
        },
        // 平台运维台（蓝图阶段 6）：队列与任务监控、存储用量统计与系统诊断。路径 /admin/ops
        ops: {
          Component: '/components/admin/OpsView#OpsView',
          path: '/ops',
        },
        // 开放集成台（蓝图阶段 8）：API Key 签发吊销、OpenAPI 3.1 与 Webhook 测试重放。路径 /admin/integrations
        integrations: {
          Component: '/components/admin/IntegrationsView#IntegrationsView',
          path: '/integrations',
        },
        // 数据维护（蓝图 4.10，v0.43.0）：存储对账与孤儿对象回收、运行记录的保留期、维护记录。路径 /admin/maintenance
        maintenance: {
          Component: '/components/admin/MaintenanceView#MaintenanceView',
          path: '/maintenance',
        },
      },
    },
  },
  // 后台界面语言：与工作台同样的六种（i18n/config.ts 的 LOCALES）。先看 cookie（payload-lng），没有就按浏览器的 Accept-Language，再没有用中文。
  // 集合、字段、分组的标签在 collections/ 里用 L('中文', 'English') 给出中英两种写法，日、法、德、韩按英文从 lib/payload/labelTranslations.ts 取；
  // 后台自己的组件从应用词典（src/i18n/dictionaries.ts）取词。工作台切换语言时写同一个 cookie，两边一致
  i18n: {
    fallbackLanguage: 'zh',
    supportedLanguages: { en, zh, ja, fr, de, ko },
  },
  // 顺序决定后台导航里分组与条目的顺序：转化 → 规则 → 主数据 → 组织 → 系统，最后是不在导航里显示的内部集合
  collections: [
    // 顺序决定后台导航里分组与条目的顺序：转化 → 规则 → 主数据 → 组织 → 系统，最后是不在导航里显示的内部集合
    // 转化
    bom.BomFiles,
    bom.BomRows,
    bom.BomStatusTransitions,
    bom.DeliveryRecords,
    // 对比记录与逐行的取舍（清单第 191 节）：换版对比、转换前后、两个上传的文件
    bom.CompareSessions,
    bom.CompareDecisions,
    // 焊接板与焊接进度（清单第 194 节，BOM焊接）：上传贴装坐标/BOM/板框或 ibom 网页建的焊接辅助视图
    solder.SolderBoards,
    solder.SolderProgress,
    conversion.ImportJobs,
    matching.MatchingRuns,
    matching.MatchingCandidates,
    review.BomRowReviews,
    review.BomRowComments,
    // 规则。导入配置定义客户表格怎么解析，归在转化域，在后台放在规则分组里
    rules.RuleVersions,
    rules.ClassificationRules,
    rules.PackageRules,
    rules.RegexPatterns,
    rules.UserRegexRules,
    rules.TruthRecords,
    // 发布前仿真的记录与逐行差异（清单第 139 节）
    rules.RuleSimulations,
    rules.RuleSimulationRows,
    conversion.BomImportProfiles,
    conversion.ConversionProfiles,
    bom.BomExportTemplates,
    matching.MatchingProfiles,
    // 主数据
    customers.Customers,
    customers.Projects,
    // 物料库（清单第 205 节）：物料主数据按库归属——系统库加账号自建的私有库，排在物料之前
    materials.MaterialLibraries,
    materials.MaterialLibraryMembers,
    materials.MaterialLibraryRevisions,
    materials.Materials,
    materials.MaterialCategories,
    materials.Manufacturers,
    materials.MaterialParameters,
    materials.MaterialAliases,
    materials.MaterialChangeRequests,
    // 物料使用现状与只追加的使用日志（清单第 196 节，需求 R3：物料复用率）；写入经物料模块的同步服务，后台只读
    materials.MaterialUsages,
    materials.MaterialUsageEvents,
    // 物料收藏（资料这一轮）：一人一料一条，读只有本人；入口在物料详情与检索，列表在 /account/favorites
    materials.MaterialFavorites,
    // 成本与报价（阶段 9）：价格表、汇率与客户的商务条款在后台维护；报价单在工作台的 /quotations，后台里只读
    quotation.PriceLists,
    quotation.PriceItems,
    quotation.ExchangeRates,
    quotation.QuotationProfiles,
    quotation.Quotations,
    // 计价记录（清单第 163 节）：报价单每算一次留一份快照，只追加；重新计价之后逐行对比两次计价
    quotation.QuotationRevisions,
    // 加工费规则库（清单第 197 节）：版本化的规则与「加工费用代码」的映射都在工作台的 /processing-fees 维护，后台里只读
    processingFee.ProcessingFeeLists,
    processingFee.ProcessingFeeCodeMaps,
    // 组织
    identity.Users,
    identity.Roles,
    // 企业登录提供方（产品需求 A.5 R7③）：后台配多家（OAuth 2 / OAuth 1.0a / 集合里的 OIDC）；内置的那一家在环境变量里
    identity.SsoProviders,
    // 系统
    platform.AuditLogs,
    platform.ScheduledReports,
    platform.ApiKeys,
    // 开放 API 用量（v0.41.0）：每个密钥每天一行，在 /admin/integrations 的用量面板里看
    platform.ApiUsageDaily,
    platform.Webhooks,
    platform.WebhookDeliveries,
    // 接口错误记录（清单第 141 节）：路由回 500 之前落库的一条，运维台凭追踪号查；只读
    platform.RequestErrors,
    // 每日容量快照（v2.39.0）：只读、后台导航不显示；运维台「容量与多实例」的趋势与 GET /api/admin/diagnostics 读它
    platform.SystemMetricsDaily,
    integrations.IntegrationConnections,
    integrations.ExternalLinks,
    conversion.StoredFiles,
    platform.Media,
    // 内部集合：后台导航里不显示
    identity.VerificationTokens,
    // 外部身份与账号的关联（企业登录）：写入只经身份域的服务；账号删除时的连带在用户集合的钩子里
    identity.SsoIdentities,
    conversion.StagingRuleRecords,
    conversion.StagingMaterialRecords,
    conversion.StagingTruthRecords,
    conversion.StagingCustomerRecords,
    conversion.StagingPriceRecords,
    conversion.StagingBomRows,
    // 站内通知是每个账号自己的收件箱：只在页头的铃铛与通知页里看
    notify.Notifications,
    // 批量报价任务：进度在报价单页的批量面板里看
    quotation.QuotationRuns,
    // 事务任务外箱（N6-01）：写库与入队同一事务，运维状态汇总在 /admin/ops
    platform.JobOutbox,
    // 数据维护记录（v0.43.0）：存储对账、孤儿对象回收与保留期清理的每一轮，在 /admin/maintenance 里看
    platform.MaintenanceRuns,
  ],
  globals: [platform.SystemSettings],
  editor: lexicalEditor(),
  // Payload 自己发的邮件（找回密码、账号验证、解锁、后台邀请）走应用统一的出口：提供方按 config/messaging.json 选，
  // 仓库默认是 mock（进发件箱、不联网）；选 smtp 时真的发。启动时不验证连接
  email: messagingEmailAdapter,
  secret: process.env.PAYLOAD_SECRET || '',
  // 对外访问地址：Payload REST（含 /admin）的 CORS/CSRF 来源白名单由它生成。
  // 不配置时白名单为空，跨站请求只靠会话 cookie 的 SameSite 挡住——本地开发可以不配，生产环境必须配置。
  // 变量名不带 NEXT_PUBLIC_ 前缀：带前缀的变量会在构建期被内联进产物，镜像运行时再设置就不生效了
  serverURL: process.env.PAYLOAD_SERVER_URL || undefined,
  typescript: {
    outputFile: path.resolve(dirname, 'payload-types.ts'),
  },
  db: postgresAdapter({
    idType: 'uuid',
    migrationDir: path.resolve(dirname, 'migrations'),
    // 表结构只经迁移创建与升级；按配置推送只对名字以 _push 结尾的一次性库生效（见 lib/env.ts 的 schemaPushEnabled）
    push: schemaPushEnabled(),
    // 数据库要事先建好（Compose、CI 的服务容器都已建好）。Payload 默认发现库不存在就自己建一个空库：
    // 连接串里库名写错时不会报错，开发模式下还会把表结构推进这个空库，看起来像「数据全没了」
    disableCreateDatabase: true,
    extensions: ['pg_trgm'],
    pool: {
      connectionString: process.env.DATABASE_URL || '',
      // 连接池优化：避免高频查询时排队等待。这两个值放在 lib/db/pool.ts，批量写入的并发按它来定
      max: PAYLOAD_POOL_MAX,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: PAYLOAD_CONNECT_TIMEOUT_MS,
      keepAlive: true,
    },
  }),
  sharp,
  plugins: [],
})
