---
title: BOM 转化接口
description: 上传 BOM、分页读取行、重新解析、生成与下载导出结果
sidebar_position: 3
---

import { AppLink } from '@site/src/components/AppLink';

## 上传 BOM {#import}

`POST /api/bom/import`（`multipart/form-data`）

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `customerId` | text | 是 | 客户 ID |
| `file` | file | 是 | `.xlsx` 或 `.xlsm`，不超过 50 MB（`BOM_UPLOAD_MAX_BYTES`） |
| `importProfileId` | text | 否 | 指定导入配置；不传用该客户的默认配置 |
| `materialLibraryId` | text | 否 | 这份 BOM 对着哪个物料库匹配（见[我的物料库](/api/materials#libraries)）；不给是系统库。要用得了这个库：不存在回 `422`，无权回 `403`。选过的库记在 BOM 上，重跑时默认沿用 |
| `arrangement` | text | 否 | `行`、`列`（默认）、`列，有合并` |
| `matchMode` | text | 否 | `性能优先`（默认）、`MPN优先` |
| `needGearQuery` | text | 否 | 传 `on` 时启用档位候选提示 |

```json
{ "success": true, "importJobId": "…", "storedFileId": "…", "sha256": "…", "status": "queued" }
```

同一客户已存在内容相同的文件时不重复导入：

```json
{ "success": true, "duplicate": true, "bomFileId": "…", "message": "相同 hash 的 BOM 已存在，默认跳过重复业务数据创建。" }
```

| 状态码 | 原因 |
| --- | --- |
| `401` | 未登录 |
| `403` | 审计员账号只读；或当前账号的客户范围里没有这个客户 |
| `413` | 文件过大 |
| `422` | 缺少客户或文件、文件类型不支持 |

任务完成后，`GET /api/import-jobs/{importJobId}` 的 `finalStats` 里有生成的 `bomFile`、`matchingRun`、`rowCount`、`matchedRows`、`pendingRows`、使用的导入配置，以及这次生效的 `parameterPatterns`（规则版本与个人规则）。

上一次导入失败之后（例如表头没识别出来），把同一个文件再传一次是允许的：只要这个客户名下还没有这份 BOM，就会建一个新的导入任务并照常处理。同一份文件、同一个客户被同时传了两次时，先处理完的那一份生成 BOM，后一份不重复创建，任务以「相同 Hash 的 BOM 已存在」的原因结束。

## 示例文件 {#samples}

上传页「用示例文件试一试」用的两个接口。示例文件放在服务端的一个目录里，默认是仓库里的示例数据包 `samples/bom`（环境变量 `AUTOBOM_SAMPLE_BOM_DIR` 可改；示例数据包是虚构数据，随仓库与生产镜像提供）；怎么用见[上传 BOM](/user-guide/bom-import#samples)。

`GET /api/bom/samples`

```json
{
  "success": true,
  "samples": [
    {
      "id": "RXhhbXBsZVdvcmtzX0NvbnRyb2xCb2FyZF9SMDMueGxzeA",
      "file": "ExampleWorks_ControlBoard_R03.xlsx",
      "group": "",
      "relPath": "ExampleWorks_ControlBoard_R03.xlsx",
      "size": 12378,
      "recommended": true,
      "note": "ExampleWorks 的控制板，最常见的一套表头。有料号的行、只写参数的阻容、库里没有的结构件都有；匹配上的行已经替你确认过了，首选并列的 3 行（公差 1% 对 5% 的电阻）留给你自己挑",
      "noteEn": "ExampleWorks control board with the most common headers: rows with an MPN, parameter-only passives and a few mechanical parts that are not in the library. Matched rows are already confirmed; the 3 rows with a tied top candidate (a 1% against a 5% resistor) are left for you to choose",
      "customer": "ExampleWorks"
    },
    {
      "id": "RXhhbXBsZVdvcmtzX1Bvd2VyQm9hcmRfUjAxLnhsc3g",
      "file": "ExampleWorks_PowerBoard_R01.xlsx",
      "group": "",
      "relPath": "ExampleWorks_PowerBoard_R01.xlsx",
      "size": 9666,
      "recommended": true,
      "note": "ExampleWorks 的电源板，客户没有给料号、整张表只写参数，留在复核队列里。阻容感靠参数都对上了；分不出的并列候选、库里没有的容量、参数不够的 IC 要人来判断",
      "noteEn": "ExampleWorks power board without an MPN column, left in the review queue: passives are all found by parameters; tied candidates, a capacitance that is not in the library and ICs with too few parameters are left to the reviewer",
      "customer": "ExampleWorks"
    },
    {
      "id": "RmVybndvb2RfTWFpbkJvYXJkX0FWTF9SMDIueGxzeA",
      "file": "Fernwood_MainBoard_AVL_R02.xlsx",
      "group": "",
      "relPath": "Fernwood_MainBoard_AVL_R02.xlsx",
      "size": 13235,
      "recommended": true,
      "note": "Fernwood Instruments 的 AVL：英文表头与英文描述。有不写料号、靠描述里的器件关键词找回来的行",
      "noteEn": "AVL from Fernwood Instruments with English headers and descriptions, including rows without an MPN that are found by the device keyword in the description",
      "customer": "Fernwood Instruments"
    },
    {
      "id": "TGFrZXNob3JlX0lPQm9hcmRfTXVsdGlQTl9SMDEueGxzeA",
      "file": "Lakeshore_IOBoard_MultiPN_R01.xlsx",
      "group": "",
      "relPath": "Lakeshore_IOBoard_MultiPN_R01.xlsx",
      "size": 10161,
      "recommended": true,
      "note": "Lakeshore Controls 的接口板：表头上方多一行标题，一部分行写着两个料号（两种封装均可，或是新旧两个品牌的料号）。演示数据里没有预置这一份，选它自己导一次",
      "noteEn": "Lakeshore Controls IO board with a title row above the headers and two part numbers on some rows (either package fits, or an old brand next to a new one). It is not preloaded in the demo data, so import it yourself",
      "customer": "Lakeshore Controls"
    }
  ]
}
```

这是仓库里的示例数据包的真实返回，四份都在。`note` 是中文说明、`noteEn` 是英文说明：接口两种文字都给，不按请求的语言取，由页面按界面语言挑（中文界面取中文，其余语言取英文）。`id` 是文件相对路径的 base64url，原样带回下一个接口；清单里没有的 `id` 取不到文件。置顶的几份排在最前（`recommended` 为 `true`，带 `note` 与 `noteEn`），其余按 `relPath` 排序，`group` 是所在的一级目录（顶层文件是空串）。`customer` 是置顶示例的归属客户名（上传页选用后把客户下拉换成它）；不是置顶示例时它与两条说明都是 `null`。接口不回行数：行数只写在清单 `samples.json` 里，上传页不用它。示例数据包的四份都置顶，其中三份预置进演示数据，多料号的那一份不预置。示例目录里没有工作簿时 `samples` 是空数组。

`GET /api/bom/samples/{id}/file`

返回文件本身（`Content-Disposition: attachment`）。上传页把选中的示例取回来，再经上面的上传接口提交，所以导入、去重与审计和手工上传没有区别。

| 状态码 | 原因 |
| --- | --- |
| `401` | 未登录 |
| `403` | 当前账号不能上传 BOM |
| `404` | `id` 不是清单里的文件，或这个部署没有配置示例目录 |

## 读取 BOM 行 {#rows}

`GET /api/bom/{id}/rows`

| 查询参数 | 默认 | 说明 |
| --- | --- | --- |
| `page` | `1` | 页码 |
| `limit` | `20` | 每页最多 `100` |
| `status` | 全部 | 按行状态筛选：`unprocessed`、`parsed`、`matched`、`needs_review`、`confirmed`、`rejected`、`ignored` |

```json
{
  "success": true,
  "rows": [
    { "id": "…", "rowNo": 1, "refdes": "R101", "customerPartNumber": "…", "manufacturerPN": "…", "description": "…", "packageRaw": "0603", "currentStatus": "matched", "normalizedData": { } }
  ],
  "page": 1,
  "limit": 20,
  "totalDocs": 362,
  "totalPages": 19
}
```

不在客户范围内的 BOM 返回 `403`。审计员不能逐行读取数据（只读审计通过导出文件与审计日志进行）。

## 重新解析 {#reparse}

`POST /api/bom/{id}/reparse`

从原始文件重建行。**新建一个导入任务**，沿用产生这份 BOM 的上一个任务里的排列、匹配策略与导入配置。

生成的是另一份 BOM，原 BOM 不变。原 BOM 行上的子 BOM 引用按「工作表 + 行号」带到新的 BOM 的同一行上，带之前重新核对；结果记在这次任务的完成统计 `finalStats.subBomCarryOver` 里（带过去的行、没带过去的行与原因）。

```json
{ "success": true, "status": "queued", "importJobId": "…", "reparseOf": "<原 BOM ID>" }
```

BOM 正在解析或匹配中时返回 `422`。

## 生成导出 {#export}

`POST /api/bom/{id}/export`

按最近一次匹配运行生成转化结果文件（异步）。请求体可选 JSON `{ "templateId"?: "<模板 ID 或 legacy>", "locale"?: "zh" | "en" | "ja" | "fr" | "de" | "ko", "showInternalColumns"?: boolean }`：`showInternalColumns`（布尔，默认 `false`，写错类型返回 `422`）只管走系统传统 30 列的导出——`true` 时六个内部列照常显示；`templateId` 省略时按「客户默认启用模板 → 全局默认启用模板 → 系统默认 30 列」回退，传 `"legacy"` 强制走系统传统 30 列；`locale` 省略时跟随请求里的界面语言（Worker 按它写工作表名、列标题与取值，并在导出统计里记下 `exportLocale`）。客户启用四眼审批且未通过时返回 `403`。

走系统传统 30 列的导出（`"legacy"` 或按回退落到它）里，六个内部列——客户名、标准化性能参数、厂商PN列、物料编号、物料名称(第二页)、品牌/规格——默认以 Excel 隐藏列写出（2026-12-19 起）：数据还在文件里，在 Excel 里取消隐藏即可看到；「物料编号」一列写的是物料库的 AB 编号。工作台导出面板的「显示内部列」勾选框（默认不勾）控制这六列是否照常显示，按层导出受同一个开关控制；「人工确认结果」页与自定义模板里数据源不是内部数据源的列不受影响，自定义模板每列的「隐藏此列」开关见 [BOM 详情 · 自定义导出模板](/user-guide/bom-detail#export-templates)。

```json
{ "success": true, "status": "queued", "exportJobId": "…", "matchingRunId": "…", "templateId": "…", "templateName": "ERP 精简交付表" }
```

重跑匹配完成后系统也会自动重新导出，保证下载到的不是旧版本。
请求体里带 `layer`（层号，或 `"none"` = 没有写层的行）时只导出这一层的行（PCB 贴装层）：文件另存一份，文件名后面带上层（「-第 1 层」），不顶替这份 BOM 的「转化结果」——运行统计不写回，完成通知与出站事件也不发。响应里多一个 `layer`，任务编号里带 `-L<层号>`。给了 `layer` 却不是层号也不是 `"none"` 时返回 `422`。

- `GET /api/bom/{id}/export?jobId={exportJobId}`（只要登录）：页面用来轮询按层导出的任务状态。只认编号以 `export-<BOM ID>-` 开头、且发起人就是自己的任务，其余一律 `404`。回 `{ success: true, exportJobId, state, result, failedReason, finishedOn }`：`state` 是队列里的任务状态（`waiting` / `active` / `completed` / `failed` 等）；完成时 `result` 是 `{ storedFileId, matchingRunId, layer }`，文件用[下载文件](#download)接口取；失败原因按请求的语言取词。

## 导出模板 {#export-templates}

| 方法与路径 | 说明 | 权限 |
| --- | --- | --- |
| `GET /api/export-templates` | 列出当前账号可见的导出模板（全局 + 客户范围）；支持 `?customerId=` 与 `?status=active\|archived\|all` | `bom.read` |
| `POST /api/export-templates` | 新建导出模板（Zod 校验工作表与 40 种字段源，同范围默认唯一） | `rules.write`（全局模板需全库范围） |
| `GET /api/export-templates/{id}` | 读取单个模板详情 | `bom.read`（含客户范围） |
| `PATCH /api/export-templates/{id}` | 更新模板（同范围设默认会自动取消旧默认） | `rules.write` |
| `POST /api/export-templates/{id}` | 复制模板（生成新编码、非默认副本） | `rules.write` |
| `DELETE /api/export-templates/{id}` | 删除模板（不影响已导出的历史文件） | `rules.write` |
| `POST /api/export-templates/preview` | 实时预览：`{ "template": { … }, "bomFileId"?: "…", "locale"?: "zh" \| … \| "ko" }`，返回渲染后的文件名与每张表前 25 行（`locale` 省略时取界面语言） | `bom.read`（指定 BOM 时核对客户范围） |

## 上传前解析预览与导入配置 {#import-profiles}

| 方法与路径 | 说明 | 权限 |
| --- | --- | --- |
| `POST /api/bom/import/preview` | 上传前实时解析预览（`multipart/form-data`：`file`、`arrangement?`、`customerId?`、`spec?` JSON），返回工作表探测、建议列映射、前 30 行标准化结果与跳过行号，不入库不建任务；文件不是能打开的 Excel 工作簿时回 `422` 与原因 | `bom.import`（带 `customerId` 时核对客户范围） |
| `GET /api/import-profiles` | 列出当前账号客户范围内的导入配置（支持 `?customerId=`） | `customers.read` |
| `POST /api/import-profiles` | 新建导入配置（Zod 校验 `spec` 结构化规格，同客户默认唯一） | `rules.write`（客户范围内） |
| `GET /api/import-profiles/{id}` | 读取单条导入配置详情（含 `spec` 与旧五列兼容字段） | `customers.read`（客户范围内） |
| `PATCH /api/import-profiles/{id}` | 更新导入配置（设默认自动取消同客户旧默认） | `rules.write`（客户范围内） |
| `POST /api/import-profiles/{id}` | 复制导入配置（生成非默认副本） | `rules.write`（客户范围内） |
| `DELETE /api/import-profiles/{id}` | 删除导入配置（不影响已导入的 BOM） | `rules.write`（客户范围内） |

## 转化方案 {#conversion-profiles}

`POST /api/bom/import`（`multipart/form-data`）另支持三个可选字段：`conversionProfileId`、`matchingProfileId`、`exportTemplateId`（显式单项优先于方案绑定值；重解析与重试沿用）。`conversionProfileId` 给 `none` 表示不用方案，三个环节各自按显式给的单项来；都没有给时各环节按默认解析——导入配置用该客户的默认配置，匹配方案按「客户的首选匹配方案 → 客户默认 → 全局默认 → 系统默认策略」，导出模板按「客户偏好的模板 → 客户默认 → 全局默认 → 系统传统的 30 列」。没有选方案、这个客户也没有默认方案时，显式给的单项同样生效。

| 方法与路径 | 说明 | 权限 |
| --- | --- | --- |
| `GET /api/conversion-profiles` | 列出当前账号客户范围内的转化方案（支持 `?customerId=`） | `customers.read` |
| `POST /api/conversion-profiles` | 新建转化方案（校验所引用三环节的客户归属与启用状态，同客户唯一默认） | `rules.write`（客户范围内） |
| `GET /api/conversion-profiles/{id}` | 读取单个转化方案详情 | `customers.read`（客户范围内） |
| `PATCH /api/conversion-profiles/{id}` | 更新转化方案（未传的关联沿用原值） | `rules.write`（客户范围内） |
| `DELETE /api/conversion-profiles/{id}` | 删除转化方案（已触发的任务不受影响） | `rules.write`（客户范围内） |

## 查询导出任务 {#export-status}

`GET /api/exports/{exportJobId}`（要有「导出任务：查看」权限点）

```json
{
  "success": true,
  "exportJobId": "…",
  "state": "completed",
  "progress": 100,
  "result": null,
  "failedReason": null
}
```

任务失败时 `failedReason` 是失败的原因，按请求的语言取词（与报错的文案同一条规则，见[接口概述](/api/overview#contract)）；没有登记译文的出错原文原样返回。

导出完成后，文件 ID 写在该次匹配运行的 `stats.conversionFile` 里（`GET /api/matching-runs/{id}`）。

## 下载文件 {#download}

`GET /api/stored-files/{id}/download`

返回文件流，响应头带 `Content-Disposition: attachment`。可下载的文件包括上传的原始 BOM 与导出的转化结果。

允许的调用方：上传人本人、管理人员、审计员，以及文件所属客户范围内的用户。其它情况返回 `403`。每次下载都写一条 `download_file` 审计。

文件库里有记录、对象存储里已经没有这个文件时回 `404`，原因里说明文件的内容已经不在、请联系管理员做一次存储对账（这类记录在后台的数据维护台里列为「对象缺失」）。

## 项目与客户偏好 {#projects-and-preferences}

- `GET /api/projects`：列出当前账号客户范围内的项目，支持 `customerId`、`status`（`active` / `on_hold` / `archived`）、`q` 查询参数，返回每个项目的 BOM 数、待复核数与已完成数（需 `customers.read`）。
- `POST /api/projects`：新建项目（需 `customers.write` 且客户在范围内）；`code` 留空按名称自动派生，同客户下不区分大小写唯一。
- `GET /api/projects/{id}`：查看项目详情与下属 BOM 列表（范围外与不存在一律返回 `404`）。
- `PATCH /api/projects/{id}`：编辑项目；改名自动同步下属 BOM 的 `projectName`；若项目下已有 BOM 则禁止更换所属客户（`422`）。
- `DELETE /api/projects/{id}`：删除项目；若仍有 BOM 归属该项目则返回 `422`。
- `GET /api/customers/{id}/preferences` / `PATCH /api/customers/{id}/preferences`：读取或更新客户偏好（`preferredExportTemplateId`、`preferredMatchingProfileId`、`substitutePolicy`、`preferredManufacturers`、`reviewSlaHours`、`reviewApprovalRequired`），跨客户专属模板或已归档项一律 `422`。
- `GET /api/customers/manage`：分页查客户（`q` 按名称、编码、别名或备注包含匹配，`status` 为 `active` / `inactive`，`page`、`limit` 最多 100），返回 `customers`（含别名、联系人 / 电话 / 邮箱、项目数与 BOM 数）与 `pagination`，按客户范围收窄（需 `customers.read`）。
- `POST /api/customers/manage`：新建客户（需 `customers.write`）：`name`、`code`（留空按名称生成）、`status`、`aliases`、`contact`、`phone`、`email`、`notes`；客户名不区分大小写不能重复（`422`）。
- `PATCH /api/customers/manage/{id}`：修改客户的部分字段（读不到或不在客户范围回 `404`）；`DELETE /api/customers/manage/{id}`：删除客户（仍被 BOM、匹配运行、项目、报价单或报价条款引用时 `422`）。
- `GET /api/customers/export`：按当前筛选（`q`、`status`）导出 `.xlsx`（列与客户导入同一张表：客户名称、客户编码、状态、别名、联系人、电话、邮箱、备注）。
- `POST /api/customers/import`：`multipart/form-data` 字段 `file`（`.xlsx` / `.xlsm`，同一套列）异步导入：解析行进暂存，校验通过后按客户编码或名称更新已有客户、没有就新建；同一个文件不重复执行。回 `{ importJobId, storedFileId, status, duplicate }`，进度看 `/import-jobs/{id}`；模板在 `GET /api/admin/imports/template?type=customer_import`。

上传接口 `POST /api/bom/import` 支持可选表单字段 `projectId`（需属于该客户）与 `autoCarryOver=on`（需 `bom.review`，匹配完成后以该项目最新完成的 BOM 为基准沿用未变化行结论），分诊接口 `PATCH /api/bom/{id}/review-triage` 同步支持 `projectId`（传 `null` 解绑）。

## 换版对比与结论沿用 {#version-compare}

- `GET /api/bom/compare?base={id}&target={id}`：对比同一客户下的两份 BOM（需 `bom.read`，两份都按客户范围读取，范围外或不存在一律 `404`；跨客户 `422`；同一份 `422`）。返回 `summary`（`unchanged` / `refdesMoved` / `changed` / `added` / `removed` 与 `carryEligibleUnchanged` / `carryEligibleMoved`）与逐行的 `rows`（`kind`、`base` / `target` 各带行字段、行状态与最新人工结论、逐字段 `changes`、增删位号、`canCarryOver` / `canCarryOverIfMoved`）。报告里还有按物料的 `materials`：`summary`（`baseMaterials` / `targetMaterials` / `added` / `removed` / `qtyIncreased` / `qtyDecreased` / `refdesChanged` / `unchanged` / `swaps`）与每种物料一条的 `entries`（`key`、`matched`、`materialCode`、`materialName`、`manufacturerPN`、`description`、`packageRaw`、`base` / `target` 各带用量 `qty`、位号 `refdes`、行号 `rowNos` 与来源 `source`、`qtyDelta`、`kind`、增删位号、换料 `replaces` / `replacedBy`）；归组的口径见[换版对比与结论沿用](/user-guide/bom-detail#version-compare)。
- `POST /api/bom/compare/export`（需 `bom.read` 与 `bom.export`，两份 BOM 都在客户范围内）：请求体 `{ "base": "<旧版 BOM id>", "target": "<新版 BOM id>", "locale": "zh"? }`，`locale` 是导出语言，不带时取请求的语言。把导出任务放进导出队列，回 `{ success: true, status: "queued", exportJobId }`；没有 `bom.export` 时 `403`，范围外或不存在 `404`，跨客户或同一份 `422`。
- `GET /api/bom/compare/export?jobId={exportJobId}`（只要登录）：页面用它轮询任务状态。只认编号以 `export-bom-compare-` 开头、且发起人就是自己的任务，其余一律 `404`。回 `{ success: true, exportJobId, state, result, failedReason, finishedOn }`：`state` 是队列里的任务状态（`waiting` / `active` / `completed` / `failed` 等）；完成时 `result` 是 `{ storedFileId, filename, size, baseBomId, targetBomId }`，文件用[下载文件](#download)接口取（文件的上传人是发起导出的账号）；失败原因按请求的语言取词。
- `POST /api/bom/compare/files`（需 `bom.import`，与上传预览同一口径）：multipart 的 `left`（旧 / 原始文件）与 `right`（新 / 转换后的文件），各是 `.xlsx` / `.xlsm`，大小上限同上传（`BOM_UPLOAD_MAX_BYTES`，默认 50 MB）。先校验是不是 BOM（要有位号列，以及描述列或原厂料号列），再按换版对比的同一套配对算差异，回 `{ left, right, diff }`：`left` / `right` 是文件名、工作表、表头行、表头、解析出的行数、按规格过滤掉的行数与解析提示；`diff` 是 `summary` 与逐行的 `entries`（`kind`、`base` / `target` 的七个字段、`changes`、增删位号；行的标识左侧 `L0…`、右侧 `R0…`）。不带 `save` 时文件只在这一次请求里解析，不保存、不建任务；表单里带 `save=1` 时另建一条对比记录（页面做第一处取舍时这样传；见下面[对比记录与取舍](#compare-sessions)）：两个文件进对象存储，结果与之后的取舍都保存，响应里多出 `sessionId` 与 `session`（记录此刻的样子）。校验没过 `422`（表头不像 BOM、没有数据行、文件打不开），响应里带 `side`（`left` / `right`）说明是哪一侧的文件，两侧都有问题时先说左侧；未登录 `401`。
- `POST /api/bom/compare/files/export`（需 `bom.import` 与 `bom.export`），两种请求。**按对比记录**：JSON 请求体 `{ "sessionId": "<对比记录 id>" }`，记录要在自己的数据范围内；服务器从对象存储取回保存的两个文件、按保存下来的取舍合并，记录里还有没定的差异时 `422`。**按文件**：还是那两个文件（`left`、`right`）加上页面上定好的取舍 `decisions`（JSON：行标识 → `base` 保留左侧 / `target` 采用右侧）。服务器重新解析并合并，直接回 Excel（两张表：「合并结果」每行标明是未变化、采用右侧还是保留左侧，并带两版的行号；「差异明细」只列要人定的差异）。还有没定的差异时 `422`，取舍数据不合法 `422`。表名、表头与叫法跟随请求的语言；每导出一次记一条审计（动作「导出两个文件的对比结果」）。
- `POST /api/bom/{id}/carry-over`（`id` 为目标新版 BOM，需 `bom.review` 且在客户范围内）：请求体 `{ "baseBomId": "...", "rowIds": ["..."]?, "includeRefdesMoved": false? }`。把基准 BOM 中未变化行（可选含仅位号移动行）的最新人工结论沿用到新版；`rowIds` 省略时沿用全部符合条件的行。只追加确认记录、不覆盖新版已有的结论；新版正在解析或匹配时 `422`；返回 `{ carryOver: { batchId, carriedCount, skippedCount, carriedRowIds, carriedPairs, openRows, completedAt, subBomReferences } }`。被沿用那一行在基准 BOM 上引用的子 BOM 一起带到新版的同一行（v2.21.0 起，与重新解析带引用同一套核对：子 BOM 存在、同一个客户、不成环、层数不超限；新版这一行上已经设了别的引用时不覆盖）；带不过去的逐行列在 `subBomReferences.notCarried` 里（旧版的行与原因），不算沿用失败。

## 对比记录与取舍 {#compare-sessions}

三个对比页上做过的取舍存成对比记录（`compare-sessions`），逐处的取舍只追加（`compare-decisions`）。看对比不建记录，做第一处取舍时才建；同一对版本（或同一份 BOM）同时只有一份进行中的，定稿之后只读。应定的处数：换版对比是要人定的差异（变更、新增、删除），转换对比是此刻待定的行加记录里定了的行，两个上传的文件是要人定的差异。页面上怎么用见[对比记录与取舍](/user-guide/bom-detail#compare-records)。

- `POST /api/bom/compare/sessions`（需 `bom.review`）：请求体 `{ "kind": "version", "baseBomId": "…", "targetBomId": "…" }` 或 `{ "kind": "conversion", "bomFileId": "…" }`。打开这一对输入进行中的记录，没有就新建；换版对比连此刻的对比报告一起回（`{ session, report }`）。两个上传的文件的记录走 `POST /api/bom/compare/files`（表单里带 `save=1`）。
- `GET /api/bom/compare/sessions`（需 `bom.read`），三种用法。带 `?base={id}&target={id}`（或 `?bomFile={id}`）时回这一对输入进行中的记录，没有就回 `null`（`{ session: null }`）；不带参数，或带 `page`、`kind`（`version` / `conversion` / `files`）、`status`（`open` / `finalized`）时是列表（每页 20 条，回 `docs`、`page`、`totalPages`、`totalDocs`）。都按当前账号的数据范围：范围是「全部」的都看得到，按客户的看得到自己客户名下的，两个上传文件的记录只有建立人自己看得到。
- `GET /api/bom/compare/sessions/{id}`（需 `bom.read`）：读点名的一条，定稿的也能读。换版与转换按此刻的数据重算应定的行、套上保存的取舍（行或匹配运行变过时 `stale` 为真），两个文件回保存下来的那一份结果（`files`）；范围之外或不存在一律 `404`。
- `POST /api/bom/compare/sessions/{id}/decisions`（换版与转换需 `bom.review`，两个文件需 `bom.import`）：请求体 `{ "rowKey": "…", "choice": "keep", "candidateId"?, "comment"? }`，`choice` 是 `keep` 保留原始或 `accept` 确认更改，`rowKey` 是报告里这一处的行标识（转换对比是 BOM 行的编号）。换版与转换的取舍经复核模块现有的入口写结论（与在复核台里做结论是同一件事：要写依据的行照常拒绝、回 `422`；首选并列时带 `candidateId` 指明确认哪一只，不带回 `422`），取舍记录上带着结论的批次号；两个上传的文件只记录。只追加，回这份记录此刻的样子（`{ session }`）；「保留原始」沿用了旧版这一行的结论、而旧版这一行引用着子 BOM 时，另带 `subBomReferences`（与整批沿用相同）。这一处此刻不能定（两版都已经有结论、没有候选可确认、旧版还没有结论等）`422` 并说明原因。
- `POST /api/bom/compare/sessions/{id}/decisions/batch`：请求体 `{ "rowKeys": ["…"], "choice": "keep", "origin": "carry", "reviewBatchId"?, "reviewAction"?, "comment"? }`，`origin` 是 `carry`（整批沿用之后补记）或 `batch`（转换页的批量处理、两个文件里「其余全部按一侧处理」）。只补记录、不写结论：结论由调用方先经复核接口（或沿用服务）写好，这里把这一批逐行记进记录；每一条最多 5000 行。
- `POST /api/bom/compare/sessions/{id}/revert`：请求体 `{ "decisionId": "…" }`。撤销一处取舍——不是删记录，追加一条「撤销」指向被撤销的那一条；只有这一行最新的一条能撤销。逐行取舍写出的结论只属于这一行时把这一行重新打开，整批沿用与批量处理补记的只撤记录。
- `POST /api/bom/compare/sessions/{id}/revert/batch`：请求体 `{ "reviewBatchId": "…" }`。转换页「撤销这一批」在把那一批结论重新打开之后调用：记录里挂在这一个复核批次上的取舍各追加一条「撤销」，不动结论。
- `POST /api/bom/compare/sessions/{id}/finalize`：定稿。应定的都定了才成（转换对比看这份 BOM 此刻还有没有待定的行），否则 `422`；定稿之后这份记录不再改动，再取舍、撤销都回 `422`。
- `POST /api/bom/compare/sessions/{id}/export`（需 `bom.import` 与 `bom.export`）：只对两个上传文件的记录。从对象存储取回保存的两个文件，按保存下来的取舍合并，直接回 Excel（两张表，与 `POST /api/bom/compare/files/export` 相同）；还有没定的差异时 `422`。每导出一次记一条审计。

给脚本与集成系统用的同一套能力在开放接口里（v2.21.0 起，API 密钥的作用域是 `boms:read` 与 `reviews:write`）：换版对比、整批沿用、对比记录的列表与读写、逐行取舍、撤销与定稿，逐个说明见[开放 API 使用规范 › 换版对比与取舍](/api/open-api#compare)。

## 生命周期状态机、冻结与合并拆分 {#lifecycle-merge-split}

- `GET /api/bom/{id}/lifecycle`：读取当前 BOM 的推导阶段（`converting` / `failed` / `pending_review` / `in_review` / `pending_approval` / `ready_to_deliver` / `delivered` / `archived`）、冻结状态、锁定原因、可执行动作与最近 50 条状态流转记录（需 `bom.read`，客户范围外返回 `404`）。
- `POST /api/bom/{id}/lifecycle`：执行一次状态流转或冻结/解冻（需 `bom.lifecycle` 且在客户范围内），请求体 `{ "action": "deliver" | "reopen_delivery" | "archive" | "unarchive" | "freeze" | "unfreeze", "note"?: "..." }`。交付前校验匹配完成、无待处理行与四眼审批通过；`reopen_delivery` 必填 `note`；在锁住 BOM 的同一数据库事务内更新状态并追加 `bom-status-transitions` 记录。处于冻结 / 已交付 / 已归档时，所有写操作（复核、沿用、队列、审批、评论、重跑、重析）一律返回 `422`。
- `POST /api/bom/merge`：将同一客户下 2～20 份非转化中/非失败的 BOM 合并为一份新 BOM（需 `bom.import` 且全部来源在客户范围内），请求体 `{ "sourceBomIds": ["..."], "versionLabel": "...", "projectId"?: "...", "notes"?: "...", "runMatching"?: true }`，返回 `201` 及 `{ bomFileId, versionLabel, customerId, rowCount, sourceBomIds, matchingQueued }`。跨客户 `422`，范围外 `404`。
- `POST /api/bom/{id}/split`：从当前 BOM 非破坏性地复制选中行生成新 BOM（需 `bom.import` 且在客户范围内），请求体 `{ "rowIds": ["..."], "versionLabel": "...", "projectId"?: "...", "notes"?: "...", "runMatching"?: true }`，返回 `201` 及 `{ bomFileId, versionLabel, customerId, rowCount, sourceBomId, matchingQueued }`。原 BOM 不受任何改动；夹带不属于该 BOM 的行返回 `422`。

## 多级 BOM {#sub-bom}

BOM 的行可以引用同一客户的另一份 BOM 作子装配（`bom-rows` 的 `subBom` 字段；在后台的 BOM 行表单里设置，或在 BOM 详情页的「子 BOM」一栏里设置）。报价时，引用了子 BOM 的那一行带着子 BOM 展开出来的行，成本从这些行滚上来，见 [报价单](/api/quotations)。

- `POST /api/bom/{id}/sub-bom`：给这份 BOM 的某一行设置或取消子 BOM（需 `data.maintain` 且 BOM 在客户范围内），请求体 `{ "rowId": "...", "subBomId"?: "..." }`，`subBomId` 不给或为 `null` 是取消引用；返回 `{ rowId, subBomId, previousSubBomId, changed }`。行不属于这份 BOM 时 `404`；引用没有变时 `changed` 为 `false`，不记审计。
- `GET /api/bom/{id}/sub-bom?kind=rows&q=<关键字>`：设置引用用的两个下拉按关键字找（需 `data.maintain` 且 BOM 在客户范围内）。`kind=rows` 在这份 BOM 的全部行里找：位号、客户料号、制造商料号、描述里包含关键字（不区分大小写，按字面——`%` 与 `_` 不是通配符），纯数字的关键字把行号正好是它的行排在最前，其余按行号；回 `{ success, kind: "rows", keyword, limit, matched, rows: [{ id, rowNo, sheet, customerPartNumber, refdes, description, subBom: { id, versionLabel } | null }] }`。`kind=targets` 在同一个客户的 BOM 里找（版本标识、项目名；不含这一份自己，只列当前账号读得到的，最近上传的在前）；回 `{ success, kind: "targets", keyword, limit, matched, options: [...] }`，`options` 的每一项与详情页那一栏的可选项相同（`id`、`versionLabel`、`projectName`、`parseStatus`、`rowCount`）。各最多回 `limit`（50）条，匹配的总数在 `matched`；`q` 不给或为空时按默认顺序列前几条，超过 120 个字符的部分不计；`kind` 不是这两个值之一时 `422`；没登录 `401`，没有权限点 `403`，范围外与不存在都是 `404`。
- 设置引用时的核对（`422`）：子 BOM 不存在；引用了自己所在的 BOM；子 BOM 属于别的客户；会成环（从这份子 BOM 往下展开会回到当前的 BOM）；嵌套超过 10 层；这份 BOM 已冻结、已交付或已归档。核对写在 `bom-rows` 集合的变更钩子里，经 Payload 的 REST 接口或后台表单改这一个字段时同样生效。
- 被别的 BOM 的行引用作子 BOM 的那份 BOM 不能删除（`422`，原因里给出引用它的行数）。导入任务生成的 BOM 已经被引用时，这个导入任务不能回滚。

## 一份 BOM 的复用率 {#reuse}

`GET /api/bom/{id}/reuse`，要「BOM：查看」，并且要能访问这份 BOM 的客户（客户范围受限的账号看别的客户的 BOM 回 `403`）。

```json
{ "success": true, "reuse": { "bomFileId": "…", "confirmedRows": 120, "reusedRows": 34, "reuseRate": 28.3 } }
```

复用率的口径与 [物料检索](/user-guide/materials#reuse) 页上的说明一致：分子是已确认物料的行里、用到「在这份 BOM 首次导入之前、别的（客户, 项目名）组合里已经用过」的物料的行数（按使用日志的 add 事件判断，演示数据也算），分母是已确认物料的行数，百分数保留一位小数。没有已确认物料的行时 `reuseRate` 是 `null`，调用方据此不显示。BOM 不存在回 `404`；未登录 `401`。这个数字与 BOM 详情页指标条上的「复用率」同源。
## BOM 焊接 {#solder-api}

工作台「BOM焊接」的页面走的是自己的一组接口（与[开放 API](/api/open-api#solder) 的 `/api/v1/solder/…` 同一套服务，字段一致）：

- `POST /api/solder/boards`：建板。`multipart/form-data`：`placements`（贴装坐标，可多份：顶面一份、底面可选一份）、可选 `bom`（焊接 BOM）、`outline`（ASCII DXF 板框）、`ibomHtml`（别人用 InteractiveHtmlBom 导出的网页，给了它就不看贴装坐标）、`title`、`customerId`；单文件最大 10 MB，位号总数最多 20,000。解析在请求里做完，回 `{ id }`。要「BOM焊接：上传与删除」。
- `GET /api/solder/boards`：板子列表（`page`），按角色的数据范围，新的在前。要「BOM焊接：查看」。
- `GET /api/solder/boards/{id}`：板子详情（元数据、统计、左表的 BOM 行、自己已焊的位号、解析提示；不含 pcbdata 本体）。
- `DELETE /api/solder/boards/{id}`：删自己的板子（数据范围「全部」的角色例外），板子名下的进度一起删。
- `GET /api/solder/boards/{id}/pcbdata`：查看器的视图数据（pcbdata JSON），不缓存。
- `GET /api/solder/boards/{id}/progress`、`PUT /api/solder/boards/{id}/progress`：当前账号自己的焊接进度；PUT 的 `done` 是位号数组，整行覆盖，服务端按板子的位号清单取交集。进度是「自己的工作记录」，看与写都只要「BOM焊接：查看」。

## 权限小结 {#permissions}

| 接口 | 审计员 | 普通用户 |
| --- | --- | --- |
| 上传、重新解析、导出 | ✗ | 限客户范围 |
| 读取行 | ✗ | 限客户范围 |
| 下载 | ✓ | 上传人本人或客户范围内 |

页面层面的说明见 [上传 BOM 与导入任务](/user-guide/bom-import)。
