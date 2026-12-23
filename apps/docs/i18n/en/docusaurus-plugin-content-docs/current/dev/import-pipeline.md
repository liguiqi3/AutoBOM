---
title: Import pipeline
description: "From Excel to formal BOM rows: the five stages of the importer, customer import profiles, parameter extraction, and staging versus the formal write"
sidebar_position: 3
---

Importing turns a customer spreadsheet into structured BOM rows. The core logic lives in `packages/importers` as a set of **pure functions** that never touch the database, so it can be reused in the browser (the regex preview uses the same extraction code).

## The five stages {#stages}

```mermaid
flowchart LR
  A[probe] --> B[parse]
  B --> C[normalize]
  C --> D[validate]
  D --> E[summarize]
```

| Stage | What it does |
| --- | --- |
| `probe` | Determines the file type, whether it can be read, and roughly what it looks like (which row holds the header, how many columns there are) |
| `parse` | Reads the worksheet according to the import profile and turns every row into a set of raw cells. Handles merged cells, multi-board headers, and date and number formats |
| `normalize` | Splits reference designators (`C102,C105` → two rows), normalizes customer part numbers, extracts parameters from the description and parameter text, and recognizes the device type |
| `validate` | Checks every row against the required fields and the type rules, and marks rows as valid or invalid |
| `summarize` | Totals up the row counts (valid, invalid, skipped) and the list of problems |

The functions of every stage are exposed through the `bomImporter` object:

```ts
import { bomImporter } from '@autobom/importers'

const parsed = await bomImporter.parse(filePath)
const normalized = bomImporter.normalize(parsed, { headerMappings, parameterPatterns })
const validated = bomImporter.validate(normalized, { requiredFields })
const summary = bomImporter.summarize(validated)
```

## Where it sits in the system {#flow}

1. The upload API writes the file to object storage, creates an `import-jobs` record and enqueues it.
2. The worker (`src/worker/importWorker.ts`) picks up the job and:
   - **Cleans up what the previous attempt left behind** (this keeps a retried job idempotent).
   - Resolves the **import profile** (the one given explicitly, or the default profile of the customer).
   - Pins one **published rule version** and loads its operators: the shared operators first, then the personal rules of the user who uploaded the file.
   - Runs the five stages in order.
   - Writes **all rows** (including invalid ones) to `staging-bom-rows`.
   - Writes the **valid rows** to `bom-files` and `bom-rows`.
   - Calls the matching entry point to generate candidates.
   - Generates the export file and writes the statistics back to `import-jobs.finalStats`.

If any step fails, the job is marked as failed, the error is appended to `errorDetails`, the BOM is marked as failed, and the interface shows a readable reason.

## Customer import profiles {#profiles}

The import profile (collection `bom-import-profiles`) decides how `parse` reads the spreadsheet:

| Field | Purpose |
| --- | --- |
| `sheetRules` | Which worksheet to use (by name, index or keyword) |
| `headerMappings` | Customer column name → system field (reference designator, part number, quantity, description, package, …) |
| `rowStartRules` | Which row the data starts on, or how to locate it by the content of a cell |
| `requiredFields` | Fields that make a row invalid when they are missing |
| `preprocessRules` | How to split merged cells, multi-board headers and the like |
| `isDefault` | The default profile of the customer |

One customer can have several profiles (for example a standard format and an English multi-board header format), chosen at upload time. Regular users have read-only access; administrators and engineers can write.

## Parameter extraction {#parameters}

In the `normalize` stage, parameters are extracted from text columns such as `描述` (description) and `性能参数` (performance parameters). The extraction is tried in this order:

