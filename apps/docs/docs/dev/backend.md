---
title: 后端架构
description: 后端的总体形态与一次请求的路径、14 个业务模块与依赖规则、平台层 lib 的分工、三层接口、错误契约、认证与权限、Worker 与队列、事务与锁、审计与存储、配置启动与已知限制
sidebar_position: 1.6
---

import { AppLink } from '@site/src/components/AppLink';

本页讲后端「做了什么、怎么组织」：模块与依赖规则、平台层、接口分层、错误契约、认证与权限、队列与事务。全局分层与仓库布局见[系统架构](/dev/architecture)；集合与字段的细节见[数据模型](/dev/data-model)；每条队列的运行细节见[队列与 Worker](/dev/queues)。读者假设是第一次接触本仓库的开发者。

技术栈：Next.js 16（App Router 的 Route Handlers）、Payload CMS 3（Local API 与 `/admin` 后台）、PostgreSQL 16（`pg_trgm` 扩展）、Redis 7 + BullMQ 6、S3 兼容对象存储（自带的 Compose 文件提供 RustFS，未配置时回退本地目录）。

## 总体形态与一次请求的路径 {#request-path}

后端由两个进程组成，共用同一份代码与同一个 PostgreSQL、Redis：

- **Web 进程**（`pnpm dev` / `pnpm build && pnpm start`）：页面渲染、全部 HTTP 接口、Payload 后台。
- **Worker 进程**（`pnpm worker`，入口 `src/worker/index.ts`）：消费六条 BullMQ 队列，外加几个进程内的定时循环。耗时的解析、匹配、导出、投递都在这里做，不占 HTTP 请求。

一次写请求（以上传 BOM `POST /api/bom/import` 为例）经过：

```mermaid
flowchart TB
  client[浏览器或外部程序] --> api[路由处理函数 app/api]
  api --> authz[鉴权与权限点 lib/access]
  api --> modules[业务服务 modules 的 services]
  modules --> localapi[Payload Local API]
  localapi --> pg[(PostgreSQL)]
  api --> storage[对象存储 lib/storage]
  modules --> outbox[事务任务外箱 job-outbox]
  outbox --> redis[BullMQ on Redis]
  redis --> worker[Worker 进程 src/worker]
  worker --> modules
  worker --> pg
```

1. 路由处理函数先 `payload.auth` 取会话，再用 `can(user, 'bom.import')` 判权限点、`canAccessCustomer` 判客户范围——先判权限再解析内容，被拒的原因不随参数变化（`app/api/bom/import/route.ts`）。
2. 校验表单与文件（类型白名单、大小上限），把文件写进对象存储（`putObject`）并在文件库（`stored-files`）登记；按内容哈希查重，重复文件直接返回已有 BOM。
3. 在**同一个数据库事务**里建导入任务（`import-jobs`）、写审计（`audit-logs`）、登记外箱任务（`job-outbox`）（`runInTransaction` + `enqueueInTransaction`）。
4. 事务提交后立即把外箱任务投递到 BullMQ（`flushOutboxById`）；Redis 瞬断也没关系，Worker 每秒的中继循环会补发。
5. 接口立即返回 `status: 'queued'`；Worker 侧的 `processBomImport` 解析工作簿、建 BOM 与行、跑匹配、进复核队列，进度写回任务。

## 模块划分与依赖规则 {#modules}

业务代码按域组织在 `apps/web/src/modules/<域>/`，每个模块三件套：

- `collections/`：Payload 集合配置（字段、访问控制、钩子）。全仓库共 73 个业务集合加 1 个全局配置 `system-settings`，全部定义在各模块里（其中 6 个 `staging-*` 暂存集合由 `StagingRecords.ts` 的工厂函数生成），`src/payload.config.ts` 只做汇总。
- `services/`：领域逻辑。路由与 Worker 只做编排，业务规则都在这里。
- `index.ts`：对外的唯一入口（服务端用，带着集合配置）；有浏览器也要用的类型与纯函数的模块另有 `client.ts`（14 个模块里有 10 个）。客户端组件引用 `index.ts` 会把 Payload 拉进浏览器包，所以守护强制客户端只能引 `client.ts`。

依赖规则由架构守护用例 `src/lib/architecture.test.ts` 强制执行（`pnpm verify:fixtures` 与 CI 都会跑），没有豁免：

- lib（平台层）不得引用业务模块；`packages/core` 不得引用框架与应用。
- 引用别的业务模块只能走它的 `index.ts` / `client.ts`，不得深入内部；入口缺什么导出就在入口上补。
- 客户端组件只能引用 `client.ts`；`client.ts` 只导出纯函数与类型，从它出发在仓库里走得到的每个文件都不许引入 Node 内建模块、Payload、数据库、队列、对象存储与只在 Node 里跑的包（一行再导出就会让生产构建报「找不到模块」）。
- 业务模块与平台层不得在顶层静态引入 `payload.config`（配置会引入每一个模块，顶层引入形成初始化环；要 Payload 实例用 `lib/payload.ts` 的 `getPayloadClient`）。
- 模块入口之间不得成环；守护还会按七种顺序把各模块入口与配置真的求值一遍。
- **`platform` 与 `notify` 是叶子模块**，不引用任何业务模块：audit、媒体、站内通知被所有模块引用，通知的内容由调用方给，它们一旦反向引用很快成环。

14 个模块的总览：

