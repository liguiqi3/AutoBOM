---
title: 导入文件的格式
description: 五类导入文件——BOM 工作簿、物料库工作簿、真值表工作簿、规则库 JSON 与价格数据工作簿——的列名、必填项、校验规则与错误提示怎么读
sidebar_position: 3.3
---

部署 AutoBOM 时要往里灌五类数据：客户 BOM、物料库、真值表、规则库与价格数据。这一页讲每类文件「长什么样、哪些列必须有、什么情况下会被拒、错误提示去哪看」。解析的五个阶段、暂存与匹配的流程不在这里展开，见[导入流水线](/dev/import-pipeline)。

所有列名都以代码为准（`packages/importers/src/` 与 `apps/web/src/modules/conversion/services/imports/`），中文列名原样保留——匹配与迁移依赖这些名字，改列名等于换格式。

## 五类导入文件一览 {#overview}

| 文件 | 格式 | 从哪里导入 | 队列任务 | 主要结果 |
| --- | --- | --- | --- | --- |
| BOM 工作簿 | `.xlsx` / `.xlsm`；开放 API 另收 JSON 行 | 工作台「BOM 转化」页 `POST /api/bom/import`；开放 API `POST /api/v1/boms/import` 与 `POST /api/v1/convert/async` | `import-queue` 的 `bom-import` | `bom-files`、`bom-rows`，附匹配候选与转化结果文件 |
| 物料库工作簿 | `.xlsx` / `.xlsm` | 命令行 `pnpm import:materials:fast`；后台「导入任务」列表的数据导入栏（`jobType=material_import`） | `material-import` | `materials`、`material-parameters`、`material-aliases` |
| 真值表工作簿 | `.xlsx` / `.xlsm` | 命令行 `pnpm import:truth`；后台数据导入栏（`jobType=truth_import`） | `truth-import` | `truth-records` |
| 规则库 JSON | `.json` | 命令行 `pnpm import:rules`；后台数据导入栏（`jobType=rule_import`） | `rule-import` | 草稿 `rule-versions` 及其下的 `classification-rules`、`package-rules`、`regex-patterns` |
| 价格数据工作簿 | `.xlsx` / `.xlsm` | 后台数据导入栏（`jobType=price_import`，要 `prices.manage` 权限点）；开放 API 的报价数据没有导入入口 | `price-import` | `price-lists`、`price-items`、`exchange-rates` |

入口与处理分三层：

- **工作台页面**：上传 BOM 在「BOM 转化」页（`/bom-import`），表单提交到 `POST /api/bom/import`，上传前可以先调 `POST /api/bom/import/preview` 看解析结果。
- **后台数据导入栏**：Payload 后台「导入任务」列表上方（组件 `ImportUploadBar`），四种数据共用一个接口 `POST /api/admin/imports`，按 `jobType` 区分。需要 `jobs.import` 权限点，价格数据还要 `prices.manage`。模板下载 `GET /api/admin/imports/template?type=price_import`。
- **命令行脚本**（`apps/web/scripts/`）：`pnpm import:rules`、`pnpm import:materials:fast`（与 `import:materials` 是同一套实现）、`pnpm import:truth`、`pnpm import:bom`。注意 `import:bom` 只解析与汇总打印，不写库——真正把 BOM 导进库的是上传接口与队列任务。

走接口的导入（工作台上传、后台数据导入、开放 API）都先落对象存储、登记 `stored-files`、建 `import-jobs` 任务再入队；命令行脚本直接读本地文件——物料与真值导入也会建一条 `import-jobs` 记录，规则导入只建规则版本。真正的解析与写库都在 Worker 进程（`pnpm worker`）里做；Worker 没启动时队列任务停在「排队中」。队列与任务幂等的细节见[队列与 Worker](/dev/queues)。

## BOM 工作簿 {#bom}

### 扩展名与大小限制 {#bom-limits}

- 扩展名只认 `.xlsx` 与 `.xlsm`（`packages/importers/src/shared/workbookSupport.ts`）。`.xls` 会被拒：上传接口按扩展名白名单返回「仅支持 .xlsx、.xlsm BOM 文件。」——老的 `.xls` 请先另存为 `.xlsx`。上传接口的 MIME 白名单里虽然有 `application/vnd.ms-excel`，但扩展名这一关过不去。
- 大小上限由环境变量 `BOM_UPLOAD_MAX_BYTES` 控制，默认值分两处：上传接口、预览接口与开放 API 是 50 MB（`app/api/bom/import/route.ts`、`app/api/bom/import/preview/route.ts`、`app/api/v1/boms/import/route.ts`），后台数据导入是 200 MB（`modules/conversion/services/imports/dataImport.ts`）。超限返回 413「文件超过大小限制：N MB。」

