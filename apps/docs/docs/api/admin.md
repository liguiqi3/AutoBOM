---
title: 后台与系统接口
description: 用户管理（含查看与吊销他人的在线会话）、后台数据导入、导入任务重试与回滚、新建客户、导出任务查询、队列监控与任务外箱重发、数据维护、系统诊断、按追踪号查接口错误、健康检查、监控指标、开放 API 密钥
sidebar_position: 8
---

本页是工作台与后台共用的「管理类」接口。开放 API 密钥的签发、出站 Webhook 与外部系统连接在[公共 API v1 与企业系统集成](/api/integrations)里有完整的说明（第 1 节与第 6 节），这里只列密钥的三个接口。物料主数据（类目、制造商、变更申请、合并）见[物料与物料治理接口](/api/materials)。

## 用户管理 {#users}

有「管理用户」权限点的账号（预置角色里只有系统管理员）。接口带着操作人执行、不绕过访问控制：能分派哪个角色、能不能动这个账号，由用户集合的钩子判断，与后台表单是同一处规则——不能分派权限或数据范围超过自己的角色；只有系统管理员能分派系统管理员角色、能改动系统管理员的账号。

### 创建用户 {#create-user}

`POST /api/admin/users`

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `email` | string | 是 | 合法的邮箱 |
| `password` | string | 是 | 至少 8 位 |
| `role` | string | 否 | 角色的编码（预置的是 `admin`、`engineer`、`user`、`auditor`，也可以是后台新建的角色），默认 `user`。库里存的是角色记录的 ID，接口按编码收 |
| `accessibleCustomerIds` | string[] | 否 | 客户范围，默认空 |
| `username` | string | 否 | |
| `phone` | string | 否 | 中国大陆手机号，必须唯一 |

返回 `{ "success": true, "userId": "…" }`。

### 编辑用户 {#update-user}

`PATCH /api/admin/users/{id}`（以下字段均可选）

| 字段 | 说明 |
| --- | --- |
| `status` | `active`、`pending_verification`、`disabled`、`locked` |
| `role` | 角色的编码 |
| `phone` | 手机号；传空字符串表示清除 |
| `accessibleCustomerIds` | 客户范围 |

返回 `{ "success": true, "userId": "…" }`。所有改动都写审计（`admin_create_user`、`admin_update_user`），一次操作只记一条，快照里不含密码与令牌，角色记编码。

两个接口的状态码：

| 状态码 | 原因 |
| --- | --- |
| `401` | 未登录 |
| `403` | 没有「管理用户」权限点；分派系统管理员角色；改动系统管理员的账号 |
| `422` | 邮箱或手机号已被使用；角色不存在；分派了权限或数据范围超过自己的角色；经编辑接口改自己的账号（避免自锁）；没有可更新的字段 |
| `404` | 用户不存在（仅编辑接口） |

权限不足的原因会点名缺的权限点（「当前账号没有「用户：管理」权限。」），按请求语言返回。

