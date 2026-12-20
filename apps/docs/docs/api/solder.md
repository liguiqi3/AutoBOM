---
title: BOM焊接接口
description: 焊接板的建板、列表、详情、删除、进度与查看器数据，以及查看器页面路由
sidebar_position: 3.5
---

import { AppLink } from '@site/src/components/AppLink';

工作台 <AppLink to="/solder">BOM焊接</AppLink> 页面的接口。权限点是 `solder.read`（BOM焊接：查看）与 `solder.upload`（BOM焊接：上传与删除）；页面上怎么用见[用户手册 › BOM焊接](/user-guide/solder)。解析在请求里同步做完（不进队列），原始文件与生成的板子数据进对象存储并在文件库登记；建板与删板写审计日志。

## 建焊接板 {#create}

`POST /api/solder/boards`（`multipart/form-data`）

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `placements` | file，可多份 | 与 `ibomHtml` 二选一 | 贴装坐标：`.txt` / `.csv`（解析器也认 `.xlsx` / `.xlsm`）。顶面与底面可各一份，行会合在一起 |
| `bom` | file | 否 | 焊接 BOM：`.xlsx` / `.csv`（解析器也认 `.xlsm` / `.txt`） |
| `outline` | file | 否 | 板框 DXF（只支持 ASCII 文本格式） |
| `ibomHtml` | file | 与 `placements` 二选一 | InteractiveHtmlBom 导出的网页；开了压缩的导出取不出数据 |
| `title` | text | 否 | 板名；缺省取贴装文件名或网页里的板名 |
| `customerId` | text | 否 | 归属客户；接口不另行校验客户范围（界面下拉只列当前账号客户范围内启用状态的客户），传范围外的客户 ID 也会照常建板 |

```json
{ "success": true, "id": "…" }
```

解析与建板同步完成：位号清点、BOM 行与板框的合并、pcbdata 的生成都在这个请求里做完，成功响应直接带回新板子的 ID（页面随即跳到板子页）。解析出的非致命问题（缺单位声明、缺层列、重复位号等）不回在响应里，记在板子记录的 `warnings` 字段，详情接口带回。

| 状态码 | 原因 |
| --- | --- |
| `401` | 未登录 |
| `403` | 没有 `solder.upload` 权限点 |
| `413` | 单个文件超过 10 MB，或位号总数超过 20,000 |
| `422` | 文件为空、贴装坐标与 ibom 网页都没给、格式认不出、解析不出任何位号或板框图元，或 BOM / DXF 的表头与结构读不出来（原因用解析侧的原文） |

## 列表 {#list}

`GET /api/solder/boards?page={页码}`

按集合的数据范围只列当前账号能看的板子，每页 20 条，按创建时间倒序。回 `docs`、`page`、`totalPages`、`totalDocs`；每条带 `id`、`title`、`source`（`pick-place+bom` / `pick-place` / `ibom`）、`createdAt`、`customerId`、`customerName`、`components`、`top`、`bottom`、`groups`、`createdBy`。不含板子数据本体。`page` 不是 1 到 100000 的整数时 `422`；未登录 `401`；没有 `solder.read` 权限点 `403`。

## 详情 {#detail}

`GET /api/solder/boards/{id}`（要有 `solder.read`；板子要在自己的数据范围内）

回板子的元数据与左表数据，不含 pcbdata 本体（视图数据走 [pcbdata](#pcbdata)）：

```json
{
  "success": true,
  "board": {
    "id": "…", "title": "…", "source": "pick-place+bom", "createdAt": "…",
    "customerId": "…", "customerName": "…",
    "stats": { "components": 73, "top": 65, "bottom": 8, "groups": 35, "withPads": 0 },
    "bbox": { "minx": 5, "miny": 5, "maxx": 95, "maxy": 75 },
    "rows": [ { "key": "…", "value": "10kΩ", "footprint": "R0603", "refs": ["R1", "R2"], "ids": [0, 1], "qty": 2, "layer": "F" } ],
    "refs": ["R1", "R2"],
    "doneRefs": ["R1"],
    "warnings": ["…"]
  }
}
```

`rows` 是按「值 + 封装」分组的行：`ids` 是各位号在 pcbdata 里的下标（发给查看器高亮用）；BOM 里有、坐标里没有的位号单独一行（`virtual` 为 `true`，`ids` 为空）。`refs` 是板子上的全部位号（进度保存时按它取交集），`doneRefs` 是当前账号的已焊清单。上面 JSON 里的统计与包围盒取的是演示板（`ExampleWorks_ControlBoard_R03`）的真实数值。统计里的前四项来自建板时存下的数；`withPads` 对现建的板子一律是 0（只有早期 ibom 来源、没存过统计的板子才从 pcbdata 现算）。

板子不存在或不在数据范围内一律 `404`（不区分「不存在」与「无权访问」）。

## 删除 {#delete}

`DELETE /api/solder/boards/{id}`（要有 `solder.upload`）

删板子记录与它名下所有人的进度。**只能删自己建立的板子**；数据范围是「全部」的账号不受这一条限制。存储里的原始文件与 pcbdata 保留（它们按内容哈希去重、可能被别的记录引用），由数据维护台的存储对账与孤儿回收处理。建板与删板各写一条审计（`solder_board_create` / `solder_board_delete`）。板子不存在、不在数据范围内 `404`；不是自己建的板子 `403`。

## 查看器数据 {#pcbdata}

`GET /api/solder/boards/{id}/pcbdata`（要有 `solder.read`）

回 pcbdata JSON 本体（元器件外形、焊盘、BOM 分组与板框图元），响应带 `Cache-Control: no-store`——进度与板子的增删要立刻反映。查看器页面不取这个端点：它在服务端直接读 pcbdata 并内嵌进页面（见[查看器页面](#viewer)）；这个端点目前没有页面调用方，留给外部取数或以后的查看器改造。存在性与权限的判定与详情相同（`404`）。

## 进度 {#progress}

每个账号对每块板子一份进度（一行「一个人 + 一块板」），进度不是业务凭证：整行更新，不追加历史。

- `GET /api/solder/boards/{id}/progress`：回 `{ "success": true, "done": ["R1", "R2"] }`，是当前账号在这块板子上的已焊位号；没有进度行时是空数组。
- `PUT /api/solder/boards/{id}/progress`：请求体 `{ "done": ["R1", "R2"] }`，整行覆盖。提交上来的位号先按板子的位号清单取交集再存：未知位号、空串、超长条目、重复项丢掉，异常大的提交按上限截断。回保存后的清单。

两个方法的权限都是 `solder.read`——看与写自己的进度不需要上传权限。`done` 不是数组时 `422`；未登录 `401`；板子不存在或无权访问 `404`。

## 查看器页面 {#viewer}

`GET /solder/{id}/viewer?theme=dark|light`（不是 `/api` 下的接口，是页面路由）

板子工作台右侧「板子视图」用的同源 iframe 页面：服务端用自己的模板渲染 InteractiveHtmlBom 的查看器并注入这块板子的 pcbdata，`theme` 参数跟着父页面的深浅色走（主题切换时父页面重新加载 iframe）。要有 `solder.read` 且板子在数据范围内；未登录 `401`、无权限 `403`、不存在或无权访问 `404`。用户上传的 ibom 网页永远不会原样回给浏览器——上传时只取出数据，页面永远是本站自己的模板。