### 表头怎么认 {#bom-headers}

BOM 表没有固定的第几行是表头：导入器（`bomImporter.parse`）逐行扫描，第一行满足「既有位号列，又有描述列或制造商 PN 列」的行就是表头（`looksLikeBomHeader`）。规则：

- 列名比较前先去掉所有空白（含不间断空格）——「制造商 PN」与「制造商PN」是同一列。精确别名区分大小写（`MPN` 只认大写）；正则匹配器大多不区分大小写（如 `RefDes`、`Designator`）。
- 同一行里出现重名列时，第二个起改名为「列名__2」「列名__3」，取值时按去掉序号后缀的原名匹配。
- 多个工作表：名为「客户BOM」的工作表优先解析，其余工作表按顺序也逐个探测表头；导入配置指定了工作表时只解析那一张，指定的工作表不存在时报「导入配置指定的工作表不存在：N（可用：A、B）」。
- 「列」排布（默认）会把表头之下的合并单元格向下填充（`fillDownWorksheet`），所以合并单元格写在第一行就够了。排布可选「行」或「列，有合并」，上传页的「排布」参数传入。

### 列名与别名 {#bom-columns}

每一列按下面顺序认：先按精确别名表（导入配置的别名叠加在最前），再按正则匹配器，最后从描述文本里兜底提取封装。照抄 `packages/importers/src/excel/bom/index.ts`：