有「用户：管理」权限点的账号还能查看、吊销别人的在线会话：`GET /api/admin/users/{id}/sessions` 与 `DELETE /api/admin/users/{id}/sessions`，入参与返回见[认证接口 › 在线会话](/api/auth#sessions)。

:::note 为什么没有删除用户的接口
有过业务记录的账号在数据层就被禁止删除，只能停用——否则「这一行是谁确认的」就断了。要下线一个账号，把 `status` 设为 `disabled`。
:::

## 后台数据导入 {#imports}

`POST /api/admin/imports`（`multipart/form-data`，要有「数据导入」权限点：预置角色里是系统管理员与物料工程师。价格数据导入还要「价格：维护」权限点）

| 字段 | 说明 |
| --- | --- |
| `jobType` | `rule_import`、`material_import`、`truth_import`、`price_import` |
| `file` | 规则导入只接受 `.json`；其余接受 `.xlsx` / `.xlsm`。大小上限 200 MB |
| `materialLibraryId` | 物料导入（`jobType=material_import`）可带：写进哪个物料库，不给是系统库；要用得了这个库 |

物料导入的目标库与权限（见[我的物料库](/api/materials#libraries)）：只有「物料库：自建维护」、没有「数据导入」的账号也能发起物料导入，但目标必须是他自己的私有库——指向系统库或别人的库回 `403`。往私有库导入保留工作簿自己的物料编码，不换成 AB 编号（系统库照旧换号）。

```json
{ "success": true, "importJobId": "…", "storedFileId": "…", "status": "queued", "duplicate": false }
```

队列任务的 ID 由「导入类型 + 文件哈希」构成，同一文件在队列保留期内重复提交只执行一次：上一次的队列任务还在时不新建任务，返回那一条任务（`duplicate: true`，`status` 是它的当前状态）。

价格数据导入的文件怎么填、结果怎么看，见[报价单（成本与报价）](/user-guide/quotations#import)。

### 下载导入模板 {#import-template}

`GET /api/admin/imports/template?type=price_import`（要有「数据导入」权限点）

返回一个 `.xlsx` 附件，按导入器认的表头与示例行现生成（价格表、价格条目、汇率三张表，另有一页说明；示例行是编造的，导入前删掉）。模板里没有业务数据，所以不另外要「价格：维护」。目前只有价格数据导入有模板，别的类型回 `404`。

| 状态码 | 原因 |
| --- | --- |
| `401` | 没登录 |
| `403` | 没有「数据导入」权限点 |
| `404` | 这个导入类型没有模板 |

## 重试导入任务 {#retry}

`POST /api/import-jobs/{id}/retry`（无请求体，要有「导入任务：重试」权限点：预置角色里是系统管理员与物料工程师）

仅状态为**失败**或**已取消**的任务可以重试。重试沿用原任务的来源文件与全部参数（客户、导入配置、排列、匹配策略），执行前先清理上一次留下的半成品数据，可以放心重复调用。

```json
{ "success": true, "status": "queued" }
```

重试会让任务的 `retryCount` 加一，并写一条 `retry_import` 审计。

| 状态码 | 原因 |
| --- | --- |
| `403` | 没有「导入任务：重试」权限点；任务属于数据范围之外的客户；价格数据导入还要「价格：维护」权限点 |
| `404` | 任务不存在 |
| `422` | 任务不是失败或已取消状态；或任务缺少来源文件 |

## 回滚导入任务 {#rollback}

`POST /api/import-jobs/{id}/rollback`（无请求体，要有「导入任务：回滚」权限点：预置角色里是系统管理员与物料工程师）

撤销一次导入产生的数据。哪些任务能回滚、回滚删掉什么：

| 任务 | 什么时候能回滚 | 回滚删掉什么 |
| --- | --- | --- |
| BOM 转化（含重新解析） | 任务已完成，且生成的 BOM 上还没有人工确认记录 | 这次导入新建的 BOM 及其全部行、匹配运行、候选与转化结果文件；来源文件与暂存记录保留 |
| 规则导入 | 这次导入新建了草稿版本，且版本仍是草稿 | 这个规则版本及其中的全部规则 |
| 真值表、物料库导入 | 不能：它们按业务键更新已有记录，没有改之前的快照 | — |

回滚在队列里执行，接口受理后立即返回「回滚中」。过程中 `GET /api/import-jobs/{id}` 的 `rollbackStatus` 依次是 `rolling_back`、`rolled_back`；失败时是 `failed`，原因在 `rollbackError`。执行放进一个数据库事务：失败时一条都不会删，处理掉原因之后可以重新发起。受理与完成各写一条 `rollback_import` 审计。

```json
{ "success": true, "status": "rolling_back" }
```

| 状态码 | 原因 |
| --- | --- |
| `401` | 未登录 |
| `403` | 没有「导入任务：回滚」权限点；或任务属于数据范围之外的客户 |
| `404` | 任务不存在 |
| `422` | 任务不能回滚：类型不支持、没有完成、正在回滚、已经回滚过、生成的 BOM 上已有确认记录（原因里带条数）、规则版本已发布或归档、生成的数据已不在 |

任务记录本身不能经后台或 Payload REST 修改（`PATCH /api/import-jobs/{id}` 返回 403）：状态、统计、重试与回滚的字段只由上传、重试、回滚这些入口写入。

## 新建客户 {#customers}

`POST /api/customers`（要有「客户：维护」权限点；Payload REST，「名称不可重复、编码自动生成」这两条规则写在客户集合的钩子里）

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `name` | string | 客户名称，必填，最多 120 字，不可重复（不区分大小写） |
| `code` | string | 客户编码，可留空：纯英文名称取大写原文，中文名称生成 `CUST-XXXX` |
| `aliases` | array | 客户的其它叫法，每项是 `{ "value": "…" }` |
| `notes` | string | 备注 |

```json
{ "message": "…", "doc": { "id": "…", "name": "示例电器", "code": "CUST-0042" } }
```

名称已存在时返回 `422`，编码与别的客户重复时返回 `400`，原因都在 `errors[].message` 里。查询、修改、删除同样是 Payload REST。

## 物料搜索建议 {#material-search}

`GET /api/materials/search?q=<关键词>`（已登录）

按物料编码、标准名称、制造商 PN 做包含匹配，返回最多 10 条，用于手工绑定的输入建议。入参与返回见[物料与物料治理接口 › 检索建议](/api/materials#search)；类目、制造商、变更申请与合并也都在那一页。

## 导出任务状态 {#exports}

`GET /api/exports/{exportJobId}`（要有「导出任务：查看」权限点）——见 [BOM 转化接口](/api/bom#export-status)。

## 队列监控 {#queues}

`GET /api/admin/queues`（要有「进入后台」与「导入任务：查看」权限点）

```json
{
  "success": true,
  "monitor": {
    "available": true,
    "activeBomLocks": 0,
    "outbox": { "pending": 0, "failed": 0, "dispatchedLast24h": 12 },
    "queues": [
      {
        "name": "import-queue",
        "waiting": 0,
        "active": 0,
        "completed": 12,
        "failed": 1,
        "delayed": 0,
        "paused": 0,
        "recentFailed": [
          {
            "id": "bom-import-…",
            "name": "bom-import",
            "queue": "import-queue",
            "state": "failed",
            "attemptsMade": 3,
            "timestamp": "2026-12-03T02:00:00.000Z",
            "failedReason": "…",
            "stacktrace": "…",
            "dataSummary": { "importJobId": "…", "bomFileId": "…" }
          }
        ],
        "recentActive": []
      }
    ]
  }
}
```

六条队列（`import-queue`、`matching-queue`、`export-queue`、`notification-queue`、`quotation-queue`、`maintenance-queue`）各自的等待、运行、完成、失败、延迟、暂停条数，以及最多 15 条最近失败（最新的在前）与 10 条正在运行的任务。任务参数只带可展示的几个字段（任务 ID、BOM、客户等），不展开整份参数。`outbox` 是任务外箱的三个数：待派发、派发失败、近 24 小时已派发。Redis 连不上时 `available` 为 `false`，原因在 `error` 里。

### 重试或清理任务 {#queue-actions}

`POST /api/admin/queues`——三种动作，各有各的权限点：

| `action` | 还要传 | 权限点 | 做什么 |
| --- | --- | --- | --- |
| `retry` | `queue`、`jobId` | 导入任务：重试 | 把一条失败的任务重新入队 |
| `remove` | `queue`、`jobId` | 数据：维护 | 从队列里清理掉一条任务 |
| `flush_outbox` | 不用 | 进入后台 + 导入任务：重试 | 把任务外箱里最多 100 条派发失败的记录重置为待派发并立刻再派发一次 |

```json
{ "success": true, "queue": "import-queue", "jobId": "…", "action": "retry" }
{ "success": true, "ok": true, "action": "flush_outbox", "reset": 3, "dispatched": 3, "failed": 0 }
```

`reset` 是这次重置了几条，`dispatched` 是派发成功几条，`failed` 是仍然失败几条。

| 状态码 | 原因 |
| --- | --- |
| `401` | 未登录 |
| `403` | 没有「进入后台」，或没有这个动作各自的权限点；原因里点名权限点 |
| `404` | 任务不存在或已被清理 |
| `422` | 未知的队列、缺少任务 ID、不认识的 `action`；重试的不是失败的任务；清理的是运行中的任务 |

每次操作写一条 `retry_queue_job`、`remove_queue_job` 或 `flush_job_outbox` 审计。

## 数据维护 {#maintenance}

两个接口都要「数据：维护」权限点（预置角色里是系统管理员与物料工程师）。后台的数据维护页（`/admin/maintenance`）走的就是它们；扫描、回收与清理本身在 Worker 里执行，接口只受理。

### 读对账结果与维护记录 {#read-maintenance}

`GET /api/admin/maintenance`

返回 `{ "success": true, "desk": { … } }`，`desk` 的内容：

| 字段 | 说明 |
| --- | --- |
| `storage` | 当前存储位置：`{ "backend": "s3" \| "local", "bucket": "…" }` |
| `settings` | 生效的设置：`orphanObjectGraceDays`、`autoReclaimOrphanObjects`、`jobOutboxRetentionDays`、`webhookDeliveryRetentionDays` |
| `active` | 排队中与执行中的记录数 `{ "queued", "running" }`（页面据此自动刷新） |
| `lastStorage` | 最近一次带着对账结果的记录 `{ "runId", "kind", "origin", "finishedAt", "scan", "sweep" }`；`scan` 是对账报告，`sweep` 是那一轮的回收结果（只扫描时为 `null`）。还没有时为 `null` |
| `lastRetention` | 最近一次保留期清理 `{ "runId", "finishedAt", "report" }`；还没有时为 `null` |
| `retentionCandidates` | 四类运行记录现在各可清理多少行 `{ "jobOutbox", "webhookDeliveries", "maintenanceRuns", "requestErrors" }` |
| `samples` | 最近一次对账的样例：最大的 20 个孤儿对象、对象缺失的记录、大小不一致的记录、最近回收掉的键 |
| `runs` | 最近 30 条维护记录（`id`、`kind`、`origin`、`status`、`requestedBy`、`startedAt`、`finishedAt`、`summary`、`samples`、`error`、`createdAt`） |

`scan` 报告节选：

```json
{
  "backend": "s3", "bucket": "autobom", "scannedAt": "2026-12-05T03:30:02.000Z",
  "truncated": false, "maxObjects": 200000,
  "objects": 1272, "objectBytes": 68157440, "records": 310, "recordBytes": 23068672, "otherBucketRecords": 0,
  "orphanObjects": 962, "orphanBytes": 45088768, "graceDays": 7,
  "reclaimableObjects": 955, "reclaimableBytes": 44700000,
  "missingObjects": 0, "sizeMismatch": 0,
  "byType": [{ "type": "export", "objects": 800, "bytes": 50000000, "orphanObjects": 600, "orphanBytes": 30000000 }]
}
```

`truncated` 为 `true` 表示对象超过 `maxObjects` 个，这一轮只核对了前 `maxObjects` 个。`otherBucketRecords` 是文件库里登记在别的存储位置上的记录数，它们不参与对账。

### 发起一轮维护 {#run-maintenance}

`POST /api/admin/maintenance/runs`

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `kind` | string | 是 | `storage_scan`（只扫描）、`storage_sweep`（对账并回收过了宽限期的孤儿对象）、`retention`（保留期清理） |
| `confirm` | boolean | 回收时必填 | 回收不可恢复：`kind` 为 `storage_sweep` 时必须带 `confirm: true` |

```json
{ "runId": "…", "status": "queued" }
```

| 状态码 | 原因 |
| --- | --- |
| `202` | 已受理：建了一条「排队中」的维护记录，由 Worker 执行 |
| `401` | 未登录 |
| `403` | 没有「数据：维护」权限点 |
| `422` | `kind` 不在三类之内；发起回收没有带 `confirm: true`（`code` 为 `confirm_required`） |

受理后按 `runId` 在 `GET /api/admin/maintenance` 的 `runs` 里跟进度（`queued` → `running` → `completed` / `failed`）。同一条记录只会执行一次；失败了不自动重试，处理之后重新发起。

### 维护记录 {#maintenance-runs}

每一轮维护追加一条 `maintenance-runs`（类型、触发方式、状态、发起人、开始与结束时间、结果汇总、样例、错误）。集合对接口只读，读取同样要「数据：维护」权限点；记录只由服务写入，任何角色都不能经接口新建、修改或删除：

```bash
GET /api/maintenance-runs?limit=20&sort=-createdAt
```

回收与清理的兜底（只看 `raw/` 前缀、宽限期、删前复核、只清已派发 / 已送达 / 已结束 / 过了 90 天的记录）与保留天数的含义见[队列与 Worker · 数据维护](/dev/queues#maintenance)。

## 触发一轮物料使用的同步 {#usage-sync}

`POST /api/admin/materials/usage/sync`，要「数据：维护」。与 Worker 的每分钟定时轮是同一个服务：按 BOM 复核的当前结论推导物料使用现状与日志，复用率的口径见[物料检索](/user-guide/materials#reuse)。首轮等于全量回填，可能要跑一阵；已有一轮在跑时回 `409`（数据库级的锁让后到的直接跳过，等下一轮即可）。未登录 `401`、没有权限点 `403`。

```json
{ "success": true, "summary": { "mode": "sync", "batchId": "…", "reviewsScanned": 12, "rowsConsidered": 9, "added": 3, "removed": 1, "updated": 2, "watermark": "…", "durationMs": 240 } }
```

`mode` 取 `backfill`（第一次运行，没有水位）/ `sync`（增量）/ `skipped`（已有一轮在跑，不会出现在成功响应里）；`watermark` 是这一轮结束后的水位（本轮开始时刻）。

## 系统诊断 {#diagnostics}

`GET /api/admin/diagnostics/capacity-trend`（要有「进入后台」权限点，`?days=` 取最近 1–90 天，默认 14）——导出容量与会话趋势的 CSV（每天一行：连接上限与当前连接、占用百分比、各状态连接、会话的活跃 / 过期 / 全部、可容纳进程数；没采到快照的日子 `recorded=0`），与 `diagnostics.capacityTrend` 是同一份数据，运维台「容量与会话趋势」面板的「导出 CSV」链接指向它。

`GET /api/admin/diagnostics`（要有「进入后台」权限点）——运维台同一份数据：应用版本、Node 与平台、运行时长与内存、PostgreSQL 版本、迁移条数 / 最新批次 / 最近 10 条、活跃的 BOM 任务互斥锁、依赖健康、消息渠道状态（只含提供方名与缺失项，不含密钥）、存储用量（按文件类型的统计与最大的 20 个文件）、容量与多实例（`capacity`）与最近 14 天的容量趋势（`capacityTrend`）。节选：

```json
{
  "success": true,
  "diagnostics": {
    "appVersion": "0.27.0",
    "nodeVersion": "v24.23.0",
    "platform": "linux/x64",
    "uptimeSeconds": 812,
    "memoryRssMb": 214,
    "postgresVersion": "17.2",
    "migrationsCount": 28,
    "latestBatch": 17,
    "activeBomLocks": 0,
    "health": { "ok": true },
    "messaging": { "ok": true },
    "storage": { "backend": "s3", "bucket": "autobom", "totalFiles": 12, "totalBytes": 204800 }
  }
}
```

## 按追踪号查接口错误 {#request-errors}

`GET /api/admin/request-errors?requestId=<追踪号>`（要有「进入后台」权限点）。接口回 500 时响应里带着追踪号（正文 `requestId`、响应头 `x-request-id`），凭它查落库的那一条记录。追踪号不分大小写、首尾空白不计；格式不对（不是 12 位大写字母与数字）或查不到都回 `record: null`，不报错。

```json
{
  "success": true,
  "record": {
    "id": "3f1c…",
    "requestId": "A1B2C3D4E5F6",
    "method": "POST",
    "path": "/api/rule-versions",
    "status": 500,
    "errorName": "Error",
    "errorMessage": "…",
    "errorCode": "23505",
    "stack": "…",
    "userId": "0cbe…",
    "appVersion": "2.0.0",
    "createdAt": "2026-12-11T02:18:30.000Z"
  },
  "accountLabel": "admin@example.com"
}
```

| 字段 | 说明 |
| --- | --- |
| `record` | 那一条记录。`method`、`path`、`errorCode`、`stack`、`userId`、`appVersion` 可能是 `null`：出错时没有请求对象、错误没有代码、没有登录会话 |
| `accountLabel` | 账号的邮箱，给界面显示用；记录没有账号时为 `null` |

| 状态码 | 原因 |
| --- | --- |
| `401` | 未登录 |
| `403` | 没有「进入后台」权限点 |

原因与调用栈是落库之前脱敏过的样子（连接串里的口令、`password=` 这类键值、`Authorization` 头已抹掉），只给管理员看。全部记录在后台的 `request-errors` 集合（系统分组，只读）；哪些情况不落库、保留多久见[可观测性 · 接口错误记录](/dev/observability#request-errors)。

## 健康检查 {#health}

`GET /api/health`（公开）

```json
{
  "success": true,
  "status": "ok",
  "checks": { "database": { "ok": true }, "redis": { "ok": true }, "objectStorage": { "ok": true } },
  "timestamp": "2026-11-25T02:00:00.000Z"
}
```

任何一项检查失败时返回 **HTTP 503**、`status` 为 `degraded`，对应的检查项带 `message` 说明原因。未配置对象存储时跳过该项检查。适合用作负载均衡的健康探针与监控采集。

## 监控指标 {#metrics}

`GET /api/metrics`（要鉴权，见下）

默认返回 Prometheus 文本格式（`text/plain; version=0.0.4`），加 `?format=json` 返回同样内容的 JSON：

```json
{
  "success": true,
  "generatedAt": "2026-12-04T08:00:00.000Z",
  "samples": [{ "name": "autobom_workers_alive", "type": "gauge", "labels": {}, "value": 1 }],
  "errors": []
}
```

鉴权二选一：请求头 `Authorization: Bearer <METRICS_TOKEN>`（环境变量 `METRICS_TOKEN` 至少 16 位，没配置时这条路关闭），或者已登录且有「进入后台」权限点的会话。没凭据返回 401，权限不够返回 403。

某个采集器失败时接口仍然返回 200：`errors` 里写明是哪个采集器、什么原因，文本格式里对应 `autobom_metrics_collector_ok{collector="…"}` 变成 0，其余指标照常输出。指标清单、抓取配置与告警建议见[生产部署 · 监控指标](/deploy/production#metrics)。

## 开放 API 密钥 {#api-keys}

要有「角色：管理」权限点（预置角色里只有系统管理员）。后台 `/admin/integrations` 的签发、吊销与调整额度走的就是这三个接口，都写审计；另有一个只读的列表接口，有「进入后台」权限点就能调。

### 列表 {#list-api-keys}

`GET /api/admin/api-keys`：最新的 100 把密钥，返回 `{ "success": true, "keys": […], "total": 12 }`。每把密钥的字段同签发的返回，但**没有完整密钥**（只存了前缀与哈希）。数据范围受限的账号只看得到自己范围内的。

### 签发 {#issue-api-key}

`POST /api/admin/api-keys`

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `name` | string | 是 | 名称，最多 120 个字符 |
| `scopes` | string[] | 是 | 至少一个作用域：`boms:read`、`boms:write`、`materials:read`、`materials:write`、`deliveries:read`、`deliveries:write`、`reports:read`、`webhooks:manage`、`reviews:write` |
| `ownerId` | string | 否 | 绑定账号，默认是操作人自己 |
| `allowedCustomers` | string[] | 否 | 额外的客户范围限制，与绑定账号的范围取交集 |
| `rateLimitPerMinute` | integer | 否 | 每分钟限流，10 到 10000，默认 120 |
| `dailyConversionQuota` | integer \| null | 否 | 每日转化额度，1 到 1000000；不传或 `null` 表示不限 |
| `expiresAt` | string | 否 | 过期时间（ISO 8601） |

返回 `201` 与 `{ "id", "name", "keyPrefix", "scopes", "ownerId", "rateLimitPerMinute", "dailyConversionQuota", "expiresAt", "plainTextKey" }`，`plainTextKey` 是完整密钥，只在这一个响应里出现。

### 吊销 {#revoke-api-key}

`DELETE /api/admin/api-keys/{id}`：把密钥停用，返回 `{ "id", "isActive": false }`。密钥记录与它的用量历史都保留。

### 调整每日转化额度 {#update-api-key-quota}

`PATCH /api/admin/api-keys/{id}`，请求体 `{ "dailyConversionQuota": 500 }`；传 `null` 表示不限。返回 `{ "id", "dailyConversionQuota" }`，审计里记着从多少改到多少。新额度对下一次转化请求立即生效；调得比今天已用的还低时，这把密钥今天的转化请求都会被拒。

三个接口的状态码：

| 状态码 | 原因 |
| --- | --- |
| `401` | 未登录 |
| `403` | 没有「角色：管理」权限点 |
| `404` | 密钥（吊销、调整额度）或绑定的账号（签发）不存在 |
| `422` | 字段不合法：名称为空、没有作用域、额度或限流超出范围 |

### 导出全体密钥的用量 {#export-api-usage}

`GET /api/admin/api-keys/usage/export?days=30`：要有「进入后台」权限点，不要求「角色：管理」。把近 N 天（1 到 90，默认 7）里每个密钥每一个有记录的日子导出成 CSV（UTF-8 带 BOM、CRLF 换行），列依次是 `key_prefix`、`key_name`、`owner_email`、`is_active`、`daily_conversion_quota`、`day`、`requests`、`conversions`、`converted_rows`、`rate_limited`、`denied`。已删除的密钥也在内（只剩前缀，其余列为空）。响应头 `Content-Disposition` 带文件名；未登录回 `401`，没有权限点回 `403`。后台 `/admin/integrations` 用量面板上的「导出近 30 天（CSV）」走的就是它。

## 导入任务与用户的读取 {#reads}

这两类资源的读取直接用 Payload REST，并由集合访问控制决定范围：

```bash
GET /api/import-jobs?limit=20&sort=-createdAt        # 管理员、工程师、审计员看到全部；普通用户只看到自己触发的 BOM 转化任务
GET /api/import-jobs/{id}?depth=0                   # 不在范围内返回 404
GET /api/users/me                                   # 当前登录人
```
