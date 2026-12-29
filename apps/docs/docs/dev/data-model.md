---
title: 数据模型与追溯链
description: 74 个业务集合与 1 个全局配置按域分组、从原始文件到审计日志的追溯链、各实体的状态机、数据不变量、索引与迁移
sidebar_position: 2
---

AutoBOM 的数据都在 PostgreSQL 里，由 Payload CMS 的集合（collection）定义表结构与访问控制。截至 2026-12-30，业务代码里共定义 **74 个业务集合**：68 个直接写明 slug 的集合，加 6 个由工厂函数生成的 `staging-*` 暂存集合；它们全部定义在 `apps/web/src/modules/<业务域>/collections/` 下，`src/payload.config.ts` 只做汇总。此外还有 Payload 自带的 4 个内部集合与 1 个全局配置 `system-settings`。

设计上的核心要求是**可追溯**：任何一行匹配结果都能回答「来自哪份文件、哪次导入、用的哪个规则版本、谁确认的」；任何一份报价单都能回答「按哪天的价格与汇率算的、每一次计价时每一行是多少、谁在什么时候发布、导出过哪几份文件」。本页讲集合、关系、状态与不变量；模块怎么组织见[后端架构](/dev/backend)，队列怎么消化这些表见[队列与 Worker](/dev/queues)。

## 集合口径与总表 {#inventory}

三种口径不要混：

- **业务集合 74 个**：68 个直接写名的 + 6 个 `staging-*`（`modules/conversion/collections/StagingRecords.ts` 的 `makeStagingCollection` 工厂生成，后台导航里隐藏）。
- **Payload 内部集合 4 个**：`payload-kv`、`payload-locked-documents`、`payload-preferences`、`payload-migrations`，由 Payload 自建自管，业务代码不直接读写。
- **全局配置 1 个**：`system-settings`（`modules/platform/globals/SystemSettings.ts`），站点名、复核时限默认值、保留期等系统级设置。

下表的「配置文件」列是相对 `apps/web/src/modules/` 的路径；「主要关系」列只列关系字段（Payload 的 relationship），箭头指向被引用的集合。