1. **Built-in extractors** cover the common notations: resistance (`10K`, `10kΩ`, `4R7`, `4.7R`), capacitance (`100nF`, `104`, `2N2`; the unit is case-insensitive, so `2.2UF` is read too), inductance (its unit is case-insensitive as well), tolerance, voltage rating (`3V3` and `50V` become `VDC`, `275VAC` written as alternating current becomes `VAC`, `VRRM` is kept; see [the matching engine](/dev/matching-engine#parameter-bar)), power, package (`0603`, `SOT-23`, `LQFP48`; a short value in the package cell is kept, everything else keeps recognized package names only, see [the package hint](/dev/matching-engine#package-hint)), operating temperature and rated current.
2. **Regex operators** are tried by priority when the built-in extraction did not fill a field. **The personal rules of the uploading user are tried first, then the shared operator library.**
   - The **type keyword in the name of an operator** decides which kind of parameter it produces (resistance `阻值`, capacitance `容量`, inductance `电感量`, tolerance `公差`, power `功率`, voltage `电压`, current `电流`, operating temperature `工作温度`, life `寿命`; the package type `封装` produces nothing at present, see the [known gaps](/dev/status-roadmap#gaps)). The keywords listed here are the Chinese words actually recognized in operator names. An operator with no type keyword in its name only takes part in matching and produces no parameter.
   - The extracted value is then normalized again (for example `4R7` → `4.7 Ω`) and its unit is unified.

The extraction code lives in `packages/importers/src/shared/paramExtract.ts`. The browser imports it through the subpath `@autobom/importers/shared/param-extract`. **Do not** import all of `@autobom/importers` in a client component: that would pull Node's `fs` into the browser bundle.

## Staging versus the formal write {#staging}

| | `staging-bom-rows` | `bom-rows` |
| --- | --- | --- |
| Contents | All rows, including invalid ones | Valid rows only |
| What is kept | Raw cell values + normalized values + validation problems | Normalized fields + matching status |
| Purpose | Finding out "why did this row not make it into the system" | Business data |

Everything is written to the staging table first so that validation errors are **readable**: users can see in the job details which rows were skipped and why, instead of getting one vague failure.

Price data imports (price lists, price items, exchange rates) also land one staging row per sheet row in `staging-price-records`; `normalizedPayload.sheet` names the sheet the row came from and the result is committed / skipped / invalid.

### Material import and material libraries {#material-library}

A material import can carry a target material library (since v2.32.0): it is recorded on the import job (`import-jobs.library`), in the queue job data and on the staging rows (`staging-material-records.library_id`). Imports into the system library still convert the workbook's own codes into AB codes; imports into an account's private library keep the workbook's codes (`codeMode: 'own'`, `legacy_code` left empty), and a code is unique only within its library (`(library_id, material_code)`). The session-level advisory lock is per library (`material-import:<library id>` for a private library, the key without a suffix for the system library), so two accounts importing into their own libraries at the same time do not wait for each other. When the library carried by the job data no longer exists the job fails instead of falling into the system library. After a successful import the library's revision increases by one and the material count, the file hash and the job are recorded (`markLibraryImported`).

## Price data import {#price-data}

Price lists, price items and exchange rates go through a second importer (`packages/importers/src/excel/price-data`). It has the same stages as the BOM importer plus a `buildTemplate` that produces the downloadable template:

```ts
import { priceDataImporter } from '@autobom/importers'

// Three sheets: price lists, price items, exchange rates (any subset is fine)
const parsed = await priceDataImporter.parse(filePath)
// The caller supplies the currency list: this package does not reference the app's list
const records = priceDataImporter.validate(priceDataImporter.normalize(parsed), { currencies: ['CNY', 'USD'], baseCurrency: 'CNY' })
```

- **Sheets and headers**: Chinese names and headers are recognised, and so is a set of English aliases; full-width and ASCII parentheses are the same. Columns that are not recognised are ignored and reported as a sheet-level issue; a sheet whose header row cannot be found is a sheet-level issue too. When not a single sheet is recognised, the job fails and says which sheets are expected.
- **Tiered prices**: in the price items sheet, several rows with the same "price list code + material code + manufacturer PN" are the tiers of one item, sorted by minimum quantity. Later rows may carry only the minimum quantity and the unit price; every other column must be blank or equal to the first row's. A repeated minimum quantity or a negative price invalidates the whole item. A validation error can sit on a later row, so "did this item pass validation" has to look at every one of its rows, not just the first.
- **The importer never touches the database**: whether a customer code, material code or price list code exists is checked by the quotation module while writing (`modules/quotation/services/priceImport.ts`); the job flow lives in the conversion module (`modules/conversion/services/imports/prices.ts`). An unknown customer code invalidates the row; an unknown material code only adds a note (the item is still priced by its manufacturer PN).
- **Create only, never change**: a price list whose code exists, an item the list already has and a rate the currency already has for that day are skipped and listed in the result, so re-running a job or importing the same file again gives the same result. An advisory lock is held while writing, so two imports never write the same price lists at the same time.
- **One audit entry per job**: the per-row audit hooks are switched off while writing (`context.skipAudit`), so importing thousands of rows does not leave thousands of audit entries.

## Robustness {#robustness}

- **Date cells**: a date cell with a corrupted format in Excel reads back as an invalid time, and calling `toISOString()` on it throws and crashes the whole job. The reader checks for this and treats invalid values as empty strings.
- **Zero data rows**: when parsing succeeds but not a single data row is recognized, there is an explicit error, `未从文件中识别到任何 BOM 数据行` ("no BOM data rows were recognized in the file"), with a hint to check the header row or to create an import profile.
- **Large files**: staging rows and formal rows go through the batch writer (`mapInChunks`). At most 8 writes are in flight at once (sized against the connection pool), so a large file cannot exhaust it; a failed write stops the batch, in-flight writes are awaited, and the error is handed to the job. The role lookup that runs while a document is read back shares the write's transaction instead of taking another connection. See the [coding conventions](/dev/conventions#coding).
- **Duplicate files**: a file with the same content hash as an existing one for the same customer is stopped at the upload API and never reaches the queue.
- **Wrong file**: an import that has completed can be rolled back from the job detail page, which deletes the BOM it created with everything derived from it and keeps the source file. See [Queues and the worker](/dev/queues#rollback).

## Related pages {#next}

- [Matching engine](/dev/matching-engine): what happens after the rows are written
- [Regex preview and backtracking protection](/dev/regex-safety): how operators are validated
- The user's point of view: [Rule center](/user-guide/rules), [My regex rules](/user-guide/my-rules)
