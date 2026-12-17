---
title: 规则接口
description: 规则版本的复制、合并与发布流转（含仿真门槛与越过），发布前仿真与仿真记录，正则算子与真值表的写入接口
sidebar_position: 6
---

规则相关的写入分两种：**规则版本的复制 / 合并与状态流转**是专门的业务接口；**正则算子、真值表、分类规则、封装规则**直接走 Payload REST，业务规则写在各集合的钩子里——后台表单与接口走的是同一条路径，接口返回的是 Payload 的标准形态（`{ "message": "…", "doc": { … } }`）。读接口的语法见 [Payload REST](/api/payload-rest)。

规则版本只能增、发布、归档，**不能原地修改**已发布的内容。这是为了让历史匹配永远可回放。

## 规则版本 {#versions}

### 复制或合并出新草稿 {#create-draft}

`POST /api/rule-versions`（要有「规则版本：复制合并、发布、归档」权限点）

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `sourceVersionIds` | string[] | 是 | 1 到 6 个来源版本。一个即「复制为新草稿」，多个即「合并」 |
| `versionCode` | string | 否 | 新草稿的编号，2 到 80 个字符；不传时自动生成 `bundle-<日期>-<序号>` |
| `description` | string | 否 | 说明，最多 500 字 |

```json
{
  "success": true,
  "id": "…",
  "versionCode": "bundle-20261125-1",
  "counts": { "classification-rules": 83, "package-rules": 665, "regex-patterns": 64 },
  "skippedDuplicates": 12
}
```

规则被复制进新草稿并按内容去重；来源版本保持不变。会写一条 `create_draft` 审计。

拒绝时按原因回状态码：没登录 `401`；没有权限点 `403`；入参不合法 `422`（明细里有逐字段的错误）；来源版本不存在 `404`；`versionCode` 以 `legacy-` 开头 `422`（这个前缀留给旧规则文件导入）；`versionCode` 已经存在 `409`。

规则版本不能凭空新建：`POST /api/rule-versions` 只接受上面这种「由已有版本复制 / 合并」的请求，不传 `sourceVersionIds` 会被拒绝。版本只由导入、复制、合并产生。

### 状态流转 {#transition}

`POST /api/rule-versions/{id}/transition`（要有「规则版本：复制合并、发布、归档」权限点）

| 字段 | 说明 |
| --- | --- |
| `status` | 目标状态：`published` 或 `archived` |
| `overrideReason` | string，可选。仿真门槛没过、确有把握要越过时写的原因，5 到 500 个字（去掉首尾空白后算）。门槛没有拦着时它不起作用：不写审计、不留原因 |

允许的流转：

| 当前状态 | 可以流转到 |
| --- | --- |
| 草稿 | 已发布、已归档 |
| 已发布 | 已归档 |
| 已归档 | ——（终态） |

```json
{ "success": true, "id": "…", "status": "published" }
```

| 状态码 | 原因 |
| --- | --- |
| `403` | 没有「规则版本：复制合并、发布、归档」权限点 |
| `404` | 版本不存在 |
| `422` | 不支持的流转（如把已归档版本重新发布）；**发布门槛不满足**；**仿真门槛没过**（原因见下）；越过仿真门槛但原因不足 5 个字或超过 500 个字 |

**发布门槛**：草稿里分类规则、封装规则、正则算子三类必须齐全。不满足时 `message` 会指出缺哪一类。