| 域 | 集合 slug | 用途 | 主要关系 | 配置文件 |
| --- | --- | --- | --- | --- |
| BOM | `bom-files` | BOM 文件主档：版本标识、行数、解析状态、复核队列与四眼审批字段、生命周期与冻结、合并拆分来源 | `file`→stored-files、`customer`、`project`→projects、`importJob`、`uploadedBy`、`sourceBoms`→bom-files | `bom/collections/BomFiles.ts` |
| BOM | `bom-rows` | BOM 行：原始行数据、客户编码、制造商 PN、位号、行状态；引用的子 BOM（多级 BOM） | `bomFile`、`customer`、`subBom`→bom-files（可空） | `bom/collections/BomRows.ts` |
| BOM | `bom-status-transitions` | 生命周期流转与冻结记录，只追加 | `bomFile`、`customer`、`actor`→users | `bom/collections/BomStatusTransitions.ts` |
| BOM | `delivery-records` | 交付台账：每一次生成的交付包 | `bomFile`、`customer`、`project`、`exportTemplate`、`packageFile`→stored-files、`deliveredBy` | `bom/collections/DeliveryRecords.ts` |
| BOM | `bom-export-templates` | 按客户或全局定义的自定义导出模板 | `customer`（可空） | `bom/collections/BomExportTemplates.ts` |
| BOM | `compare-sessions` | 对比记录：做过取舍的一次对比（两个版本、一份 BOM 的转换前后、或两个上传的文件），记着两边的输入、当时的汇总、应定与已定的处数、进行中 / 已定稿；只由对比服务写 | `customer`、`baseBom`、`targetBom`、`bomFile`→bom-files（按类型用其一）、`leftFile`、`rightFile`→stored-files、`createdBy`、`finalizedBy`→users | `bom/collections/CompareSessions.ts` |
| BOM | `compare-decisions` | 对比取舍：记录里每一处取舍（保留原始 / 确认更改 / 撤销），只追加；写出的复核结论按批次号与动作记在 `reviewBatchId` / `reviewAction` 上 | `session`→compare-sessions、`reverts`→compare-decisions（撤销时）、`customer`、`createdBy`→users | `bom/collections/CompareDecisions.ts` |
| 转化 | `stored-files` | 对象存储里每个对象的唯一登记 | `uploadedBy`→users | `conversion/collections/StoredFiles.ts` |
| 转化 | `import-jobs` | 导入任务：类型、状态、统计、错误、回滚过程 | `sourceFile`→stored-files、`triggeredBy`→users | `conversion/collections/ImportJobs.ts` |
| 转化 | `staging-bom-rows` 等 6 个 | 暂存记录：原始与标准化数据并存，校验通过才进正式记录 | `importJob`、`sourceFile` | `conversion/collections/StagingRecords.ts` |
| 转化 | `bom-import-profiles` | 客户导入配置：表头映射、正则清洗、行过滤 | `customer` | `conversion/collections/BomImportProfiles.ts` |
| 转化 | `conversion-profiles` | 转化方案：导入配置 + 匹配方案 + 导出模板一键套用 | `customer`、`importProfile`、`matchingProfile`、`exportTemplate` | `conversion/collections/ConversionProfiles.ts` |
| 匹配 | `matching-runs` | 匹配运行：创建时写死规则版本与方案快照 | `bomFile`、`customer`、`ruleVersion`、`triggeredBy` | `matching/collections/MatchingRuns.ts` |
| 匹配 | `matching-candidates` | 候选：名次、得分与得分明细、确认状态 | `matchingRun`、`bomRow`、`customer`、`material` | `matching/collections/MatchingCandidates.ts` |
| 匹配 | `matching-profiles` | 匹配方案：候选数、各项分值与阈值、策略开关 | `customer`（可空） | `matching/collections/MatchingProfiles.ts` |
| 复核 | `bom-row-reviews` | 人工结论，只追加，六种动作 | `bomRow`、`matchingRun`、`customer`、`selectedCandidate`、`selectedMaterial`、`reviewedBy` | `review/collections/BomRowReviews.ts` |
| 复核 | `bom-row-comments` | 行评论：内部备注与对客户的提问，只追加 | `bomRow`、`bomFile`、`customer`、`author`、`replyTo`、`mentions` | `review/collections/BomRowComments.ts` |
| 规则 | `rule-versions` | 规则版本：草稿 / 已发布 / 已归档 | `createdBy`、`sourceImportJob` | `rules/collections/RuleVersions.ts` |
| 规则 | `classification-rules`、`package-rules`、`regex-patterns` | 三类规则，全部挂在某个版本下 | `ruleVersion`→rule-versions | `rules/collections/` 下三个文件 |
| 规则 | `user-regex-rules` | 个人正则规则，不进版本 | `owner`→users、`customer`（可空） | `rules/collections/UserRegexRules.ts` |
| 规则 | `truth-records` | 客户真值表 | `customer`、`expectedMaterial`→materials、`sourceImportJob`、`ruleVersion` | `rules/collections/TruthRecords.ts` |
| 规则 | `rule-simulations` | 发布前仿真的记录：每次仿真追加一条，草稿、基线、样本、行数、两边的匹配率、丢失命中与首选变化的行数、门槛结论、规则指纹；不开放修改 | `draftVersion`、`baselineVersion`→rule-versions、`requestedBy`→users | `rules/collections/RuleSimulations.ts` |
| 规则 | `rule-simulation-rows` | 仿真的逐行记录：两个版本结果不一样的行（各记两边的结果），以及拿真值表核对、对不上的行（`kind` 为 `truth_mismatch`，另带 `truth` 一栏记真值记录给的类别与期望物料） | `simulation`→rule-simulations、`bomFile`→bom-files | `rules/collections/RuleSimulationRows.ts` |
| 物料 | `materials` | 物料主档：编码唯一（AB 编号）、标准名称、PN、默认封装；换号之前的原编号留在内部字段 `legacyCode` | `categoryNode`、`manufacturerRef`、`sourceImportJob` | `materials/collections/Materials.ts` |
| 物料 | `material-categories` | 类目树：多级继承，按类目定义参数模板 | 父节点→material-categories | `materials/collections/MaterialCategories.ts` |
| 物料 | `manufacturers` | 制造商主数据：统一品牌名、别名、优选等级 | 无关系字段 | `materials/collections/Manufacturers.ts` |
| 物料 | `material-parameters` | 标准化参数 | `material`→materials | `materials/collections/MaterialParameters.ts` |
| 物料 | `material-aliases` | PN 别名 | `material`→materials | `materials/collections/MaterialAliases.ts` |
| 物料 | `material-change-requests` | 物料变更申请与审批：新建、修改、停用、合并。`proposedChanges` 存拟变更内容；`previousChanges` 存审批通过那一刻各拟变更字段改之前的值（与拟变更内容同一口径；新建、合并、驳回的申请与升级前通过的申请为空） | `targetMaterial`、`duplicateMaterial`、`requestedBy`、`decidedBy` | `materials/collections/MaterialChangeRequests.ts` |
| 物料 | `material-libraries` | 物料库：物料、参数与别名挂在哪个库上，一次匹配只在一个库里找候选。系统库 `kind=system`（平台自带，升级时存量物料全部挂到它上面）与账号自建的私有库 `kind=private`（`owner` 是建立人，同一个人的库不同名）；`revision`（每成功导入或回滚一次加一）、`materialCount`、`contentHash` 与 `lastImportJob` 由导入与回滚服务写入 | `owner`→users、`lastImportJob`→import-jobs | `materials/collections/MaterialLibraries.ts` |
| 物料 | `material-library-members` | 私有物料库共享给哪些账号、各是什么角色（`viewer` / `importer` / `manager`）；同一库同一人一条，最多 50 个成员；只由成员服务写并留审计 | `library`→material-libraries、`user`→users、`addedBy`→users | `materials/collections/MaterialLibraryMembers.ts` |
| 物料 | `material-library-revisions` | 物料库的修订历史：每次导入与回滚一条，带来源文件与哈希、差异摘要与那一版的完整快照（快照只供回滚读，不下发）；同一库的修订号唯一，只追加 | `library`→material-libraries、`importJob`→import-jobs、`createdBy`→users | `materials/collections/MaterialLibraryRevisions.ts` |
| 客户 | `customers` | 客户主档：复核时限、四眼审批开关、品牌与报价偏好 | `preferredExportTemplate`、`preferredMatchingProfile` | `customers/collections/Customers.ts` |
| 客户 | `projects` | 项目 / 机型：把同一机型的多份 BOM 串成一条主线 | `customer` | `customers/collections/Projects.ts` |
| 身份 | `users` | 账号：角色、客户范围、两步验证、会话 | `role`→roles、`accessibleCustomers`→customers | `identity/collections/Users.ts` |
| 身份 | `roles` | 角色：权限点与数据范围，四个内置角色 | 无关系字段 | `identity/collections/Roles.ts` |
| 身份 | `verification-tokens` | 邮件 / 短信验证码：只存哈希 | 无关系字段 | `identity/collections/VerificationTokens.ts` |
| 报价 | `price-lists` | 价格表：供应商价或客户协议价、一种币种、一段生效期 | `customer`（可空） | `quotation/collections/PriceData.ts` |
| 报价 | `price-items` | 价格条目：阶梯价、起订量、交期 | `priceList`、`material` | `quotation/collections/PriceData.ts` |
| 报价 | `exchange-rates` | 汇率：1 外币兑人民币，按日期记 | 无关系字段 | `quotation/collections/PriceData.ts` |
| 报价 | `quotation-profiles` | 客户报价条款：币种、加价率、税率、有效期天数 | `customer`（每客户一条） | `quotation/collections/PriceData.ts` |
| 报价 | `quotations` | 报价单：明细是计算结果数组（多级 BOM 时每一行带着层级、父行、累计数量与引用的子 BOM），发布后不再改动 | `customer`、`bomFile`、`createdBy`、`exportFile`→stored-files；明细里的 `subBom`→bom-files（外键删除即置空） | `quotation/collections/Quotations.ts` |
| 报价 | `quotation-revisions` | 计价记录：每算一次留一条明细与合计的快照，只追加，用来对比任意两次计价 | `quotation`、`customer`、`pricedBy`→users | `quotation/collections/Quotations.ts` |
| 报价 | `quotation-runs` | 批量报价任务：范围、进度、每份结果 | `customer`、`triggeredBy` | `quotation/collections/Quotations.ts` |
| 加工费 | `processing-fee-lists` | 加工费规则库的版本：基线、可制造性检查项、出处、统一上调；draft / active / archived，同一时间只有一个现行（partial unique index 兜底），发布后不可改、只追加新版本 | `publishedBy`→users、`createdFrom`→自身 | `processingFee/collections/ProcessingFee.ts` |
| 加工费 | `processing-fee-code-maps` | 工作簿「加工费用代码」的人工映射：归一键 → 基线规则 id（空串是人工确认对不上），只由服务登记与覆盖 | `mappedBy`→users | `processingFee/collections/ProcessingFee.ts` |
| 平台 | `audit-logs` | 审计日志，只追加，写入前脱敏 | `actor`→users | `platform/collections/AuditLogs.ts` |
| 平台 | `api-keys` | 开放 API 密钥：库里只有哈希与前缀 | `owner`→users、`allowedCustomers`→customers | `platform/collections/ApiKeys.ts` |
| 平台 | `api-usage-daily` | 每密钥每日用量一行 | `key`→api-keys | `platform/collections/ApiUsageDaily.ts` |
| 平台 | `job-outbox` | 事务任务外箱：与业务记录同事务写入 | 无关系字段（任务载荷在 JSON） | `platform/collections/JobOutbox.ts` |
| 平台 | `webhooks` | 出站 Webhook 订阅：事件、签名密钥、重试 | `customer`（可空） | `platform/collections/Webhooks.ts` |
| 平台 | `webhook-deliveries` | 每一次投递的日志，只追加 | `webhook`→webhooks | `platform/collections/WebhookDeliveries.ts` |
| 平台 | `maintenance-runs` | 数据维护记录，只追加 | `requestedBy`→users | `platform/collections/MaintenanceRuns.ts` |
| 平台 | `request-errors` | 接口意外错误的记录：追踪号、方法与路径（不带查询串）、状态码、错误的名称 / 原因 / 代码 / 调用栈（写入前脱敏并截断）、应用版本；只由错误出口写入，保留 90 天 | `user`→users（可空；删账号时置空） | `platform/collections/RequestErrors.ts`（表由第 47 条迁移 `20261211_010000_request_errors.ts` 建，写入在 `lib/errors/record.ts`） |
| 平台 | `scheduled-reports` | 定时报表配置 | `customer`（可空）、`createdBy` | `platform/collections/ScheduledReports.ts` |
| 平台 | `system-metrics-daily` | 每日容量快照：每天一行（`day` 唯一），`snapshot` 存数据库连接、会话与每进程连接池数字；只由 `lib/capacityTrendStore.ts` 写入，保留 120 天 | 无关系字段 | `platform/collections/SystemMetricsDaily.ts` |
| 平台 | `media` | 后台上传的图片与附件 | 无关系字段 | `platform/collections/Media.ts` |
| 通知 | `notifications` | 站内通知：每个接收人一条，只追加 | `recipient`→users | `notify/collections/Notifications.ts` |
| 集成 | `integration-connections` | 外部系统连接：只存环境变量名，不存凭据 | `customer`（可空）、`autoSyncEnabledBy`→users | `integrations/collections/IntegrationConnections.ts` |
| 集成 | `external-links` | 站内实体与外部对象的双向追溯台账 | `connection`；本地实体按 `localCollection` + `localId` 字符串记 | `integrations/collections/ExternalLinks.ts` |

