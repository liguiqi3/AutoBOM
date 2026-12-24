---
title: Import File Formats
description: The five kinds of import files — BOM workbooks, the material library workbook, the truth table workbook, rules JSON and the price data workbook — with their columns, required fields, validation rules and how to read the error messages
sidebar_position: 3.3
---

Deploying AutoBOM means feeding it five kinds of data: customer BOMs, the material library, the truth table, rules and price data. This page describes each file — what it looks like, which columns are required, when a file is rejected, and where to read the error messages. The five parsing stages, staging and matching are covered in [Import pipeline](/dev/import-pipeline); this page is only about the files.

All column names follow the code (`packages/importers/src/` and `apps/web/src/modules/conversion/services/imports/`). The original Chinese headers are kept as-is — matching and migration depend on these names, so renaming a column means changing the format. Chinese headers appear below in inline code as data.

## The five import files at a glance {#overview}

| File | Format | Where it is imported from | Queue job | Main result |
| --- | --- | --- | --- | --- |
| BOM workbook | `.xlsx` / `.xlsm`; the open API also accepts JSON rows | Workbench "BOM conversion" page `POST /api/bom/import`; open API `POST /api/v1/boms/import` and `POST /api/v1/convert/async` | `bom-import` on `import-queue` | `bom-files`, `bom-rows`, plus matching candidates and the conversion result file |
| Material library workbook | `.xlsx` / `.xlsm` | CLI `pnpm import:materials:fast`; the data import bar on the admin "Import jobs" list (`jobType=material_import`) | `material-import` | `materials`, `material-parameters`, `material-aliases` |
| Truth table workbook | `.xlsx` / `.xlsm` | CLI `pnpm import:truth`; the admin data import bar (`jobType=truth_import`) | `truth-import` | `truth-records` |
| Rules JSON | `.json` | CLI `pnpm import:rules`; the admin data import bar (`jobType=rule_import`) | `rule-import` | A draft `rule-versions` with its `classification-rules`, `package-rules` and `regex-patterns` |
| Price data workbook | `.xlsx` / `.xlsm` | The admin data import bar (`jobType=price_import`, requires the `prices.manage` permission); the open API has no import entry for price data | `price-import` | `price-lists`, `price-items`, `exchange-rates` |

The entry points come in three layers:

- **Workbench page**: the upload form on the "BOM conversion" page (`/bom-import`) posts to `POST /api/bom/import`; before uploading you can call `POST /api/bom/import/preview` to see how the file will be parsed.
- **Admin data import bar**: above the Payload admin "Import jobs" list (component `ImportUploadBar`). Four kinds of data share one endpoint, `POST /api/admin/imports`, selected by `jobType`. Requires the `jobs.import` permission; price data additionally requires `prices.manage`. Template download: `GET /api/admin/imports/template?type=price_import`.
- **CLI scripts** (`apps/web/scripts/`): `pnpm import:rules`, `pnpm import:materials:fast` (same implementation as `import:materials`), `pnpm import:truth` and `pnpm import:bom`. Note that `import:bom` only parses and prints a summary — it does not write anything. The actual import into the database happens through the upload endpoints and queue jobs.

Imports that go through an endpoint (workbench upload, admin data import, open API) first write the file to object storage, register it in `stored-files`, create an `import-jobs` record and then enqueue. CLI scripts read local files directly — the material and truth imports also create an `import-jobs` record, while the rules import only creates a rule version. The actual parsing and database writes happen in the Worker process (`pnpm worker`); without a running Worker, queue jobs stay "queued". Queue and job idempotency details are in [Queues and Worker](/dev/queues).

## BOM workbook {#bom}

### File types and size limits {#bom-limits}

- Only `.xlsx` and `.xlsm` extensions are accepted (`packages/importers/src/shared/workbookSupport.ts`). `.xls` files are rejected: the upload endpoint checks the extension against the whitelist and answers with `仅支持 .xlsx、.xlsm BOM 文件。` (only .xlsx / .xlsm BOM files are supported) — save legacy `.xls` files as `.xlsx` first. The upload endpoint's MIME whitelist does include `application/vnd.ms-excel`, but the extension check rejects those files anyway.
- The size limit is the environment variable `BOM_UPLOAD_MAX_BYTES`. The fallback defaults differ by entry point: the upload endpoint, the preview endpoint and the open API fall back to 50 MB (`app/api/bom/import/route.ts`, `app/api/bom/import/preview/route.ts`, `app/api/v1/boms/import/route.ts`), while the admin data import falls back to 200 MB (`modules/conversion/services/imports/dataImport.ts`). Oversized files get 413 with the message `文件超过大小限制：N MB。` (file exceeds the size limit of N MB).

