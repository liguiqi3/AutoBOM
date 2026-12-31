---
title: 交付与报表接口
description: 交付台账与交付包的生成（含四眼审批门禁）、运营统计报表、真值表核对、定时报表的配置与手动运行的入参、返回、权限与状态码
sidebar_position: 8.5
---

工作台里的「交付」与「报表」用下面这些接口。全部用登录会话（脚本调用的做法见[认证接口](/api/auth#api-clients)），请求体为 JSON；同样的能力也有开放 API 的版本（`/api/v1/deliveries`、`/api/v1/reports/analytics`，见[开放 API 使用规范](/api/open-api#deliveries)），给外部系统用。

## 交付台账 {#list-deliveries}

`GET /api/deliveries?customerId=…&bomFileId=…&limit=50`，要「BOM：查看」。按交付时间倒序，`limit` 默认 50、最大 200。

```json
{ "success": true, "records": [{ "id": "…", "deliveryNo": "DLV-20261205-A1B2C3", "bomFile": { "…": "…" }, "customer": { "…": "…" }, "packageFile": { "…": "…" }, "status": "delivered", "summary": { "…": "…" }, "recipient": "采购部", "deliveredAt": "…" }], "total": 12 }
```

`records` 是交付记录（`delivery-records`）：交付编号、所属 BOM、客户、项目、导出模板、交付包文件、状态（`generated` 已生成 / `delivered` 已交付）、摘要、经办人、接收方、备注、时间；关联对象展开一层。指定 `customerId` 时要在自己的客户范围内（否则 `403`）。

## 生成交付包 {#create-delivery}

`POST /api/deliveries`，要「BOM：导出」。回 `201`。

```json
{ "bomFileId": "…", "templateId": null, "recipient": "采购部", "notes": "V4 首批", "markDelivered": true }
```

| 字段 | 说明 |
| --- | --- |
| `bomFileId` | 必填 |
| `templateId` | 导出模板。给了就必须存在、启用中，并且属于该客户或是全局的（否则 `404` / `422`）；`legacy` 表示用系统传统的 30 列；不给时按「客户偏好的模板 → 客户的默认模板 → 全局默认模板 → 系统 30 列」解析 |
| `recipient` | 接收方，最长 200 |
| `notes` | 备注，最长 1000 |
| `markDelivered` | `true` 时交付记录的状态是「已交付」，否则是「已生成」。只影响交付记录，不改 BOM 本身的状态 |
| `locale` | 可选，导出语言（`zh` / `en` / `ja` / `fr` / `de` / `ko`）；省略时跟随请求里的界面语言，表名、表头、文件名与状态取值都按它写 |

```json
{ "success": true, "deliveryRecordId": "…", "deliveryNo": "DLV-20261205-A1B2C3", "packageFileId": "…", "filename": "DLV-20261205-A1B2C3-MAINBOARD-V4-交付包.xlsx", "summary": { "totalRows": 1200, "matchedRows": 1100, "unmatchedRows": 100, "reviewedRows": 300, "matchRatePct": 91.7, "templateName": "…", "ruleVersionCode": "…", "confidenceCounts": { "high": 0, "medium": 0, "low": 0 }, "unmatchedReasons": [] } }
```

交付包是一个 Excel 工作簿，三张表：**交付结果**（每一行的交付物料、置信分级、人工结论与复核备注）、**匹配质量报告**（规则版本、总行数、匹配率、置信分级、逐项未匹配原因）、**未匹配与待补库清单**。文件写进对象存储并登记到文件库，交付记录、审计 `create_delivery_package` 与出站事件 `delivery.created` 在同一个事务里落库。

门禁与标准导出共用同一条：**客户开了「交付前需第二人审批」而这份 BOM 还没通过审批时回 `403`**，不能借交付包绕过审批。BOM 不存在回 `404`，不在客户范围内回 `403`。下载文件走 `GET /api/stored-files/{id}/download`，按文件类型核对权限；客户要求审批时，未通过审批的转化结果在下载这一步也会被拦下。

## 运营统计报表 {#analytics}

`GET /api/reports/analytics?windowDays=30&customerId=…`，要「BOM：查看」。`windowDays` 默认 30、1 到 365。

```json
{
  "success": true,
  "report": {
    "windowDays": 30,
    "generatedAt": "…",
    "operations": { "totalBoms": 0, "completedBoms": 0, "deliveredBoms": 0, "totalRows": 0, "averageMatchRatePct": 0, "averageCycleHours": null, "slaOnTimeRatePct": null, "dailyTrend": [] },
    "quality": { "confidenceBreakdown": { "high": 0, "medium": 0, "low": 0 }, "unmatchedReasons": [], "manualOverrideCount": 0, "totalReviewedRows": 0, "manualOverrideRatePct": 0, "topUnmatchedItems": [] },
    "reviewers": []
  }
}
```

| 块 | 内容 |
| --- | --- |
| `operations` | BOM 数、已完成、已交付、总行数、平均匹配率、平均复核周期（小时）、截止时间内的准时率、逐日趋势 |
| `quality` | 置信分级、未匹配原因计数、人工改判（手工绑定与驳回）的次数与占比、出现最多的未匹配特征（补库建议） |
| `reviewers` | 每个复核人的复核行数、确认 / 手工绑定 / 驳回数、被推翻数与推翻率 |

只统计自己客户范围内的数据；没有任何客户权限的账号拿到全零的报告。`dailyTrend` 按 UTC 日期分组。

`GET /api/reports/quality-export?kind=trend|replenishment|by-customer|by-rule-version&windowDays=30&customerId=…`，要「BOM：查看」——把质量页签的同一份报表导出成 CSV。`kind=trend` 是逐日匹配质量趋势（日期、BOM 数、总行数、已匹配 / 确认行、待复核行、人工改判、匹配率；按 BOM 创建日 UTC 分组），`kind=replenishment` 是补料建议（料号 / 特征、示例描述、示例封装、出现次数、涉及 BOM 数、主未匹配原因、最近出现时间）；`kind=by-customer` / `by-rule-version` 是按客户 / 按规则版本拆分的匹配质量（名称、BOM 数、行数、已匹配 / 确认行、匹配率；规则版本取每份 BOM 最近一次已完成匹配运行引用的版本，v2.41.0）；UTF-8 带 BOM，表头按请求的界面语言取（cookie `autobom-locale`）。

## 真值表核对 {#truth-check}

`GET /api/reports/truth-check?customerId=…&bomFileId=…&kind=…&page=1&limit=50`，要「BOM：查看」。拿真值表核对匹配结果（口径见[匹配引擎](/dev/matching-engine#truth-check)）：一次核对一个客户，每份 BOM（已归档的不算）取最近一次已完成的匹配，列出真值表对得上位号、而首选候选与真值表说的对不上的行。没有开放 API 的版本。

| 参数 | 说明 |
| --- | --- |
| `customerId` | 核对哪个客户。不给时取当前账号够得着的第一个客户（按名称排序）；给了范围之外的客户回 `403` |
| `bomFileId` | 只核对这一份 BOM。它不属于这个客户、或者还没有完成的匹配时，按「全部 BOM」核对 |
| `kind` | 只看某一种对不上：`expected_mismatch`（首选不是期望物料）、`category_conflict`（类别冲突）、`no_candidate`（没有候选）；不给时三种都列 |
| `page` / `limit` | 翻页。`limit` 默认 50、最大 200 |

```json
{
  "success": true,
  "report": {
    "customerId": "…",
    "customerName": "…",
    "bomFileId": null,
    "versionLabel": null,
    "kind": "",
    "generatedAt": "…",
    "bomsChecked": 12,
    "limitReached": false,
    "truthTruncated": false,
    "hits": 462,
    "expected": 430,
    "withCategory": 430,
    "withExpectedMaterial": 0,
    "uncheckable": 32,
    "consistent": 380,
    "uncertain": 0,
    "counts": { "expected_mismatch": 0, "category_conflict": 13, "no_candidate": 37 },
    "totalRows": 50,
    "page": 1,
    "limit": 50,
    "totalPages": 1,
    "customers": [{ "id": "…", "name": "…", "truthRecords": 31 }],
    "boms": [{ "id": "…", "versionLabel": "…", "rowCount": 120 }],
    "rows": [
      {
        "bomFileId": "…",
        "bomRowId": "…",
        "versionLabel": "…",
        "rowNo": 19,
        "refdes": "J1, J2",
        "description": "…",
        "truthCategory": "跳线",
        "expectedMaterial": null,
        "top": null,
        "kind": "no_candidate"
      }
    ]
  }
}
```

上面的数字是编的例子。`hits` 是真值命中的行（位号对得上），`expected` 是其中真值记录带了类别或期望物料、可以核对的行，两者之差是命中了但无从核对的行数（`uncheckable`）。`consistent`（对得上）、`uncertain`（首选物料在库里没有类别，核对不了）与 `counts` 里三种的和等于 `expected`。`totalRows` 是对不上的行总数，跟着 `kind` 变、不受翻页影响；`rows` 是当前页，先按 BOM（最近有匹配的在前）、再按严重程度（首选不是期望物料、类别冲突、没有候选）、最后按行号排。`top` 是首选候选的物料、类别、来源与分数，没有候选时是 `null`；点回 BOM 详情的那一行用 `/bom/{bomFileId}?row={bomRowId}`。

`customers` 是当前账号够得着的、有可以核对的真值记录的客户，带着这类记录的条数；`boms` 是所选客户下有匹配结果的 BOM。一次至多核对最近有匹配结果的 100 份 BOM（20,000 行），超出的不核对，`limitReached` 为 `true`；真值记录超过 1,000 条的客户只核对前 1,000 条（与匹配时取的上限相同），`truthTruncated` 为 `true`。一个可选的客户都没有时，其余各项是零。

## 定时报表 {#scheduled-reports}

把统计报表按计划发出去：邮件发给收件人，可选同时推 IM 渠道。

### 配置 {#scheduled-config}

| 接口 | 说明 |
| --- | --- |
| `GET /api/reports/scheduled` | 最新的 100 条配置：`{ schedules, total }` |
| `POST /api/reports/scheduled` | 新建，回 `201` |

```json
{ "name": "每周一运营周报", "reportType": "comprehensive", "cronExpression": "0 9 * * 1", "windowDays": 30, "customer": null, "recipients": ["ops@example.com"], "notifyIm": false }
```

| 字段 | 说明 |
| --- | --- |
| `name` | 最长 120 |
| `reportType` | `operations` / `quality` / `reviewers` / `comprehensive`（默认）。目前只是配置上的分类：**发送的内容始终是完整的综合报表**，不按这个字段裁剪 |
| `cronExpression` | 5 段的 cron，默认 `0 9 * * 1`（每周一 09:00，Worker 所在服务器的时区） |
| `windowDays` | 统计窗口，默认 30，1 到 365 |
| `customer` | 只统计这个客户；留空是全部 |
| `recipients` | 邮件收件人列表 |
| `notifyIm` | `true` 时同时推 IM 渠道（还要系统设置里打开了 IM 通知） |

两个接口都要「进入后台」权限点。新建时系统自动把请求的界面语言记进配置的 `locale` 字段（邮件与即时通讯摘要按它写；之后可在后台修改）。配置的增删改记审计。

### 手动运行 {#scheduled-run}

`POST /api/reports/scheduled/{id}/run`，要「进入后台」。不等计划、立刻跑一遍并发送。

```json
{ "success": true, "report": { "…": "…" }, "runSummary": { "executedAt": "…", "windowDays": 30, "totalBoms": 12, "averageMatchRatePct": 90.2, "emailsSent": 2, "imSent": 0 } }
```

配置不存在回 `404`。运行后回写配置的「最近运行时间」与摘要，写审计 `run_scheduled_report`。邮件发送失败不会让运行失败：`emailsSent` 是尝试发送的收件人数，发没发出去要看邮件提供方的日志（邮件提供方还是 mock 时不会真的发出，见[邮件与短信](/deploy/messaging)）。

到点自动运行由 Worker 负责：每分钟检查一遍启用的配置，按 cron 判断是否到期，同一分钟内不会重复发送；以系统身份统计（不受某个账号的客户范围限制）。**只启动应用、不启动 Worker 时定时报表不会发出。**

## 状态码小结 {#status-codes}

| 状态 | 什么时候 |
| --- | --- |
| `401` | 没有登录 |
| `403` | 缺权限点；客户不在范围内；四眼审批未通过（生成交付包） |
| `404` | BOM、客户、定时报表配置不存在 |
| `422` | 入参校验失败（字段、长度、cron 表达式、邮箱格式）；引用的导出模板不可用 |
