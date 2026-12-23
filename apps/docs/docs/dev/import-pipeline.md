---
title: 导入流水线
description: 从 Excel 到正式 BOM 行：导入器的五个阶段、客户导入配置、参数提取，以及暂存与正式写入
sidebar_position: 3
---

导入是把一份客户表格变成结构化 BOM 行的过程。核心逻辑在 `packages/importers`，是一组**纯函数**，不碰数据库，所以可以在浏览器里复用（正则预览就用了同一份提取代码）。

## 五个阶段 {#stages}

```mermaid
flowchart LR
  A[probe 探测] --> B[parse 解析]
  B --> C[normalize 标准化]
  C --> D[validate 校验]
  D --> E[summarize 汇总]
```

| 阶段 | 做什么 |
| --- | --- |
| `probe` | 判断文件类型、能不能读、大致长什么样（表头在第几行、有几列） |
| `parse` | 按导入配置读取工作表，把每一行读成原始单元格的集合。处理合并单元格、多板表头、日期与数字格式 |
| `normalize` | 拆分位号（`C102,C105` → 两行）、归一客户料号、从描述与参数文本里提取参数、识别器件类型 |
| `validate` | 按必填字段与类型规则校验每一行，标出有效与无效 |
| `summarize` | 汇总总行数、有效、无效、跳过与问题列表 |

每个阶段的函数都通过 `bomImporter` 对象暴露：

```ts
import { bomImporter } from '@autobom/importers'

const parsed = await bomImporter.parse(filePath)
const normalized = bomImporter.normalize(parsed, { headerMappings, parameterPatterns })
const validated = bomImporter.validate(normalized, { requiredFields })
const summary = bomImporter.summarize(validated)
```

## 在系统里的位置 {#flow}

1. 上传接口把文件写入对象存储，建 `import-jobs` 任务并入队。
2. Worker（`src/worker/importWorker.ts`）取出任务：
   - **清理上一次尝试的遗留**（同一任务重试时保证幂等）；
   - 解析**导入配置**（显式指定的，或该客户的默认配置）；
   - 锁定一个**已发布的规则版本**，并加载算子：先加载共享算子，再加载上传人的个人规则；
   - 依次执行五个阶段；
   - 把**全部行**（含无效行）写入 `staging-bom-rows`；
   - 把**有效行**写入 `bom-files` 与 `bom-rows`；
   - 调用匹配入口生成候选；
   - 生成导出文件，把统计写回 `import-jobs.finalStats`。

任何一步失败：任务置为失败，错误追加到 `errorDetails`，BOM 置为失败，界面给出可读原因。

## 客户导入配置 {#profiles}

导入配置（集合 `bom-import-profiles`）决定 `parse` 怎么读这份表格：

| 字段 | 作用 |
| --- | --- |
| `sheetRules` | 选哪个工作表（名称、序号或关键字） |
| `headerMappings` | 客户列名 → 系统字段（位号、料号、数量、描述、封装…） |
| `rowStartRules` | 数据从第几行开始，或按某个单元格的内容定位 |
| `requiredFields` | 缺了就算无效行的字段 |
| `preprocessRules` | 合并单元格、多板表头等的拆分方式 |
| `isDefault` | 该客户的默认配置 |

一个客户可以有多套配置（如标准格式与英文多板表头格式），上传时选用。普通用户只读；管理员与工程师可写。

## 参数提取 {#parameters}

`normalize` 阶段从「描述」「性能参数」等文本里提取参数，按顺序尝试：

