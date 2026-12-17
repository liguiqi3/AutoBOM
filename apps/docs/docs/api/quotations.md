---
title: 报价单接口
description: 报价单的生成、重新计价、发布、结果与导出接口，批量报价任务的进度查询，以及价格表、汇率、报价条款在 Payload REST 上的读写权限
sidebar_position: 4.6
---

报价单只由 `quotation` 模块的服务写入。页面上的每个动作对应下面一个接口；权限点、数据范围、状态判断与审计都在服务里做，接口只解析请求、按语言给出可读的错误。**报价单不能经 Payload REST 新建、修改、删除**。

所有接口都要登录（没登录 401）。带 cookie 的请求必须来自可信来源（见[认证与来源校验](/api/auth)）。

## 生成报价单 {#create}

`POST /api/quotations`

单份与批量二选一：

| 请求体 | 说明 |
| --- | --- |
| `bomFileId` | 给这一份 BOM 生成草稿报价单。已有草稿时直接返回它（`created: false`） |
| `bomFileIds` | 对一批 BOM 各生成一份，入队后由 Worker 逐份处理；一次最多 200 份 |
| `rateDate` | 汇率日期（`YYYY-MM-DD`），不传按今天。单份时可用 |
| `notes` | 备注，最长 2000 字。单份时可用 |

```json
// 单份的响应
{ "success": true, "quotationId": "…", "created": true }
// 批量的响应
{ "success": true, "runId": "…", "total": 3, "status": "queued" }
```

| 状态码 | 什么时候 |
| --- | --- |
| 403 | 没有「报价单：创建与计价」权限点，原因里点名权限点 |
| 404 | BOM 不存在，或不在当前账号的客户范围内 |
| 422 | 没指定 BOM、两个参数同时给、BOM 还没有完成匹配、报价日缺少要用到的汇率（原因里写明币种与日期）；BOM 的行引用了还不能报价的子 BOM（还没有完成匹配、不属于这个客户、引用成了环、层数超过 10 层，原因里写明是哪一份） |

