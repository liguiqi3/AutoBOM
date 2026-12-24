---
title: 开放 API 使用规范（/api/v1）
description: "开放 API 的通用约定、认证与作用域、限流与额度、幂等与去重、错误格式，以及全部 /api/v1 接口的逐个说明"
sidebar_position: 11
---

本页是开放 API（`/api/v1/*`）的使用规范：先讲所有接口共用的约定，再逐个说明接口。面向把 AutoBOM 接进 ERP / PLM / MES / CI 流水线，或要写自己客户端的集成方。企业系统对接的背景与 Odoo 插件的用法见[公共 API 与企业系统集成](/api/integrations)，接口全景见 [API 总览](/api/overview)。

每一条规则都来自路由与服务代码（`apps/web/src/app/api/v1/`、`modules/platform/services/apiKeys.ts`、`apiUsage.ts`、`modules/integrations/services/`）。机器可读的规范是 **OpenAPI 3.1.0**：`GET /api/v1/openapi.json`（不需要认证，缓存 60 秒）。本页、这份规范与实现逐条核对过：每个操作声明的状态码与请求体、下面[接口一览](#index)里的成功与失败两栏，都由用例对着真实请求守住。

## 基本约定 {#conventions}

| 项 | 约定 |
| --- | --- |
| 基地址 | `https://<你的域名>/api/v1`。`PAYLOAD_SERVER_URL` 配置后，OpenAPI 的 `servers[0].url` 就是它拼上 `/api/v1` |
| 请求体 | `Content-Type: application/json`（UTF-8）；文件上传用 `multipart/form-data` |
| 标识 | 资源 ID 一律是字符串（UUID）；路径里的 `{id}` 也是 |
| 时间 | ISO 8601 的 UTC 时间，例如 `2026-12-05T16:00:00.000Z` |
| 成功 | `{ "success": true, "data": … }`；列表接口另带 `pagination: { page, limit, totalDocs, totalPages }` |
| 失败 | `{ "success": false, "message": "…", "details": {…} }`，见[错误格式](#errors) |
| 错误文案 | `message` 是给人看的（按请求的语言返回六种语言之一）。**程序判断用 HTTP 状态码与 `code`，不要解析文案** |
| 稳定契约 | 响应里 `data` 的字段是对外契约。`GET /api/v1/jobs/{id}` 里的 `stagingStats` 与 `finalStats` 是内部统计，字段会随版本变化，不要依赖 |
| 探活 | `GET /api/v1/health` 不需要认证：数据库、Redis、对象存储各 2 秒超时并行探测，全部通过回 200，否则 503，响应体带每一项通没通与原因归类（`reason`；不带驱动的原始报错，见[可观测性 › 健康检查](/dev/observability#health)）。探测代码自己出了意外时与别的接口一样回 500、带追踪号 |

## 认证 {#auth}

### 用 API 密钥 {#api-key}

在后台「开放集成台」（`/admin/integrations`，要「角色：管理」权限点）签发密钥。完整密钥只在签发的响应里出现一次，形如 `abk_live_` 加 48 位十六进制；库里只存前 16 位前缀与 SHA-256 哈希。每个请求带在其中一个请求头里：

```http
Authorization: Bearer abk_live_0123456789abcdef…
```

```http
X-API-Key: abk_live_0123456789abcdef…
```

`Authorization` 头里的值必须以 `abk_` 开头才会被当成 API 密钥（否则会被当成登录会话令牌）；`X-API-Key` 优先。密钥泄露时在集成台吊销，立即生效。

密钥**绑定一个账号**，并且可以限定客户范围：

- 作用域决定密钥能调哪些接口（见下一节）；能不能调通还取决于绑定账号有没有对应的权限点——两者取交集。
- 密钥上填了「允许的客户」时，与绑定账号的客户范围取交集，**只会收窄、不会放大**。
- 绑定账号被停用或删除后，密钥随之失效（401）。给集成用的账号建议单独建、角色只给需要的权限点。

### 用登录会话 {#session}

没有带 API 密钥时，接口接受已登录的会话 Cookie，按登录账号的权限点判断。给浏览器里的页面自己调接口用；脚本调用要同时带 `Origin` 与同站标记（做法见[认证接口](/api/auth#api-clients)）。会话鉴权每个账号每分钟 240 次，没有每日额度。

### 认证失败时的状态码 {#auth-errors}

| 状态 | `message` | 什么时候 |
| --- | --- | --- |
| 401 | `请提供有效的 API 密钥或先登录。` | 没带密钥，也没有登录会话 |
| 401 | `API 密钥无效。` | 密钥不存在或抄错了 |
| 401 | `API 密钥已吊销。` | 密钥被吊销 |
| 401 | `API 密钥已过期。` | 超过签发时设的有效期 |
| 401 | `API 密钥绑定的账号不可用或已停用。` | 绑定账号被停用或删除 |
| 403 | `该 API 密钥缺少「boms:write」作用域。` | 密钥没有这个接口要的作用域 |
| 403 | `当前账号没有「BOM：导出」权限。` | 绑定账号（或登录账号）没有对应的权限点 |
| 403 | `当前账号或 API 密钥无权访问该客户。` | 请求的客户不在密钥或账号的客户范围内 |

被拒的请求会记进这把密钥当天的「被拒绝」计数，集成台的用量面板上能看到。

## 作用域 {#scopes}

签发时至少选一个作用域。作用域与账号的权限点是对应的：密钥有某个作用域，而绑定账号没有对应权限点时，仍然是 403。

| 作用域 | 对应的权限点 | 能调的接口 |
| --- | --- | --- |
| `boms:read` | BOM：查看 | 读 BOM 列表与详情、导出结果、查任务、查用量；`persist: false` 的同步转化；Odoo 的 ECO 差异；换版对比与对比记录的列表、详情 |
| `boms:write` | BOM：上传转化 | 异步转化（JSON 与 Odoo 清单）、Excel 导入；`persist: true` 的同步转化 |
| `materials:read` | 物料：查看 | 检索物料、批量匹配推荐 |
| `libraries:read` | 物料：查看 | 列出与查看物料库（`GET /material-libraries`、`GET /material-libraries/{id}`）（v2.33.0 起）；成员清单、修订历史与导出（v2.34.0 起） |
| `libraries:write` | 物料库：自建维护 | 新建、改名与删除自己的物料库，往物料库导入物料表，管理成员与回滚修订（v2.33.0 起，成员与回滚 v2.34.0 起） |
| `customers:read` | 客户：查看 | 客户列表与客户详情（v2.33.0 起） |
| `customers:write` | 客户：维护 | 新建客户与修改客户（v2.34.0 起） |
| `projects:read` | 客户：查看 | 列出客户范围内的项目（v2.34.0 起） |
| `projects:write` | 客户：维护 | 新建项目（v2.34.0 起） |
| `materials:write` | 物料：维护 | （保留）目前没有只凭它的接口 |
| `deliveries:read` | BOM：查看 | 读交付台账 |
| `deliveries:write` | BOM：导出 | 生成交付包；一切把 BOM 内容写出 AutoBOM 的调用：一键同步、Odoo 推送、`pushBack`、Jira 建单、Confluence 发布、重试自动联动 |
| `reports:read` | BOM：查看 | 运营统计报表 |
| `reviews:write` | BOM：人工确认 | 换版对比的整批沿用结论、建对比记录、逐行取舍、撤销与定稿（v2.21.0 起）；对比取舍的按批撤销 |
| `files:write` | 数据：维护 | 文件库的删除（列出、查看与下载走 `boms:read`） |
| `webhooks:manage` | 角色：管理 | （保留）目前没有只凭它的接口 |
| `files:write` | 数据：维护 | 删除文件库里的记录（v2.28.0 起）；文件库的查看与下载走 `boms:read` |
| `solder:read` | BOM焊接：查看 | 焊接板的列表、详情与视图数据；读写自己的焊接进度；签发嵌入令牌（v2.28.0 起） |
| `solder:write` | BOM焊接：上传与删除 | 建焊接板（multipart 上传）；删除焊接板（v2.28.0 起） |
| 任意作用域 | — | `GET /api/v1/usage`、`GET /api/v1/usage/export` |

## 限流、额度与用量 {#limits}

### 每分钟限流 {#rate-limit}

- 按**密钥**计，固定窗口 60 秒。签发时填「每分钟请求数」，默认 120，可设 10 到 10,000。
- 每个响应都带 `X-RateLimit-Limit`（上限）、`X-RateLimit-Remaining`（本窗口剩余）、`X-RateLimit-Reset`（本窗口结束的 Unix 秒）；被拦下时另带 `Retry-After`（建议等待的秒数）。
- 超限回 `429`，`code` 是 `rate_limited`（见[错误格式](#errors)）。计数在 Redis 里，多实例共享；Redis 不可用时退回进程内计数。
- 「每分钟请求数」之外，一次请求里行数的上限见[大小与行数上限](#size-limits)。

### 每日转化额度 {#quota}

- 密钥可以设「每日转化额度」（1 到 1,000,000，留空不限）。五个转化接口每受理一次新的转化计一次：`POST /convert`（`persist: true` 时）、`POST /convert/async`、`POST /boms/import`、Odoo 的 `convert-bom`（`persist` 或 `pushBack` 时）与 `convert-bom/async`。
- **幂等重放与失败的请求不占额度**；名额在接口确认「这次不是重放」之后才占，所以额度用完之后重放照样拿得到既有结果。异步接口受理即计数，任务在后台后来失败不退。
- 「一天」按环境变量 `API_USAGE_TIMEZONE` 的自然日（默认 `Asia/Shanghai`）。
- 额度用完回 `429`，`code` 是 `quota_exceeded`，响应头 `Retry-After` 是距离额度重置的秒数。到了提醒阈值（默认 80% 与 100%）时密钥绑定的账号会收到站内通知与邮件。

### 查用量 {#usage}

`GET /api/v1/usage?days=7`（1 到 90 天）与 `GET /api/v1/usage/export?days=30`（CSV）：密钥鉴权看这把密钥自己的，登录后看自己名下全部密钥的。字段与 CSV 的格式见[用量统计与每日转化额度](/api/integrations#usage)。

## 幂等与去重 {#idempotency}

网络超时之后重试是常态，所以每个会创建数据的接口都规定了「重复请求会怎样」。**给每次转化一个 `Idempotency-Key` 请求头（不超过 200 个字符），超时后用同一个键重试。**

| 接口 | 去重依据 | 重复请求的响应 |
| --- | --- | --- |
| `POST /convert`（`persist: true`） | 同一客户下相同的 `Idempotency-Key`（与内容无关） | `200`，`idempotentReplay: true`，`bomFileId` 指向既有的 BOM |
| `POST /convert`（`persist: false`） | 不去重，每次现算 | — |
| `POST /convert/async` | 同一客户下相同的 `Idempotency-Key`；**或**内容完全相同（客户、`versionLabel`、行都一样，即使换了键） | `200`，`duplicate: true`，`jobId` 指向既有任务，任务已完成时另带 `bomFileId` 与 `exportUrl` |
| `POST /boms/import` | 文件内容的 SHA-256 与客户（**不看** `Idempotency-Key`，也不看 `versionLabel`） | `200`，`duplicate: true`，`bomFileId` 指向既有的 BOM |
| Odoo 的 `convert-bom` / `convert-bom/async` | 分别与上面两条同步、异步接口相同 | 同上 |
| `POST /integrations/odoo/push` | 同一连接对同一份 BOM 的追溯台账 | `200`，`action: updated`（原地更新，不新建） |
| `POST /integrations/jira/issues` | 同一连接对同一份 BOM 有没有未关闭的工单 | `200`，`action: updated`（远端工单已关闭则 `201`，`action: created`） |
| `POST /integrations/confluence/publish` | 同一连接对同一份 BOM 有没有已发布的页面 | `200`，`action: updated`（页面版本号加一） |
| `POST /boms/compare/sessions` | 同一对版本进行中的记录只有一条 | `200`，回进行中的那一条，不另建 |
| `POST /boms/{id}/carry-over` | 新版这一行已经有了结论的不再沿用 | `200`；重放时 `carriedCount` 只计还没沿用过的行，结论不重复写 |
| `POST /boms/compare/sessions/{id}/decisions` | 只追加：同一行同向的取舍再点一次只记一笔，结论不重复写 | `200` |

几点要注意：

- **想用相同的内容重新转化**（物料库或规则更新之后）：异步 JSON 接口换一个 `versionLabel`；Excel 换一个文件（哪怕只改一个单元格）——同一份文件对同一客户永远只会转化一次；或者在工作台里对结果 BOM「重跑匹配」。
- `persist: true` 的同步转化**不带** `Idempotency-Key` 时不做去重，同内容重复提交会生成多份 BOM。
- 「查重 + 建任务」按客户与去重键串行化。两个相同的请求同时到达时只受理一次；极端情况下等锁超过 5 秒会退化为不加锁，那一次可能重复受理（所以调用方自己也该用幂等键）。
- 异步任务查重时，**已完成但结果 BOM 已被回滚或删除**的任务不算重复，会重新受理。

## 大小与行数上限 {#size-limits}

| 项 | 上限 | 超出时 |
| --- | --- | --- |
| 同步转化 `POST /convert`、Odoo 的 `convert-bom` 的行数 | 500 行（固定值） | `413`，文案指向异步接口 |
| 异步转化 `POST /convert/async`、Odoo 的 `convert-bom/async` 的行数 | 10,000 行（环境变量 `ASYNC_CONVERT_MAX_ROWS`） | `413` |
| 异步接口的请求体 | 50 MB（环境变量 `BOM_UPLOAD_MAX_BYTES`） | `413` |
| Excel 上传 `POST /boms/import` 的文件 | 50 MB（同一个变量）；只认 `.xlsx`、`.xlsm` | `413` / `422` |
| 两个文件对比 `POST /boms/compare/files` 的每个文件 | 50 MB（同一个变量）；只认 `.xlsx`、`.xlsm` | `413` / `422` |
| 批量匹配 `POST /materials/match` | 一次 100 条 | `413` |
| 焊接建板 `POST /solder/boards` 的单个文件（贴装坐标、BOM、板框、ibom 网页各自算） | 10 MB | `413` |
| 焊接板的位号总数（贴装坐标建的板子；ibom 网页建的板子不做这项校验） | 20,000 个 | `413` |
| 换版对比与取舍里带请求体的四个接口（建对比记录、取舍、沿用结论、按批撤销）与签嵌入令牌 | 64 KB | `413` |
| 列表接口的 `limit` | `/boms` 与 `/materials` 最大 100；`/boms/{id}` 与 `/deliveries` 最大 200；`/boms/compare/sessions`、`/files` 与 `/solder/boards` 最大 100 | 夹到上限，不报错；`/boms/compare/sessions` 与 `/files` 超出回 `422` |

同步转化接口没有单独的请求体上限，但行数有 500 的硬上限。

## 异步任务 {#jobs}

Excel 导入与两条异步转化接口都是「受理 → 后台跑 → 取结果」：

1. **受理**：回 `202` 与 `jobId`、`statusUrl`（`/api/v1/jobs/{jobId}`）。受理时就做完可做的校验（客户、方案、模板、项目、行号），所以 `202` 之后不会再因为参数问题失败。
2. **查询**：`GET /api/v1/jobs/{jobId}`（要 `boms:read`）。`status` 的取值：`queued`（排队中）、`running`（运行中）、`completed`（已完成）、`failed`（失败）、`cancelled`（已取消）、`skipped`（已跳过）。轮询建议间隔 2 到 5 秒，并设一个总超时（SDK 默认 600 秒）。
3. **取结果**：任务完成后 `result` 与 `bomFileId` 就有值，用 `GET /api/v1/boms/{bomFileId}/export?format=json` 取标准化结果。
4. **等事件**（可选）：订阅出站 Webhook 的 `bom.import.completed` / `bom.import.failed`，就不用轮询。失败事件只在后台重试用尽之后才发。

后台任务最多自动尝试 3 次（指数退避，3 秒起）。中间几次失败时任务状态会显示 `failed`，但队列还会重试——**判断「最终失败」以收到 `bom.import.failed` 事件、或任务状态持续为 `failed` 为准**。最终失败后由有「导入任务：重试」权限的人在工作台里重试（开放 API 没有重试与取消任务的接口）。

## 错误格式 {#errors}

所有接口的错误响应是同一个形状：

```json
{
  "success": false,
  "message": "请求参数不合法",
  "details": { "fieldErrors": { "rows": ["Required"] } }
}
```

| 状态 | 什么时候 | 怎么处理 |
| --- | --- | --- |
| 400 | 异步接口、「重试自动联动」与换版对比里带请求体的三个接口、签嵌入令牌的请求体不是合法的 JSON；业务上的前置条件不满足 | 修请求，不要重试。同步接口读不出 JSON 时按「参数不合法」回 422 |
| 401 | 认证失败，见[上一节](#auth-errors)；推送与回写 Odoo 时，也可能是 Odoo 拒绝了连接的凭据 | 检查密钥；密钥泄露时吊销 |
| 403 | 缺作用域、账号没有权限点、客户不在范围内；生成交付包时，客户要求交付前审批而 BOM 还没有通过 | 按文案补作用域或权限；不要重试 |
| 404 | 客户、BOM、任务或连接不存在；**无权访问时也是 404**（不泄露资源是否存在） | 核对 ID 与客户范围 |
| 409 | 这份 BOM 正在执行另一个后台任务（只在重试自动联动时出现，等锁 15 秒超时） | 稍后重试 |
| 413 | 行数、条数或体积超过上限 | 拆分，或改用异步接口 |
| 422 | 参数校验失败（`details` 里有逐字段的错误）；引用的转化方案、匹配方案、导出模板、项目不存在或不可用；连接已停用或类型不匹配；Excel 导入的请求体不是表单、缺字段或扩展名不对；BOM 列表的 `status` 不是解析状态；Odoo 同步转化开了 `pushBack` 却没给 `connectionId`；换版对比与取舍的前置条件不满足（两份 BOM 不是同一个客户、这一行不需要取舍、记录已定稿、还有没定的行不能定稿、保留原始时旧版这一行还没有结论、按批撤销时这一批里没有可撤销的取舍）；删除仍被 BOM 或对比记录引用的文件库记录 | 修请求；`details` 里有逐字段的错误 |
| 429 | 每分钟限流（`code: rate_limited`）或每日额度用完（`code: quota_exceeded`） | 限流：等 `Retry-After` 后重试。额度：等到下个自然日或请管理员调整 |
| 502 | 外部系统（Odoo / Jira / Confluence）调用失败，或没有应答（域名解析不了、连不上、超时）；`code: upstream_error` | 原因在 `message` 里：看外部系统的状态与连接配置；可稍后重试（这些接口是幂等的） |
| 500 | 其它意外的失败；`code: internal_error` | `message` 是通用文案，带着追踪号 `requestId`（响应头 `x-request-id` 是同一个值），服务端内部的原因不回。带着追踪号联系管理员，管理员在运维台按追踪号查得到是哪个接口、什么时候、什么原因；创建类接口用幂等键重试是安全的 |

两种 `429` 带机器可读的明细，SDK 按 `code` 分辨：

```json
{ "success": false, "message": "请求过于频繁，请在 27 秒后重试。", "code": "rate_limited", "details": { "limit": 120, "windowSec": 60 } }
```

```json
{
  "success": false,
  "message": "这把 API 密钥今天的转化额度已用完，等到下个自然日恢复，或请管理员调整额度。",
  "code": "quota_exceeded",
  "details": { "limit": 100, "used": 100, "day": "2026-12-05", "timeZone": "Asia/Shanghai", "resetsAt": "2026-12-05T16:00:00.000Z", "retryAfterSec": 36000 }
}
```

`502` 与 `500` 的正文也带 `code`（`upstream_error`、`internal_error`），SDK 不按它们分支，抛通用的 `AutoBOMError`。意外的失败长这样，`requestId` 是报障时给管理员的追踪号：

```json
{ "success": false, "message": "服务处理失败，请稍后重试。如果一直失败，请把追踪号告诉管理员：A1B2C3D4E5F6", "code": "internal_error", "requestId": "A1B2C3D4E5F6" }
```

## 接口一览 {#index}

| 方法与路径 | 作用域 | 成功 | 失败 | 说明 |
| --- | --- | --- | --- | --- |
| `GET /health` | 不需要 | 200 | 503、500 | 探活 |
| `GET /openapi.json` | 不需要 | 200 | 500 | OpenAPI 3.1.0 |
| `POST /convert` | `boms:read`；`persist: true` 时 `boms:write` | 200；首次落库 201 | 401、403、404、413、422、429、500 | 结构化 JSON 同步转化 |
| `POST /convert/async` | `boms:write` | 202；重复 200 | 400、401、403、404、413、422、429、500 | 结构化 JSON 异步转化 |
| `POST /boms/import` | `boms:write` | 202；重复 200 | 401、403、404、413、422、429、500 | Excel 异步导入 |
| `GET /jobs/{id}` | `boms:read` | 200 | 401、403、404、429、500 | 任务状态与结果 |
| `POST /jobs/{id}/retry-auto-sync` | `deliveries:write` | 200 | 400、401、403、404、409、422、429、500 | 重试自动联动里失败的连接 |
| `GET /boms` | `boms:read` | 200 | 401、403、422、429、500 | BOM 列表 |
| `GET /boms/{id}` | `boms:read` | 200 | 401、403、404、422、429、500 | BOM 详情与分页的行；`layer` 按贴装层筛 |
| `GET /boms/{id}/export` | `boms:read` | 200 | 401、403、404、429、500 | 导出标准化结果 |
| `GET /boms/compare` | `boms:read` | 200 | 401、403、404、422、429、500 | 换版对比：五类差异与可以沿用结论的行 |
| `GET /boms/compare/sessions` | `boms:read` | 200 | 401、403、422、429、500 | 对比记录列表 |
| `POST /boms/compare/sessions` | `reviews:write` | 200 | 400、401、403、404、413、422、429、500 | 建对比记录（进行中的那一条已经有了就回它） |
| `GET /boms/compare/sessions/{id}` | `boms:read` | 200 | 401、403、404、429、500 | 一份对比记录 |
| `POST /boms/compare/sessions/{id}/decisions` | `reviews:write` | 200 | 400、401、403、404、413、422、429、500 | 一处取舍 |
| `DELETE /boms/compare/sessions/{id}/decisions/{decisionId}` | `reviews:write` | 200 | 401、403、404、422、429、500 | 撤销一处取舍 |
| `POST /boms/compare/sessions/{id}/finalize` | `reviews:write` | 200 | 401、403、404、422、429、500 | 定稿 |
| `POST /boms/{id}/carry-over` | `reviews:write` | 200 | 400、401、403、404、413、422、429、500 | 整批沿用旧版的结论 |
| `POST /boms/compare/files` | `boms:write`；Excel 另需 `deliveries:write` | 200 | 401、403、413、422、429、500 | 两个上传文件的直接对比（JSON 或合并后的 Excel） |
| `GET /boms/compare/sessions/{id}/export` | `boms:read` 加 `deliveries:write` | 200 | 401、403、404、422、429、500 | 对比记录的 Excel 导出 |
| `POST /boms/compare/sessions/{id}/decisions/revoke-batch` | `reviews:write` | 200 | 400、401、403、404、413、422、429、500 | 按批次整批撤销取舍 |
| `GET /files` | `boms:read` | 200 | 401、403、422、429、500 | 文件库清单（按调用者的可见范围） |
| `GET /files/{id}` | `boms:read` | 200 | 401、403、404、429、500 | 一份文件的元数据 |
| `GET /files/{id}/download` | `boms:read` | 200 | 401、403、404、429、500 | 下载原件 |
| `DELETE /files/{id}` | `files:write` | 200 | 401、403、404、422、429、500 | 删除一条文件库记录（被引用的拒绝） |
| `GET /materials` | `materials:read` | 200 | 401、403、422、429、500 | 检索物料（可给 `libraryId` 只看一个库） |
| `GET /material-libraries` | `libraries:read` | 200 | 401、403、429、500 | 可用的物料库（系统物料库与自己的私有库）；v2.33.0 起 |
| `POST /material-libraries` | `libraries:write` | 201 | 401、403、422、429、500 | 新建自己的私有物料库 |
| `GET /material-libraries/{id}` | `libraries:read` | 200 | 401、403、404、429、500 | 一个物料库 |
| `PATCH /material-libraries/{id}` | `libraries:write` | 200 | 401、403、422、429、500 | 改名或改说明 |
| `DELETE /material-libraries/{id}` | `libraries:write` | 200 | 401、403、422、429、500 | 删除自己的私有库（被引用的拒绝） |
| `POST /material-libraries/{id}/import` | `libraries:write` | 202；重复 200 | 401、403、413、422、429、500 | 往物料库导入物料表（Excel 异步，经队列与 Worker） |
| `GET /material-libraries/{id}/members` | `libraries:read` | 200 | 401、403、422、429、500 | 物料库的成员清单；v2.34.0 起 |
| `POST /material-libraries/{id}/members` | `libraries:write` | 200 | 401、403、422、429、500 | 添加成员或修改成员角色 |
| `DELETE /material-libraries/{id}/members` | `libraries:write` | 200 | 401、403、422、429、500 | 移除物料库成员 |
| `GET /material-libraries/{id}/revisions` | `libraries:read` | 200 | 401、403、422、429、500 | 物料库的修订历史（含差异摘要） |
| `POST /material-libraries/{id}/revisions` | `libraries:write` | 200 | 401、403、422、429、500 | 把物料库回滚到某个修订（写成新修订） |
| `GET /material-libraries/{id}/export` | `libraries:read` | 200 | 401、403、422、429、500 | 导出物料库为 Excel 工作簿 |
| `GET /customers` | `customers:read` | 200 | 401、403、422、429、500 | 客户列表（按客户范围） |
| `POST /customers` | `customers:write` | 201 | 401、403、422、429、500 | 新建客户 |
| `GET /customers/{id}` | `customers:read` | 200 | 401、403、404、429、500 | 一个客户 |
| `PATCH /customers/{id}` | `customers:write` | 200 | 401、403、404、422、429、500 | 修改客户 |
| `GET /projects` | `projects:read` | 200 | 401、403、429、500 | 客户范围内的项目清单 |
| `POST /projects` | `projects:write` | 201 | 401、403、422、429、500 | 新建项目 |
| `POST /materials/match` | `materials:read` | 200 | 401、403、413、422、429、500 | 批量匹配推荐 |
| `GET /materials/{id}/usage` | `materials:read` | 200 | 401、403、404、429、500 | 一只物料的使用记录（复用统计） |
| `GET /deliveries` | `deliveries:read` | 200 | 401、403、429、500 | 交付台账 |
| `POST /deliveries` | `deliveries:write` | 201 | 401、403、404、422、429、500 | 生成交付包 |
| `GET /reports/analytics` | `reports:read` | 200 | 401、403、429、500 | 运营统计报表 |
| `GET /usage`、`GET /usage/export` | 任意 | 200 | 401、429、500 | 用量报表与 CSV |
| `POST /integrations/odoo/convert-bom` | `boms:read`；`persist` 时 `boms:write`；`pushBack` 时再加 `deliveries:write` | 200 | 401、403、404、413、422、429、500、502 | Odoo 清单同步转化 |
| `POST /integrations/odoo/convert-bom/async` | `boms:write`；`pushBack` 时再加 `deliveries:write` | 202；重复 200 | 400、401、403、404、413、422、429、500 | Odoo 清单异步转化 |
| `POST /integrations/odoo/push` | `deliveries:write` | 200 | 401、403、404、422、429、500、502 | 推送已转化的 BOM 到 Odoo |
| `POST /integrations/odoo/eco-diff` | `boms:read` | 200 | 401、403、404、422、429、500 | 两版 BOM 的工程变更差异 |
| `POST /integrations/jira/issues` | `deliveries:write` | 201 新建 / 200 更新 | 401、403、404、422、429、500、502 | 为 BOM 建单或更新工单 |
| `POST /integrations/jira/webhook` | 不需要（验签） | 200 | 400、401、500 | 接收 Jira 的状态变更 |
| `POST /integrations/confluence/publish` | `deliveries:write` | 201 新建 / 200 更新 | 401、403、404、422、429、500、502 | 发布转化报告到 Confluence |
| `POST /integrations/sync-all` | `deliveries:write` | 200 | 401、403、404、422、429、500 | 一键同步到该客户的全部连接 |
| `GET /files` | `boms:read` | 200 | 401、403、422、429、500 | 文件库清单（v2.28.0 起） |
| `GET /files/{id}` | `boms:read` | 200 | 401、403、404、429、500 | 一份文件的元数据与引用状态 |
| `GET /files/{id}/download` | `boms:read` | 200 | 401、403、404、429、500 | 下载原件 |
| `DELETE /files/{id}` | `files:write` | 200 | 401、403、404、422、429、500 | 删不再被引用的文件库记录 |
| `POST /boms/compare/files` | `boms:write`；要 Excel 另需 `deliveries:write` | 200 | 401、403、413、422、429、500 | 两个上传文件的直接对比 |
| `GET /boms/compare/sessions/{id}/export` | `boms:read` + `deliveries:write` | 200 | 401、403、404、422、429、500 | 对比记录的 Excel 导出 |
| `POST /boms/compare/sessions/{id}/decisions/revoke-batch` | `reviews:write` | 200 | 400、401、403、404、413、422、429、500 | 按批次整批撤销 |
| `GET /solder/boards` | `solder:read` | 200 | 401、403、422、429、500 | 焊接板列表（v2.28.0 起） |
| `POST /solder/boards` | `solder:write` | 201 | 401、403、404、413、422、429、500 | 建焊接板（multipart 上传贴装坐标等） |
| `GET /solder/boards/{id}` | `solder:read` | 200 | 401、403、404、429、500 | 焊接板详情 |
| `DELETE /solder/boards/{id}` | `solder:write` | 200 | 401、403、404、429、500 | 删焊接板（只能删自己建的） |
| `GET /solder/boards/{id}/pcbdata` | `solder:read` | 200 | 401、403、404、429、500 | 视图数据（pcbdata） |
| `GET /solder/boards/{id}/progress` | `solder:read` | 200 | 401、403、404、429、500 | 自己的焊接进度 |
| `PUT /solder/boards/{id}/progress` | `solder:read` | 200 | 401、403、404、422、429、500 | 整行更新自己的焊接进度 |
| `POST /solder/boards/{id}/embed-token` | `solder:read` | 200 | 400、401、403、404、413、422、429、500 | 签嵌入令牌（把查看器嵌进别的系统） |

「失败」一栏是这个接口可能回的全部失败状态码，与 `openapi.json` 里每个操作声明的响应码一致。其中 401、429 与 500 是每个要认证的接口都可能回的，403 是要求了作用域的接口都可能回的；每一种在什么情况下出现，见[错误格式](#errors)与 `openapi.json` 里每个操作的说明。

## 转化与任务 {#conversion}

### `POST /convert`：结构化 JSON 同步转化 {#convert}

在请求里等匹配跑完，单次最多 500 行。`persist: false` 是无状态的实时匹配（不落库）；`persist: true` 落库并生成完整的匹配运行与候选记录，之后能在工作台里复核、导出、同步到外部系统。

```json
{
  "customerCode": "ACME",
  "versionLabel": "MAINBOARD-V4",
  "matchingProfileId": null,
  "topK": 3,
  "persist": true,
  "rows": [
    { "rowNo": 1, "refdes": "C1", "manufacturerPN": "GRM188R71C104KAALD", "customerPartNumber": "", "description": "100nF 0402", "packageRaw": "0402", "qty": 4, "externalLineId": "501" }
  ]
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `customerId` / `customerCode` | 二选一 | 客户 |
| `rows` | 是 | 1 到 500 行 |
| `persist` | 否 | 默认 `false` |
| `versionLabel` | 否 | 版本标识，最长 200；缺省 `API-BOM-<日期>` |
| `matchingProfileId` | 否 | 匹配方案；不给时按「客户的首选匹配方案（客户偏好）→ 客户默认 → 全局默认 → 系统默认」解析，与上传、重跑同一个顺序 |
| `materialLibraryId` | 否 | 在哪个物料库里找物料（物料库见[物料与物料治理接口](/api/materials#libraries)）；不给是系统库。库不存在回 `422`，当前账号用不了它回 `403` |
| `topK` | 否 | 每行返回的候选数，1 到 10，默认 3 |
| 请求头 `Idempotency-Key` | `persist: true` 时建议总是带 | 最长 200；只在 `persist: true` 时参与去重 |

行字段（全部可选，但 `manufacturerPN`、`customerPartNumber`、`description` 至少给一个，否则这一行没有可匹配的内容）：`rowNo`（正整数，同一请求里不能重复；不给的按顺序从 1 开始编号）、`refdes`、`customerPartNumber`、`manufacturerPN`、`description`、`packageRaw`、`qty`（默认 1）、`layer`、`externalLineId`（外部系统的行引用，导出结果里原样带回）。

响应 `data`：`persisted`、`idempotentReplay`、`bomFileId`（不落库时为 `null`）、`customerId`、`customerCode`、`customerName`、`versionLabel`、`ruleVersion`、`matchingProfile`、`summary`（`totalRows`、`matchedRows`、`unmatchedRows`、`matchRatePct`、`confidenceCounts`）与 `rows[]`。每一行：输入字段加 `matched`、`materialCode`、`normalizedName`、`manufacturer`、`resolvedManufacturerPN`、`resolvedPackage`、`category`、`lifecycleStatus`、`score`、`confidence`（`high` / `medium` / `low` / `unmatched`）、`unmatchedReason` 与 `candidates[]`（`rank` 起的分值、来源与依据）。幂等重放的响应里没有 `ruleVersion` 与 `matchingProfile`。

### `POST /convert/async`：结构化 JSON 异步转化 {#convert-async}

请求体是 JSON，行结构与同步接口相同，另可带整套转化方案与归属：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `customerId` / `customerCode` | 二选一 | 客户 |
| `rows` | 是 | 1 到 10,000 行；行结构与[同步接口](#convert)相同 |
| `versionLabel` | 否 | 最长 200；参与内容去重 |
| `conversionProfileId`、`matchingProfileId`、`exportTemplateId` | 否 | 整套转化方案；不存在回 422 |
| `materialLibraryId` | 否 | 对着哪个物料库匹配；不给是系统库。库不存在回 422，当前账号用不了它回 403 |
| `projectId` | 否 | 必须存在且属于该客户 |
| `carryOverFromBomId` | 否 | 换版时沿用的基准 BOM；要「人工确认」权限，且系统设置里打开了自动沿用 |
| 请求头 `Idempotency-Key` | 建议总是带 | 最长 200 |

三个可匹配字段都没有的行只进暂存、不参与匹配，行号在受理响应的 `invalidRows` 里；全部行都无效回 422。受理后由后台跑**与 Excel 上传完全相同的流水线**。

```json
{ "jobId": "…", "storedFileId": "…", "sha256": "…", "rowCount": 1200, "invalidRows": [4, 7], "maxRows": 10000, "status": "queued", "statusUrl": "/api/v1/jobs/…" }
```

### `POST /boms/import`：Excel 异步导入 {#bom-import}

`multipart/form-data`：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `file` | 是 | `.xlsx` 或 `.xlsm`，最大 50 MB |
| `customerId` / `customerCode` | 二选一 | 客户 |
| `versionLabel` | 否 | 版本标识，最长 200；不给时用原始文件名。**不参与去重** |
| `conversionProfileId`、`importProfileId`、`matchingProfileId`、`exportTemplateId`、`projectId` | 否 | 转化方案、导入配置、匹配方案、导出模板、项目 |
| `arrangement` | 否 | 导入配置的布局：`列`（默认）、`行`、`列，有合并` |
| `matchMode` | 否 | `性能优先`（默认）或 `MPN优先` |
| `needGearQuery` | 否 | `true` / `on` |

```json
{ "jobId": "…", "storedFileId": "…", "sha256": "…", "status": "queued", "statusUrl": "/api/v1/jobs/…", "exportUrlTemplate": "/api/v1/boms/{bomFileId}/export?format=odoo_json" }
```

请求体必须是 `multipart/form-data`：直接发 JSON 回 422，文案提示改用表单上传。同一份文件、同一个客户已经转化出 BOM 之后再传，回 `200` 与 `duplicate: true`、`bomFileId`、`exportUrl`、`odooExportUrl`。查重看的是已经建出来的 BOM：上一个任务还在排队时重传会再受理一个任务（`202`），它跑的时候发现同哈希的 BOM 已经在了就以失败结束，不会重复建。导入流程与导入配置的细节见 [BOM 转化接口](/api/bom#import-profiles)。

### `GET /jobs/{id}`：任务状态与结果 {#job}

```json
{
  "id": "…", "jobType": "bom_import", "status": "completed",
  "bomFileId": "…", "bomStatus": "completed",
  "inputFormat": "json", "versionLabel": "MAINBOARD-V4",
  "result": { "bomFileId": "…", "rowCount": 1200, "matchedRows": 1100, "pendingRows": 100, "conversionFileId": "…", "conversionFilename": "…" },
  "autoSync": null
}
```

`bomFileId`、`result`（完成后才有）、`inputFormat`（`excel` / `json`）、`versionLabel` 与 `autoSync`（触发过自动联动或 `pushBack` 时的摘要，否则 `null`）是对外契约；`bomStatus` 是结果 BOM 的状态（`uploaded` / `parsing` / `parsed` / `matching` / `completed` / `failed`）。任务不存在或无权查看都是 404。

### `POST /jobs/{id}/retry-auto-sync`：重试失败的自动联动 {#retry-auto-sync}

任务完成后触发的自动联动有失败的连接时，只重试失败的目标，已经成功的不重复推送。请求体可选 `{ "connectionIds": ["…"] }`（最多 50 个，只重试其中一部分）。响应 `data`：`importJobId`、`bomFileId`、`retriedCount` 与 `summary`（`status`、`total`、`succeeded`、`failed`、每个连接的结果）。只有已完成、且确实有失败记录的任务才能重试（否则 422）。

## BOM 与导出 {#boms}

### `GET /boms`：BOM 列表 {#list-boms}

查询参数：`customerId`、`status`（BOM 的解析状态：`uploaded`、`parsing`、`parsed`、`matching`、`completed`、`failed`；别的值回 422，`details` 里列出可以填的）、`page`（默认 1）、`limit`（默认 20，最大 100），按创建时间倒序。每项：`id`、`versionLabel`、`customerId`、`customerName`、`parseStatus`、`lifecycleStatus`（`active` / `delivered` / `archived`）、`rowCount`、`createdAt`。只返回密钥（或账号）客户范围内的 BOM。

### `GET /boms/{id}`：BOM 详情 {#get-bom}

`page`（默认 1）、`limit`（默认 50，最大 200）。查询参数 `layer` 按[贴装层](#bom-layer)取行。`data`：`id`、`versionLabel`、`parseStatus`、`lifecycleStatus`、`rowCount`、`createdAt` 与按行号排序的 `rows[]`（`id`、`rowNo`、`refdes`、`customerPartNumber`、`manufacturerPN`、`description`、`packageRaw`、`qty`、`currentStatus`，以及贴装层的 `layer` 与 `layerNos`）。

#### 按贴装层取行 {#bom-layer}

每一行带两个字段（v2.22.0 起）：`layer` 是行上「层」一栏的原文，`layerNos` 是归出来的层号（整数数组，从小到大；没有层是 `[]`）。层号按写法归：`Top`、顶层一类是第 1 层，`Bottom`、底层一类是第 2 层，直接写了数字的照数字（层号最多四位数），两面都有的行有两个层号；空的、写了不贴的、写的是封装形式（`SMD`、`插件`）与认不出的写法都是 `[]`。页面上按层看、分组、导出用的是同一套认法，见[BOM 详情 · 贴装层](/user-guide/bom-detail#placement-layers)。

查询参数 `layer`：填层号（`1`、`2`、`3`……）只回这一层的行，填 `none` 只回没有层的行；`page`、`limit` 与返回的 `pagination` 都按筛出来的行算。例：`GET /boms/{id}?layer=1&limit=200` 取第 1 层的元器件。给了 `layer` 却认不出（`top`、`0`、`1.5`、空串）回 422。层号不落库，是读的时候现算的：按层取行时服务端先把这份 BOM 每一行的层读出来，再筛、再分页。按层的 Excel 导出没有开放接口（页面上的「导出范围」可以）。

### `GET /boms/{id}/export`：导出标准化结果 {#export}

查询参数 `format`：

| `format` | 返回 | 用途 |
| --- | --- | --- |
| `json`（默认；不认识的值也按它） | JSON：`bomFileId`、`versionLabel`、`customerId`、`customerCode`、`customerName`、`summary`、`lines[]` | 回读自己的系统 |
| `odoo_json` | JSON：`odoo.mrp.bom.v1` 载荷——清单头、`products_to_upsert[]`（要新建或更新的产品）与 `bom_line_ids[]`（清单行） | 写进 Odoo 的 `mrp.bom` |
| `odoo_csv` | CSV 文件（UTF-8 带 BOM，Odoo 可直接导入） | 手工导入 Odoo |

`json` 的每一行：输入字段、`externalLineId`（上传时给了才有）、`matched`、`materialCode`、`normalizedName`、`manufacturer`、`resolvedManufacturerPN`、`resolvedPackage`、`category`、`lifecycleStatus`、`score`、`confidence`、`unmatchedReason`。行的结论优先取人工确认（确认候选、手工绑定），其次取最近一次匹配的首选候选；`score` 不低于 90 是 `high`、不低于 75 是 `medium`，否则 `low`。`materialCode` 是物料库的 AB 编号（`AB` 加数字，2026-12-19 起）。

## 换版对比与取舍 {#compare}

同一客户的两版 BOM（旧版与新版）先对比，再把旧版的人工结论搬到新版：未变化的行整批沿用，其余有差异的行逐行取舍，做过的取舍存成对比记录。页面上的[换版对比](/api/bom#version-compare)与[对比记录](/api/bom#compare-sessions)走的是同一套服务，这里是给脚本与集成系统用的入口（v2.21.0 起）。读要 `boms:read`，沿用、建记录、取舍、撤销与定稿要 `reviews:write`；两个上传文件的直接对比、对比记录的 Excel 导出与按批次整批撤销也有开放接口（见下面三节）。

典型的调用顺序：

1. `GET /boms/compare` 拿到报告，记下每一行的 `rowKey`。
2. `POST /boms/{id}/carry-over` 把未变化行（旧版有结论、新版这一行还没有）的结论整批沿用到新版；这一次调用同时为这一对版本建好对比记录。
3. 报告里有差异的行（新增、变更、位号移动、删除）用 `POST /boms/compare/sessions/{id}/decisions` 逐行取舍。
4. 都定了之后 `POST /boms/compare/sessions/{id}/finalize` 定稿。

### `GET /boms/compare`：换版对比 {#compare-versions}

查询参数 `baseBomId`（旧版）与 `targetBomId`（新版），两份 BOM 要属于同一个客户。只读，不建对比记录。`data`：

- `base`、`target`：两份 BOM 的概要（`id`、`versionLabel`、`customerId`、`customerName`、`projectId`、`projectName`、`parseStatus`、`rowCount`、`createdAt`）。
- `summary`：`baseRowCount`、`targetRowCount`、`unchanged`、`refdesMoved`、`changed`、`added`、`removed`、`carryEligibleUnchanged`（可以直接沿用结论的未变化行数）、`carryEligibleMoved`（给 `includeRefdesMoved` 时可以一并沿用的位号移动行数）。
- `rows[]`：每一处差异。`rowKey` 是之后取舍时指定「哪一行」用的——新版有的行是新版的行 ID，被删除的行是旧版的行 ID；`kind` 是 `unchanged`、`refdes_moved`、`changed`、`added`、`removed` 之一；`base`、`target` 是两侧的行（这一侧没有行时为 `null`），各带 `rowId`、`rowNo`、`refdes`、`customerPartNumber`、`manufacturerPN`、`description`、`packageRaw`、`qty`、`layer`、此刻的 `currentStatus` 与最近一次人工结论 `review`（`action`、选中的物料、评语、时间；没有结论时为 `null`）；`changes[]` 是变了哪些字段（`field`、`before`、`after`），`addedRefdes`、`removedRefdes` 是位号移动的行多出来与没有了的位号；`canCarryOver`、`canCarryOverIfMoved` 说这一行的结论能不能沿用；`layerNos` 是贴装层的层号（v2.22.0 起）：新旧两版里任一版把这一行写在哪些层上，从小到大——位号从顶层挪到底层的行两个层里都有，两版都没有写层是 `[]`。
- `materials`：按物料归组的两版对比（`summary` 是各种物料的条数，`entries` 每个物料一条：前后两版的用量、位号与换料）。

### `POST /boms/{id}/carry-over`：整批沿用旧版的结论 {#carry-over}

路径里的 `{id}` 是新版。请求体 `{ "baseBomId": "…", "includeRefdesMoved": false }`：`includeRefdesMoved` 省略时只沿用未变化的行，为 `true` 时位号移动的行（旧版有结论、新版还没有）也一并沿用。

未变化的行里，旧版有结论、新版这一行还没有的逐行沿用，同一次沿用的结论共用一个批次号（`batchId`）；带不过去的行只计数、不沿用。被沿用那一行在旧版上引用的子 BOM 一起带到新版的同一行：带之前逐行重新核对（子 BOM 存在、同一个客户、不成环、层数不超限），新版这一行上已经设了别的引用时不覆盖。沿用的行同时记进这一对版本的对比记录（没有就建；记不上不影响已经沿用好的结论）。

响应 `data`：`carryOver`（`batchId`、`baseBomId`、`targetBomId`、`carriedCount`、`skippedCount`、`carriedRowIds`、`carriedPairs`、`openRows`、`completedAt`、`subBomReferences`）与 `session`（这一对版本的对比记录，见下面建对比记录那一条；建不成时为 `null`）。`subBomReferences`：`carried[]` 是带到新版的引用（新版的行），`notCarried[]` 是没带过去的（旧版的行与原因 `reason`：`alreadySet` 新版这一行上已经设了别的引用、`locked` 新版已冻结、已交付或已归档、`missing` 子 BOM 已不存在、`customer` 不是同一个客户的 BOM、`cycle` 带过去会成环、`tooDeep` 层数会超限），`failed` 为 `true` 表示带引用那一步出了意外——结论已经沿用好了，引用要在新版上手工设置，原因在服务器日志里。

新版还没有匹配运行，或正在解析、匹配中时回 422。

### `GET /boms/compare/sessions`：对比记录列表 {#list-compare-sessions}

查询参数：`page`（默认 1）、`limit`（默认 20，最大 100）、`kind`（`version`、`conversion`、`files`）、`status`（`open`、`finalized`）、`baseBomId`、`targetBomId`（只列这一份 BOM 作为旧版或新版的记录）。按创建时间倒序，只列当前调用者数据范围内的。`data[]` 每项：`id`、`title`、`kind`、`status`、`createdAt`、`createdByName`、`finalizedAt`、`toDecide`、`decided`、`customerId`、`customerName`、`baseBomId`、`targetBomId`、`bomFileId`；另有 `pagination`。

### `POST /boms/compare/sessions`：建对比记录 {#create-compare-session}

请求体 `{ "baseBomId": "…", "targetBomId": "…" }`。同一对版本进行中的记录只有一条：已经有了就回那一条，不另建。响应 `data`：`session`（记录）与 `report`（此刻的对比报告，行上带 `rowKey`，与 `GET /boms/compare` 相同）。

`session`：`id`、`title`、`kind`、`status`（`open` / `finalized`）、`createdAt`、`createdByName`、`finalizedAt`、`finalizedByName`、`customerId`、`customerName`、`baseBomId`、`targetBomId`、`bomFileId`、`summary`（建立记录时的汇总数字）、`keys`（此刻应定的行）、`toDecide`、`decided`、`openRows`、`stale`（记录建立之后行或匹配运行变过）、`missing`（引用的 BOM 已经不在，只能看）、`canDecide`、`decisions`（每一行最新的一条取舍，键是行标识）与 `history`（全部取舍，新的在前）。每一条取舍：`id`、`rowKey`、`rowKind`、`choice`（`keep` / `accept` / `revert`）、`origin`（`manual` 逐行取舍、`carry` 整批沿用之后补记、`batch` 批量处理）、`comment`、`reviewBatchId` 与 `reviewAction`（这一处取舍写出的复核结论；没有写结论时为空串）、`createdByName`、`createdAt`、`reverts`（撤销时指向被撤销的那一条）。

### `GET /boms/compare/sessions/{id}`：一份对比记录 {#get-compare-session}

换版对比按现在的数据重算、套上保存的取舍；记录建立之后行或匹配运行变过时 `stale` 为 `true`（能看，取舍以现在的数据为准）。不存在或无权访问回 404。

### `POST /boms/compare/sessions/{id}/decisions`：一处取舍 {#compare-decision}

请求体 `{ "rowKey": "…", "choice": "keep", "comment": "…" }`（`comment` 最长 1000）。取舍落在报告里哪一行上：

| 这一行 | `keep`（保留原始） | `accept`（确认更改） |
| --- | --- | --- |
| 未变化的行 | 不需要取舍（回 422） | 不需要取舍（回 422） |
| 位号移动、变更的行 | 沿用旧版这一行的结论；旧版这一行引用的子 BOM 一起带过来 | 新版这一行按新的来：已经有人工结论只记一笔；否则确认它排第一的候选（可以传 `candidateId` 指定；并列的、没有候选的回 422） |
| 新增的行 | 新版里不要这一行（按忽略处理） | 同上 |
| 删除的行 | 只记一笔 | 只记一笔 |

取舍经人工确认的入口写结论（与复核页上做的是同一件事，审计里查得到），取舍记录上带着结论的批次号；只追加，改主意是再记一条。响应 `data` 是取舍之后这份记录此刻的样子；「保留原始」沿用了旧版结论、而旧版这一行引用着子 BOM 时，另带 `subBomReferences`（与整批沿用那一条相同）。

### `DELETE /boms/compare/sessions/{id}/decisions/{decisionId}`：撤销一处取舍 {#compare-revert}

不是删记录：追加一条「撤销」指向被撤销的那一条。只有这一行最新的一条取舍能撤销（之后已经有了新的取舍时回 422），记录已定稿也不能撤销。逐行取舍写出的结论只属于这一行时，把这一行的结论一起重新打开；整批沿用之后补记的取舍只撤记录、不动结论（那一批里还有别的行）。响应 `data` 是撤销之后这份记录此刻的样子。

### `POST /boms/compare/sessions/{id}/finalize`：定稿 {#compare-finalize}

没有请求体。应定的行都定了才成，没定完回 422（文案里带着还差几处）；定稿之后这份记录不再改动，同一对版本可以再记一份。

### `POST /boms/compare/files`：两个上传文件的直接对比 {#compare-files}

`multipart/form-data`：`left`（旧 / 原始）与 `right`（新 / 转换后）两个 Excel（`.xlsx` / `.xlsm`，每个不超过 50 MB，超限回 413）。默认回逐行结果的 JSON，结构与应用接口回的一致：`left` / `right` 的元信息加 `diff`，统计在 `diff.summary`，每条差异的键 `target.rowId` 或 `base.rowId`（取舍时用它）；某一侧不像 BOM、没有可对比的数据行或打不开时回 422，`details.side` 说明是哪一侧。`save=1` 时另建一条对比记录（两个文件存进对象存储并登记进[文件库](#files)，结果与之后的取舍都保存），响应里带 `sessionId` 与 `session`，之后在上面几节的记录接口里继续取舍、导出与撤销。

要 Excel 时查询参数 `format=xlsx`（或 Accept 头带表格 MIME；此时另需 `deliveries:write`），请求体再带 `decisions`——JSON 字符串，对象，键是差异的行标识，值只有 `base`（保留左侧）/ `target`（采用右侧）；还有没定的差异时回 422。请求体不是表单、缺 `left` / `right`、扩展名不对或文件为空都回 422。

### `GET /boms/compare/sessions/{id}/export`：对比记录的 Excel 导出 {#compare-export}

要 `boms:read` 与 `deliveries:write`（与应用里发起对比导出的两个权限点一致），导出记审计。换版对比回「差异汇总 / 物料汇总 / 逐行差异」那份工作簿（按现在的数据现算，与页面的导出服务同一份）；两个上传文件的记录回按保存的取舍合并的结果——还有没定的差异、或引用的文件已经不在对象存储里时回 422；转换对比的记录没有 Excel 导出（422）。

### `POST /boms/compare/sessions/{id}/decisions/revoke-batch`：按批次整批撤销 {#compare-revoke-batch}

请求体 `{ "reviewBatchId": "…" }`。批次号是取舍上的 `reviewBatchId`：整批沿用（`carry`）与批量处理（`batch`）写出的取舍一批共用一个；逐行的取舍一处一个批次号，撤单处用[撤销一处取舍](#compare-revert)那个接口。与页面「撤销这一批」同一个语义：给这一批的取舍各追加一条「撤销」，只追加、不改历史、不动结论——那一批写出的复核结论由调用方先经复核模块重新打开。一批里没有可撤销的取舍（批次号不存在，或这一批已经撤销过）回 422。响应 `data`：撤销之后的记录与 `revokedCount`（撤销了几处）。

作用域是 `reviews:write`；注意会话鉴权要求的权限点按记录的种类算：换版对比与转换对比的记录要「BOM：人工确认」，两个上传文件的记录要「BOM：上传转化」——一把只有 `reviews:write`、绑定账号又没有「BOM：上传转化」权限点的密钥，撤两个上传文件记录的批次会拿到点名「BOM：上传转化」的 403。

## 文件库 {#files}

文件库（`stored-files`）是 BOM 原件与对比上传文件在对象存储里的登记处。这里的四个接口只看两类文件：BOM 的原始文件（含自己上传了还没有 BOM 引用的）与两个上传文件的对比记录里的左右文件；转化结果与各类导出文件不在这里（它们经[任务](#jobs)与[导出](#export)接口取）。可见范围三条路，任一满足即能看到：这份文件是这个密钥所属账号自己上传的、是按数据范围看得见的某份 BOM 的原始文件、或是看得见的对比记录里的文件；看不见的一律 404（不透露存在性）。`kind` 是 `bom` / `compare`，按调用者看得见的引用算。

### `GET /files`：文件库清单 {#list-files}

查询参数：`kind`（`bom` / `compare`）、`customerId`（只看这个客户的 BOM 文件；对比上传的文件不挂客户，筛不到）、`from` / `to`（入库时间，含边界）、`q`（按文件名包含匹配，最长 200）、`page`（默认 1）、`limit`（默认 20，最大 100，超出回 422）。按入库时间新的在前，每项带：编号、种类 `kind`、文件名、类型、大小、SHA-256、客户（对比上传的文件为空）、上传时间、`uploadedBySelf`（是不是调用者自己上传的）、引用它的记录（哪份 BOM、哪条对比记录）与引用状态 `status`（`referenced` 仍被引用着，删除会被拒绝；`unreferenced` 可以删）。

### `GET /files/{id}`：一份文件的元数据 {#get-file}

路径参数是文件库记录的编号，不存在与看不见同样回 404。响应 `data` 与清单里每一项同形状，引用它的 BOM 与对比记录带各自的编号。

### `GET /files/{id}/download`：下载原件 {#download-file}

先按同一条可见范围判，再从对象存储取回内容。响应头 `Content-Disposition` 带原始文件名（UTF-8），`Content-Type` 用登记的 MIME，正文是原件字节。对象已经不在（存储被清理过，记录还在）时回 404 与一句读得懂的说明（提示做一次存储对账）。下载记审计。

### `DELETE /files/{id}`：删除一条文件库记录 {#delete-file}

要 `files:write` 作用域（会话鉴权要求「数据：维护」权限点，与应用里删文件库的权限一致）。删除的规矩与应用一致：仍被 BOM 或对比记录引用的拒绝（422，原因里带是哪一类记录与条数），保证追溯；只有不再被引用的才能删。删掉的是文件库记录，对象留在存储里，由数据维护的存储对账与孤儿清理回收。成功记审计；删掉之后再删同一个编号是 404。
## BOM 焊接 {#solder}

焊接辅助视图（上传贴装坐标与可选的 BOM 表、板框，或别人用 InteractiveHtmlBom 导出的网页，得到一块可点选、可记进度的板子）经开放接口开放（v2.28.0 起）：建板子、读元数据与视图数据、读写自己的焊接进度、删板子，以及签发把查看器嵌进别的系统的短期令牌。读与进度、取令牌要 `solder:read`，建板与删除要 `solder:write`；请求与响应的字段名与工作台页面用的接口一致（成功包在 `{ success: true, data }` 里）。

典型的调用顺序：`POST /solder/boards` 建板子 → `GET /solder/boards/{id}` 看统计与位号清单 → `PUT /solder/boards/{id}/progress` 记进度 → 要嵌页面时 `POST /solder/boards/{id}/embed-token` 取令牌。

### `POST /solder/boards`：建焊接板 {#create-solder-board}

`multipart/form-data`：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `placements` | 是（给了 `ibomHtml` 时可省） | 贴装坐标，可重复多个字段上传多份（顶面一份、底面可选一份）：KiCad / Altium 等导出的 CSV / TXT，表头认 `Designator` 与 X、Y 列 |
| `bom` | 否 | 焊接 BOM（`.csv` / `.txt` / `.xlsx`），行里要有位号列 |
| `outline` | 否 | 板框（ASCII DXF） |
| `ibomHtml` | 否 | 别人用 InteractiveHtmlBom 导出的网页（给了它就不看贴装坐标；导出时不能开压缩） |
| `title` | 否 | 标题；不给时按贴装文件名（ibom 来源按页面标题） |
| `customerId` | 否 | 归属客户；不在密钥（账号）的客户范围内回 403，客户不存在回 404。不给时板子只有建立人自己看得到 |

限制与页面相同：单个文件 10 MB（`413`）；贴装坐标建的板子位号总数 20,000（`413`，ibom 网页建的板子不做这项校验）。解析在请求里做完：贴装文件认不出、里面没有位号、板子上既没有元器件也没有板框，都回 422 并带读得懂的原因。建立人是密钥所属的账号；建好的板子回 `201` 与 `{ "id": "…" }`。

### `GET /solder/boards`：焊接板列表 {#list-solder-boards}

查询参数：`q`（按标题包含匹配，最长 200）、`page`（默认 1）、`limit`（默认 20，最大 100），新的在前。只列当前调用者数据范围内的板子。每项：`id`、`title`、`source`（`pick-place+bom` / `pick-place` / `ibom`）、`createdAt`、`customerId` / `customerName`、`components`、`top`、`bottom`、`groups`、`createdBy`。另有 `pagination`。

### `GET /solder/boards/{id}`：焊接板详情 {#get-solder-board}

`data.board`：`id`、`title`、`source`、`createdAt`、`customerId` / `customerName`，另带 `stats`（`components`、`top`、`bottom`、`groups`、`withPads`——列表概要里的元器件数等在这里）、`bbox`（板框，毫米）、`rows[]`（左表的 BOM 行：`key`、`value`、`footprint`、`refs[]`、`qty`、`layer`（`F` / `B`）、`ids[]`（查看器高亮用的下标）与 BOM 独有位号的 `virtual` 说明行）、`refs[]`（全部位号）、`doneRefs[]`（调用方自己已焊的位号）与 `warnings[]`（上传与解析时的提示）。不含 pcbdata 本体（走[下面](#get-solder-pcbdata)那条）。看不见的板子按 404 回。

### `GET /solder/boards/{id}/pcbdata`：视图数据 {#get-solder-pcbdata}

查看器吃的整套 JSON（结构与 InteractiveHtmlBom 的 pcbdata 一致，另带固定列序的 `bom.fields`）：自己画图或接别的查看器用。响应不缓存。pcbdata 文件已经不在存储里（被回收过）时回 404，`code` 是 `solder_pcbdata_missing`。

### `GET / PUT /solder/boards/{id}/progress`：焊接进度 {#solder-progress}

进度一行一个人一块板：`done` 是调用方（密钥所属账号）自己已焊的位号数组，别人的进度看不到。GET 回 `{ "done": ["R1", …] }`；PUT 的形状与页面用的接口相同——`done` 整个数组覆盖，回滚单个位号就是把它从数组里去掉（进度不是业务凭证，不追加历史）。提交上来的位号先按板子的位号清单取交集再存：不认识的、重复的丢掉，回保存后的清单。读与写都要 `solder:read`。

### `DELETE /solder/boards/{id}`：删焊接板 {#delete-solder-board}

只能删自己建立的板子（数据范围「全部」的角色例外，与应用里删除焊接板同一条归属判断）；不是自己建立的 403。板子与它名下的全部进度一起删；原始文件与 pcbdata 的对象留在存储里，由数据维护的存储对账与孤儿清理回收。删除记审计。

### `POST /solder/boards/{id}/embed-token`：签嵌入令牌 {#solder-embed-token}

给一块板子签一枚短期的嵌入令牌，把查看器（只有查看器、没有工作台外壳的一页）嵌进别的系统。请求体可选 `{ "hours": 24 }`（1 到 168，不给时默认 12 小时，超过 168 按 7 天夹住）；回 `{ "token": "…", "url": "…", "expiresAt": "…" }`：`token` 是绑定这块板子 ID 与签发账号的签名串（HMAC，不落库、不放回读）；`url` 是嵌入页地址 `/embed/solder/{id}?token=…`（配了 `PAYLOAD_SERVER_URL` 时是绝对地址）；`expiresAt` 是到期时刻。令牌签出后没有单独的撤销手段：让它失效只有等它过期、停用签发账号或拿掉它的查看权限，或轮换应用的密钥（全部令牌一起失效），所以拿不准就取短一点的 `hours`。

别的系统用 iframe 嵌 `url`：嵌入页带 `noindex`、不发 referrer，允许被别的源嵌。没有登录态的浏览器凭有效令牌打开嵌入页；令牌无效或过期、板子已经删了、签发账号停用或失去了查看权限，都按 404 回（不透露板子在不在）。嵌入页里写进度（`/api/solder/boards/{id}/progress?token=…`）照令牌绑定的账号记，与登录账号写进度同一条口径。签发前按板子的可见范围核对：看不见的板子按 404 回。

对嵌入方还有一点要知道：查看器与父页面之间的高亮联动消息只在本源之间收发——把嵌入页嵌到别的域名下时，父页面收不到查看器的点击、也驱动不了查看器的高亮（查看器的数据也因此不会外发给别的源）。

## 物料 {#materials}

### `GET /materials`：检索物料 {#list-materials}

查询参数：`q`（对物料编码、标准化名称、制造商料号、品牌做包含匹配）、`category`（精确）、`page`（默认 1）、`limit`（默认 20，最大 100），按物料编码排序。每项：`id`、`materialCode`、`normalizedName`、`category`、`manufacturer`、`manufacturerPN`、`defaultPackage`、`lifecycleStatus`、`isActive`。

2026-12-24 起（v2.33.0）：查询参数另可给 `libraryId`（只列这个物料库里的物料；用不了 403、不存在 422），每项多一个 `libraryId`（物料所属的物料库）。

这里的 `materialCode` 与[批量匹配推荐](#match-materials)候选里的 `materialCode` 都是物料库的 AB 编号（`AB` 加数字，2026-12-19 起）；换号之前的原编号是物料记录的内部字段（`legacyCode`），不出现在开放接口的返回里。

### `POST /materials/match`：批量匹配推荐 {#match-materials}

给 EDA / PLM 的物料申请表单用：按料号、描述、封装实时检索候选，不落库。

```json
{ "topK": 3, "items": [{ "refdes": "R1", "manufacturerPN": "RC0402FR-0710KL", "description": "10K 1%", "packageRaw": "0402" }] }
```

`items` 1 到 100 条，每条的可选字段是 `refdes`、`manufacturerPN`、`customerPartNumber`、`description`、`packageRaw`；`topK` 1 到 10。请求体另有可选的 `materialLibraryId`：在哪个物料库里找物料（物料库见[物料与物料治理接口](/api/materials#libraries)），不给是系统库；库不存在回 `422`，当前账号用不了它回 `403`。响应 `data[]`：`index`、`input`、`unmatchedReason` 与 `candidates[]`（`rank`、`materialId`、`materialCode`、`manufacturer`、`manufacturerPN`、`package`、`category`、`lifecycleStatus`、`score`、`confidence`、`matchSource`、`reasonSummary`）。

### `GET /materials/{id}/usage`：一只物料的使用记录 {#material-usage}

复用统计的数据源：一行人工结论确认了一只料，「这份 BOM 用了这只料」。查询参数 `page`（默认 1）、`limit`（默认 20，最大 100），按发生时间倒序。

响应 `data` 是使用汇总：`bomCount`（用过它的 BOM 份数，即复用次数）、`projectCount`（客户 + 项目名去重的项目数）、`firstUsedAt`、`lastUsedAt`；`items[]` 每一条是一次使用或撤销：`kind`（`add` 记一次使用、`remove` 行被重新打开或换了料）、`source`（`sync` 定时同步推导、`backfill` 首次全量回填、`mock` 演示数据）、`projectName`、`customerName`、`bomFileId`、`bomLabel`、`quantity`、`refdesCount`、`occurredAt`（结论写出或撤销的时刻）。物料不存在回 404。

## 物料库与客户 {#libraries-endpoints}

物料库的界面、概念与权限见[物料与物料治理接口](/api/materials#libraries)。这里的接口让外部系统维护自己的物料库（含成员共享、修订历史与回滚、导出），读写客户与项目；都要先有对应的作用域（见[作用域](#scopes)），密钥绑定账号也要有对应的权限点，再按库与客户范围的归属核对。每个私有库属于建它的账号，可以按成员共享（viewer 只读、importer 可导入与回滚、manager 还可改名与管理成员）；读不到的库 `GET` 回 404、`PATCH` / `DELETE` 回 422 或 403。物料库的读接口（列表、详情、成员、修订、导出）用 `libraries:read` 作用域（对应「物料：查看」），维护自己的库、管理成员与回滚修订用 `libraries:write`（对应「物料库：自建维护」）。

### `GET /material-libraries`：可用的物料库 {#list-material-libraries}

返回系统物料库加上自己的私有库（数据范围是「全部」的账号是所有库），系统库在前、私有库按最近改动在前。`data` 每项：

```json
{ "id": "…", "name": "系统物料库", "description": "", "kind": "system", "revision": 1, "materialCount": 837, "updatedAt": "2026-12-24T03:00:00.000Z" }
```

`kind` 是 `system` 或 `private`；`revision` 每成功导入一次加一；`materialCount` 是库里的物料数。

### `POST /material-libraries`：新建自己的私有物料库 {#create-material-library}

请求体：`name`（必填，1–60 个字符，同一个账号下不能同名）与 `description`（可选，不超过 500 个字符）。回 201 与建好的库（`revision` 为 1、`materialCount` 为 0）。每个账号最多 20 个库，超出回 422。

### `GET /material-libraries/{id}`：一个物料库 {#get-material-library}

回一个库的当前信息；不存在或不在可读范围内的库回 404（不说明它在不在）。

### `PATCH /material-libraries/{id}`：改名或改说明 {#update-material-library}

请求体可给 `name`、`description`（没带的字段不动）。物料库不存在按 422 回，无权改是 403，同名或名称过长是 422；系统物料库只有数据范围是「全部」且有「物料：维护」的账号改得动。

### `DELETE /material-libraries/{id}`：删除自己的私有库 {#delete-material-library}

连同库里的物料、参数与别名一起删，回 `{ id, name, materials }`（删掉的物料数）。系统物料库不能删（422）；库里的物料仍被匹配候选、复核结论、物料使用、价格、报价、真值记录或变更申请引用时不能删（422）——这时只能改名，或另建一个库导入。

### `POST /material-libraries/{id}/import`：往物料库导入物料表 {#import-material-library}

`multipart/form-data`，字段 `file`（`.xlsx` / `.xlsm`，至少要有物料编码与物料名称两列）。走与应用里同一套导入任务（队列与 Worker）：同一个库按物料编码更新、修订号加一；私有库保留工作簿自己的物料编码，系统物料库换成 AB 编号。回 202 与 `{ jobId, storedFileId, status, duplicate }`，用 `GET /jobs/{jobId}` 轮询进度与结果；同一个文件在队列保留期内重复提交回 200（`duplicate: true`）与上一次的任务。只有「物料库：自建维护」的账号只能导自己的私有库；有「数据导入」权限的账号（管理员、物料工程师）可以导任意库。文件超过上限回 413。

### `GET /customers`：客户列表 {#list-customers}

按这把密钥（账号）的客户范围列出客户，按名称排序。查询参数 `q`（按名称、编码或别名包含匹配）、`page`、`limit`。`data` 每项：

```json
{ "id": "…", "name": "ExampleWorks", "code": "DEMO-EXAMPLEWORKS", "status": "active", "aliases": [], "updatedAt": "2026-12-24T03:00:00.000Z" }
```

### `POST /material-libraries/{id}/members`：添加成员或修改角色 {#set-material-library-member}

作用域 `libraries:write`。请求体：`role`（必填，`viewer` / `importer` / `manager`）与 `email`（按邮箱或用户名认人）或 `userId`（按账号 ID 认人）至少给一个。同一个人只有一个角色，已有成员就改角色；回 200 与 `{ userId, email, username, role, addedAt }`。只有建立人、manager 成员或数据范围是「全部」且有「物料：维护」的账号能管成员；系统物料库不共享（422）；不能加建立人、停用或找不到的账号，每个库最多 50 个成员（都是 422）。移出后用 `DELETE /material-libraries/{id}/members`（请求体 `{ userId }`），移出后这个账号立即不能再读这个库、不能再用它匹配。

### `GET /material-libraries/{id}/revisions`：修订历史 {#list-material-library-revisions}

作用域 `libraries:read`。从新到旧列出每次导入与每次回滚：`revision`、`kind`（`import` / `restore`）、`restoredFrom`、`sourceHash`、`sourceFilename`、`summary`（`total`、`added`、`changed`、`unchanged`、`removed`，被停用的 `deactivated`，示例编码 `changes.added` / `changes.changed` / `changes.removed`，最多各 100 条，超出时 `truncated: true`）、`createdByLabel` 与 `createdAt`。快照正文不下发。

### `POST /material-libraries/{id}/revisions`：回滚到某个修订 {#restore-material-library-revision}

作用域 `libraries:write`。请求体 `{ revision }`：把库里的物料、参数与别名恢复成那一版的样子，写成新的一个修订（修订号加一、`kind` 为 `restore`、`restoredFrom` 为目标修订），不删历史；回 `{ revision, restoredFrom, summary }`。最新那一版多出来的物料，没有被匹配候选、复核结论、使用记录、价格、报价、真值记录或变更申请引用的删掉，仍被引用的停用（反激活、生命周期置为 `eol`，计入 `summary.deactivated`）。只有建立人、importer / manager 成员、或数据范围是「全部」的账号（系统库要「物料：维护」）能回滚；已经是当前修订、没有这个修订回 422。

### `GET /material-libraries/{id}/export`：导出物料库 {#export-material-library}

作用域 `libraries:read`。回一个 `.xlsx` 附件（`Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`），列与导入用的物料表一致，可以再导回同一个库。

### `POST /customers`：新建客户 {#create-customer}

作用域 `customers:write`（对应「客户：维护」权限点）。请求体：`name`（必填）、`code`（可选，不给按名称生成）、`status`（`active` / `inactive`，默认 `active`）、`aliases`（字符串数组）、`contactInfo`（对象）、`notes`。回 201 与建好的客户。客户名与已有客户不区分大小写地重复、或客户编码重复回 422。

### `PATCH /customers/{id}`：修改客户 {#update-customer}

作用域 `customers:write`。请求体字段同新建（全部可选，没带的字段不动）；只改客户范围里读得到的客户，读不到按不存在回 404。回 200 与改好之后的客户。

### `GET /projects`：项目清单 {#list-projects}

作用域 `projects:read`（对应「客户：查看」权限点）。按客户范围列出项目，最多 200 条，按最近改动在前。查询参数 `customerId`、`status`（`active` / `on_hold` / `archived`，认不出的值忽略）、`q`（按名称或编码包含匹配）。`data` 每项：`id`、`name`、`code`、`customerId`、`customerName`、`status`、`notes`、`updatedAt`。

### `POST /projects`：新建项目 {#create-project}

作用域 `projects:write`（对应「客户：维护」权限点）。请求体：`name`（必填，最多 100 个字符）、`customerId`（必填，要在账号的客户范围内）、`code`（可选，缺省按名称生成，同一客户下不区分大小写唯一）、`status`（默认 `active`）、`notes`。回 201 与建好的项目；客户不在范围内回 403，客户不存在、编码重复或请求体不合法回 422。

### `GET /customers/{id}`：一个客户 {#get-customer}

回一个客户（`id`、名称、编码、状态、别名、更新时间）；不在客户范围内的与不存在的都回 404。

## 交付与报表 {#deliveries}

### `GET /deliveries`：交付台账 {#list-deliveries}

查询参数：`customerId`、`bomFileId`、`limit`（默认 50，最大 200），按交付时间倒序。`data` 是 `delivery-records` 的记录（交付编号、所属 BOM、客户、项目、导出模板、交付包文件、状态、摘要、经办人、接收方、备注、时间），关联对象展开一层；另带 `total`。

### `POST /deliveries`：生成交付包 {#create-delivery}

```json
{ "bomFileId": "…", "templateId": null, "recipient": "采购部", "notes": "V4 首批", "markDelivered": true }
```

生成三页交付包（转化结果、匹配质量报告、未匹配清单）并写一条交付记录，回 `201`。客户开了「交付前需第二人审批」而 BOM 还没通过审批时回 403。`markDelivered: true` 时同时把 BOM 标为已交付。

### `GET /reports/analytics`：运营统计报表 {#analytics}

查询参数：`days`（默认 30，1 到 365）、`customerId`（不在密钥或账号的客户范围内回 403；格式不对、不是 UUID 时回零统计）。`data`：`generatedAt`、统计窗口与 `operations`（BOM 数、完成数、已交付数、总行数、平均匹配率、平均周期、准时率、逐日趋势）、`quality`（置信分级、未匹配原因、人工改判）、`reviewers`（每个复核人的工作量）。

## 用量 {#usage-endpoints}

`GET /usage?days=7` 与 `GET /usage/export?days=30`：任何作用域的密钥都能查，只能查到自己的。字段、CSV 的格式、额度提醒的规则见[用量统计与每日转化额度](/api/integrations#usage)。

## 企业集成 {#enterprise}

这些接口都要先在后台建好「外部连接」（`/admin/collections/integration-connections`，要「角色：管理」权限点）。连接只存环境变量名（`secretEnvKey`），口令本身放在运行应用与 Worker 的进程环境里；`mode` 为 `mock` 时不联网，用于离线演练。

### Odoo {#odoo}

| 接口 | 请求体 | 响应 `data` |
| --- | --- | --- |
| `POST /integrations/odoo/convert-bom` | `customerId` / `customerCode`、`persist`、`pushBack`、`connectionId`、`matchingProfileId`、`bom`（清单，最多 500 行）。`pushBack: true` 时必须带 `connectionId`，否则 422（与异步接口相同） | `bomFileId`、`idempotentReplay`、`customerId`、`odooBom`（与 `format=odoo_json` 的导出同形状）、`pushResult`（`pushBack` 时的推送结果，否则 `null`） |
| `POST /integrations/odoo/convert-bom/async` | 同上（清单最多 10,000 行；`pushBack: true` 时必须带 `connectionId`） | 受理 `202` 或重复 `200`（`exportUrl` 指向 `odoo_json` 导出），与[异步转化](#convert-async)相同 |
| `POST /integrations/odoo/push` | `connectionId`、`bomFileId` | `externalLinkId`、`externalBomId`、`externalUrl`、`syncedProducts`、`action`（`created` / `updated`）、`odooPayload` |
| `POST /integrations/odoo/eco-diff` | `baseBomId`、`targetBomId` | `baseBom`、`targetBom`、`summary`、`ecoChangeLines[]`（`add` / `remove` / `update` / `refdes_move`） |

`bom`（Odoo 的 `mrp.bom`）的结构：`bom_code`、`product_code`、`product_name`、`version`、`type`（`normal` / `phantom`）、`product_qty`、`eco_id` 与 `lines[]`；每一行 `line_id`、`product_code`、`manufacturer_pn`、`description`、`package`、`product_qty`、`refdes`、`uom`、`layer`（除 `lines` 非空外都可省略）。`line_id` 作为 `external_line_id` 回到 `odoo_json` 的导出里，Odoo 插件靠它对回自己的行。

推送走 Odoo 的 JSON-RPC 2.0：成品按 `default_code` 对应产品（不存在则新建），子件先确保产品存在再写清单行，**未匹配的行不会写入 Odoo**。Odoo 认证失败回 401，调用失败回 502。

### Jira 与 Confluence {#jira-confluence}

| 接口 | 请求体 | 响应 `data` |
| --- | --- | --- |
| `POST /integrations/jira/issues` | `connectionId`、`bomFileId` | `externalLinkId`、`issueKey`、`issueUrl`、`action`（`created` / `updated`）、`jiraPayload` |
| `POST /integrations/confluence/publish` | `connectionId`、`bomFileId`、`compareBaseBomId`（可选，带上 ECO 差异）、`title`（可选，最长 255） | `externalLinkId`、`pageId`、`pageVersion`、`pageUrl`、`title`、`storageHtml`、`action` |
| `POST /integrations/sync-all` | `bomFileId` | `bomFileId`、`customerId`、`total`、`succeeded`、`failed`、`results[]`（每个连接的 `ok` 与 `error`）、`finishedAt` |

`sync-all` 依次同步到该客户**全部已启用**的连接，单个连接失败不中断其余连接——所以只要 BOM 存在，整体就是 200，要逐项看 `results[].ok`。

### `POST /integrations/jira/webhook`：接收 Jira 的状态变更 {#jira-webhook}

给 Jira 配置的出站 Webhook 用，不需要 API 密钥：

- 设了环境变量 `JIRA_WEBHOOK_SECRET` 时验签：请求头 `X-Hub-Signature: sha256=<HMAC-SHA256(口令, 原始请求体)>`，或请求头 `X-Jira-Webhook-Token` 等于口令本身；不匹配回 401。**没设这个变量时不验签**——对公网开放时务必配置。
- 载荷里要有 `issue.key`。收到后把对应的追溯记录标成「远端已更新」，并记下远端状态。
- 没有时间戳或防重放：Jira 重发同一条会被处理两次，结果相同（幂等）。

## 出站 Webhook {#webhooks}

在后台 `/admin/collections/webhooks` 订阅事件（要「角色：管理」权限点）：地址、签名口令、事件清单、可限定的客户、最大重试次数（0 到 5，默认 3）与超时（1 到 30 秒，默认 8 秒）。

### 发到你这边的是什么 {#webhook-request}

`POST`，`Content-Type: application/json; charset=utf-8`，`User-Agent: AutoBOM-Webhook/1.0`，三个自定义头：

| 头 | 内容 |
| --- | --- |
| `X-AutoBOM-Event` | 事件类型，如 `bom.import.completed` |
| `X-AutoBOM-Delivery` | 投递 ID，与正文里的 `id` 相同 |
| `X-AutoBOM-Signature` | `t=<Unix 秒>,v1=<十六进制的 HMAC>` |

```json
{ "id": "whd_1733700000000_ab12cd34", "event": "bom.import.completed", "timestamp": "2026-12-05T08:00:00.000Z", "customerId": "…", "data": { "jobId": "…", "bomFileId": "…", "versionLabel": "MAINBOARD-V4", "inputFormat": "json", "rowCount": 1200, "matchedRows": 1100, "pendingRows": 100, "openRows": 100, "conversionFileId": "…" } }
```

签名是 `HMAC-SHA256(签名口令, "<t>.<原始请求体>")`。**用原始请求体验签，不要先解析再序列化**：

```js
import { createHmac, timingSafeEqual } from 'node:crypto'

const verify = (signatureHeader, rawBody, secret, toleranceSec = 300) => {
  const fields = Object.fromEntries(signatureHeader.split(',').map((part) => part.split('=')))
  const timestamp = Number(fields.t)
  if (!Number.isFinite(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > toleranceSec) return false
  const expected = Buffer.from(createHmac('sha256', secret).update(fields.t + '.' + rawBody).digest('hex'), 'hex')
  const received = Buffer.from(fields.v1 ?? '', 'hex')
  return expected.length === received.length && timingSafeEqual(expected, received)
}
```

### 事件清单 {#webhook-events}

| 事件 | `data` |
| --- | --- |
| `bom.import.completed` | `jobId`、`bomFileId`、`versionLabel`、`source`、`inputFormat`（`excel` / `json`）、`rowCount`、`matchedRows`、`pendingRows`、`openRows`、`conversionFileId`、`conversionFilename` |
| `bom.import.failed` | `jobId`、`bomFileId`、`reason`、`attempt`。只在后台重试用尽之后才发 |
| `bom.export.completed` | `bomFileId`、`matchingRunId`、`storedFileId`、`filename`、`rows`、`openRows`、`draft`（还有待处理行时为 `true`）、`exportTemplateId`、`exportTemplateName` |
| `bom.review.approved` / `bom.review.rejected` | `bomFileId`、`label`、`customer`、`decidedBy`、`note` |
| `bom.delivered` | `bomFileId`、`actorId`、`note` |
| `delivery.created` | `deliveryRecordId`、`deliveryNo`、`bomFileId`、`packageFileId`、`filename`、`summary` |
| `integration.sync.completed` | `provider`（`odoo` / `jira` / `confluence`）、`externalType`、`connectionId`、`connectionName`、`bomFileId`、外部记录的标识与地址、`action`、`mode`、`trigger`（`manual` / `auto`） |
| `integration.sync.failed` | 一键同步：`total`、`succeeded`、`failed`、`failures[]`；自动联动：每个失败目标一条，带 `connectionId`、`error`、`trigger: auto` |

### 你这边要遵守的 {#webhook-receiver}

- **回 2xx 要快**：超时（默认 8 秒）按失败算。耗时的工作放到收到事件之后异步做。
- **按 `id` 做幂等**：投递语义是「至少一次」。AutoBOM 这边已经保证同一条投递记录不会因为队列重试、重复入队或后台重放而发出两次，但你的端点在自己回 2xx 之前崩溃、而 AutoBOM 这边实际已经算成功的情况除外。
- 验签时校验时间戳（建议容差 5 分钟），拒绝过期的请求。
- 失败会重试：一次投递里最多 1 + 「最大重试次数」次（退避 0.3 秒起、翻倍、封顶 4 秒）；全部失败记为失败投递，后台可以「批量重放失败投递」。进程在投递途中重启留下的记录，由每分钟的兜底任务接手。
- 事件与业务写入在同一个数据库事务里登记（`bom.export.completed` 除外），业务回滚时事件一并撤销。出站 Webhook 由 Worker 投递：**只启动应用、不启动 Worker 时不会发出**。
- 地址必须是 `https://`（离线演练可以用 `mock://`），并且不能是内网或本机地址（防 SSRF）。确有需要时用环境变量 `WEBHOOK_ALLOW_HTTP`、`WEBHOOK_ALLOW_PRIVATE_URLS` 放开。

## 官方 SDK {#sdk}

仓库自带两套零依赖的 SDK，封装了上面全部接口：Python（`integrations/sdk/python/autobom/`，仅标准库，Python 3.8+）与 Node.js / TypeScript（`integrations/sdk/node/index.ts`，仅内置 `fetch`，Node 18+）。密钥从环境变量 `AUTOBOM_API_KEY` 读，两套的方法一一对应：

| Python | Node | 接口 |
| --- | --- | --- |
| `convert` | `convert` | `POST /convert` |
| `convert_async` | `convertAsync` | `POST /convert/async` |
| `import_excel` | `importExcel` | `POST /boms/import` |
| `get_job`、`wait_for_job` | `getJob`、`waitForJob` | `GET /jobs/{id}` |
| `retry_auto_sync` | `retryAutoSync` | `POST /jobs/{id}/retry-auto-sync` |
| `export_bom` | `exportBom` | `GET /boms/{id}/export` |
| `match_materials` | `matchMaterials` | `POST /materials/match` |
| `sync_all` | `syncAll` | `POST /integrations/sync-all` |
| `push_to_odoo` | `pushToOdoo` | `POST /integrations/odoo/push` |
| `convert_odoo_bom`、`convert_odoo_bom_async` | `convertOdooBom`、`convertOdooBomAsync` | Odoo 的两条转化接口 |
| `eco_diff` | `ecoDiff` | `POST /integrations/odoo/eco-diff` |
| `create_jira_issue`、`publish_to_confluence` | `createJiraIssue`、`publishToConfluence` | Jira 与 Confluence |
| `get_usage`、`export_usage` | `getUsage`、`exportUsage` | 用量 |
| `compare_bom_versions`、`carry_over_reviews`、`list_compare_sessions`、`create_compare_session`、`get_compare_session`、`decide_compare_row`、`revert_compare_decision`、`finalize_compare_session` | `compareBomVersions`、`carryOverReviews`、`listCompareSessions`、`createCompareSession`、`getCompareSession`、`decideCompareRow`、`revertCompareDecision`、`finalizeCompareSession` | [换版对比与取舍](#compare)（v2.21.0 起） |
| `compare_files`、`export_compare_session`、`revoke_compare_decision_batch` | `compareBomFiles`、`exportCompareSession`、`revokeCompareDecisionBatch` | 两个文件的直接对比与[对比记录的导出、按批撤销](#compare) |
| `list_files`、`get_file`、`download_file`、`delete_file` | `listFiles`、`getStoredFile`、`downloadStoredFile`、`deleteStoredFile` | [文件库](#files) |
| `create_solder_board`、`list_solder_boards`、`get_solder_board`、`get_solder_board_pcbdata`、`get_solder_progress`、`put_solder_progress`、`delete_solder_board`、`create_solder_embed_token` | `createSolderBoard`、`listSolderBoards`、`getSolderBoard`、`getSolderBoardPcbdata`、`getSolderProgress`、`putSolderProgress`、`deleteSolderBoard`、`createSolderEmbedToken` | [BOM 焊接](#solder)（v2.28.0 起） |
| `openapi` | `openapi` | `GET /openapi.json` |

SDK 的行为约定：

- **自动重试只针对每分钟限流的 `429`**，按 `Retry-After` 等待后重试，默认最多 3 次；额度用完的 `429` 不重试（抛 `AutoBOMQuotaExceededError`）；其它错误与网络异常不重试，直接抛出。
- 异常类型：`AutoBOMAuthError`（401 / 403）、`AutoBOMRateLimitError`（限流）、`AutoBOMQuotaExceededError`（额度，带 `limit`、`used`、`resetsAt`）、`AutoBOMDuplicateError`（Excel 重复导入，带既有的 `bomFileId`）、`AutoBOMError`（其它，带 `status` 与响应体）。
- 异步转化重复提交不抛错，返回的对象里 `duplicate` 为真并指向既有任务。
- `persist=True` 的同步转化不传幂等键时 SDK 会自动生成一个（Node 这边只有传了才带）；异步接口的幂等键要自己传。
- `wait_for_job` / `waitForJob` 默认每 2 秒查一次、最多等 600 秒。

完整的示例见仓库里的 `integrations/sdk/README.md`。

## 调用建议 {#best-practices}

1. **一次转化一个幂等键**（比如用你们系统的工单号），超时后用同一个键重试——重试永远安全。
2. 行数不确定时直接走异步接口；同步接口留给 500 行以内、要当场拿结果的场景。
3. 轮询任务用退避（2 秒起、逐步拉长到 10 秒），并设总超时；或者订阅 Webhook、以事件为主、轮询兜底。
4. 按 HTTP 状态与 `code` 分支处理，不要匹配文案。`429` 看 `Retry-After`，`quota_exceeded` 不重试。
5. 保存 `bomFileId`：导出、推送、建单、生成交付包、ECO 差异都只要它。
6. 给集成单独建一个账号与密钥：作用域只给需要的、客户范围能限定就限定、设每日额度，密钥泄露时只吊销这一把。
7. 用 `GET /api/v1/usage` 对账：请求数、转化次数与「被拒绝」「被限流」能帮你尽早发现配置错了作用域或额度不够。

## 排查 {#troubleshooting}

| 现象 | 先看什么 |
| --- | --- |
| 一直 401 | 密钥是否以 `abk_live_` 开头、有没有多余的引号或换行；`Authorization` 头里是不是 `Bearer ` 加密钥；密钥是否已吊销或过期 |
| 403 说缺作用域 | 集成台里这把密钥的作用域；把 BOM 内容写出 AutoBOM 的接口都要 `deliveries:write` |
| 403 说账号没有权限 | 密钥绑定账号的角色里有没有对应权限点（作用域只是第一道门） |
| 404 但 ID 确实存在 | 客户范围：密钥或账号看不到这个客户时一律 404 |
| 任务停在排队中 | Worker 进程（`pnpm worker`）是否在跑；`GET /api/v1/health` 看 Redis 是否通 |
| 收不到 Webhook | 地址是不是 `https://` 的公网地址；端点是否在超时内回了 2xx；后台 `/admin/collections/webhook-deliveries` 看投递记录的状态与响应片段 |
| 用量里的请求数一直是 0 | 确认是密钥鉴权（会话鉴权不计）；看的是不是这把密钥与正确的时区日界 |
