---
title: API 总览与封装分层
description: 接口从哪里来、怎么分层、认证与权限怎么校验、统一的返回与错误格式、状态码、异步接口，以及全部接口一览
sidebar_position: 1
---

本页说明 AutoBOM 的接口是怎么组织和封装的，以及所有接口共用的约定。各模块的入参与返回在后续页面展开。代码里的实现约定见 [架构说明](/dev/architecture)。

## 接口的四个来源 {#sources}

AutoBOM 对外的 HTTP 接口由四部分组成：

| 来源 | 路径 | 由谁提供 | 用在哪 |
| --- | --- | --- | --- |
| **业务接口** | `/api/auth/*`、`/api/bom/*`、`/api/bom-rows/*`、`/api/matching-runs/*`、`/api/rule-versions/*`、`/api/materials/*`、`/api/material-libraries/*`、`/api/deliveries`、`/api/reports/*`、`/api/quotations/*` 等 | 我们自己写的 Next.js 路由处理函数（`apps/web/src/app/api`） | 有业务流程的操作：登录、上传、确认、重跑、审批、交付 |
| **Payload REST** | `/api/<集合名>`，如 `/api/materials`、`/api/customers`、`/api/regex-patterns`、`/api/truth-records` | Payload CMS 自动生成；业务规则写在各集合的钩子里，后台表单与接口共用 | 数据的增删改查、分页查询，以及 `/api/users/me`、`/api/users/logout` 等认证端点（登录只走应用自己的 `/api/auth/login`） |
| **被接管的同路径** | `/api/rule-versions`、`/api/user-regex-rules` | 我们的写方法 + Payload 的读方法 | 复制 / 合并出新草稿、个人规则这类需要专门流程的写入 |
| **开放 API** | `/api/v1/*` | 我们自己写的路由，前面有 API Key 网关（鉴权、作用域、限流、额度、用量） | 外部系统与服务端之间的调用：转化、导入、取结果、联动 Odoo / Jira / Confluence、入站 Webhook |

第三种最容易让人困惑，单独说明：这些路径与 Payload 集合的 REST 路径**相同**。我们的路由只接管 `POST`（创建在这里有专门的流程），在这个写方法里做校验；其余方法原样交给 Payload（`app/api/_shared/payloadRest.ts`）。所以对调用方来说，一个集合仍然只有一套地址。客户、正则算子、真值表原先也属于这一类，业务规则迁进集合钩子之后，它们的增删改查已经全部回到 Payload REST。

第四种单独有一页使用规范（[开放 API 使用规范](/api/open-api)）：它的鉴权方式、错误格式里的 `code`、限流与每日额度都是那一套，本页的约定只适用于前三种。

```mermaid
flowchart LR
  C[浏览器 / 客户端] -->|fetch| R{ /api/* }
  R -->|业务接口| H[app/api 自定义路由<br/>参数校验 · 权限 · 审计]
  R -->|Payload REST| P[Payload REST<br/>集合访问控制]
  R -->|/api/v1| G[API Key 网关<br/>鉴权 · 作用域 · 限流 · 额度]
  G --> H
  H --> L[modules 业务域的 services<br/>与 src/lib 平台设施]
  H --> Q[队列 BullMQ]
  P --> PA[Payload Local API<br/>集合 · 字段 · 钩子]
  Q --> W[Worker]
  W --> L
  L --> PA
  PA --> D[(PostgreSQL)]
```

## 分层与职责 {#layers}

| 层 | 位置 | 职责 |
| --- | --- | --- |
| 路由处理函数 | `apps/web/src/app/api/**/route.ts` | **保持轻薄**：校验入参、判断权限、把结果拼成响应。不放业务规则 |
| 业务逻辑 | `apps/web/src/modules/<业务域>/services/**` | 可复用的领域逻辑：转化、匹配、规则版本、复核、报价、外部集成。别的模块只能经该模块的 `index.ts` 引用 |
| 平台设施 | `apps/web/src/lib/**` | 与业务无关的基础设施：数据库、队列、存储、环境、权限、国际化、指标。不引用业务模块（架构守护测试守着） |
| 队列与 Worker | `apps/web/src/lib/queue`、`src/worker` | 耗时的工作（解析、匹配、导出、投递、维护）不在请求里做，进队列由 Worker 执行 |
| 集合与钩子 | `apps/web/src/modules/<业务域>/collections/**` | 数据模型、字段校验、访问控制（access）、审计与业务钩子（hooks） |
| 导入器 | `packages/importers` | 纯函数的解析流水线：`probe → parse → normalize → validate → summarize` |

**读写数据的两条路**：页面、路由、Worker 读写业务数据都通过 Payload 的 Local API（集合钩子、访问控制与审计因此不会绕过）；聚合统计、对账、指标采集、队列与任务外箱、限流这类面向运维的查询直接用 SQL，集中在各模块的 `services` 与 `src/lib` 里。路由里不拼 SQL。

## 认证 {#auth}

两套凭据，按调用方选：