| 模块 | 职责 | 集合 | 主要服务 | 对应页面与接口 | 被谁依赖 |
| --- | --- | --- | --- | --- | --- |
| `bom` | BOM 与行、状态流转与冻结、交付、合并拆分、导出模板、子 BOM 的引用（多级 BOM）、换版对比、转换对比与两个上传文件的对比、对比记录与取舍 | `bom-files`、`bom-rows`、`bom-status-transitions`、`delivery-records`、`bom-export-templates`、`compare-sessions`、`compare-decisions` | `lifecycle`、`mergeSplit`、`conversionExport`、`exportTemplateEngine`、`detail`、`versionDiff`、`subBom`、`conversionDiff`、`fileCompare`、`compareSessions` | `/bom-import`、`/bom/[id]`、`/bom/[id]/diff`、`/bom/compare`、`/bom/compare/sessions`、`/bom/merge`、`/export-templates`；`api/bom`（30 个）、`api/export-templates`、`api/deliveries` | conversion、integrations、Worker |
| `conversion` | 导入任务与暂存、文件库、后台数据导入与回滚、交付包、导入/转化配置 | `import-jobs`、`stored-files`、`bom-import-profiles`、`conversion-profiles`、6 个 `staging-*` 内部集合 | `imports/*`（规则、物料、真值、价格）、`jobs/*`（重试、回滚）、`deliveryPackages`、`legacyMigration` | `/import-jobs/[id]`、`/import-profiles`、`/conversion-profiles`；`api/import-jobs`、`api/import-profiles`、`api/conversion-profiles`、`api/stored-files` | integrations、Worker |
| `customers` | 客户与项目主数据、客户偏好 | `customers`、`projects` | `projects`、`customerCode` | `/projects`；`api/projects`、`api/customers` | 页面与路由 |
| `identity` | 账号、角色、登录加固、两步验证、单点登录、通知语言 | `users`、`roles`、`verification-tokens` | `builtInRoles`、`roleGuards`、`roleResolution`、`security`、`loginTurn`、`loginEnumerationGuard`、`notificationLocale` | `/login`、`/account/security`；`api/auth`（17 个）、`api/admin/users` | conversion（旧数据迁移） |
| `integrations` | 对外集成：Odoo 连接、异步转化、自动联动、遥测 | `integration-connections`、`external-links` | `headlessConvert`、`asyncConvert`、`autoSync`、`connectors`、`telemetry` | 后台 `/admin/integrations`；`api/v1/convert`、`api/v1/integrations` | Worker（异步回调与联动） |
| `matching` | 匹配运行与候选、匹配方案、规则试算（发布前仿真的比较）与黄金基准 | `matching-runs`、`matching-candidates`、`matching-profiles` | `simpleMatcher`、`runMatching`、`matchingPolicy`、`ruleSimulation`（两个规则版本逐行比较，仿真记录的保存与门槛在 `rules` 模块）、`benchmarkBaseline`、`ruleVersionGuard` | `/matching-runs`、`/matching-profiles`；`api/matching-runs`、`api/matching-profiles` | bom（导出标注）、conversion（回滚）、integrations、rules |
| `materials` | 物料库、参数、别名与数据治理、变更申请 | `materials`、`material-categories`、`manufacturers`、`material-parameters`、`material-aliases`、`material-change-requests` | `detail`、`governance`、`changeRequests` | `/materials`、`/materials/governance`；`api/materials`（7 个） | 页面与路由（变更申请经 notify 发通知） |
| `notify` | 站内通知与邮件出口（叶子模块） | `notifications` | `notifications`（`notifyRecipients`）、`describe`、`recipientLocale` | `/notifications`、页头铃铛；`api/notifications`（5 个） | review、materials、integrations、Worker |
| `platform` | 平台设施（叶子模块）：审计、API 密钥与用量、任务外箱、Webhook、数据维护、媒体、系统设置 | `audit-logs`、`api-keys`、`api-usage-daily`、`job-outbox`、`maintenance-runs`、`webhooks`、`webhook-deliveries`、`scheduled-reports`、`media`；全局 `system-settings` | `audit/*`、`apiKeys`、`apiUsage`、`apiUsageAlerts`、`webhooks`、`storageMaintenance`、`dataRetention` | 后台 `/admin/ops`、`/admin/integrations`、`/admin/maintenance` 与审计日志页；`api/admin`（17 个）、`api/reports` | 几乎所有业务模块与 Worker |
| `quotation` | 价格表、汇率、报价单、计价记录与批量报价；多级 BOM 按层级滚动成本；加工费与可制造性评审跟着计价走（经 processingFee 取现行库与映射） | `price-lists`、`price-items`、`exchange-rates`、`quotation-profiles`、`quotations`、`quotation-revisions`、`quotation-runs` | `pricing`、`source`、`quotations`、`build`、`revisions`、`compare`、`versionDiff`、`batch`、`exportExcel`、`exportPdf`、`exportDiff`、`priceImport`、`query`、`fees` | `/quotations`；`api/quotations`（9 个）、`api/quotation-runs` | conversion（价格数据导入） |
| `processingFee` | 加工费规则库：版本（草稿 / 现行 / 归档，发布后不可改）、可制造性检查项、加工费用代码的登记与人工映射、按 BOM 的 DFM 评审、seed:demo 的生成库 | `processing-fee-lists`、`processing-fee-code-maps` | `feeModel`（纯函数）、`library`（连库服务）、`sqlClient`（命令行导入与物料侧的 SQL 接缝） | `/processing-fees` | quotation（取现行库与映射）、页面与路由 |
| `review` | 复核队列、行结论、四眼审批、行评论、沿用 | `bom-row-reviews`、`bom-row-comments` | `decisions`、`queue`、`approval`、`carryOver`、`reminders`、`lock`、`workbenchQuery` | `/review`、`/review/[bomId]`；`api/review`、`api/bom-rows`、`api/bom-row-comments` | conversion（沿用、重试、回滚）、Worker |
| `rules` | 规则版本、分类/封装规则、正则算子、客户真值表、个人规则、发布前仿真的留档与发布门槛 | `rule-versions`、`classification-rules`、`package-rules`、`regex-patterns`、`user-regex-rules`、`truth-records`、`rule-simulations`、`rule-simulation-rows` | `versions/*`、`regex/*`（安全与性能限制）、`truth/*`、`simulations/*`（发起、执行、规则指纹、门槛判定）、`effectiveness`、`ruleLock` | 后台规则分组页面（规则版本、仿真记录、仿真逐行差异）、工作台 `/my-rules`；`api/rule-versions`、`api/rule-simulations`、`api/rules`、`api/user-regex-rules` | conversion（回滚删草稿）、matching（基准） |
| `solder` | 焊接板与焊接进度（BOM焊接）：贴装坐标、BOM 表、板框 DXF 或 ibom 导出网页拼成可交互的焊接辅助视图；解析在请求内同步做，不进队列 | `solder-boards`、`solder-progress` | `boards`、`progress`、`rows`、`parse`（导入器包的适配）、`viewerTemplate`、`demoBoard` | `/solder`、`/solder/[id]`；`api/solder`（4 个路由文件）、`/solder/[id]/viewer` | 无（只被页面、路由与 seed:demo 的演示板使用） |

