---
title: 人工确认接口
description: 对单个 BOM 行做确认、驳回、待处理、忽略、手工绑定或重新打开，勾选多行批量处理与撤销，批量确认首选候选，行评论（内部备注、对客户的提问、提及与标已解决），以及复核队列的数据、领取、释放、分派与分诊
sidebar_position: 4
---

人工确认是**追加式**的：每次调用新增一条确认记录，不修改也不删除历史记录；行的当前状态取最新一条。撤销一批也是追加——给同一批行各追加一条「重新打开」。

只读审计员不能调用这些接口（`403`）。普通用户只能操作自己客户范围内的行。一份 BOM 正在重新匹配时（`parseStatus` 为 `matching` / `parsing`）拒绝写结论（`422`）：匹配结束时会整体回写行状态。

页面层面的说明见用户手册的[复核台](/user-guide/review-workbench)。

## 单行确认 {#review}

`POST /api/bom-rows/{rowId}/review`

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `action` | string | 是 | `confirm_candidate`、`manual_bind`、`reject_all`、`mark_pending`、`ignore_row`、`reopen` |
| `candidateId` | string | `confirm_candidate` 时必填 | 要确认的候选，必须属于这一行 |
| `materialId` | string | `manual_bind` 时二选一 | 手工绑定的物料 ID |
| `materialCode` | string | `manual_bind` 时二选一 | 或用物料编码绑定 |
| `comment` | string | 否 | 备注，最多 2000 字。客户要求「替代料需重点复核」时，确认的候选是替代料，`comment` 必填（不能只有空白） |

| `action` | 含义 | 行的新状态 |
| --- | --- | --- |
| `confirm_candidate` | 确认某个候选 | `confirmed` |
| `manual_bind` | 绑定一个不在候选里的物料（最近一次运行里的候选回到待确认） | `confirmed` |
| `reject_all` | 驳回该行全部候选 | `rejected` |
| `mark_pending` | 标记待处理 | `needs_review` |
| `ignore_row` | 忽略该行 | `ignored` |
| `reopen` | 重新打开：有了结论的行回到待处理，候选的确认标记清掉 | `matched`（有候选）或 `needs_review`（没有候选） |

```json
{ "success": true, "reviewId": "…", "rowStatus": "confirmed", "batchId": "…", "openRows": 12 }
```

`batchId` 是这条确认记录所属的批次（单行操作也各有一个），`openRows` 是写完之后这份 BOM 还剩多少待处理行。