### How the header row is found {#bom-headers}

A BOM sheet has no fixed header position: `bomImporter.parse` scans row by row and takes the first row that has both a reference-designator column and a description column or a manufacturer PN column (`looksLikeBomHeader`). The rules:

- Header names are compared after stripping all whitespace (including non-breaking spaces) — `制造商 PN` and `制造商PN` are the same column. Exact aliases are case-sensitive (`MPN` matches only uppercase); most regex matchers are case-insensitive (`RefDes`, `Designator`).
- Duplicate headers in one row are renamed to `列名__2`, `列名__3` and so on; values are matched by the base name without the numeric suffix.
- Multiple worksheets: the sheet named `客户BOM` is parsed first, and the remaining sheets are probed for headers in order. When an import profile names a worksheet, only that sheet is parsed; a missing name fails with `导入配置指定的工作表不存在：N（可用：A、B）` (the worksheet named by the import profile does not exist, with the available names listed).
- The default `列` (column-wise) arrangement fills merged cells downward (`fillDownWorksheet`), so a merged cell only needs a value in its first row. Arrangements `行` (row-wise) and `列，有合并` are selected by the upload form's arrangement parameter.

### Column names and aliases {#bom-columns}

Each column is resolved in this order: the exact alias table first (aliases from the import profile are prepended), then a regex matcher, and finally a fallback extraction from the description text for the package. Copied from `packages/importers/src/excel/bom/index.ts`:

