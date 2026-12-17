---
title: 企业集成
description: 外部连接与凭据、Odoo / Jira / Confluence 连接器的协议与幂等、转化完成后的自动联动、追溯台账与健康看板、Odoo 插件的结构与两版兼容，以及怎么验证
sidebar_position: 5.5
---

AutoBOM 把 BOM 内容写到外部系统（Odoo、Jira、Confluence）的代码都在 `modules/integrations`。调用方要怎么用见[公共 API 与企业系统集成](/api/integrations)；这里讲实现、几条不变量与验证方式。模块依赖 `platform`、`notify`、`bom`、`matching` 与 `conversion`。

## 代码落点 {#code}

| 文件 | 内容 |
| --- | --- |
| `collections/IntegrationConnections.ts` | 外部连接：类型、模式、地址、凭据的环境变量名、非机密参数、客户、启用状态、自动联动开关与开启人 |
| `collections/ExternalLinks.ts` | 追溯台账：站内实体（BOM、交付记录、物料变更申请）与外部对象（Odoo 的 BOM 与工程变更、Jira 问题、Confluence 页面）的对应关系、同步状态、最近同步时间与同步摘要 |
| `services/connectors.ts` | 三个连接器、一键同步、Jira 入站 Webhook、连接加载与凭据读取 |
| `services/headlessConvert.ts` | 结构化 JSON 的同步转化（落库与实时匹配）、结构化结果导出、Odoo 载荷的拼装 |
| `services/asyncConvert.ts` | 异步转化：校验、去重（咨询锁）、建任务、入事务外箱 |
| `services/odooPayloadSchema.ts` | Odoo `mrp.bom` 载荷的 zod 校验 |
| `services/autoSync.ts` | 转化完成后的自动联动与失败重试 |
| `services/telemetry.ts` | 健康看板的聚合，以及给指标端点并入的集成口径 |

## 外部连接与凭据 {#connections}

连接是后台的一条记录（`/admin/collections/integration-connections`，读要「进入后台」，增删改要「角色：管理」）：

- `type`：`odoo` / `jira` / `confluence` / `generic_erp`；`mode`：`mock`（离线模拟，默认）或 `live`（生产直连）；`baseUrl`（`mock` 模式可以写 `mock://odoo`）。
- **凭据不入库**：`secretEnvKey` 只填环境变量名，口令本身放在运行应用与 Worker 的进程环境里。取不到时有两条明确的错误：生产直连却没填变量名（422）、变量名填了但环境变量没设（422）。
- `config` 是非机密参数：Odoo 的 `db` 与 `username`、Jira 的 `email` / `projectKey` / `issueType`、Confluence 的 `email` / `spaceId` / `parentPageId`。
- `customer` 留空表示对所有客户生效。`isActive` 停用后调用回 422。

`loadConnection` 是所有连接器的统一入口：不存在 404、已停用 422、类型不匹配 422。

## 三个连接器 {#connectors}

三个连接器的共同点：

- **可替换的传输函数**：所有 HTTP 调用都经一个传入的 `fn`（默认是 `fetch`），`mock` 模式下不联网。集成用例用可放行、可按事件失败的替身把并发摆成确定的顺序。
- **幂等靠追溯台账**：同一连接对同一份 BOM 的第二次调用是「更新」而不是「新建」，依据是 `external-links` 里记下的外部对象标识（Odoo 的 `mrp.bom` id、Jira 的 issue key、Confluence 的 page id）。远端对象已经不在时重新创建。
- **成功写入与台账、审计、完成事件在同一个事务里**（`commitSyncSuccess`）：事件登记失败则台账一起回滚，调用以失败返回。「外部系统已写成功、本地事务回滚」时重跑靠上面的幂等兜底。
- 外部系统调用失败回 502；认证失败回 401。把 BOM 内容写出 AutoBOM 的调用都要 `deliveries:write` 作用域（会话鉴权要 `bom.export` 权限点）。

| 连接器 | 协议 | 做什么 |
| --- | --- | --- |
| Odoo | JSON-RPC 2.0（`/jsonrpc`）：`common.authenticate` 取 uid，`object.execute_kw` 读写模型 | 成品按 `default_code` 找或建 `product.template`（类型 `consu`）；子件先确保 `product.product` 存在；`mrp.bom` 首次创建、之后按台账里的 id 原地 `write` 并整批替换行。**未匹配的行不写入 Odoo** |
| Jira | REST v3（`/rest/api/3/issue`），正文是 ADF 富文本 | 把未匹配与待补库的清单建成工单；同一 BOM 已有未关闭工单时原地更新（`action: updated`），远端已关闭才新建（`action: created`）。入站 Webhook 把工单状态回流到台账 |
| Confluence | REST v2（`/wiki/api/v2/pages`） | 发布转化质量报告与未匹配补库表（可带 ECO 差异）；同一 BOM 再次发布时版本号加一、原地更新 |

对照 Odoo 源码核实过的几条（17.0 与 18.0）：`mrp.bom.product_tmpl_id` 必填、`type` 只有 `normal` / `phantom`、`code` 没有唯一约束；`product.template.type` 只有 `consu` / `service`（旧的 `product` 取值非法），`product.product` 经 `_inherits` 代理 `type`；`default_code` 在 template 上可查可写；`execute_kw` 的 `kwargs` 是第 7 个参数。

## 转化完成后的自动联动 {#auto-sync}

连接上打开「转化完成后自动同步」（`autoSyncOnComplete`，默认关闭）后，该客户范围内（连接未限定客户时是全部客户）的 BOM 转化完成时自动同步过去：