**替代料与写依据**：替代料是靠料号模糊匹配、参数匹配、档位回退、描述关键词找到的候选（真值表、料号精确命中与别名精确命中不算）。客户偏好的替代料策略是「替代料需重点复核」时，`confirm_candidate` 确认的是替代料就必须带上有内容的 `comment`，否则 `422`，提示写明核验依据。按客户**此刻**的偏好判断，不按匹配运行当时的快照。其它结论（手工绑定、驳回、待处理、忽略、重新打开）不要求。口径见用户手册的[替代料策略](/user-guide/projects#substitute-policy)。

```bash
# 带 Cookie 的请求要同时带 Origin（脚本调用时的要求，见「认证接口」）
curl -b cookies.txt -H "Origin: $BASE" -X POST $BASE/api/bom-rows/<rowId>/review \
  -H 'Content-Type: application/json' \
  -d '{"action":"manual_bind","materialCode":"RES-0603-10K-1%","comment":"客户指定"}'

# 重新打开一个有了结论的行
curl -b cookies.txt -H "Origin: $BASE" -X POST $BASE/api/bom-rows/<rowId>/review \
  -H 'Content-Type: application/json' -d '{"action":"reopen"}'
```

| 状态码 | 原因 |
| --- | --- |
| `401` / `403` | 未登录；审计员；或该行不在你的客户范围 |
| `404` | 行不存在、候选不存在、物料不存在 |
| `422` | 缺少 `candidateId` / 物料；候选不属于这一行；该 BOM 还没有匹配运行；`reopen` 用在还在待处理的行上；该 BOM 正在重新匹配；客户要求替代料重点复核，确认的是替代料而没有写依据 |

## 批量操作与撤销 {#batch}

`POST /api/bom/{bomId}/review-batch`（需要 `bom.review`）

给勾选的几行统一做一个结论：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `rowIds` | string[] | 是 | 1 到 2000 个行 ID，都必须属于这份 BOM |
| `action` | string | 是 | `confirm_top`、`reject_all`、`mark_pending`、`ignore_row`、`reopen` |
| `comment` | string | 否 | 写进每一行的确认记录，最多 2000 字；`confirm_top` 时它同时是确认替代料的依据 |

`confirm_top` 在记录里写成 `confirm_candidate`（选中的是最近一次运行的第 1 候选，备注默认为「批量确认首选候选」）。**只动状态确实会变的行**：确认首选只处理「已匹配」且拿得到第 1 候选的行；重新打开只处理有了结论的行；已经是目标状态的行跳过。

客户要求「替代料需重点复核」时，确认首选只处理第 1 候选不是替代料的行，以及这一批带了 `comment` 时的替代料行。第 1 候选是替代料、而这一批没有 `comment`（或只有空白）的行不动，进 `needsReason`——留给逐行确认并写明依据。

首选**并列**的行也不动，进 `needsChoice`：第 1 候选与别的规格不同的候选分数相同（匹配运行在它的得分明细里记下了 `tiedWith`，置信也降了一级）。排第一只看同分时的先后顺序，系统不替人挑，要人来选一只——逐行确认任意一只候选（`confirm_candidate`）照常可以。升级之前完成的匹配运行没有这份记录，对这些行照旧确认排在第一的那只，重新匹配一次之后才按这里说的处理。规则见[匹配引擎](/dev/matching-engine#tied)。

```json
{
  "success": true,
  "batchId": "…", "action": "confirm_top", "matchingRunId": "…",
  "changed": ["<rowId>"], "skipped": ["<rowId>"], "needsReason": ["<rowId>", "<rowId>"], "needsChoice": ["<rowId>"], "openRows": 2
}
```

`needsReason` 与 `needsChoice` 只在 `confirm_top` 下可能非空，列的就是上面说的两类行。

撤销之前的一批：同一个地址，请求体换成 `{ "undo": "<batchId>" }`。撤销不是删记录，而是给这一批改过的行各追加一条「重新打开」（备注为「撤销：原结论」），行回到待处理。只撤销之后没人再动过的行：行的状态还是这一批写出来的、并且这一批之后没有新的确认记录；其余的进 `skipped`。「重新打开」那一批不能撤销（`422`）。

```bash
# 把三行驳回
curl -b cookies.txt -H "Origin: $BASE" -X POST $BASE/api/bom/<bomId>/review-batch \
  -H 'Content-Type: application/json' -d '{"rowIds":["<rowId>","<rowId>","<rowId>"],"action":"reject_all"}'

# 撤销这一批
curl -b cookies.txt -H "Origin: $BASE" -X POST $BASE/api/bom/<bomId>/review-batch \
  -H 'Content-Type: application/json' -d '{"undo":"<batchId>"}'
```

一批里的确认记录、候选标记与行状态在同一个数据库事务里写入，整份 BOM 的待处理行数与完成时间随之同步。实际改动了行的批量另记一条审计：`review_batch_<action>`，撤销记 `review_batch_undo`。

| 状态码 | 原因 |
| --- | --- |
| `401` / `403` | 未登录；没有 `bom.review`；BOM 不在你的客户范围 |
| `404` | BOM 不存在；要撤销的批次不存在（或不属于这份 BOM） |
| `422` | 没有给行或超过 2000 行；有行不属于这份 BOM；确认首选时该 BOM 还没有匹配运行；撤销「重新打开」那一批；该 BOM 正在重新匹配 |

## 批量确认首选候选 {#bulk}

`POST /api/bom/{bomId}/review-bulk`（无请求体）

把该 BOM 里**已匹配但尚无人工结论**的行，一次确认为各自的第 1 候选。

```json
{ "success": true, "confirmed": 244, "matchingRunId": "…", "needsReason": 0, "needsChoice": 0 }
```

- 只处理状态为 `matched`（有候选且未确认）的行；已确认、已驳回、待处理、已忽略的行不受影响。
- 单次最多处理 2000 行；更多时分批调用。
- 它是上一节批量接口的特例（对全部「已匹配」的行做 `confirm_top`），路径与入参保持不变，返回多两个数：`needsReason` 与 `needsChoice`（都是行数）；返回里没有 `batchId`，要撤销请走复核台或 `review-batch`。每一行各写一条 `review_confirm_candidate` 审计，另外整批记一条 `review_batch_confirm_top`。
- 客户要求「替代料需重点复核」时，第 1 候选是替代料的行不会被确认（这个接口没有写依据的入参），它们留在待处理，`needsReason` 是这样的行数；要确认它们，用上一节的批量接口带上 `comment`，或逐行确认。
- 首选并列的行同样不会被确认，`needsChoice` 是这样的行数；要确认它们，逐行确认一只候选（口径见上一节的 `needsChoice`）。

## 确认记录怎么查 {#query}

确认记录是 Payload 集合 `bom-row-reviews`，按 REST 查询：

```bash
# 某一行的全部确认记录（按时间倒序）
GET /api/bom-row-reviews?where[bomRow][equals]=<rowId>&sort=-reviewedAt&depth=1

# 某次匹配运行里的确认记录数
GET /api/bom-row-reviews?where[matchingRun][equals]=<runId>&limit=0
```

记录只增不改，`update` 与 `delete` 在集合访问控制里完全禁止。`batchId` 字段是同一次批量操作写出的几条记录共用的批次号（单行操作也各有一个），按它查一批：

```bash
GET /api/bom-row-reviews?where[batchId][equals]=<batchId>&sort=rowNo&depth=0
```

## 复核队列 {#queue}

复核队列以一份 BOM 为单位。队列的字段（优先级、截止时间、负责人、完成时间、项目）**只经下面的接口修改**：经 Payload REST 直接改 `bom-files` 的这些字段会被拦下（`400`）。口径与页面见用户手册的[复核队列](/user-guide/review-queue)。

### 队列数据 {#queue-data}

`GET /api/review/queue`（需要 `bom.read`，数据范围随之生效）

查询参数与页面地址相同：`status`（`open` 默认 / `completed` / `all`）、`customer`、`priority`（`normal` / `high` / `urgent`）、`assignee`（`all` 默认 / `mine` / `unclaimed` / 账号 ID）、`due`（`all` 默认 / `overdue` / `soon` / `none`）、`project`、`q`、`sort`（`due` 默认 / `priority` / `open` / `created`）、`page`、`limit`。不是 UUID 的 ID 类参数当作没有这个筛选。

```json
{
  "success": true,
  "queue": {
    "items": [{
      "id": "…", "versionLabel": "客户BOM.xlsx", "customerId": "…", "customerName": "Aurora",
      "projectName": "机型 A", "priority": "urgent", "dueAt": "2026-12-01T01:00:00.000Z", "overdue": false,
      "assigneeId": "…", "assigneeName": "zhang.san", "assignedAt": "2026-11-29T02:00:00.000Z", "completedAt": null,
      "totalRows": 300, "openRows": 12, "needsReviewRows": 3, "substituteRows": 2, "substitutePolicy": "require_approval", "createdAt": "2026-11-28T08:00:00.000Z"
    }],
    "total": 1, "page": 1, "limit": 20,
    "kpi": { "open": 1, "overdue": 0, "unclaimed": 0, "mine": 1, "dueSoon": 1, "openRows": 12, "completedThisWeek": 0 },
    "workload": [{ "assigneeId": "…", "assigneeName": "zhang.san", "open": 1, "overdue": 0, "important": 1, "openRows": 12, "completedThisWeek": 0 }],
    "filters": { "status": "open", "customer": "", "priority": "", "assignee": "all", "due": "all", "project": "", "q": "", "sort": "due" }
  }
}
```

`overdue` 只对待处理的 BOM 为真；`openRows` 是状态为 `matched` 或 `needs_review` 的行数。`substituteRows` 是这些待处理行里首选是替代料的行数（来自匹配运行写进行级诊断的标记，升级之前的匹配没有），`substitutePolicy` 是客户此刻的替代料策略（`allow` / `require_approval` / `strict_pn`）。

### 领取、释放、分派 {#claim}

`POST /api/bom/{bomId}/review-claim`

| 请求体 | 动作 | 权限点 |
| --- | --- | --- |
| `{}` | 领取：领给自己。已经归自己时什么都不做 | `review.claim` |
| `{ "release": true }` | 释放回队列。只能释放自己领取的；有 `review.assign` 的可以替任何人释放 | `review.claim` |
| `{ "assigneeId": "…" }` | 分派给指定的人（也可以是自己）。负责人不变时什么都不做 | `review.assign` |

```json
{ "success": true, "changed": true, "priority": "urgent", "dueAt": null, "projectName": "", "assigneeId": "…", "assigneeName": "zhang.san", "assignedAt": "2026-11-29T02:00:00.000Z", "completedAt": null }
```

`changed` 为 `false` 表示状态本来就一样，没有写入也没有审计。每次真实改动写一条审计：`review_claim`、`review_release`（带原负责人）、`review_assign`（带新负责人与原负责人）。

分派对象必须同时满足：账号存在且状态为「启用」、有 `bom.review` 权限点、能访问这份 BOM 的客户。

| 状态码 | 原因 |
| --- | --- |
| `401` / `403` | 未登录；没有对应的权限点；BOM 不在你的客户范围 |
| `404` | BOM 不存在；分派时账号不存在 |
| `409` | 领取时已经被别人领走 |
| `422` | 复核已经完成（没有待处理行）；分派对象不合格；`release` 与 `assigneeId` 同时给 |

### 分诊 {#triage}

`PATCH /api/bom/{bomId}/review-triage`（需要 `review.triage`）

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `priority` | string | `normal` / `high` / `urgent` |
| `dueAt` | string 或 `null` | **带时区的 ISO 8601 时间**（例如 `2026-12-01T09:00:00Z`）；`null` 清掉截止时间 |
| `projectName` | string 或 `null` | 最多 100 个字符；`null` 清掉 |

三项都可以省略，省略的保持不变；返回与领取接口相同的复核安排。与现在相同的值不算改动（`changed: false`）。

| 状态码 | 原因 |
| --- | --- |
| `422` | 三项都没给；优先级不在取值范围；截止时间不带时区或无法解析；项目名超过 100 个字符 |

### 分派时的候选人 {#assignees}

`GET /api/review/assignees?customerId={customerId}`（需要 `review.assign`）

返回这个客户名下可以被分派的账号：启用、有 `bom.review`、能访问这个客户。只有 ID 与显示名，不含账号的其它信息。

```json
{ "success": true, "assignees": [{ "id": "…", "name": "zhang.san", "roleName": "物料工程师", "roleNameEn": "Material Engineer" }] }
```

客户不在自己的数据范围内时返回 `403`（不是一份空名单）。

## 行评论 {#comments}

复核时在某一行的下面留的话：内部备注或对客户的提问，只追加不改，提问可以标已解决。写入只走下面三个接口（review 模块的服务），`bom-row-comments` 集合对 Payload REST 与后台表单只读。

### 添加评论 {#comment-add}

`POST /api/bom-rows/{rowId}/comments`（需要 `bom.review`；内部备注另需 `review.note`）

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `body` | string | 是 | 评论内容，最多 2000 字，保留换行 |
| `kind` | string | 否 | `internal`（内部备注，默认）或 `question`（对客户的提问） |
| `replyToId` | string | 否 | 回复的那一条评论，必须属于同一行 |
| `mentionedUserIds` | string[] | 否 | 提及的账号，最多 20 个：必须启用着、够得着这个客户；内部备注还要求对方有 `review.note` |

```json
{
  "success": true,
  "comment": {
    "id": "…", "rowId": "…", "kind": "question", "body": "这一行的用量请再核对一次。",
    "authorId": "…", "authorName": "zhang.san", "createdAt": "2026-12-01T10:00:00.000Z",
    "replyToId": "", "replyToName": "", "mentions": [{ "id": "…", "name": "li.si" }],
    "resolvedAt": null, "resolvedByName": ""
  }
}
```

新评论写进去之后：这份 BOM 的负责人（不是作者本人）收一条站内通知（`review_comment`）；被提及的人（不是作者本人）另收一条（`review_mention`）并在配置了 SMTP 时带邮件，链接直达复核台里的这一行。通知发不出去不影响评论本身。

| 状态码 | 原因 |
| --- | --- |
| `401` / `403` | 未登录；没有 `bom.review`；写内部备注而没有 `review.note`；这一行不在你的客户范围 |
| `404` | 行不存在；回复的那一条不存在，或者是一条你看不到的内部备注 |
| `422` | 内容为空或超过 2000 字；类型不在取值范围；回复的那一条不属于这一行；被提及的账号不存在、已停用、够不着这个客户或看不到内部备注；一次提及超过 20 个 |

### 一份 BOM 下的全部评论 {#comment-list}

`GET /api/bom/{id}/comments`（需要能看这份 BOM）

按时间正序返回整份 BOM 的评论，形状与上面一致（`replyToName` 填好了作者）；内部备注只有带 `review.note` 的人拿得到。复核台随页面一次取完，这个接口给别的入口与核对用。

| 状态码 | 原因 |
| --- | --- |
| `401` / `403` | 未登录；BOM 不在你的客户范围 |
| `404` | BOM 不存在 |

### 标为已解决 {#comment-resolve}

`POST /api/bom-row-comments/{id}/resolve`（需要 `bom.review`，且在客户范围内）

只有「对客户的提问」能标（内部备注返回 `422`）；提问的人与同范围内有 `bom.review` 的人都可以标；已经标过的原样返回，不报错。返回 `{ "success": true, "comment": { … } }`，其中 `resolvedAt` 与 `resolvedByName` 有值。

添加与标已解决各记一条审计（`review_comment`、`review_resolve_comment`）。

## 四眼审批 {#approval}

客户勾选「交付前需第二人审批」（`customers.reviewApprovalRequired`）之后，它的 BOM 复核完成需要第二人审批通过才能生成导出、下载转化结果。状态与经过记在 `bom-files` 上（`reviewApprovalStatus`、`reviewApprovalRequestedBy`、`reviewApprovalRequestedAt`、`reviewApprovalDecidedBy`、`reviewApprovalDecidedAt`、`reviewApprovalNote`），只经下面的接口写入，后台表单与 Payload REST 直接修改会被变更钩子拦下。

### 申请、通过或驳回 {#approval-action}

`POST /api/bom/{bomId}/review-approval`

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `action` | string | 是 | `request`（申请审批，需要 `bom.review`）、`approve`（通过，需要 `review.approve`）或 `reject`（驳回，需要 `review.approve`） |
| `note` | string | 驳回时必填 | 审批说明或驳回原因，最多 2000 字 |

```json
{
  "success": true,
  "approval": {
    "required": true, "status": "pending",
    "requestedById": "…", "requestedByName": "zhang.san", "requestedAt": "2026-12-02T00:00:00.000Z",
    "decidedById": "", "decidedByName": "", "decidedAt": null, "note": "",
    "canRequest": false, "canDecide": false,
    "decideBlocked": "申请审批的人不能自己审批，请由另一位有「复核：四眼审批」权限的人来审批。",
    "exportBlocked": true,
    "exportBlockedReason": "这个客户要求交付前经第二人审批：审批通过之后才能生成导出、下载转化结果。"
  }
}
```

- **审批人资格**：有 `review.approve` 权限点、能访问这个客户、**既不是申请人，也没有在 `bom-row-reviews` 里为这份 BOM 的任何一行写过确认记录**。
- **通知与审计**：申请记 `review_approval_request`（`afterData.approvers` 为合格审批人列表）并向每位合格审批人发站内通知与邮件（`review_approval_requested`）；通过记 `review_approval_approve` 并通知申请人与负责人（`review_approval_approved`）；驳回记 `review_approval_reject` 并向申请人与负责人发站内通知与带原因的邮件（`review_approval_rejected`）。
- **结论改动自动作废**：待审批或已通过状态下，只要有人通过单行、批量、撤销、重新打开改动了任何一行的结论，或系统重新匹配，审批自动回到 `not_required` 并记一条 `review_approval_invalidate` 审计（`meta.reason = "decisions_changed"`）。一条结论都没改动的无变化批量不会作废审批。
- **导出与下载拦截**：审批通过之前，`POST /api/bom/{bomId}/export` 与转化结果文件的 `GET /api/stored-files/{fileId}/download` 均返回 `403`（即使账号有 `files.read` 也不能绕过）。

| 状态码 | 原因 |
| --- | --- |
| `401` / `403` | 未登录；缺少 `bom.review`（申请）或 `review.approve`（审批）；BOM 不在你的客户范围 |
| `404` | BOM 不存在 |
| `409` | 已在待审批或已通过时重复申请；非待审批状态下调用通过或驳回 |
| `422` | 客户未要求审批；BOM 还有待处理行（复核未完成）；没有合格的审批人；申请人自己审批或参与过该 BOM 复核的人审批；驳回未写原因或说明超长 |

## 重跑时的人工结论 {#rerun}

重跑匹配后，候选没有变化的行会**自动沿用**此前的人工结论：系统在新运行里为这些行各追加一条与原结论相同的确认记录（确认人仍是原确认人）。调用方不需要重新提交。重新打开过的行（最近一条结论是 `reopen`）不沿用更早的结论，按本轮的候选结果回到待处理。

页面层面的说明见 [BOM 详情与人工确认](/user-guide/bom-detail)。