每个集合配置文件包含字段（`fields`）、访问控制（`access`）与钩子（`hooks`）；集合的 access 怎么写、审计怎么挂，见[权限、访问控制与审计](/dev/access-control)。

## 追溯链 {#traceability}

主链路从一份原始文件走到审计日志：

```mermaid
flowchart LR
  UP[上传] --> SF[stored-files 原始文件]
  SF --> IJ[import-jobs 导入任务]
  IJ --> ST[staging 五个暂存集合]
  ST --> BF[bom-files]
  BF --> BR[bom-rows]
  BR --> MC[matching-candidates 候选]
  RV[rule-versions 与三类规则] --> MR[matching-runs 匹配运行]
  MR --> MC
  BR --> RR[bom-row-reviews 人工结论]
  BR --> RC[bom-row-comments 行评论]
  RR --> AL[audit-logs 审计]
  BF --> TR[bom-status-transitions 流转记录]
```

物料库、真值表、规则库与价格数据的导入走同一条链：`stored-files` → `import-jobs` → 对应的 `staging-*` → 各自的正式记录（`materials` 及其参数与别名、`truth-records`、`rule-versions` 与三类规则、`price-lists` / `price-items` / `exchange-rates`）。逐段看字段怎么指向：

| 步骤 | 哪个字段指向哪里 | 要点 |
| --- | --- | --- |
| 1. 文件登记 | 上传先写对象存储，再在 `stored-files` 登记 | `storageKey` 唯一；`sha256`、`size`、`sourceType`（BOM / 物料库 / 真值表 / 规则库 / 价格数据 / 导出文件）、`uploadedBy` |
| 2. 导入任务 | `import-jobs.sourceFile` → `stored-files`；`triggeredBy` → `users` | 上传参数（客户、导入配置、排列、匹配模式、档位查询、复核安排）记在 `stagingStats`，重试与重新解析从这里继承；结果摘要在 `finalStats` |
| 3. 暂存 | `staging-*.importJob` → `import-jobs`；`staging-*.sourceFile` → `stored-files` | `rawPayload`（原始单元格值）与 `normalizedPayload`（标准化值）并存；`validationStatus`：`pending` / `valid` / `invalid` / `committed` / `skipped`，校验错误在 `validationErrors`；`dedupeKey` 去重。价格数据的 `normalizedPayload.sheet` 标明行来自哪张表（`priceLists` / `priceItems` / `exchangeRates`） |
| 4. 正式记录 | `bom-files.file` → `stored-files`；`bom-files.importJob` → `import-jobs`；`bom-rows.bomFile` → `bom-files`；`materials.sourceImportJob`、`truth-records.sourceImportJob`、`rule-versions.sourceImportJob` → `import-jobs`；三类规则的 `ruleVersion` → `rule-versions`；`truth-records.expectedMaterial` → `materials`；`price-items.priceList` → `price-lists`、`price-items.material` → `materials` | 暂存校验通过后在事务里批量写入；`bom-rows.rawData` 同样保留原始行 |
| 5. 匹配运行 | `matching-runs.bomFile` / `customer` / `ruleVersion` / `triggeredBy` | `ruleVersion` 在创建时写死（已发布版本里发布时间最新的一个，或显式指定的版本），之后不再变化；`stats` JSON 里带匹配方案与客户偏好的快照，方案后来改了也查得到当时用的什么 |
| 6. 候选 | `matching-candidates.matchingRun` / `bomRow` / `customer` / `material` | `rank`、`score`、`scoreBreakdown`（各项得分明细）、`reasonSummary`、`matchSource`（PN / 精准参数 / 档位 / 规则 / 真值增强）；`reviewStatus` 与 `isSelected` 由人工确认更新 |
| 7. 人工结论 | `bom-row-reviews.bomRow` / `matchingRun` / `customer`、`selectedCandidate` / `selectedMaterial`、`reviewedBy` | 只追加；`batchId` 把同一次批量操作写出的记录串起来；行评论 `bom-row-comments` 挂 `bomRow` / `bomFile` / `customer`，`replyTo` 与 `mentions` 也是关系字段 |
| 8. 审计 | `audit-logs.actor` → `users`；`targetType` + `targetId` 是字符串，不挂关系字段 | `beforeData` / `afterData` / `meta` 存变更前后快照与上下文；写入入口与脱敏见[权限、访问控制与审计](/dev/access-control) |

