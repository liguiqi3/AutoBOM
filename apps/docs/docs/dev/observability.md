---
title: 可观测性
description: 健康检查、Prometheus 指标的采集与隔离、Worker 心跳、队列监控与运维台、集成健康看板、数据维护台、日志与审计各自管什么、代码在哪里、怎么扩展
sidebar_position: 5.7
---

AutoBOM 的可观测性由七块组成，各管一件事：

| 要回答的问题 | 去哪里看 | 代码 |
| --- | --- | --- |
| 服务活着吗，依赖通不通 | `GET /api/health`、`GET /api/v1/health` | `lib/health/checks.ts` |
| 请求量、错误率、延迟、Worker 是否活着、队列积压 | `GET /api/metrics`（Prometheus） | `lib/metrics/*`、`src/instrumentation.ts` |
| 队列、外箱、失败任务现在什么状态 | 运维台 `/admin/ops` | `lib/queue/monitor.ts`、`components/admin/OpsView.tsx` |
| 哪个接口出过意外错误、因为什么 | 运维台 `/admin/ops` 的「按追踪号查接口错误」、后台的 `request-errors` 集合 | `lib/errors/*`、`modules/platform/services/requestErrors.ts`、`components/admin/RequestErrorLookup.tsx` |
| 外部系统联动与 Webhook 最近健康吗 | `/admin/integrations` 的健康卡片 | `modules/integrations/services/telemetry.ts` |
| 对象存储与库里的记录对不对得上，日志清了没有 | 数据维护台 `/admin/maintenance` | `modules/platform/services/maintenance*.ts`、`storageMaintenance.ts`、`dataRetention.ts` |
| 谁在什么时候改了什么 | 审计日志（后台「审计」页与各记录的「操作审计」页签） | `modules/platform/services/audit/`（`record.ts`、`sanitize.ts`、`hooks.ts`）、`collections/AuditLogs.ts` |