| System field | Exact aliases (kept verbatim) | Regex matcher (case-insensitive) |
| --- | --- | --- |
| Manufacturer PN | `制造商零件编号`, `制造商零件编号(第二页)`, `厂商PN列`, `厂商PN`, `制造商PN`, `MPN`, `PN`, `PN列`, `PN1`–`PN4`, `ManufacturerPN`, `ManufacturerPartNumber`, `ManufacturerP/N` | Headers containing manufacturer plus part number or PN, `MPN`, `Supplier P/N` and similar |
| Customer part number | `客户编码`, `客户料号`, `客户PN`, `CustomerPN`, `PartNumber`, `mt_pn` | Customer plus code/PN, `Customer PN`, `mt_pn`, `PartNumber` (when the column is not a manufacturer PN column) |
| Description | `性能参数合并`, `品牌/规格`, `描述`, `Description`, `物料描述`, `规格型号`, `性能参数`, `性能参数列` | Headers containing `性能参数`, `品牌/规格`, `描述`, `Description`, `规格型号` |
| Category | `类别识别结果`, `类别`, `类别列`, `Category` | Headers containing `类别` or `Category` |
| Manufacturer | `制造商`, `制造商列`, `制造厂名称`, `制造厂名称(第二页)`, `Manufacturer` | Headers containing `制造商`, `制造厂`, `Manufacturer` |
| Supplier | `供应商`, `供应商列`, `Supplier` | Headers containing `供应商`, `Supplier` |
| Reference designator | `位号`, `位号列`, `RefDes`, `ReferenceDesignator`, `Designator` | Headers containing `位号`, `RefDes`, `ReferenceDesignator`, `Designator` |
| Quantity | `数量`, `数量列`, `Qty`, `QTY`, `用量`, `Quantity` | Headers containing `数量`, `Qty`, `QTY`, `用量`, `Quantity` |
| Package | `客户封装`, `封装`, `封装列`, `Package` | Headers containing `客户封装`, `封装`, `Package`; when the package column is empty, package names such as `0603` or `SOT-23` are recognized in the description as a fallback, and the cell stays empty when none is (see [the package hint](/dev/matching-engine#package-hint)) |
| PCB layer | `PCB板层`, `客户PCB板层`, `所属PCB层`, `PCB层`, `PCB Layer`, `层`, `层别`, `层号`, `贴装层`, `贴装面`, `装配面`, `面别`, `Layer`, `Side` | — |
| Customer material grade | `客户物料等级`, `物料等级` | — |

The "PCB layer" column: without an import profile only the exact headers in the left column of the table are recognized; in the configuration the upload preview suggests, a column whose header contains `层`, `Layer`, `Side`, `贴装面`, `装配面` or `面别` — and none of `是否`, `正确`, `错误`, `检查`, `确认`, `判断`, `核对`, `备注`, `说明` — is suggested as PCB layer, so a quality-note column such as `器件分层是否正确（顶层插件、底层插件……）` is not. How the text in this column (`Top`, `Bottom`, `1`, `2`, `第 3 层`) turns into layer numbers is described under [BOM details - Placement layers](/user-guide/bom-detail#placement-layers) (since v2.22.0).

A cell whose entire content is a placeholder spelling is treated as empty: `no_value`, `no_package`, `null`, `none`, `N/A`, `n.a.`, `TBD`, `TBA`, `/`, `//`, `-`, `--`, `无`, `暂无`, `待定`, `不适用` and the like (the full list is `isPlaceholderText` in `packages/importers/src/shared/normalizers.ts`; case and surrounding whitespace do not matter). This applies to the manufacturer PN, customer part number, description, category, manufacturer, supplier, reference designator and package columns; the PCB layer and customer material grade columns do not go through it. Only a cell that is exactly a placeholder counts — text that merely contains a slash or other words, such as `10K/1%`, `1/16W` or `无极性`, is read as before. The cell itself stays in the raw values of the staging record; it is only treated as absent in the normalized result: a row whose part-number cell says `/` does not count as "has a part number", and when nothing matches it reports insufficient parameters, no matching spec or no identifiable fields — not "PN not in library". A manufacturer PN cell may hold several values, split on newlines, pipes, commas and semicolons (`splitPNs`); placeholder items among them are skipped as well.

### How the category is inferred {#bom-category}

A filled category column wins. Without one, inference goes through these steps and stops at the first one that recognizes something (`inferCategory`):

1. **Designator prefix**: `R`, `RN`, `RA`, `RR` (resistors and resistor networks) → `电阻类`; `C` → `电容类`; `L`, `FB` → `电感类`; `D`, `ZD`, `LED`, `Q` → `分立式`; `U`, `IC` → `集成电路`; `J`, `P`, `CN`, `CON` → `连接器`. These are the actual stored values — the category is Chinese data whatever the interface language. A recognized prefix decides the category on its own; the description plays no part.
2. **Part type stated in the description**: Chinese words (`电阻`、`电容`、`电感`、`磁珠`、`二极管`、`三极管`、`芯片`、`集成电路`、`连接器`、`端子`) or whole English words (resistor, capacitor, inductor, ferrite, bead, diode, transistor, MOS / MOSFET, BJT, LED, IC, MCU, microcontroller, connector), mapped to the same category values. English words are matched as whole words — no letter may sit directly before or after — so the `mh` in `8MHz` is not an inductor, the `ic` in `Micro-B` is not an integrated circuit and the `led` in `Sealed` is not an LED; a digit next to the word is fine (`10uF`, `4.7mH`).
3. **Units in the description** (when no part type is stated): `Ω`, `ohm` → `电阻类`; `uF` / `nF` / `pF` → `电容类`; `uH` / `mH` → `电感类`. A stated part type beats a unit: a ferrite bead whose impedance is written `60Ω` is still classified as an inductor.

A description that mentions `晶振`, `谐振器`, crystal, resonator or oscillator is not inferred from its units (the `20pF` load capacitance of a crystal does not make it a capacitor). When nothing is recognized the category stays empty: parameter matching runs without a category condition, and the truth table is compared without its category part (designator and package only).

### Row validation: when a row counts as invalid {#bom-rows}

- The only built-in requirement: **at least one of manufacturer PN, description and customer part number** must be present. A row missing all three gets `BOM 行缺少最小可匹配字段：制造商 PN、描述、客户编码至少需要一个`. The category does not need to be filled in — the designator prefix and the description text infer it; the rules are in [How the category is inferred](#bom-category).
- An import profile can add required fields: a row missing any field listed in `requiredFields` (such as `manufacturerPN` or `refdes`) gets `导入配置要求字段必填，但该行为空：N`.
- Invalid rows are not dropped: all rows (invalid included) go into the staging collection `staging-bom-rows` with their raw values, normalized values and validation problems; only valid rows reach `bom-files` and `bom-rows`. When parsing succeeds but not a single data row is recognized, the job fails with `未从文件中识别到任何 BOM 数据行：请检查表头是否可识别（客户/位号/PN/描述列），或确认该客户格式是否已支持。`

### Import profiles and column mapping {#bom-profiles}

When a customer's headers do not match the built-in aliases, create an import profile (collection `bom-import-profiles`, maintained on the workbench page `/import-profiles`) instead of changing code:

| Profile field | Purpose |
| --- | --- |
| `sheetRules` | Which worksheet to parse (name, regex or index) |
| `headerMappings` | Customer header to system field; aliases are prepended to the built-in table |
| `rowStartRules` | The first data row, or located by the content of a cell |
| `requiredFields` | Additional required fields |
| `preprocessRules` | Post-parse preprocessing: `renameHeaders` (rename columns) and `cellReplacements` (per-column text replacements) |
| `isDefault` | The customer's default profile, used when the upload does not name one explicitly |

The preview endpoint uses the same parsing code as the real import, so what you see in the preview is what the import will produce.

### Preview before upload {#bom-preview}

`POST /api/bom/import/preview` (requires the `bom.import` permission; the file is not stored and no job is created) returns:

- `sheets`: for each worksheet, the name, the detected header row number (`null` when none is found), the header list, the automatically suggested column mapping and the data row count;
- `activeSheet`: the worksheet that would actually be parsed;
- `rows`: the first 30 normalized rows (reference designator, customer part number, manufacturer PN, description, quantity, package, inferred category) together with their raw cell values;
- `skippedRows` and `warnings`: rows skipped by row filters and profile warnings.

### JSON rows over the open API {#bom-json}

External systems can skip Excel and POST structured BOM rows directly (fields defined in `bomImporter.fromJsonRows` and the zod schema of the open API route): `rowNo`, `refdes`, `customerPartNumber`, `manufacturerPN`, `description`, `packageRaw`, `qty`, `layer` and `externalLineId` (an external row reference, returned verbatim in export results). The synchronous endpoint `POST /api/v1/convert` accepts at most 500 rows per request and runs matching inside the request; the asynchronous endpoint `POST /api/v1/convert/async` accepts the job and runs the exact same pipeline as an Excel upload, with the per-request row cap set by the environment variable `ASYNC_CONVERT_MAX_ROWS` (default 10000). Call conventions and error codes: [BOM conversion API](/api/bom) and [Open API gateway](/dev/open-api).

### Minimal example {#bom-example}

The fictional workbook below (sheet named `客户BOM`, header in row 1) parses directly — the test fixture `apps/web/tests/helpers/makeFixtureBom.ts` generates exactly this shape (shown here as CSV):

```csv
位号,数量,性能参数,厂商PN列,客户封装
R101,1,贴片电阻 10K ±1% 1/10W 0603,RC0603FR-071KL,0603
R102,2,贴片电阻 33K ±1% 0603,,0603
C201,1,贴片电容 100nF 50V X7R 0603,,0603
```

`R102` and `C201` have no manufacturer PN; the description and the designator prefix infer the category and the description yields the parameters, so they remain valid rows. `RC0603FR-071KL` sits in a `厂商PN列` column, which hits an exact alias.

## Material library workbook {#materials}

### Command and worksheet {#materials-command}

```bash
pnpm import:materials:fast -- --file ../../1_Material_Lib_performance_parameter_standlization.xlsx
```

Only the **first worksheet** is read, and the **header is fixed in row 1**. The core implementation `readMaterialSource` (`apps/web/src/modules/conversion/services/imports/materials.ts`) is shared by the CLI and the Worker; a library of tens of thousands of rows is written through batched upserts on a direct PostgreSQL connection, not row by row through the Payload API.

### Columns {#materials-columns}

| Purpose | Recognized headers (first non-empty wins, in order) | Required |
| --- | --- | --- |
| Material code | `物料编号`, `物料编码`, `MaterialCode` | yes |
| Material name | `物料名称(第二页)`, `物料名称`, `标准名称`, `MaterialName` | yes |
| Category | `物料组(第三页)`, `类别粗细粒度信息检索列`, `类别识别结果`, `类别`, `Category` | no |
| Manufacturer | `制造厂名称(第二页)`, `制造厂名称`, `Manufacturer` | no |
| Manufacturer PN | `制造商零件编号`, `厂商PN列`, `制造商PN`, `MPN` | no |
| Default package | `封装描述(第二页)`, `电阻封装标准化`, `电容封装标准化`, `分立式封装标准化`, `电感封装标准化`, falling back to `封装`, `客户封装`, `Package` | no |
| Lifecycle | `生命周期阶段`, `Lifecycle` | no (defaults to `unknown`) |
| Parameter columns | `电阻阻值标准化`, `电容容量标准化`, `电阻公差标准化`, `电容公差标准化`, `电感公差标准化`, `电容电压标准化`, `分立式电压标准化`, `电阻功率标准化`, `电感量标准化`, `电容温度特性标准化`, `电容工作温度标准化` | no |

### Material codes are converted automatically {#materials-ab-code}

The "material code" column is converted to an **AB code** (`AB` followed by digits) during the import (since 2026-12-19; both entry paths - command line and admin data import - convert, before anything is written):

- A purely numeric original code becomes `AB` plus the digits padded with zeros to 11 places; more than 11 digits are appended after `AB` as they are.
- A code containing letters or symbols becomes an 11-digit number starting with `AB9`, assigned in order.
- A code that is already an AB code stays unchanged.

The library is upserted by the converted code: importing the same workbook again creates no new materials and keeps the codes. A row whose converted code would collide with another material is not written - it goes to the staging records of this import with the reason, never overwriting another material silently. A library that was imported earlier is converted by a database migration when you upgrade to this release (take a backup before upgrading as usual); the original code stays in the internal field `legacyCode` of `materials`, visible in the admin panel only to accounts holding the `data.maintain` permission. The "expected material" of the truth-table import, manual binding on the review workbench and the "material code" column of the price data import all accept the new code and the original code (see below).

### Validation and duplicate handling {#materials-validation}

- A row without a material code is invalid; the staging record says `物料编号为空` (material code is empty). A row without a material name says `物料名称为空`.
- Duplicate material codes within one file: the first occurrence is valid, later ones are marked `skipped` with `同一文件内物料编号重复` (duplicate material code within the same file).
- When parsing succeeds but not a single row is recognized, the job fails with `未从物料库文件中识别到任何数据行，请检查表头（物料编号/物料名称列）。`
- Lifecycle keywords map to statuses: text containing `批量` or `AP` becomes `active`; `试产`, `测试`, `研发` or `CA`, `NA`, `YF` become `trial`; `停产`, `失效` or `99`, `04`, `03`, `02` become `eol`; anything else is `unknown`.
- Rows are upserted by material code (`on conflict (material_code) do update`; the code is the converted AB code, see [Material codes are converted automatically](#materials-ab-code)): an existing code is **updated**, not skipped, so importing the same file twice yields the same result and no duplicate materials. Parameters and aliases are deleted and re-inserted for exactly the materials in this import.

### Where the data lands {#materials-result}

| Workbook content | Lands in |
| --- | --- |
| One material row | One `materials` record (category and manufacturer are text columns written along with the row) |
| Parameter columns | One `material-parameters` record; the raw row is kept verbatim in `extraParameters` |
| Manufacturer PN | One `material-aliases` record (type `manufacturerPN`, primary alias) |

Note: the `manufacturers` and `material-categories` collections are **not** written by the material import — the import does not create manufacturer or category master data; both are maintained in the admin.

## Truth table workbook {#truth}

### Command and columns {#truth-columns}

```bash
pnpm import:truth -- --file "../../BOM Truth Tabulate Lib.xlsx"
```

Only the first worksheet is read, with the header fixed in row 1 (`truthRecordsImporter`). Headers:

| Purpose | Recognized headers | Required |
| --- | --- | --- |
| Customer name | `客户名` | the whole row is invalid when all four segments are empty |
| Reference designator pattern | `位号RE`, `位号` | same |
| Category | `类别确认`, `类别识别结果`, `类别` | same |
| Package | `封装`, `客户封装` | same |
| Notes | `备注` | no |
| Expected material (optional) | `期望物料`, `期望物料编码` | no |

### Signature and deduplication {#truth-signature}

The normalized result of a truth row is the **input signature**: the four segments "customer name, reference designator pattern, category, package" joined with a pipe, empty segments dropped (`modules/rules/services/truth/signature.ts`). The designator pattern is a regular expression (for example `^R\d+`) and is part of the signature; because the admin form splits the signature back into four segments on pipes, do not put a pipe inside the pattern (the import path does not hard-reject it, but the admin would display the segments shifted). Truth matching queries by signature prefix — see [Matching engine](/dev/matching-engine).

Deduplication works **by signature replacement**: both the CLI and the Worker first delete existing truth records whose signatures appear in the current file, then insert the file's content. Importing the same file twice does not accumulate duplicates; importing a different file overwrites per signature. All rows go into `staging-truth-records` first; valid rows then reach `truth-records`. A row whose four segments are all empty is invalid with `缺少真值输入签名` (missing truth input signature).

### The expected material column {#truth-expected}

`期望物料` is a column you can leave out. Rows that have it are resolved to a material in the material library at import time (`modules/conversion/services/imports/truthExpectedMaterial.ts`, shared by the command line, the admin import and the legacy migration):

- The cell takes a **material code** or a **manufacturer PN**. The material code is tried first (it is unique in the library); if it is not found, the manufacturer PN is tried, and it only counts when it maps to exactly one material — when a PN maps to more than one material the row is invalid, and the reason says how many there are and asks for a material code. Both are compared exactly, letter case included, as written in the material library. A material code resolves whether it is the converted AB code or the original code from before the conversion (`legacyCode`).
- A row that cannot be resolved **does not enter the truth table**: the whole row goes to the staging records of that import with the reason. The admin import writes the reasons into the "Committed statistics" on the import job's detail page (`invalid` is the number of rows not written and `issues` the first 50 reasons, each with its row number; every reason is in the staging records of that import), and the command-line import returns the number of rows not written as `invalid` and the first 10 reasons as `issues`. The truth table is there to check matching results, so an expected material that does not resolve must not be dropped silently.
- The resolved material is bound to the `expectedMaterial` of the truth record, and the by-signature replacement applies to it as well: importing the same file again keeps the binding; removing the column or emptying the cell in the file makes the record lose its expected material on the next import.

By default the expected material is only used to check matching results and takes no part in matching; to make matching use it, see [Matching engine](/dev/matching-engine#truth).

### Customer attribution {#truth-customer}

The first signature segment is the customer name. The import path does **not** write the `truth-records.customer` relation — customer attribution for imported records is backfilled by script: `pnpm --dir apps/web backfill:truth-customers` matches the signature prefix against `customers.name` exactly, skips records that already have a customer or do not match one, and prints the unmatched signatures (idempotent, safe to rerun). Truth records created by hand in the admin go through a collection hook where the customer is required.

### Example {#truth-example}

```csv
客户名,位号RE,类别确认,封装,期望物料,备注
Everfield,^R\d+,电阻类,0603,,示例数据
Everfield,^C\d+,电容类,0603,,
Aurora,^(R|C)\d+,分立式,0805,,
Aurora,^L2$,电感,0603,AB00000020001,
```

## Rules JSON {#rules-json}

The `json/` directory ships with the public repository: six rule files from the legacy system plus a short note (`json/说明.txt` — key point: the order of the operators is their priority and must not be shuffled). The top-level structures have been verified against the files:

| File | Top-level structure | Purpose |
| --- | --- | --- |
| `base_class.json` | Object with 41 keys: category name to numeric threshold; plus keys like `精确查询_候选料数目`, `档位查询_候选料数目` and keys ending in `_档位` | Tier and candidate-count configuration of the classification rules |
| `base_patterns.json` | Object with 18 keys: operator name (such as `电阻阻值标准化`) to an array of regular expressions | The regex operator library for parameter extraction; the type word in the operator name decides which parameter it produces |
| `Package_All_Lib.json` | Object with 3 keys: `封装总库` (array), `可档位检索的封装`, `封装总库小写` | Package rules; the importer reads only the `封装总库` key |
| `Configurable_Classify_Name_Lib.json` | Object with 17 keys: `Name_LIB_*` to regex arrays | Name patterns for category detection |
| `Configurable_Classify_Key_Parameter_Lib.json` | Object with 7 keys: category to operator name to regex arrays | Key-parameter operators configured per category |
| `Local_Parameters_Standardize_Gear_Mapping_Lib.json` | Object with 18 keys: the local tier tables (arrays) | Gear tables. **No import needed at runtime**: the gear table used for matching ships with the code (`apps/web/src/modules/matching/services/gearMapping.json`, same keys) |

### Import and versioning {#rules-import}

```bash
pnpm import:rules -- --file ../../json/base_class.json
```

The importer picks by file name: a name containing `pattern` uses the regex operator importer, a name containing `Package` uses the package rule importer, everything else uses the classification rule importer. All three read **each top-level key as one rule**: for classification rules the key is the rule name and the output category is the key itself (keys containing `候选料数目` or ending in `_档位` import as disabled); for regex operators the key is the operator name and the value is one regex or an array, each compiled as a check — an invalid expression gets `正则表达式非法：N`, an empty one `正则表达式为空`. Operators are additionally subject to length and backtracking limits at runtime — see [Regex preview and backtracking protection](/dev/regex-safety).

Versioning: one file imports as one **draft** rule version with the code `legacy-{文件名}-{内容哈希前 8 位}`. Importing the same file again resolves to the same version code and reuses it without changing anything. Rules JSON uploaded through the admin data import bar additionally writes every row into `staging-rule-records`; when the matched version is already published or archived, the formal rules are not rewritten (published versions are immutable) and the job result marks `formalWriteSkipped`. Publishing happens on the rule version page in the admin (requires the `rules.publish` permission): only after draft → published do matching runs reference the version. An import that created a draft version can be rolled back (undoing means deleting that draft); a run that reused an existing version has nothing to undo.

`pnpm seed:demo` merges `base_class.json`, `Package_All_Lib.json` and `base_patterns.json` into one published demo version (`demo-bundle-1`), skipping whichever files are missing. `pnpm migrate:legacy` registers all six files together with the material library and the truth table and assembles the complete rule bundle.

### Example {#rules-example}

A minimal excerpt of `base_patterns.json` (keys are operator names, values are regex arrays):

```json
{
  "电阻阻值标准化": [
    "(\\s|\\\\)[0-9]+(\\s|\\.[0-9]*(\\s|\\\\)?)?(k ohm|Ohm|K|G|R|Ω)[0-9]*(\\s|\\\\|/)",
    "(\\s)[0-9]*R[0-9]+(\\s|/)"
  ]
}
```

### The customer list `Client_Name_Lib.json` {#client-name-lib}

The structure is an array of strings (the historical file starts and ends with two placeholder entries; `migrate:legacy` filters the placeholders and creates one `customers` record per real name). **This file is not in the public repository** — it is a real customer list and belongs to the deployer's own data, like the material library, the truth table and the sample BOMs; all of them live at the locations listed in `.gitignore`. The public `json/` directory contains only the six rule files above and the note.

## Price data workbook {#price-data}

### Worksheets and columns {#price-sheets}

One workbook holds up to three sheets: `价格表` (price lists), `价格条目` (price items) and `汇率` (exchange rates); whichever sheet is missing is simply not imported. Sheet names are recognized in Chinese and English aliases (`Pricelist`, `Priceitems`, `Exchangerates`, ...), and full-width parentheses count as half-width. When none of the three is recognized the job fails outright with `文件里没有认识的工作表：至少要有「价格表」「价格条目」「汇率」中的一张，第一行是表头（可以先用「下载模板」拿一份）。` The admin data import bar offers a template download (`GET /api/admin/imports/template?type=price_import`); the example rows in the template are made up and must be deleted before importing.

The header row is located by the required columns; unrecognized columns are ignored and reported as sheet-level issues. Headers copied from `packages/importers/src/excel/price-data/index.ts` (the first alias per cell is the one used in the template):

| Sheet | Columns | Required |
| --- | --- | --- |
| Price lists | `编码`, `名称`, `类型`, `供应商`, `客户编码`, `币种`, `生效日期`, `失效日期`, `状态`, `备注` | `编码`, `名称` |
| Price items | `价格表编码`, `物料编码`, `制造商PN`, `计价单位`, `最小起订量`, `交期(天)`, `生效日期`, `失效日期`, `最低数量`, `单价`, `备注` | `价格表编码`, `最低数量`, `单价` |
| Exchange rates | `币种`, `汇率`, `生效日期`, `备注` | `币种`, `汇率`, `生效日期` |

Value ranges: the type is `供应商价` (supplier price) or `客户价` (customer price; customer price requires a customer code); the status is `草稿`, `启用` or `归档` (empty means `启用`); the currency must be in the application's currency list and is upper-cased; dates accept `YYYY-MM-DD`, `YYYY/M/D`, `YYYY.M.D`, `YYYYMMDD` and Excel date cells; an end date before the start date, a negative minimum quantity or unit price, and a rate not greater than 0 are validation errors. The base currency (CNY) needs no exchange rate.

### Tiered prices and whole-item validation {#price-tiers}

In `价格条目`, several rows with the same material (identical price list code + material code + manufacturer PN) form one item with several tiers, sorted by minimum quantity. Later rows may fill only the minimum quantity and unit price; every other column must be either empty or identical to the first row (a mismatch gets `N 与第 M 行不一致：同一个物料只能有一个值`); a repeated minimum quantity gets `最低数量 N 与第 M 行重复`. **Whether an item passed validation depends on every one of its rows** — one bad row makes the whole item invalid, and group-level errors are attached to the first row.

### Add-only, never modify {#price-append}

The database step (`modules/quotation/services/priceImport.ts`) only adds: a price list whose code already exists, a material already present in the same price list, and an exchange rate for the same currency and day are skipped and listed in the result (`价格表 N 已存在，未改动`). The "material code" column resolves whether it holds the converted AB code or the original code from before the conversion. A material code missing from the material library is not an error — a reminder is recorded and pricing proceeds by manufacturer PN; a missing customer code does invalidate the item. Re-running the same job or importing the same file again produces the same result; to change a price, edit it in the admin or import a new code. The database step holds an advisory lock for its whole run, so two import jobs never write to the same batch of price lists at once. Exactly one audit entry is written per job, and there is no rollback — imported records are edited or deleted in the admin.

### Example {#price-example}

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

## Validation, error messages and idempotency {#validation}

- **Staging first, formal records second.** Untrusted parsed rows always land in a `staging-*` collection first (both the raw and the normalized payload are kept); only validated rows reach the formal records. The five staging collections by source: `staging-bom-rows`, `staging-material-records`, `staging-truth-records`, `staging-rule-records`, `staging-price-records`.
- **Where to read the errors.** The job detail page (workbench `/import-jobs/{id}`) shows the status, the `finalStats` summary and the appended `errorDetails` (each with message, stage and time). The admin detail page for the same job lists price import issues row by row (row number, column name, reason, up to 200 entries) and links to `staging-price-records`. Row-level problems live in the staging collections, filterable by import job: messages carry the row number (`rowNo`) and a field name rendered as the template header. Validation errors are always row-level — a whole file is never rejected because of one row. The exceptions are sheet-level failures such as "not a single worksheet recognized" or "not a single data row", where the job fails and the reason names the expected headers.
- **File hash idempotency.** BOM uploads deduplicate by content SHA-256 plus customer: a repeated file returns the existing BOM and never reaches the queue. The queue job ID of the admin data import is `{type}-{file SHA-256}`, so the same file executes at most once per retention window. Rule version codes embed the hash, materials upsert by code, truth records replace by signature, prices skip existing codes — importing the same file twice always yields the same result.
- **What a rollback undoes.** Only the BOM import (and a rules import that created a new draft version) can be rolled back: the rollback deletes the BOM produced by that import and all derived data (rows, candidates, matching runs, result files) while keeping the original file and the staging records. A BOM with manual review decisions or quotations, or a published rule version, blocks the rollback. Material, truth and price imports have no rollback — materials are upsert semantics, truth and price records are edited or deleted in the admin. Acceptance and execution of rollbacks: [Queues and Worker](/dev/queues).
- **Retries are safe.** Every job first cleans up the leftovers of the previous attempt (staging rows, any BOM and rows already created), so a retry produces the same result no matter how many times it runs.

## Known gaps {#gaps}

Stated as they are, before you deploy:

- **The sample data pack is fictional, and small.** The repository ships a fictional sample data pack (`samples/`: a material library of 837 parts, a truth table of 40 rows, two demo private-library workbooks, five sample BOMs and a manifest — every customer, manufacturer and part number is made up, and it is generated from code). The live demo, the samples on the upload page and `pnpm seed:demo` read it by default, for walking the flow; matching results on it do not represent what you get with a real material library. The material library, truth table, BOMs and customer list (`Client_Name_Lib.json`) used for real business do not ship with the public repository (see `.gitignore`): after a fresh clone, commands and tests that depend on these private files skip themselves or say so, and everything else works as usual.
- **Importer-generated texts are Chinese only.** The warnings in the preview response, the per-row validation texts in the staging records and job results are generated by the importer package in Chinese and travel through the data channel, not the UI dictionary — they stay Chinese in every interface language. Route-level API error messages are translated sentence by sentence via `i18n/apiMessages`; only some of the importer-thrown messages have translations, the rest return the Chinese original.
- **`.xls` vs the MIME whitelist.** The upload endpoint's MIME whitelist accepts `application/vnd.ms-excel`, but the extension whitelist only accepts `.xlsx`/`.xlsm` — a file with the `.xls` extension is always rejected and must be re-saved first.
- **Truth imports do not write the customer relation.** Imported truth records have an empty `customer` field and rely on the `backfill:truth-customers` script to match by customer name; records whose signature prefix has no counterpart in the customer master data stay unmatched and are printed for manual handling. `pnpm seed:demo` is the exception: once it has created the demo customers, it links the records of the sample truth table to the matching demo customers by customer name.
- **The CLI rules import does not write staging.** `pnpm import:rules` writes the draft version directly, skipping invalid rows without staging them (only the admin data import bar stages every row). To see per-row problems, import the same file once through the admin.

## Related pages {#see-also}

- [Import pipeline](/dev/import-pipeline): the five parsing stages, staging and parameter extraction
- [Architecture](/dev/architecture) and [Data model](/dev/data-model): collections and the traceability chain
- [Backend architecture](/dev/backend): modules, queues and the error contract
- [Matching engine](/dev/matching-engine): how truth signatures and rule versions are used during matching
- [Regex preview and backtracking protection](/dev/regex-safety): safety and performance limits for operators
- [Queues and Worker](/dev/queues): job idempotency, retries and rollback
- [Configuration](/dev/configuration): environment variables such as `BOM_UPLOAD_MAX_BYTES` and `ASYNC_CONVERT_MAX_ROWS`
- [BOM conversion API](/api/bom) and [Open API gateway](/dev/open-api): calling the open API for uploads and JSON rows