旁支集合各有自己的指针：导出与交付的文件回指 `stored-files`（`delivery-records.packageFile`、`quotations.exportFile` 与 `exportHistory[].file`、匹配运行的 `stats.conversionFile` 是 JSON 里存的文件 ID）；报价的 `quotations.bomFile` 回指 BOM（有报价单的 BOM 不能回滚、删除有守卫拦），`quotation-revisions.quotation` 回指报价单（报价单现在的明细就是它最近一条计价记录）；`external-links` 用 `localCollection` + `localId` 字符串指站内实体、`externalKey` 指外部对象（Odoo / Jira / Confluence）；`job-outbox` 不指任何集合，任务载荷在 `payloadData` JSON 里。

## 状态机 {#state-machines}

状态值与枚举以集合配置和各模块 `services/` 的代码为准。每台状态机写清谁来触发、是否留痕。

### 导入任务 `import-jobs.status` {#import-job}

```text
queued → running → completed
                ├→ failed     可重试（retryCount 递增）
                ├→ cancelled  可重试
                └→ skipped    同客户、同内容哈希的 BOM 已存在
```

任务由上传接口创建（`queued`），Worker 领取后置 `running`，成功置 `completed`，失败置 `failed` 并把错误逐条追加进 `errorDetails`。状态、统计、重试与回滚字段只由上传、重试、回滚的服务在系统层面写入：集合的 create 与 update 对 Payload REST 全部关闭。回滚不改变 `status`，另有一组字段：`rollbackable` 标记这类任务能不能撤销（BOM 转化为 true；规则导入只在新建了草稿版本时为 true），`rollbackStatus` 走 `rolling_back → rolled_back | failed`，失败原因在 `rollbackError`。回滚的执行过程见[队列与 Worker](/dev/queues)。

### BOM 解析与生命周期 {#bom-lifecycle}

解析进度 `bom-files.parseStatus`：

```text
uploaded → parsing → parsed → matching → completed
                             └→ failed
```

由导入 Worker 与匹配 Worker 在两个阶段更新；重新解析走同一条链。重新解析与重跑接口在入队前检查这个状态，处于 `parsing` 或 `matching` 时直接拒绝。

生命周期 `bom-files.lifecycleStatus` 加冻结位 `frozen` 是存储态：

```text
active ⇄ delivered（deliver / reopen_delivery）
active ⇄ archived （archive / unarchive）
任意（除 archived 外）⇄ 冻结（freeze / unfreeze）
```

状态机在 `packages/core/src/bom/lifecycle.ts`，六个动作只由 bom 模块的生命周期服务执行——在锁住 `bom_files` 行的同一事务里校验（权限点 `bom.lifecycle`、数据范围、状态合法性：已交付才能撤回、已归档才能取消归档、还有待处理行或审批未过不能交付）并落库，同时**追加一条 `bom-status-transitions`**（动作、前后阶段、前后生命周期、前后冻结、操作人、说明、时间），REST 与后台表单不开放写入。冻结或已交付、已归档的 BOM 拒绝一切修改类操作（人工确认、结论沿用、领取分派、四眼审批、行评论、重跑、重新解析）。对外展示的「阶段」（`converting` / `pending_review` / `in_review` / `pending_approval` / `ready_to_deliver` 等）不落库，读的时候由解析状态、复核进度与审批状态合成。交付台账 `delivery-records.status` 走 `generated → delivered | revoked`，写入经 bom 模块的交付服务。

### BOM 行与复核 {#row-status}

`bom-rows.currentStatus`：

```text
unprocessed → parsed → matched（有候选，未确认）
                    └→ needs_review（无候选，或被标为待处理）
matched / needs_review → confirmed | rejected | ignored（人工结论）
confirmed / rejected / ignored → 重新打开 → 回到 matched 或 needs_review
```

行状态只在三处变化：匹配完成（导入与重跑两个 Worker）、单行确认、批量确认。后两处在 review 模块的服务里（`modules/review/services/decisions.ts`），在锁住这份 BOM 的事务里同时写结论记录、候选标记与行状态。结论有六种（`bom-row-reviews.action`）：`confirm_candidate`、`manual_bind`、`reject_all`、`mark_pending`、`ignore_row`、`reopen`。结论记录只追加（update 与 delete 被访问控制完全禁止），「撤销一批」就是按 `batchId` 找出行、确认没人改过之后追加 `reopen`。重跑匹配时的沿用规则：候选序列未变化的行沿用最近一条结论（`reopen` 不沿用，追加新记录、保留原确认人），候选变化或没有候选可比的行按本轮结果回到待处理；沿用逻辑在 `modules/review/services/carryOver.ts`。