模块之间的引用方向（都经对方入口；2026-12-09 按 `src/modules` 里实际的 import 统计，2026-12-19 随加工费模块更新）：`integrations → bom、conversion、matching、notify、platform`；`conversion → bom、identity、matching、platform、quotation、review、rules`；`rules → matching、platform`；`bom → matching、platform`；`materials → notify、platform`；`review → notify、platform`；`quotation → platform、processingFee`（计价取现行规则库与人工映射）；`customers`、`identity`、`matching`、`processingFee`、`solder` 只引 `platform`。没有被别的模块引用的是 `customers`、`integrations`、`materials`、`solder`——它们只被页面、路由与 Worker 使用（`solder` 还被 seed:demo 的演示板脚本使用）。

## 平台层 lib 的分工 {#lib}

`apps/web/src/lib/` 只放平台基础设施，不得引入业务模块（守护规则 R1）；业务要用的能力反着放——各模块都要用的文件库登记（`ensureStoredFileRecord`）、系统设置读取器（`readSystemSettings`）就在 lib 里，由模块调用。19 个子目录：

| 目录 | 放什么 |
| --- | --- |
| `access` | 权限点全集（`permissions.ts`）与访问策略（`policy.ts` 的 `can`、`scopeConstraint`、`allow`、`scoped`） |
| `auth` | 登录相关的辅助：入参 schema、两步验证的第二步、默认口令拦截、验证码、跳转地址白名单 |
| `backup` | 备份与恢复（清单、对象打包、pg 工具），对应 `pnpm backup` / `pnpm restore` |
| `content` | 官网内容（产品功能、解决方案、部署页文案） |
| `dashboard` | 工作台总览的统计 |
| `db` | 共享连接池（`pool.ts`）、等待型咨询锁（`advisoryLock.ts`）、BOM 任务互斥锁（`bomMutex.ts`）、批量写入的限并发（`boundedWrites.ts`） |
| `demo` | 公开试用账号的判定（锁定豁免） |
| `errors` | 接口意外错误的落库：摘要与脱敏（`summarize.ts`）、每个进程一份的额度（`budget.ts`）、写 `request_errors` 表（`record.ts`） |
| `health` | 依赖健康探测：数据库、Redis、对象存储（`/api/health` 与后台总览共用） |
| `messaging` | 邮件、短信、IM 群机器人与验证码的统一出口，提供方按 `config/messaging.json` 选，默认 mock |
| `metrics` | Prometheus 指标的采集、注册表、抓取令牌校验、Worker 心跳与任务统计 |
| `notifications` | 通知邮件的正文小片段与站内链接拼接 |
| `openapi` | 开放 API 的 OpenAPI 3.1 规范（`/api/v1/openapi.json` 输出） |
| `payload` | Payload 的平台辅助：`runInTransaction` 事务、`deleteWhere`/`listDocumentIds` 批量操作、删除前依赖守卫、六语言标签（`L()`/`N()`/`labelTranslations.ts`） |
| `queue` | 六条 BullMQ 队列的定义与连接、队列监控、事务任务外箱（`outbox.ts`） |
| `samples` | 在线演示用的示例 BOM 读取 |
| `security` | 限流（Redis 优先、进程内回退）、TOTP、OIDC 单点登录 |
| `storage` | S3 客户端与本地回退（`objectStorage.ts`）、文件库登记（`storedFiles.ts`）、存储对账的纯函数（`reconciliation.ts`） |
| `utils` | 路由的 HTTP 出口（`http.ts`、`errors.ts` 里的 `PublicError`）、分页、时间、格式化、cron 匹配 |

散文件：`env.ts`（启动校验）、`settings.ts`（系统设置读取器，进程内缓存 15 秒）、`payload.ts`（配置的懒加载入口）、`adminRoutes.ts`、`appVersion.ts`（读 `package.json` 里的版本号，诊断与接口错误记录共用）、`diagnostics.ts`、`site.ts`、`statusTone.ts`。