| 调用方 | 凭据 | 说明 |
| --- | --- | --- |
| 浏览器里的页面 | 登录会话（`payload-token` Cookie） | `HttpOnly`、`SameSite=Lax`，生产环境带 `Secure`；会话在服务端，可随时撤销 |
| 脚本、外部系统、服务端之间 | 开放 API 的 API Key（`X-API-Key` 或 `Authorization: Bearer abk_…`） | 按密钥限定作用域、客户范围、限流与每日额度；见[开放 API 使用规范](/api/open-api)。它只对 `/api/v1/*` 生效 |
| 脚本调工作台接口 | 登录会话（`Authorization: JWT <令牌>` 头） | 没有 API Key 的等价物：工作台接口只认登录会话。带 Cookie 的请求必须来自可信来源，见下 |

- 路由里统一用 `payload.auth({ headers })` 取出当前用户；未登录返回 `401`。
- **只带 Cookie 不够**：带 Cookie 的请求必须来自可信来源（跨站请求伪造的防护）。请求头加上 `Origin: <应用的对外地址>`，或者改用 `Authorization: JWT <令牌>` 头。原因与示例见 [认证接口 › 用脚本或其它系统调接口](/api/auth#api-clients)。

```bash
BASE=https://autobom.example.com
# 登录，保存 Cookie
curl -s -c cookies.txt -X POST $BASE/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"identifier":"admin@example.com","password":"…","rememberMe":true}'
# 响应头：Set-Cookie: payload-token=...

# 之后的请求：带 Cookie 的同时带上 Origin
curl -s -b cookies.txt -H "Origin: $BASE" $BASE/api/users/me

# 外部系统：开放 API 用 API Key，不需要登录
curl -s -H "X-API-Key: $AUTOBOM_API_KEY" "$BASE/api/v1/boms?limit=5"
```

## 权限 {#permissions}

每个路由都**显式**做三层判断，顺序固定：

1. **登录态**：`auth.user` 为空 → `401`
2. **权限点**：例如「有 `rules.publish` 才能发布规则」→ `403`。先判权限，再查记录
3. **客户范围**：普通用户只能操作自己客户范围内的数据 → `403`，或对于按 ID 读取的记录直接返回 `404`（不暴露记录是否存在）

权限点全集（44 个）在 `src/lib/access/permissions.ts`，判断只有 `src/lib/access/policy.ts` 这一个入口；四个预置角色与完整的权限矩阵见 [角色权限](/user-guide/admin#roles)，做法见[权限、访问控制与审计](/dev/access-control)。开放 API 的作用域与权限点是两回事：密钥的作用域决定它能调哪些接口，绑定账号的权限点与客户范围同时生效，两者取交集。

## 请求与返回 {#contract}

| 项 | 约定 |
| --- | --- |
| 请求体 | JSON（`Content-Type: application/json`）；文件上传用 `multipart/form-data` |
| 成功 | HTTP 200（新建通常是 `201`，受理异步任务是 `202`），`{ "success": true, ...数据 }` |
| 失败 | 4xx / 5xx，`{ "success": false, "message": "可读的原因", "details": {...} }`。`details` 在参数校验失败与带 `code` 的错误里有；带 `code` 的错误（限流、额度、外部系统不可用、意外的失败）在正文顶层带 `code`，脚本按它分辨，不必解析文案 |
| Payload REST | 成功是 `{ "docs": […], "totalDocs": … }` 或 `{ "message", "doc" }`，失败是 `{ "errors": [{ "message" }] }`，不带 `success` 字段（见 [Payload REST](/api/payload-rest)） |
| 错误文案语言 | 按请求里的语言返回（先看 `payload-lng` Cookie，再看 `autobom-locale` Cookie，默认中文）；支持中、英、日、法、德、韩六种语言 |
| 时间 | ISO 8601 字符串（UTC） |
| ID | UUID 字符串 |

### 状态码 {#status-codes}

| 状态码 | 含义 |
| --- | --- |
| `200` | 成功 |
| `201` | 新建成功 |
| `202` | 异步任务已受理 |
| `401` | 未登录（开放 API：密钥缺失、无效、已吊销或已过期） |
| `403` | 已登录但权限点或客户范围不够 |
| `404` | 资源不存在，**或**不在你的客户范围内；下载文件时，文件库里有记录、对象存储里已经没有这个文件 |
| `409` | 与正在进行的操作冲突，例如重放一条正由队列投递的 Webhook 记录 |
| `413` | 文件超过大小限制 |
| `422` | 入参不合法，或业务规则拒绝（如发布门槛不满足、正则有严重回溯、状态不允许这个动作） |
| `429` | 开放 API 的每分钟限流或每日转化额度用完；响应头带 `Retry-After`，正文带 `code`（`rate_limited` / `quota_exceeded`） |
| `500` | 意外的失败（数据库、依赖服务、代码缺陷）。`message` 是通用文案，正文另带 `code: "internal_error"` 与追踪号 `requestId`（响应头 `x-request-id` 是同一个值）；服务端内部的原因不回给调用方——整份原文在服务端日志里，脱敏之后的摘要在后台的接口错误记录里，管理员在运维台凭追踪号查得到是哪个接口、什么时候、什么原因 |
| `502` | 外部系统（Odoo / Jira / Confluence）没有应答或拒绝（`code: "upstream_error"`）；即时通讯渠道拒绝了测试消息（`code: "im_provider_error"`）。原因在 `message` 里 |
| `503` | 健康检查发现依赖不可用（只有 `GET /api/health`）；发起报价单导出时队列不可用（`code: "queue_unavailable"`）；验证码通道不能用时的登录相关接口——没配邮件服务时是注册与填邮箱的找回密码（`code: "email_unavailable"`），没配短信服务时是发送验证码（短信）、验证码登录与填手机号的找回密码（`code: "sms_unavailable"`），原因在 `message` 里，见[验证码入口跟着服务走](/deploy/production#code-channels)；选了真实渠道却没有配齐时，测试消息发不出去（`code: "im_not_configured"`），缺的是哪几项在 `message` 里 |

## 异步接口 {#async}

耗时操作（上传、重跑、重新解析、导出、重试、回滚、批量报价）都**立即返回入队确认**，真正的工作由 Worker 执行：

```json
{ "success": true, "status": "queued", "importJobId": "…" }
```

调用方随后**轮询**对应资源的状态（或者订阅出站 Webhook，见[公共 API v1 与企业系统集成](/api/integrations)第 5 节）：

| 操作 | 入队返回 | 轮询对象 | 终态 |
| --- | --- | --- | --- |
| 上传 BOM、重新解析 | `importJobId` | `GET /api/import-jobs/{id}` | `completed` / `failed` / `cancelled` |
| 重跑匹配 | `bomFileId` | `GET /api/matching-runs?where[bomFile][equals]=…`，取最新一条 | `completed` / `failed` |
| 导出 | `exportJobId` | `GET /api/exports/{exportJobId}` | `completed` / `failed` |
| 重试、回滚导入 | `status` | `GET /api/import-jobs/{id}`（回滚看 `rollbackStatus`） | 同上传 |
| 批量报价 | `runId` | `GET /api/quotation-runs/{id}` | 见[报价单接口](/api/quotations#run) |
| 数据维护（扫描、回收、清理） | `runId` | `GET /api/admin/maintenance` 的 `runs` | `completed` / `failed` |
| 开放 API 的异步转化与 Excel 导入 | `jobId` | `GET /api/v1/jobs/{jobId}` | `completed` / `failed` / `cancelled` |

**只启动应用、不启动 Worker 时，这些任务不会执行**，状态一直停在排队中。

**幂等**：重复上传在入库前就按哈希去重（看的是已经建出来的 BOM），返回 `{ "duplicate": true, "bomFileId": "…" }`，不会建新任务；上一个任务还没建出 BOM 时重传会再受理一个任务，它跑的时候发现同哈希的 BOM 已经在了就以失败结束，不会重复建。队列任务的编号跟着这一次的导入任务走，不会被保留期里的旧任务挡住（规则见[队列与 Worker](/dev/queues)）。后台数据导入按「类型 + 文件哈希」编号，同一份文件在队列保留期内只会执行一次。

## 接口一览 {#index}

「权限」一栏写的是权限点（全集见[权限、访问控制与审计](/dev/access-control#permissions)）：账号能做什么只看它的角色有没有这个权限点，不再看「是什么角色」。预置的四个角色各有哪些权限点，见用户手册的[角色权限](/user-guide/admin#roles)；没有相应权限点的请求返回 403，原因里会点名缺的是哪一个。「范围」指还要在账号的客户数据范围内。

### 认证与账号 {#index-auth}

详见[认证接口](/api/auth)。

| 方法 | 路径 | 用途 | 权限 |
| --- | --- | --- | --- |
| `POST` | `/api/auth/register` | 注册 | 公开 |
| `POST` | `/api/auth/verify-email` | 邮箱验证码验证 | 公开 |
| `POST` | `/api/auth/send-code` | 发送邮件 / 短信验证码 | 公开 |
| `POST` | `/api/auth/verify-code` | 校验并消费验证码（注册流程） | 公开 |
| `POST` | `/api/auth/login` | 密码登录（邮箱或手机号；开了两步验证要带 `totpCode`） | 公开 |
| `POST` | `/api/auth/login-code` | 短信验证码登录 | 公开 |
| `POST` | `/api/auth/forgot-password` | 发起找回密码 | 公开 |
| `POST` | `/api/auth/reset-password` | 用令牌或验证码重置密码 | 公开 |
| `GET` | `/api/auth/oidc/status`、`/api/auth/oidc/login`、`/api/auth/oidc/callback` | 单点登录（OIDC） | 公开 |
| `POST` | `/api/auth/2fa/setup`、`/api/auth/2fa/enable` | 两步验证：生成密钥、用验证码确认启用 | 本人 |
| `POST` | `/api/auth/2fa/disable` | 关闭两步验证 | 本人（要验证码）；或 `users.manage`（替他人关闭） |
| `GET` / `DELETE` | `/api/auth/sessions`、`/api/auth/sessions/{sid}` | 查看、撤销自己的在线会话 | 本人 |
| `POST` | `/api/users/logout` | 登出（Payload 端点） | 已登录 |

### BOM 转化 {#index-bom}

详见 [BOM 转化接口](/api/bom)。

| 方法 | 路径 | 用途 | 权限 |
| --- | --- | --- | --- |
| `POST` | `/api/bom/import` | 上传 BOM 并入队（可选 `materialLibraryId`：对着哪个物料库匹配，不给是系统库） | 要有 `bom.import`；范围 |
| `POST` | `/api/bom/import/preview` | 上传前解析预览（不入库、不建任务） | `bom.import`；范围 |
| `GET` | `/api/bom/{id}/rows` | 分页读取 BOM 行 | `bom.read`；范围 |
| `POST` | `/api/bom/{id}/reparse` | 重新解析 | `bom.reparse`；范围 |
| `POST` | `/api/bom/{id}/export` | 生成导出 | `bom.export`；范围 |
| `GET` | `/api/exports/{id}` | 查询导出任务 | `exports.read` |
| `GET` | `/api/stored-files/{id}/download` | 下载文件 | 上传人本人；或有 `files.read`；或文件属于客户范围内的数据 |
| `GET` | `/api/bom/compare` | 换版对比 | `bom.read`；范围 |
| `POST` | `/api/bom/compare/files`、`/api/bom/compare/files/export` | 两个上传文件先校验再对比（不保存）；带 `save=1` 时存成一条对比记录（两个文件进对象存储）；按记录里保存的两个文件与取舍导出合并结果（不建任务） | 对比 `bom.import`；导出再加 `bom.export` |
| `POST` / `GET` | `/api/bom/compare/sessions`、`/api/bom/compare/sessions/{id}` | 对比记录：建一份（同一对输入进行中的只有一条）、读进行中的那一条或列表、读点名的一条（定稿的也能读） | 建：换版与转换 `bom.review`；读 `bom.read`；范围 |
| `POST` | `/api/bom/compare/sessions/{id}/decisions`、`/decisions/batch`、`/revert`、`/revert/batch`、`/finalize`、`/export` | 一处取舍（保留原始 / 确认更改）、整批补记、撤销一处或一批、定稿、两个文件的记录导出合并结果 | 换版与转换 `bom.review`，两个文件 `bom.import`；导出再加 `bom.export` |
| `POST` | `/api/bom/{id}/carry-over` | 把基准版本的人工结论沿用到新版 | `bom.review`；范围 |
| `GET` / `POST` | `/api/bom/{id}/lifecycle` | 读状态机；执行交付、重开交付、归档、冻结 | 读 `bom.read`；写 `bom.lifecycle`；范围 |
| `POST` | `/api/bom/merge`、`/api/bom/{id}/split` | 合并多份、拆分出一份新 BOM | `bom.import`；范围 |
| `POST` | `/api/bom/{id}/sub-bom` | 给某一行设置或取消子 BOM（多级 BOM） | `data.maintain`；范围 |
| `GET` | `/api/bom/{id}/sub-bom` | 设置引用用的两个下拉按关键字找（多级 BOM） | `data.maintain`；范围 |
| `GET` / `POST` / `PATCH` / `DELETE` | `/api/import-profiles`、`/api/export-templates`、`/api/conversion-profiles`（及 `/{id}`） | 导入配置、导出模板、转化方案的增删改查；`/api/export-templates/preview` 实时预览 | 读 `customers.read` 或 `bom.read`；写 `rules.write`；范围 |
| `GET` / `PATCH` | `/api/import-jobs/{id}`、`/api/matching-runs/{id}` | 任务与匹配运行的详情（Payload REST） | 集合访问控制 |

对比记录（清单第 191 节）的九个接口逐个点名：`POST /api/bom/compare/sessions`（建一份进行中的记录，请求体 `{ kind: version, baseBomId, targetBomId }` 或 `{ kind: conversion, bomFileId }`）、`GET /api/bom/compare/sessions`（带 `base` 与 `target` 或 `bomFile` 时读进行中的那一条、没有就回 `null`；不带参数或带 `page`、`kind`、`status` 时是列表）、`GET /api/bom/compare/sessions/{id}`（读点名的一条，定稿的也能读）、`POST /api/bom/compare/sessions/{id}/decisions`（一处取舍，`{ rowKey, choice }`，`choice` 是 `keep` 保留原始或 `accept` 确认更改）、`POST /api/bom/compare/sessions/{id}/decisions/batch`（整批补记，`{ rowKeys, choice, origin }`）、`POST /api/bom/compare/sessions/{id}/revert`（撤销一处，`{ decisionId }`）、`POST /api/bom/compare/sessions/{id}/revert/batch`（撤销挂在一个复核批次上的取舍）、`POST /api/bom/compare/sessions/{id}/finalize`（定稿）与 `POST /api/bom/compare/sessions/{id}/export`（两个上传文件的记录导出合并结果）。取舍只追加不改写；换版与转换两种的取舍经复核模块的入口写结论，两个上传的文件只记录。还有没定的不能定稿、定稿之后不能再改都是 422 并说明原因；记录不存在或不在自己的数据范围内一律 404。

### BOM焊接 {#index-solder}

详见 [BOM焊接接口](/api/solder)。

| 方法 | 路径 | 用途 | 权限 |
| --- | --- | --- | --- |
| `POST` | `/api/solder/boards` | 建焊接板（multipart：贴装坐标可多份、可选 BOM 与板框；或直接传 ibom 导出网页；解析同步做） | `solder.upload` |
| `GET` | `/api/solder/boards` | 焊接板列表（分页，按数据范围） | `solder.read` |
| `GET` / `DELETE` | `/api/solder/boards/{id}` | 板子详情（BOM 行、导入提示与自己的进度）；删除板子与它名下所有人的进度（只能删自己建的） | 读 `solder.read`；删 `solder.upload` |
| `GET` | `/api/solder/boards/{id}/pcbdata` | 查看器的板子数据（不缓存） | `solder.read` |
| `GET` / `PUT` | `/api/solder/boards/{id}/progress` | 自己的焊接进度（整行更新，先按板子的位号清单取交集） | `solder.read` |

### 复核、评论与审批 {#index-review}

详见[人工确认](/api/review)。

| 方法 | 路径 | 用途 | 权限 |
| --- | --- | --- | --- |
| `POST` | `/api/bom-rows/{id}/review` | 单行人工确认 | `bom.review`；范围 |
| `POST` | `/api/bom/{id}/review-bulk` | 批量确认首选候选 | `bom.review`；范围 |
| `POST` | `/api/bom/{id}/review-batch` | 复核台：给勾选的几行统一做一个结论，或撤销之前的一批 | `bom.review`；范围 |
| `POST` | `/api/bom/{id}/review-claim` | 领取、释放、分派 | 领取 / 释放 `review.claim`；分派 `review.assign`；范围 |
| `PATCH` | `/api/bom/{id}/review-triage` | 分诊（优先级、截止时间、项目） | `review.triage`；范围 |
| `GET` | `/api/review/queue` | 复核队列的数据 | `bom.read`；范围 |
| `GET` | `/api/review/assignees` | 分派时的候选人名单 | `review.assign` |
| `POST` | `/api/bom-rows/{id}/comments` | 给某一行写评论（内部备注或对客户的提问） | `bom.review`；内部备注另需 `review.note`；范围 |
| `GET` | `/api/bom/{id}/comments` | 一份 BOM 下的全部评论 | `bom.read`；范围 |
| `POST` | `/api/bom-row-comments/{id}/resolve` | 把提问标为已解决 | `bom.review`；范围 |
| `POST` | `/api/bom/{id}/review-approval` | 四眼审批：申请、通过、驳回 | 申请 `bom.review`；通过 / 驳回 `review.approve`；范围 |

### 通知 {#index-notifications}

详见[通知接口](/api/notifications)。

| 方法 | 路径 | 用途 | 权限 |
| --- | --- | --- | --- |
| `GET` | `/api/notifications` | 站内通知列表 | 本人 |
| `GET` | `/api/notifications/unread-count` | 未读数 | 本人 |
| `POST` | `/api/notifications/read` | 标已读 | 本人 |
| `GET` | `/api/notifications/channels` | 邮件、短信、即时通讯渠道的状态 | 已登录 |
| `POST` | `/api/notifications/test-im` | 发一条即时通讯测试消息 | `admin.access` |

### 匹配 {#index-matching}

详见[匹配接口](/api/matching)。

| 方法 | 路径 | 用途 | 权限 |
| --- | --- | --- | --- |
| `POST` | `/api/matching-runs/{id}/rerun` | 以上一次运行为基准重跑匹配（可选 `materialLibraryId`：不给沿用 BOM 上记的库） | `runs.rerun`；范围 |
| `GET` / `POST` / `PATCH` / `DELETE` | `/api/matching-profiles`（及 `/{id}`） | 匹配方案的增删改查与复制 | 读 `bom.read`；写 `rules.write`；范围 |
| `POST` | `/api/matching-profiles/trial` | 方案试跑对比（只读） | `bom.read`；范围 |
| `GET` | `/api/matching-runs`、`/api/matching-candidates` | 查询运行与候选（Payload REST） | 集合访问控制 |

### 规则 {#index-rules}

详见[规则接口](/api/rules)与[个人规则接口](/api/personal-rules)。

| 方法 | 路径 | 用途 | 权限 |
| --- | --- | --- | --- |
| `POST` | `/api/rule-versions` | 由已有版本复制 / 合并出新草稿 | `rules.publish` |
| `POST` | `/api/rule-versions/{id}/transition` | 状态流转：发布、归档 | `rules.publish` |
| `POST` | `/api/rule-versions/{id}/simulate` | 发起发布前仿真：建一条仿真记录并入队，结果由 Worker 跑完回填（只读，不写候选、不改已有的运行） | `rules.publish` |
| `GET` | `/api/rule-simulations` 及 `/{id}`、`/api/rule-simulation-rows` 及 `/{id}` | 仿真记录与逐行差异（Payload REST；不能经接口新建或修改，可以删除） | `rules.publish` |
| `GET` | `/api/rules/effectiveness` | 规则有效性：每条规则的命中、确认与推翻 | `rules.read` |
| `POST` / `PATCH` / `DELETE` | `/api/regex-patterns`、`/api/classification-rules`、`/api/package-rules` 及 `/{id}` | 维护正则算子、分类规则、封装规则（Payload REST；编译与回溯实测、同版本去重等规则在集合钩子里） | 写入 `rules.write`；只有草稿版本里的规则可改 |
| `POST` / `PATCH` / `DELETE` | `/api/truth-records` 及 `/{id}` | 维护真值表（Payload REST；输入签名由服务端生成） | 写入 `rules.write` |
| `POST` / `PATCH` / `DELETE` | `/api/user-regex-rules` 及 `/{id}` | 个人正则规则 | 本人（`rules.personal`）；有 `rules.write` 的可以替他人维护 |

### 物料与主数据 {#index-materials}

详见[物料与物料治理接口](/api/materials)。

| 方法 | 路径 | 用途 | 权限 |
| --- | --- | --- | --- |
| `GET` | `/api/materials/search` | 检索建议（下拉用，最多 10 条） | 已登录 |
| `GET` | `/api/materials/quality` | 数据质量报告与重复料检测 | `materials.read` |
| `GET` / `POST` | `/api/materials/categories`、`/api/materials/manufacturers` | 类目树、制造商的读取与新建 | 读 `materials.read`；写 `materials.write` |
| `GET` / `POST` | `/api/materials/change-requests` | 物料变更申请：列表、提交 | `materials.read` |
| `POST` | `/api/materials/change-requests/{id}/decide` | 审批变更申请 | `materials.write`；不能审批自己提交的 |
| `POST` | `/api/materials/merge` | 合并重复物料 | `materials.write` |
| `GET` / `POST` | `/api/material-libraries` | 列出用得了的物料库（系统库、自己的私有库与共享给自己的库）；新建自己的私有库 | 读 `materials.read` 或 `libraries.own`；建 `libraries.own` |
| `PATCH` / `DELETE` | `/api/material-libraries/{id}` | 改名与说明；删除私有库（库里的物料、参数、别名与收藏一起删） | 建立人、共享为 manager 的成员，或有 `materials.write` 且数据范围「全部」；删除只有建立人或范围「全部」 |
| `GET` / `POST` | `/api/material-libraries/backup` | 导出自己私有物料库的 JSON 备份 / 从备份恢复成新的私有库 | `libraries.own` |
| `GET` / `POST` / `DELETE` | `/api/material-libraries/{id}/members` | 成员清单；添加成员或改角色（viewer / importer / manager）；移除成员 | 能读这个库；管理要建立人、manager 成员或范围「全部」的 `materials.write` |
| `POST` | `/api/material-libraries/{id}/preview` | 导入前预览（与库里的物料比对，不写库） | 与导入相同（建立人、importer / manager 成员、`jobs.import` 等） |
| `GET` / `POST` | `/api/material-libraries/{id}/revisions` | 修订历史（含差异摘要）；回滚到某一版（写成新修订） | 读；回滚要建立人、importer / manager 成员或范围「全部」 |
| `GET` | `/api/material-libraries/{id}/export` | 导出物料库为 Excel 工作簿（列与导入一致） | 能读这个库 |
| `GET` | `/api/material-libraries/template` | 下载示例物料工作簿（`samples/materials.xlsx`） | `libraries.own` 或 `jobs.import` |
| Payload REST | `/api/materials`、`/api/material-aliases`、`/api/material-parameters` 等 | 物料主数据 | 集合访问控制 |

### 项目、客户、交付与报表 {#index-deliveries}

详见 [BOM 转化接口 › 项目与客户偏好](/api/bom#projects-and-preferences)与[交付与报表接口](/api/deliveries-reports)。

| 方法 | 路径 | 用途 | 权限 |
| --- | --- | --- | --- |
| `GET` / `POST` | `/api/projects`，`GET` / `PATCH` / `DELETE` `/api/projects/{id}` | 项目的增删改查 | 读 `customers.read`；写 `customers.write`；范围 |
| `POST` | `/api/customers` | 新建客户（Payload REST；编码留空时按名称生成） | `customers.write` |
| `GET` / `POST` | `/api/customers/manage`，`PATCH` / `DELETE` `/api/customers/manage/{id}` | 客户列表的查询 / 新建 / 修改 / 删除；`GET /api/customers/export` 导出，`POST /api/customers/import` 导入 | 读 `customers.read`；写 / 导入 `customers.write`（导入另需 `jobs.import`）；范围 |
| `GET` / `PATCH` | `/api/customers/{id}/preferences` | 客户偏好：首选导出模板、首选匹配方案、替代料策略、复核时限、是否需要审批 | `customers.read` / `customers.write`；范围 |
| `GET` / `POST` | `/api/deliveries` | 交付台账 / 生成交付包 | `bom.read` / `bom.export`；范围 |
| `GET` | `/api/reports/analytics` | 运营统计报表 | `bom.read`；范围 |
| `GET` | `/api/reports/truth-check` | 真值表核对（拿真值表核对匹配结果） | `bom.read`；范围 |
| `GET` / `POST` | `/api/reports/scheduled`，`POST` `/api/reports/scheduled/{id}/run` | 定时报表的配置与手动运行 | `admin.access` |

### 报价 {#index-quotations}

详见[报价单接口](/api/quotations)。

| 方法 | 路径 | 用途 | 权限 |
| --- | --- | --- | --- |
| `POST` | `/api/quotations` | 生成报价单（单份，或一批入队） | `quotes.create` |
| `GET` | `/api/quotations/{id}`、`/api/quotation-runs/{id}` | 读报价单、批量任务的进度 | `quotes.read` |
| `GET` | `/api/quotations/{id}/revisions`、`/api/quotations/{id}/compare` | 历次计价；两次计价之间的逐行差异 | `quotes.read` |
| `POST` | `/api/quotations/{id}/reprice` | 重新计价 | `quotes.create` |
| `POST` | `/api/quotations/{id}/issue`、`/api/quotations/{id}/status` | 发布；接受或拒绝 | `quotes.issue` |
| `POST` | `/api/quotations/{id}/export`，`GET` `/api/quotations/{id}/export/status` | 导出报价单（Excel、客户版 PDF，或两次计价之间的差异） | `quotes.read` |
| Payload REST | `/api/price-lists`、`/api/price-items`、`/api/exchange-rates`、`/api/quotation-profiles`、`/api/quotation-revisions` | 价格表、价格条目、汇率、报价条款；计价记录 | 读 `prices.read`（报价条款与计价记录要 `quotes.read`）；写 `prices.manage`（计价记录只读） |

### 外部集成与 Webhook {#index-integrations}

详见[公共 API v1 与企业系统集成](/api/integrations)（第 3 到第 6 节）。带 ★ 的属于开放 API，用 API Key。

| 方法 | 路径 | 用途 | 权限 |
| --- | --- | --- | --- |
| ★ `POST` | `/api/v1/integrations/odoo/convert-bom`、`…/convert-bom/async` | Odoo 清单转化（可 `pushBack` 写回） | `boms:read`；落库或异步要 `boms:write`；`pushBack` 时再加 `deliveries:write` |
| ★ `POST` | `/api/v1/integrations/odoo/push` | 把已转化的 BOM 推送到 Odoo `mrp.bom` | `deliveries:write` |
| ★ `POST` | `/api/v1/integrations/odoo/eco-diff` | 两版 BOM 的工程变更差异 | `boms:read` |
| ★ `POST` | `/api/v1/integrations/jira/issues` | 未匹配清单建 Jira 工单 | `deliveries:write` |
| ★ `POST` | `/api/v1/integrations/confluence/publish` | 质量报告发布到 Confluence | `deliveries:write` |
| ★ `POST` | `/api/v1/integrations/sync-all` | 一键同步到该客户全部启用的连接 | `deliveries:write` |
| ★ `POST` | `/api/v1/integrations/jira/webhook` | Jira 工单状态回流（入站 Webhook，验签） | `JIRA_WEBHOOK_SECRET` |
| `GET` | `/api/admin/integrations/metrics` | 近 N 小时的健康看板数据 | `admin.access` |
| `POST` | `/api/admin/integrations/connections/{id}/test` | 连接的连通性检测 | `roles.manage` |
| `POST` | `/api/admin/webhooks/{id}/test` | 测试推送（只发给这一个订阅） | `roles.manage` |
| `POST` | `/api/admin/webhook-deliveries/replay-failed`、`…/{id}/retry` | 批量重放、单条重放失败投递 | `roles.manage` |
| Payload REST | `/api/webhooks`、`/api/webhook-deliveries`、`/api/integration-connections`、`/api/external-links` | 订阅、投递日志、连接、追溯台账 | 读 `admin.access`；写 `roles.manage`（日志与台账只读） |

### 后台与系统 {#index-admin}

详见[后台与系统接口](/api/admin)。

| 方法 | 路径 | 用途 | 权限 |
| --- | --- | --- | --- |
| `POST` | `/api/admin/users`，`PATCH` `/api/admin/users/{id}` | 创建用户；编辑状态、角色、手机号、客户范围 | `users.manage` |
| `GET` / `DELETE` | `/api/admin/users/{id}/sessions` | 查看、强制下线指定账号的在线会话 | `users.manage` |
| `POST` | `/api/admin/imports`，`GET` `/api/admin/imports/template` | 后台导入规则 / 物料 / 真值 / 价格数据；下载导入模板（物料导入可带 `materialLibraryId` 指定目标库） | `jobs.import`（价格数据另需 `prices.manage`；只建自己私有库的账号见[物料库接口](/api/materials#libraries)） |
| `POST` | `/api/import-jobs/{id}/retry` | 重试导入任务 | `jobs.retry` |
| `POST` | `/api/import-jobs/{id}/rollback` | 回滚导入任务 | `jobs.rollback` |
| `GET` / `POST` | `/api/admin/queues` | 队列监控；重试、清理任务，重发任务外箱 | 读 `admin.access` + `jobs.read`；动作各见那一页 |
| `GET` | `/api/admin/maintenance`，`POST` `/api/admin/maintenance/runs` | 数据维护台的对账结果与发起一轮维护 | `data.maintain` |
| `GET` | `/api/admin/diagnostics` | 系统诊断 | `admin.access` |
| `GET` | `/api/metrics` | 监控指标（Prometheus / JSON） | 抓取令牌，或 `admin.access` |
| `GET` / `POST` | `/api/admin/api-keys`，`PATCH` / `DELETE` `/api/admin/api-keys/{id}` | 开放 API 密钥的列表、签发、调整额度、吊销 | 列表 `admin.access`；其余 `roles.manage` |
| `GET` | `/api/admin/api-keys/usage/export` | 导出全体密钥的用量（CSV） | `admin.access` |
| `GET` | `/api/health` | 健康检查 | 公开 |

### 开放 API（`/api/v1`）{#index-open-api}

逐个接口的入参、返回与状态码见[开放 API 使用规范](/api/open-api#index)。「作用域」是 API Key 上的，绑定账号同时要有对应的权限点。

| 方法 | 路径 | 用途 | 作用域 |
| --- | --- | --- | --- |
| `POST` | `/api/v1/convert` | 结构化 JSON 转化（同步，最多 500 行，可不落库；可选 `materialLibraryId` 在指定库里找物料） | `boms:read`；`persist: true` 时 `boms:write` |
| `POST` | `/api/v1/convert/async` | 结构化 JSON 转化（异步，最多 10,000 行；可选 `materialLibraryId`） | `boms:write` |
| `POST` | `/api/v1/boms/import` | Excel 异步导入（最多 50 MB） | `boms:write` |
| `GET` | `/api/v1/jobs/{id}` | 查询异步任务 | `boms:read` |
| `POST` | `/api/v1/jobs/{id}/retry-auto-sync` | 自动联动失败的连接一键重试 | `deliveries:write` |
| `GET` | `/api/v1/boms`、`/api/v1/boms/{id}` | 列出 BOM、读 BOM 与行 | `boms:read` |
| `GET` | `/api/v1/boms/{id}/export` | 取转化结果（`json` / `odoo_json` / `odoo_csv`） | `boms:read` |
| `GET` | `/api/v1/boms/compare` | 换版对比：五类差异与可以沿用结论的行（每一行带 `rowKey`） | `boms:read` |
| `POST` | `/api/v1/boms/{id}/carry-over` | 把旧版的人工结论整批沿用到新版，引用的子 BOM 一起带过去 | `reviews:write` |
| `GET` / `POST` | `/api/v1/boms/compare/sessions` | 对比记录的列表 / 建记录 | `boms:read` / `reviews:write` |
| `GET` | `/api/v1/boms/compare/sessions/{id}` | 一份对比记录 | `boms:read` |
| `POST` / `DELETE` | `/api/v1/boms/compare/sessions/{id}/decisions`、`…/decisions/{decisionId}`、`…/finalize` | 逐行取舍、撤销、定稿 | `reviews:write` |
| `GET` | `/api/v1/materials` | 分页查物料（可选 `libraryId` 只看一个库）；每项带 `libraryId` | `materials:read` |
| `POST` | `/api/v1/materials/match` | 批量物料匹配建议（可选 `materialLibraryId` 在指定库里找物料） | `materials:read` |
| `GET` / `POST` | `/api/v1/material-libraries` | 可用的物料库 / 新建自己的私有物料库 | `libraries:read` / `libraries:write` |
| `GET` / `PATCH` / `DELETE` | `/api/v1/material-libraries/{id}` | 一个物料库 / 改名或改说明 / 删除私有库 | `libraries:read` / `libraries:write` |
| `POST` | `/api/v1/material-libraries/{id}/import` | 往物料库导入物料表（Excel 异步，经队列与 Worker） | `libraries:write` |
| `GET` / `POST` / `DELETE` | `/api/v1/material-libraries/{id}/members` | 成员清单 / 添加成员或改角色 / 移除成员 | `libraries:read` / `libraries:write` |
| `GET` / `POST` | `/api/v1/material-libraries/{id}/revisions` | 修订历史 / 回滚到某一版（写成新修订） | `libraries:read` / `libraries:write` |
| `GET` | `/api/v1/material-libraries/{id}/export` | 导出物料库为 Excel 工作簿 | `libraries:read` |
| `GET` / `POST` | `/api/v1/customers` | 客户列表（按客户范围）/ 新建客户 | `customers:read` / `customers:write` |
| `GET` / `PATCH` | `/api/v1/customers/{id}` | 一个客户 / 修改客户 | `customers:read` / `customers:write` |
| `GET` / `POST` | `/api/v1/projects` | 客户范围内的项目清单 / 新建项目 | `projects:read` / `projects:write` |
| `GET` / `POST` | `/api/v1/deliveries` | 交付台账 / 生成交付包 | `deliveries:read` / `deliveries:write` |
| `GET` | `/api/v1/reports/analytics` | 运营统计报表 | `reports:read` |
| `GET` | `/api/v1/usage`、`/api/v1/usage/export` | 这把密钥的用量（JSON / CSV） | 任意作用域 |
| `GET` | `/api/v1/openapi.json` | OpenAPI 3.1 规范 | 公开 |
| `GET` | `/api/v1/health` | 健康检查（多一个 `apiVersion`） | 公开 |

## 一次完整的调用 {#walkthrough}

```bash
BASE=https://autobom.example.com
J='-H Content-Type:application/json'
O="-H Origin:$BASE"     # 带 Cookie 的请求要带来源，见上面「认证」一节

# 1. 登录，保存 Cookie
curl -s -c cookies.txt -X POST $BASE/api/auth/login $J \
  -d '{"identifier":"admin@example.com","password":"…"}'

# 2. 上传（multipart）
curl -s -b cookies.txt $O -F customerId=<客户ID> -F "file=@bom.xlsx" $BASE/api/bom/import
# → {"success":true,"importJobId":"…","status":"queued",...}

# 3. 轮询任务
curl -s -b cookies.txt $O "$BASE/api/import-jobs/<importJobId>?depth=0"
# → status: "completed"；finalStats 里有 bomFile、matchingRun、matchedRows、pendingRows

# 4. 读取待确认的行，并确认第一行的首选候选
curl -s -b cookies.txt $O "$BASE/api/bom/<bomFileId>/rows?status=matched&limit=20"
curl -s -b cookies.txt $O -X POST $BASE/api/bom-rows/<rowId>/review $J \
  -d '{"action":"confirm_candidate","candidateId":"<候选ID>"}'

# 5. 导出
curl -s -b cookies.txt $O -X POST $BASE/api/bom/<bomFileId>/export
curl -s -b cookies.txt $O "$BASE/api/exports/<exportJobId>"
```

各步的详细字段见 [认证](/api/auth)、[BOM 转化](/api/bom)、[人工确认](/api/review)、[站内通知](/api/notifications)、[匹配](/api/matching)、[交付与报表](/api/deliveries-reports)、[报价单](/api/quotations)、[开放 API 使用规范](/api/open-api)。