| 系统字段 | 精确别名（原样保留） | 正则匹配器（不区分大小写） |
| --- | --- | --- |
| 制造商 PN | `制造商零件编号`、`制造商零件编号(第二页)`、`厂商PN列`、`厂商PN`、`制造商PN`、`MPN`、`PN`、`PN列`、`PN1`–`PN4`、`ManufacturerPN`、`ManufacturerPartNumber`、`ManufacturerP/N` | 含「制造商/厂商 + 零件编号或 PN」、`MPN`、`Supplier P/N` 等写法 |
| 客户编码 | `客户编码`、`客户料号`、`客户PN`、`CustomerPN`、`PartNumber`、`mt_pn` | 「客户 + 编码/料号/PN」、`Customer PN`、`mt_pn`、`PartNumber`（不与制造商 PN 列冲突时） |
| 描述 | `性能参数合并`、`品牌/规格`、`描述`、`Description`、`物料描述`、`规格型号`、`性能参数`、`性能参数列` | 含「性能参数」「品牌/规格」「描述」「Description」「规格型号」 |
| 类别 | `类别识别结果`、`类别`、`类别列`、`Category` | 含「类别」或 `Category` |
| 制造商 | `制造商`、`制造商列`、`制造厂名称`、`制造厂名称(第二页)`、`Manufacturer` | 含「制造商」「制造厂」「Manufacturer」 |
| 供应商 | `供应商`、`供应商列`、`Supplier` | 含「供应商」「Supplier」 |
| 位号 | `位号`、`位号列`、`RefDes`、`ReferenceDesignator`、`Designator` | 含「位号」、`RefDes`、`ReferenceDesignator`、`Designator` |
| 数量 | `数量`、`数量列`、`Qty`、`QTY`、`用量`、`Quantity` | 含「数量」「Qty」「QTY」「用量」「Quantity」 |
| 封装 | `客户封装`、`封装`、`封装列`、`Package` | 含「客户封装」「封装」「Package」；封装列里没有字时，从描述里认 `0603`、`SOT-23` 这类封装名兜底，认不出就空着（见[封装提示](/dev/matching-engine#package-hint)） |
| PCB 板层 | `PCB板层`、`客户PCB板层`、`所属PCB层`、`PCB层`、`PCB Layer`、`层`、`层别`、`层号`、`贴装层`、`贴装面`、`装配面`、`面别`、`Layer`、`Side` | — |
| 客户物料等级 | `客户物料等级`、`物料等级` | — |

「PCB 板层」这一列：不带导入配置时只认上表左边的精确表头；上传前预览给的建议配置里，表头含「层」「Layer」「Side」「贴装面」「装配面」「面别」、且不带「是否」「正确」「错误」「检查」「确认」「判断」「核对」「备注」「说明」这些字样的那一列会被建议成 PCB 板层——「器件分层是否正确（顶层插件、底层插件……）」这样的质量说明栏不算。这一列里写的 `Top`、`Bottom`、`1`、`2`、`第 3 层` 怎么归成层号，见[BOM 详情 · 贴装层](/user-guide/bom-detail#placement-layers)（v2.22.0 起）。

整格是占位写法的单元格按空处理：`no_value`、`no_package`、`null`、`none`、`N/A`、`n.a.`、`TBD`、`TBA`、`/`、`//`、`-`、`--`、`无`、`暂无`、`待定`、`不适用` 等（完整清单在 `packages/importers/src/shared/normalizers.ts` 的 `isPlaceholderText`；不分大小写、忽略首尾空白）。适用于制造商 PN、客户编码、描述、类别、制造商、供应商、位号、封装这些列；PCB 板层与客户物料等级两列不经过这一步。只认整格就是占位符的格子——`10K/1%`、`1/16W`、`无极性` 这类带斜杠或带其它文字的照旧读出来。格子本身仍留在暂存记录的原始值里，只是标准化结果里当作没有填：料号格里写 `/` 的行不算「有料号」，匹配不上时报的是参数不足、库中无匹配规格或缺少识别信息，而不是「库中无此料号」。制造商 PN 单元格支持多值，按换行、竖线、逗号、分号拆开（`splitPNs`），拆出来的占位项同样跳过。

### 类别是怎么推断的 {#bom-category}

类别列有值就用它。没有类别列时按下面的顺序推断，前一步认得出就不再往下走（`inferCategory`）：

1. **位号前缀**：`R`、`RN`、`RA`、`RR`（电阻与排阻）→ `电阻类`；`C` → `电容类`；`L`、`FB` → `电感类`；`D`、`ZD`、`LED`、`Q` → `分立式`；`U`、`IC` → `集成电路`；`J`、`P`、`CN`、`CON` → `连接器`。认得的前缀直接定类别，描述里写着什么都不参与。
2. **描述里写明的器件种类**：中文词（电阻、电容、电感、磁珠、二极管、三极管、芯片、集成电路、连接器、端子），或英文整词（resistor、capacitor、inductor、ferrite、bead、diode、transistor、MOS / MOSFET、BJT、LED、IC、MCU、microcontroller、connector）。英文按整词认：前后不能紧挨着字母，所以 `8MHz` 里的 `mh` 不是电感、`Micro-B` 里的 `ic` 不是集成电路、`Sealed` 里的 `led` 不是发光二极管；挨着数字算（`10uF`、`4.7mH`）。
3. **描述里的单位**（种类没写时）：`Ω`、`ohm` → `电阻类`；`uF` / `nF` / `pF` → `电容类`；`uH` / `mH` → `电感类`。写明的种类优先于单位：磁珠的阻抗写成 `60Ω`，仍是电感类。

描述里出现晶振、谐振器、crystal、resonator、oscillator 的不按单位推断（晶振的负载电容 `20pF` 不是一只电容）。都认不出时类别留空：参数匹配不带类别条件；对真值表时不再比较类别，只看位号与封装。

### 行校验：什么行会被判无效 {#bom-rows}

- 内置必填只有一条：**制造商 PN、描述、客户编码至少要有一个**，三个全空的行报「BOM 行缺少最小可匹配字段：制造商 PN、描述、客户编码至少需要一个」。类别不用填——位号前缀与描述文本会推断出类别，规则见[类别是怎么推断的](#bom-category)。
- 导入配置可以追加必填字段：`requiredFields` 里写的字段（如 `manufacturerPN`、`refdes`）为空时报「导入配置要求字段必填，但该行为空：N」。
- 无效行不会丢：全部行（含无效行）先进暂存集合 `staging-bom-rows`，原始值、标准化值与校验问题都在里面；只有有效行才写 `bom-files` 与 `bom-rows`。解析成功但一行数据都没识别到时任务直接失败：「未从文件中识别到任何 BOM 数据行：请检查表头是否可识别（客户/位号/PN/描述列），或确认该客户格式是否已支持。」

### 导入配置与列名映射 {#bom-profiles}

客户列名对不上内置别名时不用改代码，建一条导入配置（集合 `bom-import-profiles`，工作台「导入配置」页 `/import-profiles` 维护）：

| 配置字段 | 作用 |
| --- | --- |
| `sheetRules` | 选哪个工作表（名称、正则或序号） |
| `headerMappings` | 客户列名 → 系统字段，别名叠加到内置表之前 |
| `rowStartRules` | 数据从第几行开始，或按某个单元格内容定位 |
| `requiredFields` | 追加必填字段 |
| `preprocessRules` | 解析后的预处理：`renameHeaders`（列改名）与 `cellReplacements`（按列做文本替换） |
| `isDefault` | 该客户的默认配置，上传时不显式指定就用它 |

预览接口与正式导入走同一套解析代码，所以预览里看到的就是导入会得到的。

### 上传前预览 {#bom-preview}

`POST /api/bom/import/preview`（需要 `bom.import` 权限点，文件不落存储、不建任务）返回：

- `sheets`：每个工作表的名字、识别到的表头行号（识别不到为 `null`）、表头列名清单、按表头自动建议的列映射、数据行数；
- `activeSheet`：实际会被解析的工作表；
- `rows`：前 30 行的标准化结果（位号、客户编码、制造商 PN、描述、数量、封装、推断类别），连同每行的原始单元格值；
- `skippedRows` 与 `warnings`：被行过滤规则跳过的行与配置警告。

### 开放 API 的 JSON 行 {#bom-json}

外部系统可以不传 Excel，直接 POST 结构化的 BOM 行（字段定义在 `bomImporter.fromJsonRows` 与开放 API 路由的 zod schema 里）：`rowNo`、`refdes`、`customerPartNumber`、`manufacturerPN`、`description`、`packageRaw`、`qty`、`layer`、`externalLineId`（外部行引用，导出结果时原样带回）。同步接口 `POST /api/v1/convert` 单次最多 500 行、在请求里跑完匹配；异步接口 `POST /api/v1/convert/async` 受理后走与 Excel 上传完全相同的流水线，单次行数上限由环境变量 `ASYNC_CONVERT_MAX_ROWS` 控制（默认 10000）。调用规范与错误码见 [BOM 转化接口](/api/bom)与[开放 API 网关](/dev/open-api)。

### 最小示例 {#bom-example}

下面这份虚构工作簿（工作表名「客户BOM」，表头在第 1 行）可以直接被识别——测试夹具 `apps/web/tests/helpers/makeFixtureBom.ts` 就是这样生成的（此处转成 CSV 形式示意）：

```csv
位号,数量,性能参数,厂商PN列,客户封装
R101,1,贴片电阻 10K ±1% 1/10W 0603,RC0603FR-071KL,0603
R102,2,贴片电阻 33K ±1% 0603,,0603
C201,1,贴片电容 100nF 50V X7R 0603,,0603
```

`R102`、`C201` 没有制造商 PN，靠描述与位号前缀推断类别、从描述里提取参数，照样是有效行；`RC0603FR-071KL` 写在「厂商PN列」下，命中精确别名。

## 物料库工作簿 {#materials}

### 命令与工作表 {#materials-command}

```bash
pnpm import:materials:fast -- --file ../../1_Material_Lib_performance_parameter_standlization.xlsx
```

只读**第一个工作表**，**表头固定在第 1 行**。核心实现 `readMaterialSource`（`apps/web/src/modules/conversion/services/imports/materials.ts`）与 CLI、Worker 共用；几万行的物料库走直连 PostgreSQL 的批量 upsert，不逐条走 Payload API。

### 列名 {#materials-columns}

| 用途 | 认哪些列名（按顺序取第一个非空） | 必填 |
| --- | --- | --- |
| 物料编码 | `物料编号`、`物料编码`、`MaterialCode` | 是 |
| 物料名称 | `物料名称(第二页)`、`物料名称`、`标准名称`、`MaterialName` | 是 |
| 类别 | `物料组(第三页)`、`类别粗细粒度信息检索列`、`类别识别结果`、`类别`、`Category` | 否 |
| 制造商 | `制造厂名称(第二页)`、`制造厂名称`、`Manufacturer` | 否 |
| 制造商 PN | `制造商零件编号`、`厂商PN列`、`制造商PN`、`MPN` | 否 |
| 默认封装 | `封装描述(第二页)`、`电阻封装标准化`、`电容封装标准化`、`分立式封装标准化`、`电感封装标准化`，退回 `封装`、`客户封装`、`Package` | 否 |
| 生命周期 | `生命周期阶段`、`Lifecycle` | 否（缺省 `unknown`） |
| 参数列 | `电阻阻值标准化`、`电容容量标准化`、`电阻公差标准化`、`电容公差标准化`、`电感公差标准化`、`电容电压标准化`、`分立式电压标准化`、`电阻功率标准化`、`电感量标准化`、`电容温度特性标准化`、`电容工作温度标准化` | 否 |

### 物料编号的自动换号 {#materials-ab-code}

「物料编号 / 物料编码」一列在导入时自动换成 **AB 编号**（`AB` 加数字，2026-12-19 起；命令行与后台数据导入两条路都换，换号发生在写库之前）：

- 原编号是纯数字的，换成 `AB` 加左补零到 11 位的数字；数字超过 11 位的，把原数字照原样接在 `AB` 后面。
- 原编号带字母或符号的，按顺序换成 `AB9` 开头的 11 位数字。
- 已经是 AB 编号的保持不变。

换号之后的库按新编码 upsert：同一份工作簿重复导入不产生新物料、编号不变。换过来会与库里别的物料撞号的行不写库，进这次导入的暂存记录并写明原因，不会悄悄覆盖别的物料。已经导入的库在升级到这一版时由数据库迁移自动换好（升级前照例先备份）；原编号留在 `materials` 的内部字段 `legacyCode` 上，只有带 `data.maintain` 权限点的账号能在后台看到。真值表导入的「期望物料」、复核台的手工绑定与价格数据导入的「物料编码」三处写新编号或原编号都能对上物料（见下文）。

### 校验与重复处理 {#materials-validation}

- 缺物料编码的行无效，暂存记录里报「物料编号为空」；缺物料名称报「物料名称为空」。
- 同一文件里物料编码重复：第一条有效，其余的按 `skipped` 处理，报「同一文件内物料编号重复」。
- 解析成功但一行都没有时报「未从物料库文件中识别到任何数据行，请检查表头（物料编号/物料名称列）。」
- 生命周期按关键词归档：含「批量」或 `AP` 记 `active`，「试产/测试/研发」或 `CA`/`NA`/`YF` 记 `trial`，「停产/失效」或 `99`/`04`/`03`/`02` 记 `eol`，其余 `unknown`。
- 写库按物料编码 upsert（`on conflict (material_code) do update`；编码是换过之后的 AB 编号，换号规则见[物料编号的自动换号](#materials-ab-code)）：库里已有的编码会被**更新**而不是跳过，同一份文件重复导入结果一致，不产生重复物料。参数与别名先删后插（只删这次导入涉及的物料）。

### 导入后落在哪里 {#materials-result}

| 工作簿内容 | 落到 |
| --- | --- |
| 一行物料 | `materials` 一条（类别与制造商是文本列，随行写入） |
| 参数列 | `material-parameters` 一条；整行的原始单元格原样存进 `extraParameters` |
| 制造商 PN | `material-aliases` 一条（类型 `manufacturerPN`，主别名） |

注意：`manufacturers` 与 `material-categories` 两个集合不在物料导入的写入范围里——导入不创建制造商或类别主数据，这两处由后台维护。

## 真值表工作簿 {#truth}

### 命令与列 {#truth-columns}

```bash
pnpm import:truth -- --file "../../BOM Truth Tabulate Lib.xlsx"
```

只读第一个工作表，表头固定在第 1 行（`truthRecordsImporter`）。列名：

| 用途 | 认哪些列名 | 必填 |
| --- | --- | --- |
| 客户名 | `客户名` | 四段全空时整行无效 |
| 位号模式 | `位号RE`、`位号` | 同上 |
| 类别 | `类别确认`、`类别识别结果`、`类别` | 同上 |
| 封装 | `封装`、`客户封装` | 同上 |
| 备注 | `备注` | 否 |
| 期望物料（可选） | `期望物料`、`期望物料编码` | 否 |

### 签名与去重 {#truth-signature}

一行真值的标准结果是**输入签名**，按「客户名、位号RE、类别、封装」四段用竖线拼接，空段过滤掉（`modules/rules/services/truth/signature.ts`）。位号模式是正则（例如 `^R\d+`）——它是签名的一部分，而后台表单读回时按竖线把签名拆回四段，所以位号模式里不要写竖线（导入路径没有硬校验拦它，写进去会在后台显示错位）。真值匹配按签名前缀查询，见[匹配引擎](/dev/matching-engine)。

去重规则：**按签名替换**。导入（CLI 与 Worker 相同）先把库里与本次文件同签名的既有记录删掉，再写入本次的内容——同一份文件重复导入不会多出一批重复记录，换一份文件则按签名逐条覆盖。全部行先进 `staging-truth-records`，有效行再写 `truth-records`；四段全空的行无效，报「缺少真值输入签名」。

### 期望物料一列 {#truth-expected}

「期望物料」是可以不写的一列。写了的行在导入时换成物料库里的物料（`modules/conversion/services/imports/truthExpectedMaterial.ts`，命令行、后台导入与旧数据迁移共用）：

- 这一格写**物料编码**，或**制造商 PN**。先按物料编码找（物料编码在库里唯一）；找不到再按制造商 PN 找，PN 在物料库里只对应一只物料时才算找到——同一个 PN 对应不止一只物料时这一行无效，原因里写明对应几只、要改写物料编码。两种写法都区分大小写，与物料库里的写法一致才算。物料编码写换号之后的 AB 编号、或换号之前的原编号（`legacyCode`），都能对上物料。
- 对不上物料库的行**不进真值表**：整行进这次导入的暂存记录，带着原因：后台导入把它写进任务详情页的「正式写入统计」（`invalid` 是没写进去的行数，`issues` 是前 50 条原因，各带行号与说明；全部原因在这条导入的暂存记录里），命令行导入在结果里带出没写进去的行数 `invalid` 与前 10 条原因 `issues`。真值是拿来核对匹配结果的，对不上的期望物料不能悄悄丢掉。
- 换好的物料绑在真值记录的 `expectedMaterial` 上，按签名替换的规则同样适用：同一份文件再导一次，绑定不变；文件里去掉这一列或清空这一格，再导入时这条记录就不带期望物料。

期望物料默认只用于核对匹配结果、不参与匹配；要让匹配采用它，见[匹配引擎](/dev/matching-engine#truth)。

### 按客户归属 {#truth-customer}

签名第一段就是客户名。导入路径**不写** `truth-records.customer` 关系字段——存量导入的客户归属靠脚本回填：`pnpm --dir apps/web backfill:truth-customers` 按 `customers.name` 精确匹配签名前缀，已带客户或匹配不到的条目跳过并打印清单（幂等，可重复执行）。后台手工新建的真值走集合钩子，客户是必填的。

### 示例 {#truth-example}

```csv
客户名,位号RE,类别确认,封装,期望物料,备注
Everfield,^R\d+,电阻类,0603,,示例数据
Everfield,^C\d+,电容类,0603,,
Aurora,^(R|C)\d+,分立式,0805,,
Aurora,^L2$,电感,0603,AB00000020001,
```

## 规则库 JSON {#rules-json}

`json/` 目录随仓库公开，放着旧系统的六个规则文件与一份说明（`json/说明.txt`——要点：算子的顺序就是优先级，不要随意调换）。顶层结构都核对过：

| 文件 | 顶层结构 | 用途 |
| --- | --- | --- |
| `base_class.json` | 对象，41 个键：类别名 → 数字阈值；另有 `精确查询_候选料数目`、`档位查询_候选料数目` 与以 `_档位` 结尾的键 | 分类规则的档位与候选数配置 |
| `base_patterns.json` | 对象，18 个键：算子名（如「电阻阻值标准化」）→ 正则表达式数组 | 参数提取的正则算子库；算子名里的类型词决定它产出哪种参数 |
| `Package_All_Lib.json` | 对象，3 个键：`封装总库`（数组）、`可档位检索的封装`、`封装总库小写` | 封装规则；导入器只读 `封装总库` 键 |
| `Configurable_Classify_Name_Lib.json` | 对象，17 个键：`Name_LIB_*` → 正则数组 | 类别识别的名称模式 |
| `Configurable_Classify_Key_Parameter_Lib.json` | 对象，7 个键：类别 → 算子名 → 正则数组 | 按类别配置的关键参数算子 |
| `Local_Parameters_Standardize_Gear_Mapping_Lib.json` | 对象，18 个键：各类本地档位库（数组） | 档位表。**运行时不需要导入**：匹配用的档位表已随代码自带（`apps/web/src/modules/matching/services/gearMapping.json`，同名键） |

### 导入与版本化 {#rules-import}

```bash
pnpm import:rules -- --file ../../json/base_class.json
```

导入器按文件名分流：文件名含 `pattern` 走正则算子导入器，含 `Package` 走封装规则导入器，其余走分类规则导入器。三个导入器都把顶层对象的**每个键读成一条规则**：分类规则的键是规则名、输出类别就是键名（键含「候选料数目」或以 `_档位` 结尾的导入为停用）；正则算子的键是算子名，值为正则或正则数组，逐个编译校验——编译不过报「正则表达式非法：N」，空正则报「正则表达式为空」。算子运行期还有长度与回溯限制，见[正则预览与回溯防护](/dev/regex-safety)。

版本化：一个文件导入为一个**草稿**规则版本，版本号 `legacy-{文件名}-{内容哈希前 8 位}`。同一个文件再导一次命中同一版本号，直接复用、什么都不改。后台数据导入栏上传的规则 JSON 额外把全部行写进 `staging-rule-records`；命中的版本已是发布或归档状态时，正式规则不重写（已发布版本不可变），任务结果里标 `formalWriteSkipped`。发布动作在后台规则版本页做（需要 `rules.publish` 权限点）：草稿 → 发布之后匹配运行才会引用它。导入即建的草稿版本可以回滚（撤销就是删掉那个草稿）；复用已有版本的那次没有可撤销的东西。

`pnpm seed:demo` 会把 `base_class.json`、`Package_All_Lib.json`、`base_patterns.json` 三个文件合并成一个已发布的演示版本（`demo-bundle-1`）；缺哪个文件就跳过哪个。`pnpm migrate:legacy` 则把六个文件连同物料库与真值表一起登记入库并组装完整规则包。

### 示例 {#rules-example}

`base_patterns.json` 的最小片段（键是算子名，值是正则数组）：

```json
{
  "电阻阻值标准化": [
    "(\\s|\\\\)[0-9]+(\\s|\\.[0-9]*(\\s|\\\\)?)?(k ohm|Ohm|K|G|R|Ω)[0-9]*(\\s|\\\\|/)",
    "(\\s)[0-9]*R[0-9]+(\\s|/)"
  ]
}
```

### 客户名单 `Client_Name_Lib.json` {#client-name-lib}

结构是一个字符串数组（历史文件的首尾有两项占位文字，`migrate:legacy` 会把占位项过滤掉，只取真实客户名建 `customers` 记录）。**这个文件不在公开仓库里**——它是真实客户名单，属于部署方自己的数据，与物料库、真值表、示例 BOM 一样放进 `.gitignore` 列出的位置。公开仓库的 `json/` 里只有前述六个规则文件与说明。

## 价格数据工作簿 {#price-data}

### 工作表与列 {#price-sheets}

一个工作簿最多三张表：「价格表」「价格条目」「汇率」，缺哪张就不导哪张；表名认中文也认英文别名（`Pricelist`、`Priceitems`、`Exchangerates` 等），全角括号与半角括号同算。三张表都认不出来时任务直接失败：「文件里没有认识的工作表：至少要有「价格表」「价格条目」「汇率」中的一张，第一行是表头（可以先用「下载模板」拿一份）。」后台导入栏可以下载模板（`GET /api/admin/imports/template?type=price_import`），模板里的示例行是编造的，导入前删掉。

表头行按必填列定位；没认出来的列忽略并作为表级问题报出来。列名照抄 `packages/importers/src/excel/price-data/index.ts`（每格第一个是模板里用的中文写法）：

| 表 | 列 | 必填 |
| --- | --- | --- |
| 价格表 | `编码`、`名称`、`类型`、`供应商`、`客户编码`、`币种`、`生效日期`、`失效日期`、`状态`、`备注` | `编码`、`名称` |
| 价格条目 | `价格表编码`、`物料编码`、`制造商PN`、`计价单位`、`最小起订量`、`交期(天)`、`生效日期`、`失效日期`、`最低数量`、`单价`、`备注` | `价格表编码`、`最低数量`、`单价` |
| 汇率 | `币种`、`汇率`、`生效日期`、`备注` | `币种`、`汇率`、`生效日期` |

取值范围：类型填「供应商价」或「客户价」（客户价必须给客户编码）；状态填「草稿」「启用」「归档」（留空按「启用」）；币种必须在应用清单内、统一转大写；日期认 `YYYY-MM-DD`、`YYYY/M/D`、`YYYY.M.D`、`YYYYMMDD` 与 Excel 日期单元格；起止日期倒挂、最小起订量与单价为负、汇率不大于 0 都是校验错误。基准币种（人民币）不用填汇率。

### 阶梯价与整组校验 {#price-tiers}

「价格条目」里同一个物料（价格表编码 + 物料编码 + 制造商 PN 相同）写几行就是一条的几个档，按最低数量排序。后面的行可以只填最低数量与单价，其余列要么留空、要么与第一行一致（不一致报「N 与第 M 行不一致：同一个物料只能有一个值」）；最低数量重复报「最低数量 N 与第 M 行重复」。**一条有没有通过校验要看它的每一行**——任何一行有错，整条无效，组级错误挂在第一行。

### 只新增、不改动 {#price-append}

写库（`modules/quotation/services/priceImport.ts`）只新增：编码已存在的价格表、同一张价格表里已有的物料、同一天已有的币种汇率都跳过并在结果里列出（「价格表 N 已存在，未改动」）。「物料编码」一列写换号之后的 AB 编号、或换号之前的原编号，都能对上物料。物料编码在物料库里找不到不算错，只记一句提醒（按制造商 PN 照样计价）；客户编码找不到才是这一条无效。同一任务重跑、同一文件再导一遍结果都一样；要改价格在后台改，或换一个编码导一份新的。写库全程握着一把咨询锁，两个导入任务不会同时往同一批价格表里写。审计只记任务一条，导入没有回滚——导进去的记录在后台改或删。

### 示例 {#price-example}

```csv
价格表
编码,名称,类型,供应商,客户编码,币种,生效日期,失效日期,状态,备注
SUP-DEMO,ExampleWorks 供应商价格表,供应商价,ExampleWorks,,CNY,2026-01-01,,启用,示例数据

价格条目
价格表编码,物料编码,制造商PN,计价单位,最小起订量,交期(天),生效日期,失效日期,最低数量,单价,备注
SUP-DEMO,MAT-00001,,PCS,100,7,2026-01-01,,1,0.12,阶梯价第一档
,,,,,,,,1000,0.09,阶梯价第二档

汇率
币种,汇率,生效日期,备注
USD,7.12,2026-01-01,
```

## 校验、错误提示与幂等的通用规则 {#validation}

- **先暂存、后正式**。不可信的解析行一律先进 `staging-*` 暂存集合（原始载荷与归一化载荷都保留），校验通过的才写正式记录。五个 `staging-*` 集合按来源分：`staging-bom-rows`、`staging-material-records`、`staging-truth-records`、`staging-rule-records`、`staging-price-records`。
- **错误提示去哪看**。任务详情页（工作台 `/import-jobs/{id}`）显示状态、`finalStats` 汇总与追加的 `errorDetails`（每条含消息、阶段与时间）；后台同一任务的详情页把价格导入的问题逐条列出（行号 + 列名 + 原因，最多 200 条）并链到 `staging-price-records`。逐行的问题在暂存集合里按「导入任务」筛选：提示带行号（`rowNo`）与字段名，字段名写成模板里的列名。校验错误都在行级——没有「整份文件因为一行被拒」这回事，例外是「一张工作表都没认出来」「一行数据都没有」这类表级失败，任务直接失败并在原因里写明要什么表头。
- **文件哈希幂等**。BOM 上传按「内容 SHA-256 + 客户」查重，重复文件直接返回已有 BOM，不进队列；后台数据导入的队列任务号是 `{类型}-{文件 SHA-256}`，保留期内同一文件只执行一次；规则版本号里带哈希、物料按编码 upsert、真值按签名替换、价格按编码跳过——同一份文件导几遍结果都一样。
- **导入回滚能撤掉什么**。只有 BOM 导入（与「新建了草稿规则版本」的那次规则导入）可回滚：回滚删掉这次导入生成的 BOM 与全部派生数据（行、候选、匹配运行、结果文件），原始文件与暂存记录保留；BOM 上有人工确认或报价单、规则版本已发布时不能回滚。物料、真值、价格导入没有回滚——物料是 upsert 语义，真值与价格在后台改或删即可。回滚的受理与执行细节见[队列与 Worker](/dev/queues)。
- **重试是安全的**。每个任务执行开头先清掉上一次尝试留下的半成品（暂存行、已建的 BOM 与行），失败重试多少次结果都一样。

## 已知缺口 {#gaps}

照实写，部署前先知道：

- **示例数据包是虚构的，规模也小**。随仓库提供一份虚构的示例数据包（`samples/`：物料库 837 种物料、真值表 40 条、两个演示自建物料库工作簿、五份示例 BOM 与清单，客户、制造商、料号都是编的，由代码生成），在线演示、上传页的示例与 `pnpm seed:demo` 默认读它，用来体验流程；它上面的匹配效果不代表真实物料库下的表现。真实业务使用的物料库、真值表、BOM 与客户名单（`Client_Name_Lib.json`）不随公开仓库提供（`.gitignore` 里注明）：全新克隆里依赖这些私有文件的命令与用例会自行跳过或提示，其余照常。
- **导入器包生成的提示只有中文**。预览返回里的警告、暂存记录与任务结果里的逐行校验文案由导入器包按中文原文生成，走数据通道，不进界面词典——任何界面语言下都是中文。路由层的接口报错文案走 `i18n/apiMessages` 的逐句翻译，导入器抛出的报错里只有一部分句子有译文，其余按中文原文返回。
- **`.xls` 与 MIME 白名单不一致**。上传接口的 MIME 白名单收 `application/vnd.ms-excel`，扩展名白名单只收 `.xlsx`/`.xlsm`——带 `.xls` 扩展名的文件总是被拒，只能另存后上传。
- **真值导入不写客户关系**。导入的真值记录 `customer` 字段为空，要靠 `backfill:truth-customers` 脚本按客户名回填；客户主数据里没有同名客户时匹配不上，留在清单里人工处理。`pnpm seed:demo` 是例外：它建完演示客户后，按客户名把示例真值表里的记录关联到对应的演示客户。
- **CLI 的规则导入不写暂存**。`pnpm import:rules` 直接写草稿版本，无效行被跳过且不进暂存集合（后台数据导入栏上传才走暂存）；要看逐行的问题，用后台入口导一遍。

## 相关页面 {#see-also}

- [导入流水线](/dev/import-pipeline)：五个解析阶段、暂存与参数提取的流程
- [系统架构](/dev/architecture)与[数据模型](/dev/data-model)：集合与追溯链
- [后端架构](/dev/backend)：模块、队列与错误契约
- [匹配引擎](/dev/matching-engine)：真值签名与规则版本怎么被匹配使用
- [正则预览与回溯防护](/dev/regex-safety)：算子的安全与性能限制
- [队列与 Worker](/dev/queues)：任务幂等、重试与回滚
- [配置项](/dev/configuration)：`BOM_UPLOAD_MAX_BYTES`、`ASYNC_CONVERT_MAX_ROWS` 等环境变量
- [BOM 转化接口](/api/bom)与[开放 API 网关](/dev/open-api)：开放 API 上传与 JSON 行的调用规范
