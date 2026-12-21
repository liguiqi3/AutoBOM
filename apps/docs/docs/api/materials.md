---
title: 物料与物料治理接口
description: 物料检索建议、数据质量报告与重复料检测、类目与制造商主数据、物料变更申请的提交与审批、重复物料合并的入参、返回、权限与状态机
sidebar_position: 5.5
---

物料主数据的日常维护在后台的集合表单里做；下面这些接口给工作台页面与脚本用：检索建议、数据质量、类目与制造商、带审批的变更申请与合并。全部用登录会话（脚本调用的做法见[认证接口](/api/auth#api-clients)），请求体为 JSON。

## 检索建议 {#search}

`GET /api/materials/search?q=GRM188`

给真值表绑定「期望物料」这类下拉用的，「新建物料变更申请」的对话框选物料时也用它，最多 10 条。`q` 为空时回空数组。要登录；权限点是「物料：查看」（经集合的访问控制生效）。

```json
{ "success": true, "docs": [{ "id": "…", "materialCode": "…", "normalizedName": "…", "manufacturerPN": "…", "category": "…", "categoryNode": "…", "manufacturer": "…", "manufacturerRef": "…", "defaultPackage": "…", "lifecycleStatus": "active", "isActive": true }] }
```

按物料编码、标准化名称、制造商料号做包含匹配（不分大小写），按物料编码排序。除了编码、名称、料号，每条另带回主档上的分类、所属类目、制造商、制造商主数据、默认封装、生命周期、是否有效（两个关联给记录 ID，没有时是空串），选中之后「修改申请」的表单按当前值预填，不用再取一次。返回里的 `materialCode` 是物料库的 AB 编号（`AB` 加数字，2026-12-19 起）；换号之前的原编号是物料记录的内部字段 `legacyCode`，不在返回里。要分页或按类目筛选时用开放 API 的 `GET /api/v1/materials`（见[开放 API 使用规范](/api/open-api#list-materials)）或 Payload REST 的 `materials` 集合（见 [Payload REST](/api/payload-rest)）。

## 数据质量报告 {#quality}

`GET /api/materials/quality?category=电容&limit=50&maxScore=80`，要「物料：查看」。

| 参数 | 说明 |
| --- | --- |
| `category` | 只评估这个类目（可选） |
| `limit` | 明细最多列几条，默认 50，最大 200 |
| `maxScore` | 只列评分不高于它的物料（可选） |

```json
{
  "success": true,
  "quality": { "evaluatedCount": 200, "averageScore": 82.5, "gradeCounts": { "A": 40, "B": 90, "C": 50, "D": 20 }, "missingFieldCounts": [{ "field": "defaultPackage", "label": "封装", "count": 61 }], "items": [] },
  "duplicates": [{ "normalizedKey": "GRM188R71C104KAALD", "basis": "manufacturerPN", "count": 2, "members": [] }]
}
```

- 评分按物料所挂类目的参数模板逐项核对（没挂类目节点时按类目名称找同名模板）：A / B / C / D 四档，`missingFieldCounts` 列出缺得最多的字段。`items` 是得分最低的一批（`id`、`materialCode`、`normalizedName`、`category`、`manufacturer`、`manufacturerPN`、`defaultPackage`、`lifecycleStatus`、`score`、`grade`、`missingFields`、`matchedParams`、`requiredParams`），按得分升序。`evaluatedCount` 是采样的物料数，不是 `items` 的条数。
- `duplicates` 按归一化后的制造商料号（去掉空格与 `-` `_` `/`、转大写）聚合，列出同一料号对应多个有效物料的簇，最多 30 簇。

## 类目 {#categories}

类目是多级的树，每层可以定义参数模板，子类目继承父类目的模板。

| 接口 | 权限点 | 说明 |
| --- | --- | --- |
| `GET /api/materials/categories` | 物料：查看 | 整棵树：每项 `id`、`code`、`name`、`parentId`、`description`、`sortOrder`、`isActive`、`ownTemplate`（本层定义的）与 `effectiveTemplate`（沿父链合并后的） |
| `POST /api/materials/categories` | 物料：维护 | 新建类目，回 `201` |

```json
{ "code": "CAP-CERAMIC", "name": "陶瓷电容", "parent": "…", "description": "贴片陶瓷电容", "parameterTemplate": [], "sortOrder": 10 }
```

`code`（最长 80）与 `name`（最长 120）必填；`parent` 可空；`sortOrder` 默认 0；新建的类目是启用的。

## 制造商 {#manufacturers}

| 接口 | 权限点 | 说明 |
| --- | --- | --- |
| `GET /api/materials/manufacturers?q=Murata&tier=preferred` | 物料：查看 | 按名称排序，最多 200 条；`q` 匹配名称或编码，`tier` 取 `preferred` / `standard` / `restricted`。返回 `{ manufacturers, total }` |
| `POST /api/materials/manufacturers` | 物料：维护 | 新建制造商，回 `201` |

```json
{ "code": "MURATA", "name": "Murata", "aliases": ["村田"], "country": "JP", "website": "https://www.murata.com", "tier": "preferred", "notes": "" }
```

`code`（最长 80）与 `name`（最长 160）必填；`tier` 默认 `standard`。优选等级参与匹配时的品牌加分与物料过滤。

## 物料变更申请 {#change-requests}

改物料主数据可以走审批：任何有「物料：查看」的账号都能提申请，由有「物料：维护」的另一个人审批；审批通过与数据变更在同一个事务里落库。工作台的[物料数据治理](/user-guide/material-governance#requests)页上有提交与审批的界面，页面调的就是下面两个接口。

### 提交申请 {#create-change-request}

`POST /api/materials/change-requests`，要「物料：查看」，回 `201`。

```json
{ "requestType": "update", "targetMaterialId": "…", "proposedChanges": { "defaultPackage": "0603", "lifecycleStatus": "active" }, "reason": "封装写错" }
```

| 字段 | 说明 |
| --- | --- |
| `requestType` | `create`（新建物料）、`update`（修改）、`deprecate`（停用）、`merge`（合并重复料） |
| `targetMaterialId` | 除 `create` 外必填：要改（或合并后保留）的物料 |
| `duplicateMaterialId` | `merge` 时必填：要并进去的重复物料 |
| `proposedChanges` | 要改的字段，只接受 `materialCode`、`normalizedName`、`category`、`categoryNode`、`manufacturer`、`manufacturerRef`、`manufacturerPN`、`defaultPackage`、`lifecycleStatus`、`isActive`，其它键被丢弃。文字与关联给 `null` 记成空串（修改时表示清空）；数字按文字存；`lifecycleStatus` 取 `active` / `trial` / `eol` / `unknown`；`isActive` 给布尔值 |
| `reason` | 必填，最长 2000 |

提交时就核对，不对的回 `422`（找不到物料是 `404`），不会留下申请：

- `create` 必须给物料编码与标准名称，编码不能已经被别的物料占用；`update` 至少有一个与当前值不同的字段，要把编码改成的那个不能被占用；
- 取值合法：生命周期在四个取值之内，有效物料是布尔值，文字与关联字段不能给对象这类不是文字的值；
- `categoryNode`、`manufacturerRef` 给的记录要存在；
- `deprecate` 的目标物料不能已经是停用状态；`merge` 的重复物料不能与目标物料相同，也不能已经是停用状态。

修改申请只留下与当前值不同的字段，文字去掉首尾空白；新建申请里没填的可选字段不写进拟变更内容。提交之后，有「物料：维护」的其他启用账号（最多 500 个）收到站内通知与邮件。

### 审批 {#decide-change-request}

`POST /api/materials/change-requests/{id}/decide`，要「物料：维护」。

```json
{ "action": "approve", "note": "核对过规格书" }
```

- `note` 最长 1000；驳回必须填。申请不存在回 `404`；已经处理过的不能再审批（`422`）——两个人几乎同时审批同一条申请时，后到的请求要等先到的提交，再按这一条拒绝。
- **不能审批自己提交的申请**（`403`）：没有「角色：管理」权限点的账号审批自己的申请会被拒绝；系统管理员不受此限。
- 通过之前再核对一遍提交之后有没有变化，有变化的回 `422`、申请留在待审批（仍然可以驳回）：新建的编码已经被占用，拟变更里挂的类目或制造商主数据已被删掉，目标物料已被删掉（外键把申请上的关联置空）。
- 通过时按类型执行：`create` 新建物料（`appliedMaterialId` 指向它）、`update` 改目标物料、`deprecate` 置为停用且生命周期为 `eol`、`merge` 执行下面的合并。申请状态回写为 `approved` / `rejected`，记下审批人与时间，写审计；申请人收到站内通知，驳回另发邮件。
- 通过的那一刻、在动物料之前，把各拟变更字段改之前的值记在申请的 `previousChanges` 上（修改、停用申请；与 `proposedChanges` 同一口径），并写进这条审批的审计记录：变更前、变更后成对，各带 `materialId`（动了哪一条物料：修改与新建是目标物料，合并是被并掉的重复物料）与 `changes`（各字段的值）；合并的另带 `merge`（重复物料、并过去的别名数与参数数）；新建的变更前没有字段的值。记的是审批那一刻真正被改掉的值——提交之后物料又被直接改过的话，以审批时为准。驳回的申请不记。
- 回 `{ request, appliedMaterialId }`。

状态机只有三步：`pending` → `approved` 或 `rejected`，不能回退。申请记录对 REST 与后台表单只读（新建、修改、删除都关着）：提交与审批都经上面的接口，后台的「物料变更申请」表单只用来查看。

### 查询 {#list-change-requests}

`GET /api/materials/change-requests?status=pending&page=1&limit=20`，要「物料：查看」：按提交时间倒序，回 `{ requests, total, page, limit }`，每条带展开的目标物料。`status` 取 `pending` / `approved` / `rejected`（不认识的值当成不筛选）；`page` 从 1 起；`limit` 默认 100、最大 100。回的申请文档带 `proposedChanges` 与 `previousChanges`（后者只在审批通过的修改、停用申请上有，其余为空）。

## 合并重复物料 {#merge}

`POST /api/materials/merge`，要「物料：维护」。不经审批、直接合并（要留审批痕迹时走上面的变更申请）。

```json
{ "primaryId": "…", "duplicateId": "…", "reason": "同一料号录了两次" }
```

| 步骤 | 做什么 |
| --- | --- |
| 主物料 `primaryId` | 合并后保留的那一条 |
| 重复物料 `duplicateId` | **不删除**：置为停用、生命周期 `eol`，历史 BOM 的候选与人工确认仍能回溯到它 |
| 别名 | 重复物料的编码与料号作为别名挂到主物料（类型分别是旧名称与制造商料号），它已有的别名全部复制过去，按类型与值去重 |
| 参数 | 重复物料的结构化参数补到主物料上，**主物料已有的值不覆盖**，只填空着的字段 |

返回 `{ primaryId, duplicateId, copiedAliases, copiedParameters }`，写审计 `merge_materials`。两个 ID 相同（`422`）、重复物料本来就停用（`422`）、任一不存在（`404`）都会被拒。

## 收藏 {#favorite}

`POST /api/materials/{id}/favorite`，要登录。请求体可选 `{ "favorite": true }` 或 `{ "favorite": false }`；不给就按现状切换。返回 `{ favorited }`。幂等：重复收藏保留第一次的收藏时间，取消没收藏的也回成功；物料不存在或已下架回 `422`。我的收藏列表见[认证接口 › 个人资料、头像与收藏](/api/auth#account)。

## 物料使用记录与复用统计 {#usage}

物料复用率怎么看、怎么算，见[物料检索](/user-guide/materials#reuse)与[物料数据治理](/user-guide/material-governance#reuse)；这里两个接口给脚本取数用，要「物料：查看」。使用数据按调用人的数据范围收窄：全局范围的账号看全部，客户范围受限的账号只看得到自己客户名下的使用——与物料使用集合在后台里的可见范围是同一个判定。数据由 Worker 每分钟按人工复核的当前结论推导，刚确认的行最多要等一分钟（管理员也可以手动触发，见 [触发一轮物料使用的同步](/api/admin#usage-sync)）。

### 一只物料的使用记录 {#material-usage}

`GET /api/materials/{id}/usage?page=1&limit=20`，要「物料：查看」。

```json
{ "success": true, "summary": { "bomCount": 3, "projectCount": 2, "firstUsedAt": "…", "lastUsedAt": "…" }, "items": [{ "id": "…", "kind": "add", "source": "sync", "projectName": "…", "customerName": "…", "bomFileId": "…", "bomLabel": "…", "quantity": 4, "refdesCount": 6, "occurredAt": "…" }], "pagination": { "page": 1, "limit": 20, "totalDocs": 5 } }
```

`summary` 是现状的汇总：复用次数（用过它的 BOM 份数）、项目数（客户与项目名去重）、第一次与最近一次使用。`items` 是只追加的使用日志，每次「算用过了」（add）或「不再算」（remove）一条，按发生时间倒序；`kind` 取 `add` / `remove`，`source` 取 `sync`（定时推导）/ `backfill`（全量回填）/ `mock`（演示数据）。物料不存在回 `404`；未登录 `401`、没有权限点 `403`。`limit` 默认 20、最大 100。

### 复用统计 {#usage-stats}

`GET /api/materials/usage-stats?customerId=…&sort=reuse&limit=20`，要「物料：查看」。

```json
{ "success": true, "stats": { "top": [{ "materialId": "…", "materialCode": "…", "normalizedName": "…", "reuseCount": 3, "projectCount": 2, "firstUsedAt": "…", "lastUsedAt": "…" }], "singleUseCount": 41, "customers": [{ "customerId": "…", "customerName": "…", "confirmedRows": 120, "reusedRows": 34, "reuseRate": 28.3 }] } }
```

`top` 是复用最多的一批（默认按复用次数倒序，`sort=code` 按物料编码排）；`singleUseCount` 是只用过一次（只有一份 BOM 用到它）的物料只数；`customers` 按客户给复用率：已确认物料的行数、其中用到「首次导入之前别的项目已经用过」的物料的行数，与百分数（一位小数）。`customerId` 只在这一客户的范围里数——客户范围受限的账号筛了范围外的客户也数不出东西；格式不对（不是 UUID）时回零统计。`limit` 默认 20、最大 100。

## 权限小结 {#permissions}

| 接口 | 权限点 |
| --- | --- |
| `search`、`quality`、读类目与制造商、读变更申请、提交变更申请、使用记录、复用统计 | 物料：查看 |
| 维护类目与制造商、审批变更申请、合并物料 | 物料：维护 |
| 审批自己提交的申请 | 另需角色：管理（系统管理员） |