行上的贴装层 `bom-rows.layer` 是导入配置映射进来的一列文本。v2.22.0 起页面、导出与开放接口按它现算层号（顶面一类是第 1 层、底面一类是第 2 层、直接写了数字的照数字）：层号不落库，认法只在核心包 `packages/core/src/bom/layers.ts` 一处，见[BOM 详情 · 贴装层](/user-guide/bom-detail#placement-layers)。

四眼审批 `bom-files.reviewApprovalStatus`（客户开了「交付前需第二人审批」时）：

```text
not_required → pending → approved | rejected
                rejected ──→ pending（可以再次申请）
```

复核完成后由有权限的人申请，另一位**没有参与复核**的人通过或驳回（申请者本人不能审批）；未通过之前导出被拦。结论一有改动，待审批或已通过的审批自动作废（`modules/review/services/queue.ts` 的 `syncProgressLocked`）。这组字段只由 review 模块的服务写入，通过 / 驳回还会发 `bom.review.approved` / `bom.review.rejected` Webhook 事件。

### 匹配运行 `matching-runs.status` {#matching-run}

```text
running → completed | failed
```

运行由 Worker 在开始执行匹配时创建（创建即 `running`），失败时由 Worker 置 `failed` 并记录 `errorMessage`。重跑永远**新建**一条运行，不改旧的——每条运行连同它的候选、结论构成一个不可变的历史切片。集合枚举里还有 `queued` 与 `cancelled` 两个值：`queued` 是字段默认值，`cancelled` 目前没有代码路径写入（见[已知缺口](#gaps)）。方案与客户偏好的快照留在 `stats` JSON 里。

### 规则版本 `rule-versions.status` {#rule-version}

```text
draft → published → archived
  └──────────────────┘  草稿也可以直接归档；archived 是终态，不能回退
```

发布与归档走专门的流转接口（权限点 `rules.publish`），发布门槛要求三类规则齐全；发布后 `publishedAt` 写入、版本号锁定，它下面的三类规则不可增删改（集合钩子 `enforceVersionLifecycle` 与匹配模块的 `assertRuleVersionEditable` 双重把关）。已发布、已归档的版本不可删除；草稿删除前先清空自己的规则，且不能被任何 `matching-runs` 引用。匹配采用的版本是「已发布版本里发布时间最新的一个」（`isActive` 是读时算出的虚拟字段）。每个动作都写审计，版本上的 `hash` 字段由导入与复制路径计算，供追溯比对。

**发布前仿真的记录**（`rule-simulations`、`rule-simulation-rows`）每次仿真追加一条记录，逐行差异另存一行一条；拿真值表核对、对不上的行也存进这张表（第五种 `kind`，汇总在记录的 `summary.truthCheck` 里）；两个集合都不开放修改，结果不能事后改，要重来就再发起一次，新旧记录并存。

**发布可以加一道仿真门槛**（系统设置 `ruleSimulationGateEnabled`，默认关）。打开之后，草稿要有一份「算数」的仿真，且匹配率的下降没有超过 `ruleSimulationMaxRateDrop` 个百分点（默认 0，一降就拦）。算数指三点：仿真之后草稿名下的三类规则没有改过（记录上的 `rulesFingerprint` 与草稿现在的指纹相同）、仿真比的基线就是此刻运行采用的版本、设了固定样本清单（`ruleSimulationSampleBomFiles`）时仿真用的是这份清单。判定只认最新的一份已完成仿真，不往回找更早的。越过门槛要带原因（5 到 500 个字）：版本上记 `publishGateOverridden` 与 `publishGateReason`，审计里多一条 `publish_gate_overridden`。门槛开着的那次发布（越没越过都一样）把判定依据的那份仿真记在 `publishSimulation` 上，之后的改动就能从版本点到当时的逐行差异。删掉草稿时它名下的仿真记录与逐行差异一并删掉；删掉仿真记录时逐行差异一并删掉。

### 报价单与批量报价 {#quotation-status}

`quotations.status`（流转表 `QUOTE_TRANSITIONS` 在 `modules/quotation/services/pricing.ts`，判断只在 `services/quotations.ts` 的 `decideQuotation` 一处）：

```text
draft → issued → accepted | rejected
  │       └──────────────────┴→ voided
  └→ voided        accepted / rejected / voided 是终态
```

草稿可以整份重新计价；发布要求没有未处理的行（`openRows` 为 0）、缺价的行数为 0，发布时按客户条款算出有效期、记下汇率快照；发布之后只有状态会变。生成、重新计价、发布、状态流转只经 quotation 模块的服务（REST 与后台表单全只读），每个动作各记一条带语义的审计。批量报价 `quotation-runs.status` 走 `queued → running → completed | failed`：Worker 逐份生成草稿报价单，进度（`done` / `failed`）每处理一份写回一次，每份的成败记在 `results` 里，不自动重试。

计价记录 `quotation-revisions` 不是状态机，是只追加的流水：`revisionNo` 是第几次（每份报价单从 1 起），`origin` 记怎么来的——`create`（生成报价单）、`reprice`（重新计价）、`baseline`（补记：在计价记录之前生成的报价单，第一次重新计价时把当时那一份补成第 1 次）。报价单与它的第 1 条记录在同一个事务里写入；重新计价在同一份报价单的咨询锁（`1094864719`）里做，报价单的更新与记录的写入也在同一个事务里，所以不会记出两个同样的「第几次」，报错的那一次重新计价不留记录。记录一经写入不修改、不删除（create 之外对 REST 与后台全关，create 也只由服务经 Local API 做）。

### 其余小型状态机 {#minor-status}

| 集合 | 状态 | 流转与触发 |
| --- | --- | --- |
| `material-change-requests` | `pending → approved \| rejected` | 四类申请（新建、修改、停用、合并）；创建与审批只经 materials 模块的服务，申请人不能审批自己的申请（防自审），落库在事务里。审批通过时在动物料之前把各拟变更字段改之前的值写回申请（`previousChanges`），同时写进这条审批的审计（变更前、变更后成对） |
| `webhook-deliveries` | `pending → delivered \| failed` | Worker 认领后投递（认领保证重复派发只发一次），失败按订阅配置的次数重试；失败的可重放；日志只追加 |
| `maintenance-runs` | `queued → running → completed \| failed` | 每日定时或人工发起；一条记录只认领一次，失败不自动重试，可人工重新发起 |
| `rule-simulations` | `queued → running → completed \| failed` | 发起时与入队同一个事务新建；Worker 只处理还在排队的记录，失败不自动重试，原因记在 `failureCode` 与 `errorMessage` 上，要重来就再发起一次 |
| `job-outbox` | `pending → dispatched \| failed` | 与业务记录同事务写入、提交后派发；连续失败 10 次标 `failed`，可人工重放 |
| `price-lists` | `draft / active / archived` | 价格表在后台维护；参加计价的是启用状态的价格表 |
| `staging-*` | `pending → valid \| invalid → committed \| skipped` | 校验、提交由各导入服务推进 |

## 关键字段与不变量 {#invariants}

这些是数据层的底线，改动前先确认没有破坏：

1. **暂存先于正式**。不可信的解析行一律先落 `staging-*`：`rawPayload` 必填，`normalizedPayload` 与校验错误并存；校验通过才批量写正式记录。
2. **匹配运行引用的规则版本写入后不再变化**。`matching-runs.ruleVersion` 在创建时写死，业务代码里没有改它的路径；匹配只读这一次运行指定的版本，规则包也按它加载一次。
3. **不覆盖历史，只新增**。人工结论（`bom-row-reviews`）与行评论只追加，update / delete 对 REST 与后台表单全关；重跑新建运行与新候选，不改旧运行；报价单的历次导出都留在 `exportHistory`，不被后一次顶掉；发布前仿真的记录与逐行差异（`rule-simulations`、`rule-simulation-rows`）只由仿真服务新建与回填，create 与 update 对 REST 与后台表单全关；计价记录（`quotation-revisions`）只由生成与重新计价追加，三条路（新建、修改、删除）对 REST 与后台全关，报价单的明细被重新计价整份覆盖时，旧的那一份已经在记录里；对比取舍（`compare-decisions`）只追加，改主意是再记一条「撤销」，三条路对 REST 与后台全关，对比记录（`compare-sessions`）的进度与状态只由对比服务改；审计只追加。
4. **`stored-files.storageKey` 唯一**。它是对象与业务数据之间的唯一登记，业务记录只引用文件库、不直接认对象；删除前有依赖守卫（`requireNoDependents`）：还有 `bom-files.file` 引用的文件删不掉。
5. **上传幂等靠内容哈希**。同一客户上传内容相同的文件只对应一份 BOM（按 `sha256` + 客户查重），任务记录上留 `sourceHash`；队列任务的 ID 规则见[队列与 Worker](/dev/queues)。
6. **审计只追加**。`audit-logs` 的 create 之外一律关闭；快照写入前脱敏，口令、哈希、会话不落审计。
7. **账号删不得就停用**。写过人工结论或行评论、标过已解决的账号删除会被钩子拦下（会破坏审计链路），正确做法是停用；角色同理——内置角色与还有账号在用的角色不能删。
8. **删除守卫成串**。`bom-files` 删除前查行、流转记录、运行、报价单、评论，以及别的 BOM 的行对它的子 BOM 引用（这个外键是「删除即置空」，不拦的话引用会被悄悄清掉）；`bom-rows` 查候选、结论与评论；`matching-runs` 查候选与结论；`rule-versions` 查运行；`import-jobs` 查五类暂存。要删一条核心记录，先没有东西指着它。
9. **数据范围靠两个字段族**。带客户归属的集合（BOM 全家、运行与候选、结论与评论、真值表、价格表、报价单、外链台账、Webhook 与报表配置等）有 `customer` 关系字段；带人的集合用 `triggeredBy` / `uploadedBy` / `owner` / `createdBy` / `requestedBy` 这类字段。三档数据范围（全部 / 授权客户 / 仅本人）把这些字段转成查询条件，没有可用范围字段的集合对受限角色一律不给看——细节见[权限、访问控制与审计](/dev/access-control)。
10. **Payload 内部集合与业务无关**。`payload-locked-documents` 是 Payload 的文档编辑锁表，`payload-preferences` 存后台界面偏好，`payload-migrations` 记录迁移批次，`payload-kv` 是键值存储。本项目没有启用 Payload 的草稿模式，业务代码与集合配置不直接读写这四个集合（生成类型之外只在迁移 SQL 里见到它们的伴随表）。

报价与价格的纯日期字段（`rateDate`、`validUntil`、价格生效期）一律存 UTC 零点：字段上挂了 `normalizeDay`（`modules/quotation/services/dates.ts`），`'YYYY-MM-DD'` 与后台表单提交的本地零点时间戳归到同一天，读的时候取 ISO 串前十位。报价单号 `QT-<年份>-<五位序号>` 取自数据库序列 `quotation_number_seq`（`20261130_090000_quotation.ts` 建），并发不重号。对比两次计价时，合计的差要与逐行金额的差加起来相等：金额都是保留两位小数的数，换成「分」的整数再相减（`services/versionDiff.ts` 的 `centsOf`），页面上与导出的文件里都带着这一步核对的结果（`balanced`）。

**物料编号是 AB 编号。** `materials.materialCode` 从 2026-12-19 起统一为 `AB` 加数字：导入物料库时由「物料编号 / 物料编码」一列换号——纯数字左补零到 11 位（超过 11 位的照原样接在 `AB` 后面），带字母或符号的按顺序换成 `AB9` 开头的 11 位数字，已是 AB 编号的不变（换号规则见[导入文件的格式 · 物料编号的自动换号](/dev/import-formats#materials-ab-code)）；已导入的库由升级迁移自动换好，换号会撞号的行进暂存记录。原编号只留在 `materials.legacyCode` 内部字段上：只有带 `data.maintain` 权限点的账号能在后台看到它，页面、导出与开放接口不返回这个字段；历史报价单明细里的编号是报价当时的记录，不回改。后台手工新建与修改物料、物料变更申请里改编码，这一版保存时不强制换号（填什么存什么）。

多级 BOM 的引用记在行上：`bom-rows.subBom` 指向 `bom-files`，可空、带索引，外键是「删除即置空」（所以 `bom-files` 删除前另有守卫）。引用合不合适在 `bom-rows` 的变更钩子里核对（`modules/bom/services/subBom.ts` 的 `guardRowSubBom`），后台表单、Payload REST 与工作台走同一道关：引用变了才管；子 BOM 要存在、与这一行是同一个客户、不能是自己所在的 BOM、不成环、至多 10 层（`@autobom/core` 的 `SUB_BOM_MAX_LEVELS`）；冻结、已交付、已归档的 BOM 不改，设置与取消都一样。报价单明细的每一行记着 `level`（第几层）、`parentLine`（父行的序号）、`totalQty`（累计数量）与 `subBom`（这一行引用的子 BOM），明细按先父后子排、`lineNo` 在一份报价单里唯一；小计只加第一层，材料成本按叶子行加，子装配那一行不会被算两遍。引用这一列只在取锁并核对之后才写得进去：设置引用时先取一把事务级咨询锁（`1094864720`，取在请求的事务上、提交时才放开），再核对；后台表单、Payload REST 与工作台都经这一个钩子，所以都排成队，两个请求同时让两份 BOM 互相引用时只会成立一个。保存时引用没变就不写这一列（表单把没改过的字段一起提交是常态），原样提交的旧值不会把同时到的另一个保存刚改过的引用盖回去。

重新解析时引用跟着行走（`carryOverSubBomReferencesOnReparse`）：Worker 建好新的 BOM 与它的行之后，把原 BOM 上带引用的行按「工作表（`normalizedData.sourceSheet`）+ 行号」与新的 BOM 的行配对——两边都恰好一行才配，来源是 JSON 时只看行号，同一个键在任一边有两行以上就不配、不猜；配上的行逐行再过一遍同样的核对，通过的才写进新的 BOM 的行上（同一个事务里先取上面那把锁），原 BOM 不动。结果记在这次导入任务的 `finalStats.subBomCarryOver`（`baseBomId`、带过来的行 `carried`、没带的行 `notCarried` 与原因、沿用是否出了意外 `failed`），任务详情页照着它显示；写进去了才记一条审计（`bom_sub_bom_carry_over`）。没带的原因里，正常会用到的是四种：新的 BOM 里没有这一行；对不上是哪一行；带过去会超过层数上限（保存时只从被保存的那一份 BOM 往下数层数，子 BOM 底下后来又接上更深的引用时，上面那一份再带过去就会超限）；子 BOM 与这一行不是同一个客户（子 BOM 的客户后来被改过）。其余几种（这一行上已经设了别的引用、新的 BOM 已冻结 / 已交付 / 已归档、子 BOM 已不存在、会成环）是把设置引用时的那套核对原样再过一遍带出来的，按代码推在正常流程里走不到：新的 BOM 是这次任务刚建出来的、它的行是新建的，也还没有别的 BOM 引用它。沿用出了意外不影响任务完成：面板上写明引用没有带过来，原因在服务器日志里，任务记录里不留错误原文。

## 索引与量级 {#indexes}

- **`pg_trgm` 扩展**：`payload.config.ts` 的 postgres 适配器声明 `extensions: ['pg_trgm']`，迁移 `src/migrations/add-trgm-indexes.ts` 建了 7 个 GIN 索引——`materials` 的 `material_code`、`manufacturer_p_n`（制造商 PN 的库内列名）、`normalized_name`、`manufacturer`、`category`、`default_package` 与 `material_aliases` 的 `alias_value`。它们服务两类查询：物料检索接口（`api/materials/search` 按编码 / 标准名 / PN 的 `contains` 查询）与匹配引擎的 PN 模糊扫描（按 token 的 `contains`）。
- **常规索引**：集合配置里标了 `index: true` 的字段（各状态、哈希、关系字段、客户，以及匹配时按封装键查参数记录的 `material_parameters.package_key`）由迁移建成 b-tree；`notifications` 上另有一个只扫未读的部分索引 `notifications_unread_idx`（`recipient_id` + `created_at DESC`，条件 `read_at IS NULL`），页头每分钟的未读数只走它。
- **大表怎么读**：候选数量由匹配策略的 `candidateLimit` 限制（环境变量 `MATCHING_CANDIDATE_LIMIT`，默认 5，可按客户方案覆盖），不让一行产出成千候选；复核工作台按页读行（`workbenchQuery` 分页）；重跑沿用结论时对运行下的候选与结论按 500 条一页迭代取全（`collectAll`），真值记录按客户一次预取、避免逐行查询；批量写入与暂存写入限并发（`lib/db/boundedWrites.ts`），不占满连接池。
- **大表怎么删**：保留期清理与回滚一律「先查出 ID、再按 ID 分批删」，事务里删很多文档时逐条删（`lib/payload/bulk.ts` 的 `deleteWhere`）。

## 迁移 {#migrations}

- **位置与命名**：`apps/web/src/migrations/`，`index.ts` 里登记了 77 条迁移（2026-12-30），目录里是 77 个迁移文件与 3 份 Payload 生成的结构快照（`.json`）。Payload 生成的结构迁移形如 `20260915_171949.ts` 并带同名 `.json` 逻辑快照；数据迁移（`*_data.ts`、`20261125_013500_backfill_import_job_params.ts`）与手写的特殊迁移（`add-trgm-indexes.ts`、`sanitize-audit-secrets.ts`、`20261210_110000_rule_simulation_truth_rows.ts`、`20261211_010000_request_errors.ts`、`20261211_020000_material_change_request_previous.ts`、`20261213_020000_bom_sub_bom_and_quotation_levels.ts`、`20261217_010000_compare_sessions_and_decisions.ts`、`20261226_010000_material_libraries.ts`、`20261226_010100_libraries_own_permission_enum.ts`、`20261226_010200_libraries_own_roles.ts`）用语义名。物料库这一轮的三个迁移（`20261226_010000_material_libraries.ts`、`20261226_010100_libraries_own_permission_enum.ts`、`20261226_010200_libraries_own_roles.ts`）是目录里最新的三个文件。
- **执行**：`pnpm migrate`（根 `package.json` 转到 apps/web 的 `scripts/migrate.ts`）。人在交互终端里跑会先弹确认；非交互终端（CI、脚本）自动带 `--force`。执行完成后脚本会整理迁移批次号（`lib/db/migrationBatches.ts`），否则 `migrate:down` 会一次退掉此后的全部迁移。生成新迁移用 `pnpm migrate:create`。
- **结构推送的口子收得很窄**：`PAYLOAD_DB_PUSH=true` 只在连接串指向名字以 `_push` 结尾的一次性库时生效（`lib/env.ts` 的 `schemaPushEnabled`），其余情况启动时告警并忽略。生产环境一律走迁移。
- **数据库要事先建好**：适配器配了 `disableCreateDatabase: true`——Payload 默认「连不上就自己建空库」被关掉，连接串里库名写错时启动直接失败，不会静默把表结构推进一个空库。

### 物料库 {#material-libraries}

物料主数据按库归属（v2.32.0 起）。`material-libraries` 是归属单位：系统库一行（固定的 ID，迁移写入；`kind = system`，没有归属人），其余是账号建的私有库（`kind = private`，`owner` 是建立人；同一个人的库不同名，每个账号最多 20 个）。物料、参数、别名各带 `library_id`（非空，默认系统库），物料的唯一性从「全库编码唯一」变成「库里编码唯一」：`(library_id, material_code)`。类别与制造商仍是全局的。导入任务与暂存记录带 `library_id`，BOM 与匹配运行带 `material_library_id`，都是库被删时置空的关系。

v2.34.0 起加了两张表：`material_library_members` 让建立人把私有库按 viewer / importer / manager 共享给其他账号（同一库同一人一条，唯一索引兜底）；`material_library_revisions` 每次导入与每次回滚各记一条修订（修订号、来源文件与哈希、差异摘要与完整快照，同一库的修订号唯一）。迁移 `20261228_010000_library_members_and_revisions.ts` 还给已有的每个库补了一条基线修订（当前修订号、当前快照），并在 API 密钥作用域枚举里追加了 `customers:write`、`projects:read`、`projects:write`。

| 字段 | 谁写 | 说明 |
| --- | --- | --- |
| `kind`、`owner` | 变更钩子 | 建库时定下（只有服务与迁移能建系统库），之后不改；提交了不同的值是 403 |
| `revision` | 导入 | 每成功导入一次加一。只是计数，不是快照：不保存每一版的物料明细 |
| `materialCount`、`contentHash`、`lastImportJob` | 导入 | 最近一次成功导入之后的物料数、文件哈希与任务 |

匹配运行上的 `materialLibrary` 与 `stats.materialLibrary`（`id`、`name`、`kind`、`revision`）记下这次运行对着哪个库的第几版：关系在库被删后置空，快照留在统计里。删库只经 `deleteLibrary`：先核对库里的物料有没有被匹配候选、复核结论、物料使用、价格条目、报价明细、真值记录或变更申请引用，有就拒绝；没有就连物料、参数、别名与收藏一起删。升级到这一版的迁移给存量物料补上系统库：升级后原有数据全部属于系统库，不选库的调用方照旧对着系统库。

## 数据保留 {#retention}

保留期设置，以及发布前仿真用到的三项，都在全局配置 `system-settings`（后台可改，读取入口 `lib/settings.ts`，进程内缓存 15 秒；系统设置的全部字段见[配置项](/dev/configuration#system-settings)）：

| 设置 | 默认 | 作用 |
| --- | --- | --- |
| `notificationRetentionDays` | 90 | 已读超过这个天数的站内通知由复核提醒任务顺手清理 |
| `orphanObjectGraceDays` | 7（范围 1–365） | 孤儿对象宽限期：对象写入后这么久内不回收 |
| `autoReclaimOrphanObjects` | 关 | 每日维护时是否自动回收孤儿对象；关着就只扫描报告，由人在数据维护页点 |
| `jobOutboxRetentionDays` | 30 | 已派发的外箱记录保留天数（0 = 一直保留） |
| `webhookDeliveryRetentionDays` | 90 | 已送达的投递日志保留天数（0 = 一直保留） |
| `ruleSimulationGateEnabled` | 关 | 发布规则版本前检查仿真门槛；细节见上面的[规则版本](#rule-version) |
| `ruleSimulationMaxRateDrop` | 0（0–100 的整数） | 门槛打开时允许的匹配率下降（百分点），0 表示只要下降就拒绝发布 |
| `ruleSimulationSampleBomFiles` | 空 | 发布前仿真的固定样本清单（至多 20 份 BOM）；非空时仿真默认用它，门槛也只认用它的仿真 |

每日维护（`maintenance-queue` 的 `maintenance-daily`，每天 03:30，启动补跑）做存储对账、孤儿对象回收与保留期清理；对账与回收的四道保险见[队列与 Worker](/dev/queues)。保留期清理（`modules/platform/services/dataRetention.ts`）四类记录：已派发的 `job_outbox`、已送达的 `webhook_deliveries`、已结束超过 90 天的 `maintenance-runs`、创建超过 90 天的 `request-errors`（后两个天数是代码常量，不可配）；一律先查 ID 再按 ID 分批删（每批 1000 行，一轮最多 20 批），真的删了才写审计。**不清理的**：审计日志、候选、人工确认、匹配运行、暂存记录、导入任务与文件库——它们是追溯依据。

另一处独立的保留期：开放 API 的每日用量（`api-usage-daily`）由用量 Worker 清理早于 `API_USAGE_RETENTION_DAYS`（默认 400 天，`0` 表示不清）的行。

## 已知缺口 {#gaps}

照实写，改动前先知道：

- **物料库的修订历史与共享**（v2.34.0 起）：每次导入与回滚各记一条修订（差异摘要与完整快照；已有库由迁移补一条当前状态的基线修订，升级之前的历史没有快照），回滚写成新的修订并把物料、参数与别名恢复成目标版（多余物料未引用则删除、被引用则停用；收藏不随快照回滚）。私有库可按成员共享（viewer / importer / manager，每个库最多 50 人，系统库不共享）；没有共享时，客户范围相同的同事读不到库里的物料。库被删后 BOM 与匹配运行上的关系置空，重跑退回系统库（运行统计里的快照还在）。
- **`matching-runs` 的 `cancelled` 只是枚举值**：目前没有代码路径把运行置为已取消；运行以失败或完成收尾，重跑永远新建运行。
- **`external-links` 对站内实体不是外键**：`localCollection` + `localId` 是字符串，站内记录改名或删除时台账不会级联，核对要靠 `lastSyncedAt` 与同步摘要。
- **Payload 内部集合的行为以 Payload 文档为准**：本项目只确认了它们由 Payload 自建自管、业务代码不直接使用，更深的行为（编辑锁的持有与释放等）未在本仓库核实。
- **暂存集合在后台导航里隐藏**（`admin.hidden`）：要看暂存行内容得去对应导入任务的详情页；五个暂存集合共用一套字段结构，`validationStatus` 各类型实际用到哪几个取值没有逐一对过。
- **仿真记录没有保留期**：草稿发布之后，它名下的仿真记录与逐行记录（每份逐行差异至多 2,000 行、真值核对的行至多 2,000 行）一直留着，只有删掉草稿才会一并删掉；没有清理入口，也不在每日维护的清理范围内。
- **换版上传时沿用结论不带子 BOM 的引用**：换版上传新文件并沿用旧版本的结论时，只带复核结论，行上的子 BOM 引用不会带到新版本上（重新解析会带，见上文）。

## 相关页面 {#see-also}

- [系统架构](/dev/architecture)：全局分层、运行拓扑与端到端主流程
- [后端架构](/dev/backend)：模块与依赖规则、事务与锁、错误契约
- [队列与 Worker](/dev/queues)：这些表是怎么被队列读写的
- [导入流水线](/dev/import-pipeline)与[导入文件的格式](/dev/import-formats)：暂存与校验的细节
- [匹配引擎](/dev/matching-engine)：候选是怎么算出来的
- [权限、访问控制与审计](/dev/access-control)：集合 access、数据范围与审计脱敏
- [安全设计](/dev/security)：会话、密钥与凭据处理
- [配置项](/dev/configuration)：本页出现的环境变量
- [外部集成](/dev/integrations)：连接、外链台账与 Webhook 的行为