## 三层接口 {#api-tiers}

`src/app` 下共 212 个路由处理文件（`route.ts`），分三层：

| 层 | 数量 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| 页面用的公共 API（`src/app/api/*`） | 145 | 登录会话 + 权限点 | 工作台页面与脚本用，如 `api/bom`、`api/admin/*`、`api/auth/*` |
| 开放 API（`api/v1/*`） | 43 | API 密钥（无密钥时回退会话） | 给外部 ERP/PLM/CI 程序调用，统一入口 `authenticateV1Request`，带限流、作用域、每日转化额度；OpenAPI 规范在 `/api/v1/openapi.json` |
| Payload 自带（`(payload)/api`） | 3 | Payload 会话 | REST 聚合路由（`[...slug]`）、GraphQL 与 GraphQL 演练场；集合的 access 函数照常生效，Payload 自带的登录入口已被关闭 |
| 焊接的查看器与嵌入（`api/` 之外另有 2 个） | 2 | 会话或嵌入令牌 | `(workbench)/solder/[id]/viewer` 与 `embed/solder/[id]`，不在 `api/` 目录下 |

路由处理函数保持薄，固定形状：

1. 解析入参：JSON 体用 zod schema（75 个路由文件直接引入 zod；表单路由逐项核对）。
2. 鉴权：`payload.auth`（会话）或 `authenticateV1Request`（密钥），再 `can(user, 权限点)`；数据范围敏感的操作再过 `canAccessCustomer` 或 `scopeConstraint`。
3. 调对应业务模块的服务（经它的 `index.ts`），核对、事务、入队、审计都在服务里。
4. 成功 `jsonOk`（`{ success: true, ... }`），业务失败 `jsonError`，意外错误统一 `handleRouteError`。
5. 文案按请求语言取：服务里抛的中文原文在 `i18n/apiMessages.ts`（英文）与 `apiMessagesFour.ts`（日、法、德、韩）按原文查译文，后台路由传已算好的后台语言。

各调用方要遵守的接口规范见 [API 总览](/api/overview)；改开放 API 的做法见[开放 API 网关](/dev/open-api)。

## 错误契约 {#errors}

路由的失败统一从 `handleRouteError`（`lib/utils/http.ts`）出去，分三类：