指标的抓取配置与告警建议在[生产部署 · 监控指标](/deploy/production#metrics)。

## 健康检查 {#health}

`runHealthChecks()`（`lib/health/checks.ts`）并行探测三项，各自 2 秒超时：数据库（新建一条短连接执行 `SELECT 1`）、Redis（`PING`）、对象存储（`HeadBucket`；三项 S3 变量没配置时视为通过，因为退化了本地目录）。全部通过回 200，否则 503，响应体带每一项的 `{ ok }`，不通的是 `{ ok: false, reason }`——`reason` 是原因归类（`timeout` 探测超时、`unreachable` 连不上或被掐断、`dns` 名字解析不出来、`tls` 证书问题、`auth` 认证或授权失败、`misconfigured` 缺环境变量、连接串里的库不存在或对象存储的桶配错、`unknown` 认不出来），不带驱动的原始报错（里面可能有内网地址与账号）。归类先看驱动的错误代码与报错文字，认不出时再看对象存储的 HTTP 状态码；Redis 的报错取自它的事件（连接那一步自己只回「Connection is closed.」）。两个入口都不需要登录；原始报错在后台总览与诊断导出里看（都要登录）；`/api/v1/health` 多一个 `apiVersion`。

健康检查只回答「通不通」，不含任何业务信息，可以交给负载均衡或容器编排当探针。

## 指标端点 {#metrics}

`GET /api/metrics`，默认 Prometheus 文本格式（`text/plain; version=0.0.4`），`?format=json` 输出同样的内容，`Cache-Control: no-store`。

**鉴权二选一**（`lib/metrics/token.ts`）：请求头 `Authorization: Bearer <METRICS_TOKEN>`（至少 16 位，只放环境变量；两边各自做 SHA-256 再 `timingSafeEqual`，耗时与长度无关），或登录且有「进入后台」权限点的会话。没凭据 401，权限不够 403。令牌不成立再查会话时要先去掉 `authorization` 头——这一版 Payload 会优先把 Bearer 头当成会话令牌去验，带着一个错的抓取令牌就不肯再看 cookie。`METRICS_TOKEN` 没配或不足 16 位时令牌路径整个关闭（不足 16 位启动时告警）。

### HTTP 采集在服务器层 {#http-capture}

`lib/metrics/http.ts` 订阅 Node `diagnostics_channel` 的 `http.server.request.start` / `http.server.response.finish`（新旧两种字段名都认），不经过路由代码，页面、接口、后台都算在内。路径归一成路由模板（UUID → `:id`、数字 → `:n`、长十六进制 → `:hash`、`_next` 整段折叠），模板总数上限 300、超出归到 `other`——否则被乱拼的路径会把标签基数撑爆。连接被掐断的请求不会 finish，用响应的 `close` 兜底：在途数靠它回落，并按 499 计。

`src/instrumentation.ts` 的 `register()` 里订阅。两个只有真实服务器上才看得到的问题（v0.40.0 实测）：

- **生产模式下端点里一条 HTTP 指标都没有**：Turbopack 把 instrumentation 入口与各路由入口分别打包，同一个注册表在一个进程里有两份。采集状态与注册表改挂 `globalThis`（与 `getDbPool` 同一做法），并有单元用例「重新加载模块后两份共用同一份状态」。
- **开发模式下服务起不来**：Next 把 `instrumentation.ts` 按 Node 与 Edge 两个运行时各编译一份，`register()` 必须带 `NEXT_RUNTIME` 判断（`!== 'edge'`），否则 Edge 那份去打包 `node:diagnostics_channel`，健康检查直接 500。有结构守护用例。

### 采集器各自隔离 {#collectors}

`lib/metrics/collect.ts` 的 `runCollector` 给每个采集器带 3 秒超时并行跑：失败只把 `autobom_metrics_collector_ok{collector}` 置 0，并在 JSON 的 `errors` 里带原因，端点照常 200（Prometheus 把非 200 当成抓取失败，会让整批指标断掉）。

| 采集器 | 指标 |
| --- | --- |
| 进程 | 内存（RSS、堆）、启动时间与运行时长、事件循环延迟（P99 与最大值）、`autobom_build_info` |
| HTTP | `autobom_http_requests_total{method,route,status}`、`autobom_http_request_duration_seconds`（直方图）、`autobom_http_requests_in_flight` |
| 数据库 | `autobom_db_pool_connections`（`getDbPool()` 这一个共享连接池的总数 / 空闲 / 等待；不含 Payload 自己的 Drizzle 连接池） |
| 队列 | 六条队列各自的状态计数、BOM 锁的持有数、事务外箱三态 |
| Worker | `autobom_workers_alive`、`autobom_jobs_processed_total`、`autobom_job_duration_seconds_sum` / `_count`（按队列与任务名） |
| 业务口径 | 集成与开放 API 的 24 小时聚合：转化任务、自动联动、外部追溯、Webhook 投递、活跃密钥、连接数——由集成模块的 `telemetry.ts` 换算成样本经 `extra` 并入，`lib` 不引用业务模块 |

### Worker 一侧 {#worker}

`lib/metrics/workerStats.ts`：`createWorker(队列名, 处理函数, concurrency)` 建队列的 Worker，并给每个任务包一层计时与统计（成功记完成、抛错记失败后原样抛出），结果 `HINCRBY` 进 Redis；`startWorkerHeartbeat` 立刻写心跳键（`autobom:metrics:worker:heartbeat:<实例>`，90 秒过期）、每 30 秒续期、退出时删掉自己的键。读写都带超时（连接是 `maxRetriesPerRequest: null`，Redis 不可达时命令会无限排队），写不进去只吞掉——统计不能拖垮任务。

HTTP 与进程指标是单个 Web 进程的数据，重启后从 0 开始（`rate()` 自己处理重置）；多实例部署时每个实例是一个抓取目标。`next start` 在本项目是单进程。

## 队列监控与运维台 {#ops}

运维台 `/admin/ops`（要「进入后台」权限点）把日常运维要看的几样放在一页：队列监控（每条队列的等待、活跃、完成、失败、延迟与各任务的处理速率与耗时）、事务外箱（待派发 / 派发失败 / 已派发，可「重发外箱任务」）、最近失败任务（最新的 15 条，可重试或移除）、指标端点面板（配了抓取令牌时给出可直接粘进 Prometheus 的抓取配置）。数据来自 `GET /api/admin/queues`，动作（重试、移除、重发外箱）经 `POST /api/admin/queues`，各自要对应的权限点（「导入任务：重试」等），读取不记审计、动作记审计。

「最近失败任务」按失败时间倒序取——之前取的是最早的 15 条，失败任务积累超过 15 条后新失败的永远看不到（自运维台上线起就是这样，v0.44.0 修掉）。

## 接口错误记录 {#request-errors}

接口回 500 时，响应里带着一个追踪号（正文 `requestId`、响应头 `x-request-id`）。这一条意外错误除了进服务端日志，还落进 `request_errors` 表，管理员不用拿到日志就能查。

- **写入**（`lib/errors/record.ts`，由 `handleRouteError` 调用；路由把请求对象传进去才落库，守护用例 `routeCalls.test.ts` 扫着每一个路由处理文件）：只记方法、路径（不带查询串）、状态码、错误的名称 / 原因 / 代码 / 调用栈、应用版本，以及登录会话的账号——请求头里带 `payload-token` cookie 时才去认账号，开放 API 用密钥调用的不记账号。不取请求体、查询串与请求头。
- **脱敏**（`lib/errors/summarize.ts` 的 `redactSecrets`）：连接串里的 `user:password@`、`password=…`、JSON 里的 `"password": "…"`、`Authorization` 头、Bearer 令牌，取值整段换成 `***`；原因至多 1,000 个字符、调用栈至多 4,000 个字符、路径至多 200 个字符。脱敏失败时这一条不落库（宁可不记，也不把口令写进库），只进日志。
- **不拖慢响应**：认账号至多等 0.4 秒，取连接 0.6 秒，写入 0.8 秒（那一条 INSERT 自己带 2 秒的语句超时）。等不及就先回响应，写入在后台接着做；取不到连接（池子满）时只记日志。落库的任何失败都不影响回响应。
- **不刷库**（`lib/errors/budget.ts`）：每个进程一份额度——先给 20 个令牌，之后每 5 秒补一个，每个 UTC 日至多 1,000 条；超出的只在服务端日志里，日志写明没有落库。多实例部署时各算各的。
- **读取**：后台的 `request-errors` 集合（系统分组）只有「进入后台」权限点读得到，新建、修改、删除一律关闭；`GET /api/admin/request-errors?requestId=<追踪号>`（同样要「进入后台」）按追踪号查一条，追踪号不分大小写，格式不对或查不到都回 `record: null`。运维台 `/admin/ops` 上是查询框与最近 20 条，每条的追踪号链到集合里的记录。
- **保留期**固定 90 天（不走系统设置），由每日维护的保留期清理删掉，删了才写一条 `prune_request_errors` 审计；数据维护页的「保留期」表里有这一类。

三处会漏：Payload 自带的接口不经 `handleRouteError`、超出每个进程的额度、数据库取不到连接（见[后端架构 · 已知限制](/dev/backend#limitations)）。

## 集成健康看板 {#integration-health}

`/admin/integrations` 顶部的四张健康卡片：近 24 小时的 BOM 转化（接口 JSON 与 Excel）、自动联动的状态分布、外部追溯（自动 / 手动、按系统）、Webhook 成功率与超时待发数，另有活跃的 API 密钥数与打开了自动同步的连接数。数据来自 `GET /api/admin/integrations/metrics`（要「进入后台」），页面上目前固定 24 小时。

## 数据维护台 {#maintenance}

`/admin/maintenance`（要「数据：维护」权限点）：存储对账（对象与文件库逐条对，分成对得上 / 孤儿对象 / 对象缺失 / 大小不一致）、孤儿对象回收（默认只报告；四道保险）、保留期与现在可清理的数量（任务外箱、Webhook 投递日志、数据维护记录、接口错误记录、已过期登录会话五类）、最近 30 条维护记录。实现见[队列与 Worker · 数据维护](/dev/queues#maintenance)。

运维台（`/admin/ops`）的「容量与多实例」一屏（`lib/capacity.ts`）只读展示数据库连接上限与各状态条数、每进程连接池与可容纳进程估算、登录会话与多实例就绪项；同一份数据在 `loadSystemDiagnostics().capacity` 与 `GET /api/admin/diagnostics` 里。「容量与会话趋势」面板（`lib/capacityTrend.ts`、`lib/capacityTrendStore.ts`，v2.39.0）显示最近 14 天的每日容量快照与告警阈值（默认 80% / 95%，在系统设置里改）：Worker 每 5 分钟检查一次，当天第一次运行时采一行写进只读集合 `system-metrics-daily`（多个 Worker 用一把咨询锁互斥，保留 120 天）；同一份数据在 `diagnostics.capacityTrend` 里，`GET /api/admin/diagnostics/capacity-trend` 可导出 CSV。

## 日志与审计 {#logs-audit}

- **日志**用 `console.*`，没有引入日志库。启动时的环境校验以 `[env]` 开头；消息出口以 `[messaging]` / `[messaging:mock]` 开头；Worker 的每个定时器每轮打一行 JSON（`level`、`message` 与这一轮的计数，例如 `job outbox relay tick`、`webhook stale recovery tick`、`api usage maintenance tick`），任务完成时是 `import job completed` 这样的一行并带任务 ID。接口的意外错误是 `[api] internal error <追踪号>` 一行、后面跟着整份原始错误（库里只有脱敏之后的摘要）；落库没有成功时另有一行 `[api] request error <追踪号> not recorded (<原因>)`。日志是给人看的，要留痕的以审计为准。
- **审计**是业务层面的留痕：谁、在什么时候、对哪条记录、做了什么、改前改后的快照（`sanitizeAuditSnapshot` 脱敏后）。写入要加入当前事务（项目里走 `recordAudit` 带 `req`），详见[权限、访问控制与审计](/dev/access-control#audit)。审计动作的叫法在词典里（六种语言），单元用例守着「源码里写进审计的模块与动作，中文与英文里都必须有叫法」。
- **读取不记审计**（与 `/api/admin/queues`、`/api/metrics` 一致）：指标与监控端点只读，不产生审计噪音。

## 新增一块可观测性 {#adding}

- 新的采集器：在 `lib/metrics/collect.ts` 注册并返回 `{ name, collect }`，自动获得 3 秒超时与 `autobom_metrics_collector_ok`；业务口径不要在 `lib` 里引用业务模块，走 `extra` 并入。
- 新的队列任务：用 `createWorker` 建 Worker 就自动有吞吐与耗时；任务自己要打点时用 `lib/metrics/registry.ts` 的计数器 / 仪表 / 直方图（状态挂 `globalThis`，标签顺序无关，`NaN` 丢弃）。
- 新的后台维护任务：每轮结束写一行汇总日志；要留痕的写审计（维护台的清理都是「删掉了才留一条审计」）。
- 改动 `instrumentation.ts` 后，开发模式与生产模式各实测一次：开发模式只有真实启动才看得出 Edge 编译的问题，生产模式只有真实服务器上看得出模块状态两份的问题。