多级 BOM（清单第 164 节）：行上引用了子 BOM 的 BOM，报价时把各层一起算——明细按先父后子列出各层，引用子 BOM 的那一行的成本从子 BOM 的行里滚上来。怎么用见用户指南的[多级 BOM 的报价](/user-guide/quotations#multi-level)。

队列不可用（Redis 或 Worker 没有运行）时批量报价不会被拒：任务记录与待投递的队列任务在同一个事务里写入，接口照常返回；当时投递不出去的那条由 Worker 的定时中继补发，Worker 没起来之前任务一直停在排队中。单份报价与重新计价不经过队列。

## 读一份报价单 {#get}

`GET /api/quotations/{id}`

返回完整的报价单文档：表头、合计、明细（每一行的物料、计价结果、价格来源、成本与卖价、降本建议）、汇率快照、历次导出。没有「报价单：查看」权限点 403；范围外或不存在 404。

```json
{
  "success": true,
  "quotation": {
    "id": "…", "quoteNo": "QT-2026-00042", "status": "draft",
    "customer": "…", "bomFile": "…", "currency": "CNY",
    "markupPct": 15, "taxRatePct": 13, "rateDate": "2026-11-30T00:00:00.000Z", "validUntil": null,
    "itemCount": 276, "openRows": 0, "noPriceCount": 26, "unmatchedCount": 0,
    "materialCost": 93170.5, "subtotal": 107145.6, "taxAmount": 13928.93, "totalAmount": 121074.53, "marginPct": 13.04,
    "summary": { "costByCategory": [], "costBySupplier": [], "costByCurrency": [], "potentialSavings": 412.8, "excludedCount": 9 },
    "items": [{ "lineNo": 1, "bomRow": "…", "refdes": "R101-R103", "qty": 9, "pricingStatus": "priced",
                "priceListCode": "SUP-LY-PASSIVE", "sourceCurrency": "CNY", "sourceUnitPrice": 0.0045, "tierQty": 1,
                "unitCost": 0.0045, "unitPrice": 0.0052, "costExtended": 0.04, "extendedPrice": 0.05,
                "flags": [], "alternatives": [], "substitutes": [] }],
    "exchangeRates": { "USD": { "rate": 7.1, "effectiveOn": "2026-11-30" } },
    "exportFile": "…", "exportHistory": [{ "file": "…", "audience": "internal", "exportedAt": "2026-11-30T08:00:00.000Z" }]
  }
}
```

`rateDate`、`validUntil` 与 `exchangeRates.*.effectiveOn` 都是纯日期：库里存成 UTC 零点，取前十位就是那一天。

多级 BOM 的报价单，明细与汇总多几项：

- `items[]`：`level`（第几层，1 是报价的那一份 BOM 自己的行）、`parentLine`（父行的序号，第一层是 `null`）、`totalQty`（每一份顶层 BOM 一共用到几个：自己的数量乘上它上面各层的数量）、`subBom`（这一行引用的子 BOM，没有时是 `null`）。明细按先父后子排，`lineNo` 在整份报价单里唯一。
- `itemCount` 是各层的行数；`materialCost` 按各层的叶子行相加；`subtotal`、`noPriceCount`、`unmatchedCount` 只看第一层；`openRows` 各层都计。
- `summary.costByLevel`：每一层的行数与材料成本（只数叶子行），`summary.levelCount` 是展开后的层数，`summary.subBomCount` 是用到的子 BOM 数（单层 BOM 是 1 与 0）。

升级之前生成的报价单都是单层的：第 52 条迁移把已有的明细补成第一层（`level` 是 1，`parentLine` 与 `subBom` 是空值），`totalQty` 补成自己的数量。计价记录读回来时按同样的办法补。

## 重新计价 {#reprice}

`POST /api/quotations/{id}/reprice`，请求体 `{ "rateDate"?: "YYYY-MM-DD" }`

只有草稿能重新计价：按现在的价格与汇率（或指定的汇率日期）把明细整份重算。要「报价单：创建与计价」权限点。已发布 422；缺汇率 422。

生成与每一次重新计价都会留下一份计价记录（见[计价记录与两次计价的对比](#compare)）；重新计价时报错的那一次不留。

## 计价记录与两次计价的对比 {#compare}

`GET /api/quotations/{id}/revisions`

这份报价单的历次计价，按第几次从早到晚排，不带明细快照。每算一次一条：生成报价单是第 1 次，之后每次重新计价多一条；在计价记录之前生成的报价单，第一次重新计价时先把当时那一份补记成第 1 次（`origin` 是 `baseline`）。要「报价单：查看」权限点；范围外或不存在 404。

```json
{
  "success": true,
  "quotationId": "…",
  "revisions": [
    {
      "id": "…", "revisionNo": 1, "origin": "create",
      "pricedAt": "2026-12-13T01:17:21.163Z", "pricedBy": "…", "pricedByName": "zhang.san",
      "rateDate": "2026-12-13", "currency": "CNY", "markupPct": 15, "taxRatePct": 13,
      "totals": { "materialCost": 100, "subtotal": 115, "taxAmount": 14.95, "total": 129.95, "itemCount": 3, "noPriceCount": 2, "unmatchedCount": 0 }
    }
  ]
}
```

`GET /api/quotations/{id}/compare?from=1&to=2`

两次计价之间的逐行差异。`from` 与 `to` 是第几次，都要是正整数（否则 422）；都不给时是最近的一次对它上一次，只给一端时另一端取最近的一次。不管给的时候谁先谁后，返回的总是早的一次（`from`）对晚的一次（`to`）。要「报价单：查看」权限点；范围外或不存在 404；没有这一次 404；两次是同一次、或早的那一次前面没有更早的 422。不足两次计价时不报错：`from`、`to` 与 `diff` 都是 `null`。

```json
{
  "success": true,
  "quotationId": "…",
  "revisions": [ { "id": "…", "revisionNo": 1, "origin": "create" } ],
  "from": { "revisionNo": 1, "origin": "create" },
  "to": { "revisionNo": 2, "origin": "reprice" },
  "diff": {
    "comparable": true,
    "before": { "revisionNo": 1 },
    "after": { "revisionNo": 2 },
    "rows": [
      {
        "key": "…（BOM 行的 ID）", "lineNo": 1, "kind": "changed",
        "changes": ["status", "source", "cost", "price", "amount"],
        "before": { "lineNo": 1, "qty": 10, "pricingStatus": "priced", "priceListCode": "SUP", "unitCost": 10, "unitPrice": 11.5, "costExtended": 100, "extendedPrice": 115 },
        "after": { "lineNo": 1, "qty": 10, "pricingStatus": "customer_priced", "priceListCode": "CUS", "unitCost": 9.6, "unitPrice": 9.6, "costExtended": 96, "extendedPrice": 96 },
        "amountDelta": -1900, "costDelta": -400
      }
    ],
    "summary": {
      "unchanged": 0, "changed": 3, "added": 0, "removed": 0,
      "materialChanged": 0, "qtyChanged": 0, "statusChanged": 3, "sourceChanged": 1, "priceChanged": 1, "costChanged": 1,
      "statusMoves": [ { "from": "no_price", "to": "priced", "count": 2 }, { "from": "priced", "to": "customer_priced", "count": 1 } ],
      "priced": 2, "unpriced": 0,
      "materialCost": { "before": 100, "after": 152, "delta": 5200 },
      "subtotal": { "before": 115, "after": 160.4, "delta": 4540 },
      "taxAmount": { "before": 14.95, "after": 20.85, "delta": 590 },
      "total": { "before": 129.95, "after": 181.25, "delta": 5130 },
      "rowSum": 4540, "balanced": true
    }
  }
}
```

- `rows` 按 BOM 行配对（`key` 是 BOM 行的 ID）。`kind` 是 `unchanged`（没变）、`changed`（有变化）、`added`（晚的一次有、早的一次没有）、`removed`（早的一次有、晚的一次没有）；`changes` 列出哪些方面变了：`material`、`qty`、`status`、`source`、`cost`、`price`、`amount`。从缺价变成有价（或反过来）只记 `status`：单价、成本、金额与价格来源是从无到有，不算变了。
- 差额（`amountDelta`、`costDelta` 与合计各项的 `delta`）是晚的一次减早的一次，**按分计的整数**（115 元记成 11500）；没有金额的那一边按 0 计。
- `balanced` 是一步核对：小计的差与逐行金额的差加起来（`rowSum`）一致。两版币种不同时 `comparable` 是 `false`，各项差额都是 `null`、不做核对。
- `lineNo` 是这一行在报价单里的序号，不是 BOM 上的行号：有行不进报价时，后面的行会往前排。
- 多级 BOM：子 BOM 里的行按「BOM 行 + 它上面各行」配对，`key` 是用斜号连起来的一串（`<子装配那一行的 BOM 行>/<这一行的 BOM 行>`，同一个 BOM 行出现在几个子装配下面时各算各的）。两端的行带着 `level`、`parentLine` 与 `subBom`，`qty` 是累计数量。引用的子 BOM 换了（或者从有到没有）记 `subBom`，汇总里是 `subBomChanged` 的行数；它下面的子行整体算 `added` 与 `removed`。`rowSum` 与 `balanced` 只对第一层核对。

## 发布 {#issue}

`POST /api/quotations/{id}/issue`，请求体 `{ "allowUnpriced"?: true }`

草稿 → 已发布。要「报价单：发布」权限点。

| 状态码 | 什么时候 |
| --- | --- |
| 422 | 只有草稿可以发布；还有待确认或未匹配的行（原因里写明有几行） |
| 409 | 有缺价的行：补上价格后重新计价，或带 `allowUnpriced: true` 确认带着缺价发布 |

```json
{ "success": true, "quotationId": "…", "status": "issued", "validUntil": "2026-12-30" }
```

## 结果 {#status}

`POST /api/quotations/{id}/status`，请求体 `{ "status": "accepted" | "rejected" | "voided" }`

接受、拒绝只有已发布的可以；作废草稿与已发布的都可以；有了结论之后不能再改（不满足时 422）。要「报价单：发布」权限点。

## 导出 {#export}

`POST /api/quotations/{id}/export`，请求体 `{ "audience": "internal" | "customer", "format"?: "xlsx" | "pdf", "locale"?: "zh" | "en" | "ja" | "fr" | "de" | "ko", "compare"?: { "from": 1, "to": 2 } }`

入队后由 Worker 生成文件：`format` 是 `xlsx`（默认）时出 Excel（内部版带成本与毛利，客户版只有卖价），是 `pdf` 时出客户版 PDF（内容与 Excel 客户版一致；PDF 只有客户版，`audience` 不是 `customer` 时 422）。`locale` 省略时跟随界面语言，文件名、表名、表头与 PDF 里的数字、日期都按该语言写。文件写回报价单的 `exportFile`（最近的一份）与 `exportHistory`（历次导出，每条记下 `format` 与 `exportLocale`）。要「报价单：查看」权限点。队列不可用时回 `503`、正文带 `code: "queue_unavailable"`，这次导出没有发起。

`compare` 导出的是两次计价之间的逐行差异（「差异汇总」与「逐行差异」两页），`from` 与 `to` 是第几次。差异里带着成本，只能导出内部版的 Excel：`audience` 不是 `internal`、或 `format` 不是 `xlsx` 时 422；两次是同一次 422。导出的文件同样写回 `exportFile` 与 `exportHistory`，这一条带着 `compareFrom` 与 `compareTo`（不是差异的导出没有这两项）。

多级 BOM 的报价单：客户版（Excel 与 PDF）只列第一层，第一层的序号就是明细自己的序号；内部版的 Excel 列出各层，子 BOM 里的行用层级序号（`4.1`、`4.2`），引用子 BOM 的那一行的备注里写着 `子 BOM：<版本标识>`。导出差异时逐行差异用同样的序号，差异汇总多一行「子 BOM 换了」的行数。单层 BOM 的导出与以前逐字相同。

```json
{ "success": true, "status": "queued", "exportJobId": "quote-export-…-1730246400000" }
```

`GET /api/quotations/{id}/export/status?jobId=…`：查询这个导出任务的状态。任务编号里带着报价单的 ID，只能查自己那份报价单的导出；能看这份报价单的人才能查。

```json
{ "success": true, "exportJobId": "…", "state": "completed", "failedReason": null, "result": { "storedFileId": "…", "filename": "QT-2026-00042-报价单（内部）.xlsx" }, "finishedOn": 1730246400000 }
```

任务失败时 `failedReason` 是失败的原因，按请求的语言取词（与报错的文案同一条规则，见[接口概述](/api/overview#contract)）；没有登记译文的出错原文原样返回。比如部署里缺了生成 PDF 用的字体，这一项是「生成 PDF 需要的字体文件读不到，请确认部署里带着 assets/fonts 目录。」，详情页操作栏里显示的就是这一句。

生成的文件用文件下载接口取：`GET /api/stored-files/{id}/download`。报价单的导出文件，有「报价单：查看」权限点、并且这份报价单的客户在数据范围内就能下载（「文件：查看」权限点与上传人本人照常可以），否则 403。

## 批量任务的进度 {#run}

`GET /api/quotation-runs/{id}`

批量面板上轮询。要「报价单：创建与计价」权限点；不存在（或没有权限）404。

```json
{
  "success": true,
  "run": {
    "id": "…", "status": "completed", "total": 3, "done": 3, "failed": 1,
    "results": [
      { "bomFileId": "…", "quotationId": "…", "created": true },
      { "bomFileId": "…", "error": "这份 BOM 还没有完成匹配，不能报价。" }
    ],
    "errorMessage": null, "startedAt": "…", "finishedAt": "…"
  }
}
```

处理时逐份重新核对触发人的权限：发起之后权限被收走的，那一份记为失败，不建报价单。

## 价格表、汇率与报价条款 {#price-data}

这四个集合走 Payload REST（`/api/price-lists`、`/api/price-items`、`/api/exchange-rates`、`/api/quotation-profiles`），读写都按权限点：

| 集合 | 读 | 写 |
| --- | --- | --- |
| 价格表、价格条目、汇率 | 价格：查看 | 价格：维护 |
| 报价条款 | 报价单：查看 | 价格：维护 |

纯日期字段（生效日期、失效日期、汇率日期）提交 `YYYY-MM-DD` 即可，服务端统一存成 UTC 零点。报价单（`/api/quotations` 在 Payload REST 上的同名集合）、计价记录（`/api/quotation-revisions`，每算一次一条快照，只追加）与批量任务只能读：前两者要「报价单：查看」且受数据范围约束，后者要「报价单：创建与计价」。