**仿真门槛**（系统设置里「发布规则版本前检查仿真门槛」打开时才生效，默认关）：草稿要有一份算数的仿真记录，且匹配率没有下降超过设置里允许的幅度（见[发布前仿真](#simulate)）。不算数的情形有三种，`message` 会说明是哪一种：没有仿真（没做过，或仿真之后草稿的规则又改过）；仿真比的基线已不是此刻运行采用的版本；系统设置了固定样本清单，而这份仿真不是用清单做的。匹配率下降超过允许的幅度时，`message` 带着基线与草稿两边的匹配率、下降与允许的百分点、丢失命中与首选变化的行数，逐行差异在仿真记录里看。确有把握时带 `overrideReason` 越过：版本上记下依据的仿真、越过标记与原因，另写一条 `publish_gate_overridden` 审计（带原因与当时的数）。

发布与归档分别记 `publish`、`archive` 审计。

普通的 `PATCH /api/rule-versions/{id}` 是 Payload REST：草稿可以用它改版本号与描述；已发布、已归档的版本整份只读，返回 `403`——状态只能经上面的流转接口改变。

### 发布前仿真 {#simulate}

`POST /api/rule-versions/{id}/simulate`（要有「规则版本：复制合并、发布、归档」权限点）发起一次仿真：在真实 BOM 上用基线版本与这个草稿各跑一遍匹配，逐行比较。接口只建一条「排队中」的[仿真记录](#simulations)并入队就返回（`202`）；计算在 Worker 里做，全程只读——不写候选、不建匹配运行、不改 BOM 行与已有的结论。后台规则版本编辑页的「开始仿真」按钮走的就是这里。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `baselineVersionId` | string | 对比基线；不传时取此刻运行采用的版本（最新已发布的那个，不含草稿自己）。发布门槛只认这种基线的仿真 |
| `bomFileIds` | string[] | 自选的样本 BOM，至多 20 份；不传时，系统设置里有固定样本清单就用清单，没有就取当前账号够得着的最近 3 份解析完成、有行的 BOM |

```json
{
  "success": true,
  "id": "…",
  "status": "queued",
  "sampleSource": "custom",
  "samples": [{ "bomFileId": "…", "versionLabel": "…", "customerName": "…", "rowCount": 128 }],
  "baselineVersionId": "…"
}
```

`sampleSource` 是 `preset`（固定样本清单）、`latest`（最近三份）或 `custom`（自选）。之后用 `GET /api/rule-simulations/{id}` 轮询：`status` 到 `completed` 时读 `rowCount`、`baselineRate`、`candidateRate`、`rateDelta`（都是百分数，保留四位小数）、`lostCount`、`changedCount` 与 `summary`（各类差异的行数）；到 `failed` 时，已知原因在 `failureCode` 里（`draft_gone` 草稿已不是草稿、`samples_gone` 样本 BOM 已不存在），别的原因在 `errorMessage` 里。

上限：一次仿真最多比较 5,000 行，超出的部分不比（记录上 `truncated` 为真）；逐行差异最多留 2,000 行（按严重程度排，各类的准确行数在 `summary` 里）；拿真值表核对、对不上的行也至多留 2,000 行（汇总在 `summary.truthCheck` 里）。

| 状态码 | 原因 |
| --- | --- |
| `401` / `403` | 未登录 / 没有「规则版本：复制合并、发布、归档」权限点 |
| `404` | 草稿版本不存在；指定的基线或 BOM 不存在，或不在当前账号的客户范围内 |
| `422` | 请求参数不合法（自选的 BOM 超过 20 份）；这个版本不是草稿；没有可比较的 BOM（固定样本清单里的都不可用，或库里还没有解析完成的 BOM） |

仿真只覆盖匹配这一步，用的是 BOM 行上已经存着的提示。正则算子在导入时生效（导入器用当时运行采用的版本），草稿里改了算子，要先重新导入样本才看得到。

### 仿真记录 {#simulations}

仿真记录与逐行差异是 Payload REST 集合 `rule-simulations`、`rule-simulation-rows`（读与删都要「规则版本：复制合并、发布、归档」权限点）。记录不能经接口新建或修改，只能经上面的接口发起；删一份草稿版本时它的仿真记录一并删掉，删一份仿真记录时它的逐行差异一并删掉。

逐行差异的每一行是两个版本结果不一样的一行 BOM：`kind` 是 `lost`（丢失命中）、`changed`（首选变化）、`gained`（新增命中）或 `score_changed`（分值变化）；`baseline` 与 `candidate` 是两边这一行的首选（物料、分数、来源、置信，没有命中时是未匹配原因）；`scoreDelta` 是分数的变化。按仿真记录筛：

```bash
GET /api/rule-simulation-rows?where[simulation][equals]=<simulationId>&limit=100
```

同一张表里还有第五类行 `truth_mismatch`：拿真值表核对、对不上的行（口径见[匹配引擎](/dev/matching-engine#truth-check)）。仿真对基线与草稿各核对一遍，任一边对不上就留一行：`truth` 是命中的真值记录说了什么（`category` 类别、`expectedMaterial` 期望物料的 ID、编码与名称，没有的是 `null`）；`baseline` 与 `candidate` 里除了首选，还各带 `truthKind`（这一边在哪一点上对不上：`expected_mismatch` 首选不是期望物料、`category_conflict` 类别冲突、`no_candidate` 没有候选；这一边对得上时是 `null`）与 `truthUncertain`（这一边核对不了）。一行可以同时是一条差异行与一条真值行（两条记录，`kind` 不同）。差异行上 `truth` 是 JSON 的 `null`。按差异类型筛：

```bash
GET /api/rule-simulation-rows?where[simulation][equals]=<simulationId>&where[kind][equals]=truth_mismatch&sort=rowNo&limit=50
```

记录的 `summary.truthCheck` 是汇总：`expected`（可以核对的行）、`withCategory`、`withExpectedMaterial`、`uncheckable`（命中了真值记录、但它既没有类别也没有期望物料）、`consistent` 与 `uncertain`（两边各一个数）、`counts`（两边各三种对不上的行数）、`total`（对不上的行总数）与 `storedRows`（留档的行数）。

发布之后，规则版本上的 `publishSimulation` 指向发布依据的那份仿真；越过门槛发布的，`publishGateOverridden` 为真，`publishGateReason` 是原因。

### 规则有效性 {#effectiveness}

`GET /api/rules/effectiveness?ruleVersionId=<id>&limit=100`（要有「规则：读取」权限点）。统计每条分类规则被命中的次数，以及命中它的首选候选有多少被人工确认、多少被人工推翻。

- **命中**：候选的得分明细里记了这条规则（`scoreBreakdown.ruleHit`）。
- **确认**：这一行的最新人工结论选中了这条候选。
- **推翻**：这一行的最新人工结论没有选它——全部驳回、手工绑定了别的料、或确认了别的候选。只按每行**最新**的一条结论算，之前的结论不计。
- **推翻率** = 推翻 ÷（确认 + 推翻）；两者都是 0 时为 `null`。

不传 `ruleVersionId` 时统计全部版本。返回里还有按封装归一化匹配（`packageMatches`）与按匹配来源（`strategyBreakdown`）的同样口径汇总。后台的「基准与规则质量」视图（`/admin/benchmark`）用的是同一份数据。

## 正则算子 {#regex}

`POST` / `PATCH` / `DELETE` / `GET` 都是 Payload REST：`/api/regex-patterns`、`/api/regex-patterns/{id}`。写入要有「规则：维护」权限点。

| 字段 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `ruleVersion` | string | — | 所属规则版本，必填 |
| `name` | string | — | 算子名称，必填，最多 120 字。**名称里的类型词决定提取的参数类型** |
| `pattern` | string | — | 正则表达式，必填，最多 4000 字 |
| `flags` | string | `i` | 最多 8 个标志 |
| `extractType` | string | `regex` | 提取类型 |
| `priority` | number | `100` | 0 到 9999 |
| `enabled` | boolean | `true` | |

`targetField` 不用传：它始终跟随算子名称。

### 保存时的规则 {#regex-validate}

以下情况返回 `422`，原因在 `errors[].message`：

1. **能否编译**：语法错误直接拒绝。
2. **回溯实测**：在一组特意构造的样本上运行，超过 150 毫秒即判为严重回溯，超过 800 毫秒直接终止，两种情况都拒绝保存。只有新建或改动了表达式、标志时才做这项检查。
3. **同版本内同名同表达式的算子只留一条。**
4. **算子创建后不能改规则版本**：要在别的版本里使用，请到那个版本的草稿里新建。

**已发布、已归档版本里的算子只读**：修改、删除返回 `403`，往这些版本里新建算子返回 `422`。调整规则从「复制为新草稿」开始。

## 真值表 {#truth}

`POST` / `PATCH` / `DELETE` / `GET` 都是 Payload REST：`/api/truth-records`、`/api/truth-records/{id}`。写入要有「规则：维护」权限点。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `customer` | string | 客户 ID，必填 |
| `refdesPattern` | string | 位号正则，必填，最多 200 字 |
| `category` | string | 类别，如「电容」 |
| `package` | string | 封装 |
| `expectedMaterial` | string \| null | 期望物料 ID；传 `null` 清除绑定 |
| `notes` | string | 备注 |

**输入签名不用传**：服务端按「客户名|位号RE|类别|封装」生成，写在 `inputSignature` 里。签名用 `|` 分隔，匹配时也按 `|` 切分，所以 `refdesPattern` **不能含 `|`**——要匹配多个位号前缀用字符类或量词（`^R[14]$`、`^Cd+$`），不要写 `^R1|R4$`。它是匹配时查找真值的依据，所以只能由服务端生成。同一个客户下签名相同的记录只允许一条：新建出重复的签名返回 `422`；编辑时只有签名真的变了才查重（存量数据里有历史遗留的重复）。

导入命令走的是另一条口径：导入器直接给出签名字段，不经位号录入这条路径，重复也不拦。

## 分类规则与封装规则 {#other-rules}

同样直接用 Payload REST 维护，「版本必须是草稿」由集合的访问控制把关（已发布、已归档版本里的规则只读，返回 `403`）：

```bash
POST   /api/classification-rules      # { ruleVersion, ... }
POST   /api/package-rules
GET    /api/classification-rules?where[ruleVersion][equals]=<versionId>&limit=100
```

页面层面的说明见 [规则中心](/user-guide/rules)。