1. 导入 Worker 在转化完成时，把「任务置为完成」与「向事务外箱写入 `export-queue` 的 `auto-sync-bom` 任务」放进同一个事务；规划阶段出错不影响导入本身。
2. 任务逐连接执行：范围是「已启用 + 打开了开关 + 未绑定客户或与 BOM 同客户」的连接，与请求里的 `pushBack` 按连接去重。单个连接失败不中断其余连接。
3. **运行时再次核验授权**：开关由关变开时记下开启人与时间；执行时以开启人（或提交人）的身份核对账号仍是启用状态、具备 `bom.export`、客户范围覆盖当前 BOM，不满足就把这一个目标记为失败并继续。缺少这道检查时，已停用的管理员仍能把数据写出——反向验证证实过。
4. 结果回写任务的 `finalStats.autoSync`（`GET /api/v1/jobs/{id}` 的 `autoSync`），审计 `sync_external_auto`，失败的目标在汇总落库时登记 `integration.sync.failed` 事件，并向开启人或提交人发站内通知（外部同步完成 / 外部同步失败）。
5. 失败的连接可以一键重试（`POST /api/v1/jobs/{id}/retry-auto-sync`，要 `deliveries:write`）：只重试失败的目标，已经成功的不重复推送；按 BOM 加锁，等锁 15 秒超时回 409。

开关的开启人字段由集合的 `beforeChange` 钩子维护：由关变开时记下，之后改连接的其它配置不覆盖，关闭时清空。

## 追溯台账与健康看板 {#telemetry}

每一次成功的同步在 `external-links` 里有一条记录：连接、提供方、外部对象类型与标识、地址、对应的站内实体、同步状态、摘要（含触发方式 `manual` / `auto`）、最近同步时间。BOM 详情页的外部同步条读的就是它。

`GET /api/admin/integrations/metrics?hours=24` 聚合指定时间窗内的转化、自动联动、外部追溯、Webhook 投递、活跃密钥与打开自动同步的连接数；同一份聚合经 `integrationMetricSamples` 并入指标端点（`lib/metrics` 不引用业务模块，业务口径由模块换算成样本后并入）。

## Odoo 插件 {#odoo-addon}

`integrations/odoo/autobom_plm_connector/`，支持 Odoo 17 与 18，依赖 `mrp`：

| 文件 | 内容 |
| --- | --- |
| `__manifest__.py` | 版本（`x.y.z`，两版通吃）、许可证、安装钩子 |
| `models/mrp_bom.py` | 清单与清单行上的字段、**Convert with AutoBOM** 与 **Apply AutoBOM Result** 两个动作、定时任务的处理函数 |
| `models/res_config_settings.py` | 设置页：服务器地址、API 密钥、默认客户编码、是否自动创建标准物料 |
| `views/mrp_bom_views.xml` | 清单表单与列表上的按钮与字段（xpath 同时匹配 17 的 `<tree>` 与 18 的 `<list>`） |
| `data/ir_cron.xml` | 每 2 分钟的定时任务：把记着任务号的清单的结果写回 |
| `hooks.py` | 安装钩子：只在 17 上补 `ir.cron` 的 `numbercall` / `doall`（18 已删掉这两个字段） |

点击按钮后的流程：清单行整理成转化请求（行 ID、来源物料编码、工程师填的料号、描述、数量、位号）→ 500 行以内走同步接口当场写回，超过时走异步接口（请求里最多等 45 秒，等不到就把任务号记在清单上，由按钮或定时任务写回）→ 写回时把行的物料换成标准物料、记下来源物料与置信度。幂等键由清单 ID、行数与**行内容哈希**组成，转化把物料换成标准物料不改变它：重复点击命中同一次转化。

两版兼容上踩过的坑（都写进了离线用例或静态检查）：

- 清单版本号只能写 `x.y.z`：带 Odoo 主版本前缀的写法在另一版上是 `invalid manifest`。
- `ir.cron` 的 `numbercall` / `doall` 在 18 里已删：数据文件只写两版都有的字段。读源码的静态检查没发现，是真的装了一次才暴露的。
- 清单的 `license` 只能是 Odoo 认可的取值：安装时不校验，**升级时**才校验，写错会让插件从第一个版本起就升不了级。仓库是 Apache-2.0，对应 `Other OSI approved licence`。
- 落库模式的结果是从 `bom_rows` 重建的，原始行数据里的 `external_line_id` 要专门带回，否则插件一行都对不上。

## 验证方式 {#verification}

| 层 | 怎么做 |
| --- | --- |
| 单元与集成 | `tests/int/headlessAndIntegrations`、`asyncConvert`、`autoSync`、`integrationResilience`、`eventOutbox` 系列与 `apiV1AndWebhooks`。外部系统全是替身（`mock` 模式零外网）；每轮都有反向验证（把防护改坏一处，确认有用例失败） |
| 插件离线用例 | `integrations/odoo/tests/test_connector_payload.py`，不启动 Odoo、零网络，仓库根目录 `python -I` 运行 |
| 端到端 | `enterpriseIntegrations`、`asyncConvert`、`autoSync`（生产模式、真实 Worker、替身连接）；`odooInterop` 对着真实的 Odoo 17 / 18（没配置时不跑） |
| 真实 Odoo | 本机从源码起 17.0 与 18.0：安装插件 → 互操作端到端 4 条 → 升级一次（流水线里的 `odoo` 作业用的是官方镜像） |

没有做的：Jira / Confluence 在真实系统上的核对（需要 Atlassian 的开发环境），目前只有替身与对照源码。

## 相关页面 {#next}

- [开放 API 网关](/dev/open-api)
- [队列与 Worker](/dev/queues)
- [可观测性](/dev/observability)
- [安全设计](/dev/security)