1. **内置提取器**：覆盖常见写法——阻值（`10K`、`10kΩ`、`4R7`、`4.7R`）、容值（`100nF`、`104`、`2N2`；单位不分大小写，`2.2UF` 也认）、电感（单位不分大小写）、公差、耐压（`3V3`、`50V` 归 `VDC`，写了交流的 `275VAC` 归 `VAC`，写了 `VRRM` 的照留，见[匹配引擎](/dev/matching-engine#parameter-bar)）、功率、封装（`0603`、`SOT-23`、`LQFP48`；封装格里短短的一个写法照留，其余只认得出的封装名，见[封装提示](/dev/matching-engine#package-hint)）、工作温度、额定电流。
2. **正则算子**：内置提取没有命中某个字段时，按优先级尝试算子。**先试上传人的个人规则，再试共享算子库**。
   - 算子**名称里的类型词**决定它产出哪种参数（阻值 / 容量 / 电感量 / 公差 / 功率 / 电压 / 电流 / 工作温度 / 寿命；封装这一类目前不产出，见[已知缺口](/dev/status-roadmap#gaps)）。名称里没有类型词的算子只参与匹配，不产出参数。
   - 提取到的值再做归一（如 `4R7` → `4.7 Ω`）与单位统一。

提取代码在 `packages/importers/src/shared/paramExtract.ts`，浏览器端通过子路径 `@autobom/importers/shared/param-extract` 引用——**不要**在客户端组件里引入整个 `@autobom/importers`，那会把 Node 的 `fs` 拉进浏览器包。

## 暂存与正式写入 {#staging}

| | `staging-bom-rows` | `bom-rows` |
| --- | --- | --- |
| 内容 | 全部行，含无效行 | 仅有效行 |
| 保留什么 | 原始单元格值 + 标准化后的值 + 校验问题 | 标准化后的字段 + 匹配状态 |
| 用途 | 排查「为什么这行没进系统」 | 业务数据 |

先把全部结果落到暂存表，是为了**可读的校验错误**：用户能在任务详情里看到哪几行因为什么原因被跳过，而不是一个笼统的失败。

价格数据导入（价格表、价格条目、汇率）的每一行同样先落暂存表 `staging-price-records`，`normalizedPayload.sheet` 标明这一行来自哪张表，结果分已提交 / 已跳过 / 无效。

### 物料导入与物料库 {#material-library}

物料导入可以带目标物料库（v2.32.0 起）：任务记录（`import-jobs.library`）、队列任务数据与暂存记录（`staging-material-records.library_id`）上都记着它。写进系统库时照旧把工作簿原编号换成 AB 编号；写进账号的私有库时保留工作簿自己的编码（`codeMode: 'own'`，`legacy_code` 留空），编码只在库里唯一（`(library_id, material_code)`）。会话级咨询锁按库分开（私有库是 `material-import:<库 ID>`，系统库沿用不带后缀的键），两个账号同时往各自的库里导入互不等待。任务数据带着的库已经不在时任务失败，不会落到系统库里。导入成功后库的修订号加一，并记下物料数、文件哈希与这次的任务（`markLibraryImported`）。

## 价格数据导入 {#price-data}

价格表、价格条目、汇率走另一套导入器（`packages/importers/src/excel/price-data`），阶段与 BOM 导入相同，另有一个 `buildTemplate` 生成模板：

```ts
import { priceDataImporter } from '@autobom/importers'

// 三张表：价格表、价格条目、汇率（可以只有其中几张）
const parsed = await priceDataImporter.parse(filePath)
// 币种清单由调用方给：这个包不引用应用里的清单
const records = priceDataImporter.validate(priceDataImporter.normalize(parsed), { currencies: ['CNY', 'USD'], baseCurrency: 'CNY' })
```

- **认表、认列**：表名与表头认中文，也认英文别名；全角括号与半角括号同等。没认出来的列忽略并作为表级问题报出来；表里找不到表头行也是表级问题。一张表都没认出来时，任务直接失败并说明要哪些表。
- **阶梯价**：价格条目里同一个「价格表编码 + 物料编码 + 制造商 PN」写几行，就是一条的几个档，按最低数量排序。后面的行可以只填最低数量与单价，其余列要么留空、要么与第一行一致；最低数量重复、单价为负都是这一条无效。校验错误可能挂在后面的行上，所以「这一条有没有通过校验」要看它的每一行，不能只看第一行。
- **导入器不碰数据库**：客户编码、物料编码、价格表编码在不在库里，由报价模块在写库时核对（`modules/quotation/services/priceImport.ts`）；任务流程在转化模块（`modules/conversion/services/imports/prices.ts`）。客户编码找不到，这一行无效；物料编码找不到只记一句提醒（按制造商 PN 照样计价）。
- **只新增、不改动**：编码已存在的价格表、同一张表里已有的条目、同一天已有的汇率都跳过并在结果里列出来，所以同一个任务重跑、同一个文件再导一遍结果都一样。写库期间握着一把咨询锁，两个导入任务不会同时往同一批价格表里写。
- **审计只记任务一条**：写库时逐行的审计钩子关掉（`context.skipAudit`），一次导入几千行不会留下几千条审计。

## 健壮性 {#robustness}

- **日期单元格**：Excel 里格式损坏的日期读出来是无效时间，直接 `toISOString()` 会抛错让整个任务崩溃。读取时做了判断，无效值按空字符串处理。
- **零数据行**：解析成功但一行数据都没识别到时，给出明确的错误「未从文件中识别到任何 BOM 数据行」，并提示检查表头或建导入配置。
- **大文件**：暂存行与正式行走批量写入（`mapInChunks`），同时在途的写入有上限（8 条，按连接池大小留出余量），不会占满连接池；一条写入失败就不再取新的行，等在途的结束后把错误交给任务。读回文档时解析角色的查询与写入共用事务，不多占连接。见[编码约定](/dev/conventions#coding)。
- **重复文件**：同一客户、同一内容哈希的文件，在上传接口就被拦下，不进队列。
- **导错了文件**：已完成的导入可以在任务详情页回滚，删掉它生成的 BOM 及其全部派生数据，原始文件保留。见[队列与 Worker](/dev/queues#rollback)。

## 相关页面 {#next}

- [匹配引擎](/dev/matching-engine)：行写完之后发生什么
- [正则预览与回溯防护](/dev/regex-safety)：算子是怎么被校验的
- 用户视角的说明：[规则中心](/user-guide/rules)、[我的正则规则](/user-guide/my-rules)
