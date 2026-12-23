---
title: 匹配接口
description: 重跑匹配（可指定匹配方案）、匹配方案的增删改查与试跑对比，以及通过 Payload REST 查询匹配运行与候选料
sidebar_position: 5
---

import { AppLink } from '@site/src/components/AppLink';

## 重跑匹配 {#rerun}

`POST /api/matching-runs/{runId}/rerun`（请求体可选 `{ "matchingProfileId": "<方案 ID> | default", "materialLibraryId": "<物料库 ID>" }`）

以上一次成功完成的匹配运行里的人工结论为基准，为同一份 BOM 追加一次新的匹配运行。使用**当前已发布**的规则版本，策略为「性能优先」。匹配方案（v0.19.0）省略时按「客户的首选匹配方案（客户偏好）→ 客户默认方案 → 全局默认方案 → 系统默认策略」解析；传 `"default"` 强制用系统默认策略。方案在入队前校验（存在、启用、属于该客户或全局），不合法直接返回错误。客户偏好的替代料策略在这里同样生效（「严格按原厂料号」时四条替代来源都关掉）。

`materialLibraryId` 指定这次对着哪个物料库匹配（见[我的物料库](/api/materials#libraries)）：不给时沿用 BOM 上记的库（上传时选的，没选过是系统库）；给了就用它，要当前账号用得了（不存在 `422`、无权 `403`）。响应与运行记录上带的 `materialLibraryId` 是这次实际用的库。

```json
{ "success": true, "status": "queued", "bomFileId": "…", "matchingProfileId": "…", "matchingProfileName": "严格 PN" }
```

| 状态码 | 原因 |
| --- | --- |
| `401` | 未登录 |
| `403` | 账号没有客户访问范围，或该运行不在你的客户范围内 |
| `404` | 匹配运行不存在；指定的匹配方案不存在 |
| `422` | 该 BOM 正在解析或匹配中，请稍后再试；指定的方案已归档，或不属于这份 BOM 的客户 |

完成后在 `GET /api/matching-runs?where[bomFile][equals]=<bomFileId>&sort=-createdAt` 取最新一条；它的 `stats.carriedReviews` 是这次沿用的人工结论条数，`stats.matchingProfileId` / `stats.matchingProfileName` / `stats.matchingPolicy` 是这次运行用的方案与**策略快照**（之后方案被改或删除，这次运行用的是什么仍然查得到）。

:::info 沿用规则
候选物料序列没有变化的行沿用此前结论（包括两轮都没有候选的行——手工绑定不会丢）；候选发生变化的行回到「已匹配」等待重新确认。基准取最近一次**成功完成**的运行，中途失败的重跑不会冲掉更早的结论。
:::

重跑会写一条 `rerun_matching` 审计；完成后自动重新导出结果文件。

## 匹配方案 {#matching-profiles}

匹配方案决定每行 BOM 推荐哪些候选料：策略开关与顺序、各项分值与阈值、候选数量、物料过滤与优选制造商。页面层面的说明见[匹配记录](/user-guide/matching-runs#matching-profiles)。

| 方法与路径 | 说明 | 权限 |
| --- | --- | --- |
| `GET /api/matching-profiles` | 列出当前账号可见的方案（全局 + 客户范围）；支持 `?customerId=` 与 `?status=active\|archived\|all` | `bom.read` |
| `POST /api/matching-profiles` | 新建方案（Zod 校验 `policy`；同范围默认唯一） | `rules.write`（全局方案需全部数据范围） |
| `GET /api/matching-profiles/{id}` | 读取单个方案 | `bom.read`（客户范围内） |
| `PATCH /api/matching-profiles/{id}` | 更新方案 | `rules.write` |
| `POST /api/matching-profiles/{id}` | 复制方案（新编码、非默认副本） | `rules.write` |
| `DELETE /api/matching-profiles/{id}` | 删除方案（已完成的匹配运行不受影响） | `rules.write` |
| `POST /api/matching-profiles/trial` | 试跑对比：`{ "bomFileId": "…", "policy": { … }, "baselinePolicy"?: { … } }`，对前 50 行分别用基线策略与方案各跑一遍匹配器，返回逐行候选与变化统计；只读、不写库 | `bom.read`（BOM 在客户范围内且已匹配完成） |

`policy` 的每一项都可省略，省略即系统默认。主要字段：

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `order` | `["truth", "pn", "parameter"]` | 主候选策略的执行顺序（MPN 优先时 PN 固定排到参数匹配前面） |
| `disabled` | `[]` | 关闭的策略：`truth` / `pn` / `parameter` / `gear` / `descriptor` |
| `candidateLimit` | `5` | 每行候选数上限（1–20） |
| `minScore` | `0` | 最低得分，低于它的候选丢弃 |
| `pnExactScore` / `pnFuzzyEnabled` / `pnFuzzyThreshold` / `pnFuzzyScanLimit` | `100` / `true` / `0.9` / `120` | 制造商 PN：精确命中分、是否模糊匹配、相似度阈值、扫描上限 |
| `parameterBaseScore` / `parameterPerMatch` / `parameterCategoryBonus` / `parameterMaxScore` / `parameterMinMatched` | `58` / `9` / `8` / `95` / `2` | 参数匹配：`min(上限, 基础分 + 命中数 × 每项分 + 类别一致加分)`，命中数低于下限的丢弃 |
| `packageBonus` / `ruleBonus` / `truthBoost` / `truthDemotion` / `truthExpectedScore` | `4` / `4` / `6` / `8` / `0` | 后置加权：封装键一致、分类规则命中、真值类别确认 / 冲突、真值期望物料的分数（`0` 表示不采用，期望物料只用于核对；大于 0 时它成为一只按这个分数的候选。2026-12-14 之前默认是 `96`；后置加分封顶 99） |
| `gearEnabled` / `gearBaseScore` / `gearPackageBonus` | `false` / `70` / `3` | 档位回退（只在前面都没有候选时才跑） |
| `descriptorEnabled` / `descriptorBaseScore` / `descriptorLimit` | `true` / `62` / `3` | 描述关键词回退（只在前面都没有候选时才跑） |
| `excludeLifecycle` / `onlyActiveMaterials` | `[]` / `false` | 物料过滤：排除的生命周期（`active` / `trial` / `eol` / `unknown`）、只推荐有效物料 |
| `preferredManufacturers` / `preferredManufacturerBonus` | `[]` / `3` | 优选制造商：物料制造商包含其中任一项即加分并排前（最多 20 项） |

:::note 向下兼容
没有方案（或方案只写了部分字段）时，匹配器沿用引入方案之前的行为：没写的字段仍由环境变量 `MATCHING_CANDIDATE_LIMIT` / `PN_FUZZY_THRESHOLD` / `PN_FUZZY_SCAN_LIMIT` / `PACKAGE_MATCH_BONUS` / `CLASSIFICATION_RULE_BONUS` / `TRUTH_CATEGORY_BOOST` / `TRUTH_CONFLICT_DEMOTION` 补位。
:::

## 查询匹配运行 {#query-runs}

匹配运行是 Payload 集合 `matching-runs`：

```bash
# 某份 BOM 的全部运行，按时间倒序
GET /api/matching-runs?where[bomFile][equals]=<bomFileId>&sort=-createdAt&depth=1

# 某个规则版本下的运行数
GET /api/matching-runs?where[ruleVersion][equals]=<versionId>&limit=0
```

关键字段：

| 字段 | 说明 |
| --- | --- |
| `status` | `queued`、`running`、`completed`、`failed`、`cancelled` |
| `ruleVersion` | 引用的规则版本 |
| `stats` | `rowCount`、`matchedRows`、`pendingRows`、`carriedReviews`、`successRate`、`conversionFile`、`conversionFilename` |
| `errorMessage` | 失败原因 |
| `triggeredBy` | 上传人或发起重跑的人 |

`stats.conversionFile` 是导出文件的 ID，用 `GET /api/stored-files/{id}/download` 下载。

## 查询候选料 {#query-candidates}

候选是 Payload 集合 `matching-candidates`：

```bash
# 某一行的候选，按名次排序
GET /api/matching-candidates?where[bomRow][equals]=<rowId>&sort=rank&depth=1

# 某次运行里每行的首选候选
GET /api/matching-candidates?where[and][0][matchingRun][equals]=<runId>&where[and][1][rank][equals]=1&limit=200
```

| 字段 | 说明 |
| --- | --- |
| `material` | 候选物料（`depth=1` 时展开） |
| `rank` | 名次，`1` 为首选 |
| `score` | 得分 |
| `matchSource` | 命中来源：`pn`（料号精确）、`precise`（精准参数）、`gear`（档位）、`rule`（规则）、`truth`（真值增强） |
| `reasonSummary` | 匹配依据的可读摘要 |
| `scoreBreakdown` | 得分明细 |
| `reviewStatus` / `isSelected` | 人工确认后的状态与是否被选中 |

## 权限小结 {#permissions}

| 接口 | 审计员 | 普通用户 |
| --- | --- | --- |
| 重跑匹配 | ✗ | 限客户范围 |
| 查询运行与候选 | ✓（只读） | 限客户范围 |

查询语法（`where`、`sort`、`depth`、分页）见 [Payload REST](/api/payload-rest)；打分逻辑见 [匹配引擎](/dev/matching-engine)。