- **公开错误**：`PublicError`（定义在 `lib/utils/errors.ts`，不依赖 Next，服务、Worker、脚本都能引）。4xx 只回文案；给了 `code` 的再带 `code`、明细与 `Retry-After`；5xx **必须给 `code`** 才回文案（上游系统不可用、队列不可用这类，管理员靠原因判断该改什么）。
- **带状态码的其余 4xx**（含 Payload 的错误）：文案按状态码回；消息含 not found 的一律 404「资源不存在」。
- **意外错误**（没有状态码，或 5xx 没给 `code`）：不回原文——原文里可能有 SQL 与内部路径。服务端生成一个追踪号记日志，调用方拿到通用文案、追踪号（响应体 `requestId`、响应头 `x-request-id`），报障时凭它在日志里找到原始错误。路由把请求对象传进来时（`handleRouteError(error, locale, request)`，路由一律要传，守护用例 `lib/errors/routeCalls.test.ts` 扫着）这一条还会**落库**：`lib/errors/record.ts` 把方法、不带查询串的路径、状态码、错误的名称 / 原因 / 代码 / 调用栈（落库前经 `redactSecrets` 抹掉口令并截断）、登录会话的账号与应用版本写进 `request_errors` 表，运维台凭追踪号查得到是哪个接口、什么时候、什么原因（见[可观测性](/dev/observability#request-errors)）。落库限时（认账号 0.4 秒、取连接 0.6 秒、写入 0.8 秒）且永不抛出：等不及就先回响应、后台接着写，写不进去只多记一行日志，不影响回响应。

不在路由里自己拼 5xx，也不另写一层 catch 改写服务抛出的错误。面向调用方的错误码清单见[开放 API 网关](/dev/open-api)。

## 认证、会话与安全 {#auth-security}

要点（细节与验证方式见[安全设计](/dev/security)）：

- **会话记在服务端**（`users_sessions`，每个会话一个 `sid`）：令牌签名里带 `sid`，登出、撤销单个会话、强制下线立即生效。Cookie `payload-token` 是 `HttpOnly; SameSite=Lax`，生产加 `Secure`；默认 8 小时，「记住我」30 天（`app/api/auth/login/route.ts` 的 `buildAuthCookie`）。
- **登录只有一个应用入口**（`api/auth` 下 17 个路由文件：密码、验证码、注册、找回、两步验证、会话管理、通知语言、OIDC 回调）。用户集合的 `guardLoginEntry` 只认应用登录接口带去的内部标记，Payload 自带的 `POST /api/users/login` 回 404。
- **登录加固**：按 IP 限流每分钟 60 次；密码连续输错 5 次锁账号 10 分钟；没注册的邮箱在限流存储里记同样的失败与锁定，两种情况走同一个出口、做同样的哈希计算（`loginEnumerationGuard`、`burnPasswordHashWork`）；同一账号的并发登录排队（`withLoginTurn`），避免会话列表互相覆盖；开了两步验证的账号密码对了还要过动态码或备用码；文档里公开的默认口令在生产环境一律拒绝。
- **带 Cookie 的请求只有来自可信来源才被认作已登录**：`Origin` 必须等于 `PAYLOAD_SERVER_URL` 生成的白名单，没有 `Origin` 时看 `Sec-Fetch-Site`（Payload 配置的 `csrf`，`src/payload.config.ts` 的 `serverURL`）。生产环境必须配置该变量。
- **后台门禁**：`src/proxy.ts` 拦 `/admin/*`，没有会话 Cookie 转到工作台登录页并带原地址；建第一个用户、找回口令几条路径公开。
- 上传的类型白名单、正则防回溯、Webhook 的 SSRF 防护、凭据不入库等，见[安全设计](/dev/security)。

## 权限点、角色与数据范围 {#permissions}

权限模型是「权限点 + 角色 + 数据范围」，全集只在一处定义：`src/lib/access/permissions.ts` 的 `permissionCatalog`，共 **44 个权限点**。判断入口只有 `lib/access/policy.ts`：集合 access、路由、页面、后台组件都调它。

按后台角色表单的分组列全（`permissionGroups`）：

| 分组 | 权限点 |
| --- | --- |
| 后台、账号与角色 | `admin.access`、`users.read`、`users.manage`、`roles.read`、`roles.manage` |
| 规则 | `rules.read`、`rules.write`、`rules.publish`、`rules.personal` |
| 导入与导出 | `jobs.read`、`jobs.retry`、`jobs.rollback`、`jobs.import`、`exports.read` |
| BOM 转化 | `bom.import`、`bom.read`、`bom.review`、`bom.reparse`、`bom.export`、`bom.lifecycle`、`runs.rerun`、`review.claim`、`review.assign`、`review.triage`、`review.note`、`review.approve` |
| 主数据 | `customers.read`、`customers.write`、`materials.read`、`materials.write`、`libraries.own`（自建与维护自己的物料库） |
| 成本与报价 | `prices.read`、`prices.manage`、`quotes.read`、`quotes.create`、`quotes.issue` |
| 文件、审计与数据维护 | `files.read`、`audit.read`、`data.maintain` |

数据范围挂在角色上，客户清单挂在账号上，共三档：`all`（全部数据）、`customers`（授权客户范围内的数据；没有客户归属的记录只看自己的）、`own`（只看本人创建或触发的）。`scopeConstraint` 把范围转成 Payload 查询条件；集合没有可用的范围字段时，受限范围一律不给看。角色缺失或已停用的账号没有权限，一律拒绝；`admin` 编码的角色在 `policy.ts` 里始终拥有全部权限，不依赖角色上存的权限集——所以它不能被削弱成把所有人锁在门外。

内置四个角色是预置数据（`modules/identity/services/builtInRoles.ts`，由迁移写入，管理员之后可调整）：

| 角色 | 编码 | 权限概要 | 数据范围 |
| --- | --- | --- | --- |
| 系统管理员 | `admin` | 全部 44 个（且始终全权） | 全部数据 |
| 物料工程师 | `engineer` | 39 个：除用户与角色管理（`users.read`、`users.manage`、`roles.manage`）、企业登录（`sso.manage`）与规则版本流转（`rules.publish`）之外的全部 | 全部数据 |
| 只读审计员 | `auditor` | 13 个查看类：`admin.access`、`roles.read`、`rules.read`、`jobs.read`、`files.read`、`audit.read`、`bom.read`、`solder.read`、`customers.read`、`materials.read`、`prices.read`、`quotes.read`、`fees.read` | 全部数据 |
| 普通用户 | `user` | 14 个：上传转化、自己范围内的查看确认导出（`bom.import`、`bom.read`、`bom.review`、`bom.reparse`、`bom.export`、`runs.rerun`、`review.claim`、`jobs.read`）、焊接板的上传与查看（`solder.read`、`solder.upload`）、`customers.read`、`materials.read`、自己的物料库（`libraries.own`）、`rules.personal` | 授权客户范围 |

改权限或新增集合时必须知道的两条：**Local API 不显式关 `overrideAccess` 就是不鉴权**，页面、路由、脚本里读数据必须带 `user`；**写账号的路由必须带上操作人**，否则有限的管理员能造出系统管理员。角色与账号的越权防护（`roleGuards`）、集合 access 的写法、审计细节都在[权限、访问控制与审计](/dev/access-control)。

## Worker 与队列 {#workers}

Worker 是独立进程（`pnpm worker`，`src/worker/index.ts`），6 个消费者对应 6 条队列，每个队列默认并发 1。每条队列保留最近 500 条完成、1000 条失败记录。任务名与处理函数：

| 队列（默认重试） | 任务名 | 处理函数 | 说明 |
| --- | --- | --- | --- |
| `import-queue`（3 次，指数退避 3 秒起） | `bom-import` | `worker/importWorker.ts` → `processBomImport` | 上传、重新解析、重试 |
| | `rule-import` / `truth-import` / `material-import` / `price-import` | `modules/conversion/services/imports/*` | 后台数据导入 |
| | `rollback-import` | `modules/conversion/services/jobs/rollback.ts` → `performRollback` | 导入回滚，不自动重试 |
| `matching-queue`（3 次，5 秒起） | `run-matching` / `rerun-matching` | `worker/matchingWorker.ts` → `processMatchingJob` | 匹配与重跑 |
| | `rule-simulation` | `worker/index.ts` → `modules/rules/services/simulations/simulation.ts` 的 `runRuleSimulation` | 发布前仿真：入队时就是 1 次，不自动重试；任务编号跟着仿真记录的 ID 走 |
| `export-queue`（2 次，5 秒起） | `export-bom-result` | `worker/exportWorker.ts` → `processExportJob` | 转化结果文件 |
| | `auto-sync-bom` | `worker/exportWorker.ts` → `processAutoSyncJob` | 转化完成后的自动联动，按 BOM 加锁 |
| `notification-queue`（3 次，3 秒起） | `review-reminders` | `worker/notificationWorker.ts` → `processReviewReminders` | 复核提醒，每小时整点（BullMQ 定时调度） |
| | `webhook-deliver` | `worker/notificationWorker.ts` → `processWebhookDeliveryJob` | 出站 Webhook 投递 |
| `quotation-queue`（默认 1 次） | `quote-batch` | `modules/quotation/services/batch.ts` → `processQuotationRun` | 批量报价，不自动重试（每份的成败记在任务结果里） |
| | `quote-export` | `modules/quotation/services/batch.ts` → `processQuotationExport` | 报价单导出（2 次） |
| `maintenance-queue`（1 次） | `maintenance-daily` | `worker/maintenanceWorker.ts` → `runScheduledMaintenance` | 每日维护，每天 03:30，启动 60 秒后补跑 |
| | `maintenance-run` | `worker/maintenanceWorker.ts` → `processMaintenanceRunJob` | 人工发起的存储对账、孤儿对象回收、保留期清理 |

Worker 进程里还有几个不走队列的定时循环：任务外箱中继（每秒补发 `pending` 外箱）、定时报表检查（每分钟）、Webhook 超时投递自愈（每分钟）、开放 API 额度提醒与用量保留期（每 30 秒）、指标心跳（每 30 秒写 Redis）。

**事务任务外箱**（`job-outbox` 集合 + `lib/queue/outbox.ts`）解决「业务写库成功、入队失败」的分裂：所有「先写业务状态再入队」的入口把外箱记录与业务记录放进**同一个 PostgreSQL 事务**，事务回滚时 Redis 里不会出现幽灵任务；提交后立即派发，失败由 Worker 每秒中继补发，BullMQ 按确定性 `jobId` 幂等去重，连续失败 10 次标 `failed` 等人工重放。任务 ID 即幂等键（上传用任务号、数据导入用文件哈希），Worker 执行开头先清理上一次尝试留下的半成品数据——重试多少次结果都一样。各任务的重试、`jobId` 规则与失败回写的三层兜底见[队列与 Worker](/dev/queues)。

## 事务、锁与并发 {#transactions}

几条约定（都在代码里落实）：

- **一组写入要作为一个整体时用 `runInTransaction`**（`lib/payload/transaction.ts`）：回调拿到的 `req` 带着 `transactionID`，逐个传给 Payload 调用就加入同一事务。业务记录、审计、外箱任务经常三个一起进事务。
- **复核队列的写入先锁 BOM 再判断再写**（`modules/review/services/lock.ts` 的 `withLockedReview`）：在一个事务里 `SELECT … FOR UPDATE OF bf` 锁住 `bom_files` 这一行，领取、分派、分诊、批量结论、进度同步、定时提醒都从这里走——并发请求排队，后到的按先提交的结果判断。事务里需要重读时把 `req`（事务 ID）传给查询，否则读到的是事务外的旧快照（行结论的「重新打开」就是这么防竞态的）。
- **同一份 BOM 的后台任务互斥**（`lib/db/bomMutex.ts`）：PostgreSQL 会话级咨询锁 `pg_try_advisory_lock`，重跑匹配、导出、回滚跨进程抢同一把锁；拿不到按各自的最长等待时间轮询，超时回 409「这份 BOM 正在执行另一个后台任务」。进程崩溃时锁由数据库自动释放。
- **短临界区用等待型咨询锁**（`lib/db/advisoryLock.ts` 的 `withAdvisoryLock`）：后到的在数据库里排队等着，适合「先读状态再写入」的一小段；它占的是 `lib/db/pool.ts` 的独立连接池（max 5），临界区必须短。长任务用 `withBomJobLock`。用它的两处：审批物料变更申请（`1094864718`）与重新计价（同一份报价单，`1094864719`）。
- **变更钩子里的临界区用事务级咨询锁**（`lib/db/advisoryLock.ts` 的 `lockInTransaction`）：锁取在请求所在的事务上，提交或回滚时由数据库自动放开；类号与键和会话级的是同一把锁。用在 `bom-rows` 的变更钩子里（`modules/bom/services/subBom.ts` 的 `guardRowSubBom`，`1094864720`，一把锁管整张子 BOM 的引用关系）：后台表单、Payload REST 与工作台都经这个钩子，设置引用时先取锁再核对，后到的保存等先来的提交之后才核对，互相引用的环在保存这一头就被拦下。请求没有事务时取不到锁，照常核对、只是不排队，并告警。同一次请求里不要再用 `withAdvisoryLock` 取同一个键：那是在另一条连接上等这一条，会永远等下去。
- **批量写入限并发**（`lib/db/boundedWrites.ts`）：Payload 连接池 20 个、取连接超时 5 秒，一条写入可能占两个连接，所以 `mapInChunks` 把同时在途的写入压到 8 条（`MAX_PARALLEL_WRITES`），一条失败就不再取新的。
- **事务里删很多文档要逐条删**（`lib/payload/bulk.ts` 的 `deleteWhere`）：同一连接上的并发查询是 `pg` 已弃用的用法；删除前的依赖守卫也要把统计放进同一事务。
- **审计写进调用方的事务**：集合钩子与 `recordAudit` 都把 `req` 传回去。不带 `req` 时审计在另一条连接上写，改操作人自己的账号时两条连接互相等锁，请求永不返回（实测挂死过）。

## 审计与存储 {#audit-storage}

**审计**（写入与脱敏的细节见[权限、访问控制与审计](/dev/access-control)）：

- 两个入口：集合的 `afterChange` / `afterDelete` 钩子（`modules/platform/services/audit/hooks.ts`，记变更前后快照）与用户触发但不经过钩子的动作显式调 `recordAudit`（上传、重试、重跑、领取分派这类）。`recordAudit` 平时只记变更后；动作本身改了某条记录的几个字段时可以带上 `beforeData`，与 `afterData` 成对（审批通过物料变更申请时这样记：物料各字段改之前与改之后的值）。
- 动作尽量语义化、可检索：规则版本的 `publish` / `archive`、人工确认的 `review_*`、账号管理的 `admin_create_user` 等在 `describeAction` 里归一；没有集中的一份动作编码清单，编码写在各调用点。
- 落在 `audit-logs` 集合（只追加：create 之外一律关闭），快照写入前经 `sanitizeAuditSnapshot` 脱敏——口令、哈希、会话、按角色补出来的字段不落审计；账号快照里的角色记编码不记 ID。
- 写入失败的口径：没开事务时只告警不影响业务；在事务里时随事务一起回滚（任务显示「已回滚」时，审计里一定有对应那条）。

**存储**：

- 出入口只有 `lib/storage/objectStorage.ts` 的 `putObject` / `getObjectBuffer` / `deleteObject` / `listRawObjects` / `deleteObjects`（标准 S3 接口）。`S3_ENDPOINT`、`S3_ACCESS_KEY_ID`、`S3_SECRET_ACCESS_KEY` 三项齐全才启用 S3，否则回退本地目录 `storage/objects/`（可用 `LOCAL_STORAGE_ROOT` 覆盖）；本地模式有路径穿越校验。
- 对象键规范 `raw/{type}/{yyyy}/{mm}/{dd}/{sha256}-{filename}`；AutoBOM 自己的对象都在 `raw/` 前缀下，存储对账与回收只看这个前缀。
- **文件库 `stored-files` 是对象与业务数据之间的唯一登记**：每个写进存储的对象登记一条记录（`storageKey` 唯一，同一天内容与文件名相同的导出会复用同一条），别的业务记录只引用文件库、不直接认对象；`/api/health` 里探测的就是这个桶。删记录的地方要先确认没有别人还在引用。
- 数据维护的存储对账、孤儿对象回收与保留期清理跑在 Worker 上，四道回收保险见[队列与 Worker](/dev/queues)。

## BOM焊接的文件与查看器 {#solder}

`solder` 模块不进队列：贴装坐标、BOM 表、板框 DXF 与 ibom 网页的解析在 `POST /api/solder/boards` 的请求里同步做完，建板成功就跳到板子页；队列与 Worker 一概不动，超大板子真出现时再改成任务。对象存储里多了两类文件，都照常在文件库登记：上传的原始文件（`sourceType: 'bom'`）与生成的 pcbdata JSON（`sourceType: 'export'`）；`solder-boards` 记录里只存指针与统计，列表与详情接口不回 pcbdata 本体，原始文件与板子数据在删板后保留（由存储对账与孤儿回收处理）。

板子视图是上游 InteractiveHtmlBom 的查看器：`apps/web/public/vendor/ibom-v2.12.0/` 下的文件取自 openscopeproject/InteractiveHtmlBom 的 `v2.12.0` 标签、一个字节未改（来历、逐文件 SHA-256 与随包的 split.js / lz-string / pep.js 许可见目录里的 `NOTICE.md`，查看器本身 MIT）。取回用 `pnpm --dir apps/web vendor:ibom`，加 `--check` 只核对已有文件与 NOTICE 一致（持续集成与本地的守护用例 `src/lib/vendorIbom.test.ts` 用同一份哈希表核对）。页面本身永远是 `modules/solder/services/viewerTemplate.ts` 的模板：注入点经 JSON 转义（`<` → `\u003c`，同时处理 U+2028/2029），用户上传的 ibom 网页只取数据、不原样回给浏览器；上游文件一个字节不改，我们的样式与桥接脚本都是模板里的静态字符串。

## 配置与启动 {#config}

- **必填项只有两个**：`PAYLOAD_SECRET` 与 `DATABASE_URL`（`lib/env.ts` 的 `assertRequiredEnv`，`payload.config.ts` 在构建配置时调用）——缺失时启动直接失败，不带空配置静默运行。可选项缺失与可疑值走降级告警：`REDIS_URL`（队列不可用）、`S3_ENDPOINT`（退本地存储）、`PAYLOAD_SECRET` 少于 16 位、生产环境没配 `PAYLOAD_SERVER_URL`、生产环境邮件/短信提供方还是 mock、用量时区不合法（回退 UTC）。全部变量见[配置项](/dev/configuration)。
- 表结构只经迁移创建与升级（76 条迁移，`pnpm migrate`）；按配置推送结构只在 `PAYLOAD_DB_PUSH=true` 且库名以 `_push` 结尾时生效。数据库要事先建好：Payload 默认的「连不上就自己建空库」被关掉了，库名写错时启动直接失败。
- 邮件、短信、IM 群机器人与验证码的提供方在 `apps/web/config/messaging.json` 里选，仓库默认全部 mock（消息记进程内发件箱，不联网）；口令与密钥只放环境变量。
- **`payload.config` 懒加载**（`lib/payload.ts`）：配置引用全部模块的集合，任何模块或平台文件在顶层引入它都会形成「模块 → 配置 → 模块」的初始化环；`getPayloadClient` 在第一次真正用到 Payload 时才 `import()` 配置并缓存，此后所有模块都已加载完。
- Web 进程启动时 `src/instrumentation.ts` 只挂 HTTP 指标采集（动态引入，不拖进 Payload 与 BullMQ）。

## 已知限制与缺口 {#limitations}

照实写，改动前先知道：

- **通知邮件不跟随界面语言**：通知类邮件与 IM 群机器人推送按接收人账号上的「通知语言」写，没有设置时是系统默认语言（中文）。`modules/notify` 的 `notifyRecipients` 收调用方给的「给定取词函数与语言之后返回邮件」的函数（`NotificationEmailRender`），查出每个接收人的语言，每种语言渲染一次再发；群机器人按这次事件涉及的语言各推一条。界面语言是浏览器里的 Cookie，Worker 发信时不知道，所以把界面切成英文并不会让邮件变成英文——要在账号安全页（或由管理员在后台的「用户」里）选通知语言。定时报表仍按报表配置上的「报表语言」写。
- **接口错误记录有三处会漏**：Payload 自带的接口（REST 与 GraphQL）出了意外错误不经 `handleRouteError`、不落库（应用自己写的路由处理函数都从统一出口出去，守护用例 `routeCalls.test.ts` 逐个文件查）；每个进程每天至多落库 1,000 条、突发的 20 条之外每 5 秒补一条，超出的只在服务端日志里；数据库取不到连接（池子满，等 0.6 秒）时这一条也只进日志。落了库的保留 90 天。排查时先在运维台按追踪号查，查不到再按追踪号翻服务端日志。
- **多实例协同靠 Redis 与数据库**：限流、登录轮转、复核提醒与每日维护的定时调度都放 Redis；定时报表每分钟的扫描另取一把数据库咨询锁，多个 Worker 同时到点只有一个进入。每个进程（Web 或 Worker）最多占 `PAYLOAD_DB_POOL_MAX`（默认 20）+ `APP_DB_POOL_MAX`（默认 5）条连接，多实例时按 `max_connections` 调整（Compose 默认 200），运维台「容量与多实例」一屏展示连接、会话与估算；Web 无状态，可横向扩实例，说明见[部署与运维 · 扩展与多实例](/deploy/production#scale)。Redis 不可用时限流退回进程内 `Map`——多实例部署时各实例各算各的，配额不共享，队列与调度也全部停摆。
- **Worker 必须单独运行**：只起 Web 时上传的任务停在「排队中」，复核提醒、每日维护、批量报价与报价导出都不推进；<AppLink to="/admin/ops">运维台</AppLink>能看到外箱的积压。
- **Payload REST 与 GraphQL 仍开放**：`(payload)/api` 下的聚合路由按集合 access 鉴权，是能力的一部分；Payload 自带的登录入口虽已关闭，`/admin` 面板本身仍是对外暴露的面（由 `proxy.ts` 门禁与会话保护）。
- **用量时区配错只告警不阻止启动**：`API_USAGE_TIMEZONE` 不是合法时区时回退 UTC，开放 API 的按天统计与每日额度会按 UTC 算自然日。
- Payload 内部集合（`payload-kv`、`payload-locked-documents`、`payload-preferences`、`payload-migrations`）建在业务集合之外，由 Payload 自管，不计入上面 60 个。
- **发布门槛是提醒，不是审批**：有「规则版本：复制合并、发布、归档」权限点的人自己就能带原因越过仿真门槛，原因写进版本记录与审计，没有第二个人把关。门槛只看匹配率下降与「有没有一份算数的仿真」，不看置信分布。
- **发布前仿真只读、有上限**：比较的是匹配这一步，不重新导入样本，规则里正则算子的改动要重新导入才看得出；一次最多比较 5,000 行，逐行差异与真值核对的行各至多留 2,000 行（见[现状与路线图](/dev/status-roadmap#gaps)）。
- **子 BOM 引用的核对只在从工作台设置时排队**：核对写在 `bom-rows` 的变更钩子里，后台表单、Payload REST 与工作台都过这一道；只有工作台那一条路把核对与写入放进同一把咨询锁。经后台或 REST 让两份 BOM 互相引用的两次保存恰好同时到达时可能两个都通过（报价时还有第二道，见[数据模型](/dev/data-model#gaps)）。

## 相关页面 {#see-also}

- [系统架构](/dev/architecture)：全局分层、运行拓扑与端到端主流程
- [数据模型](/dev/data-model)：73 个业务集合按域分组、实体关系与状态机
- [导入流水线](/dev/import-pipeline)与[导入文件的格式](/dev/import-formats)：解析与暂存的细节
- [匹配引擎](/dev/matching-engine)：匹配策略管线
- [队列与 Worker](/dev/queues)：每条任务的幂等、重试与外箱
- [开放 API 网关](/dev/open-api)与 [API 总览](/api/overview)：三层接口的调用规范
- [安全设计](/dev/security)与[权限、访问控制与审计](/dev/access-control)
- [配置项](/dev/configuration)：全部环境变量
- [生产部署](/deploy/production)：反向代理、监控与告警
