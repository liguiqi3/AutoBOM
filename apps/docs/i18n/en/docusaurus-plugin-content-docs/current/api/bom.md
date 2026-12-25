---
title: BOM conversion APIs
description: Upload a BOM, read its rows page by page, re-parse it, generate and download the conversion result
sidebar_position: 3
---

import { AppLink } from '@site/src/components/AppLink';

## Upload a BOM {#import}

`POST /api/bom/import` (`multipart/form-data`)

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `customerId` | text | Yes | Customer ID |
| `file` | file | Yes | `.xlsx` or `.xlsm`, at most 50 MB (`BOM_UPLOAD_MAX_BYTES`) |
| `importProfileId` | text | No | The import profile to use. When omitted, the default profile of the customer applies |
| `materialLibraryId` | text | No | Which material library this BOM is matched against (see [My material libraries](/api/materials#libraries)); the system library when omitted. The account must be able to use that library: `422` when it does not exist, `403` without permission. The chosen library is recorded on the BOM and reused by default on a re-run |
| `arrangement` | text | No | `列` (columns, the default), `行` (rows), `列，有合并` (columns with merged cells). These are the literal values the server compares |
| `matchMode` | text | No | `性能优先` (performance first, the default), `MPN优先` (MPN first) |
| `needGearQuery` | text | No | Pass `on` to enable gear candidate hints |

```json
{ "success": true, "importJobId": "…", "storedFileId": "…", "sha256": "…", "status": "queued" }
```

When a file with identical content already exists for the same customer, it is not imported again:

```json
{ "success": true, "duplicate": true, "bomFileId": "…", "message": "相同 hash 的 BOM 已存在，默认跳过重复业务数据创建。" }
```

The `message` above is the literal text the server returns.

| Status code | Reason |
| --- | --- |
| `401` | Not logged in |
| `403` | Auditor accounts are read-only, or the customer is not within the customer scope of the current account |
| `413` | The file is too large |
| `422` | Customer or file missing, or an unsupported file type |

When the job has completed, the `finalStats` of `GET /api/import-jobs/{importJobId}` contain the generated `bomFile`, `matchingRun`, `rowCount`, `matchedRows` and `pendingRows`, the import profile that was used, and the `parameterPatterns` that took effect this time (from the rule version and from personal rules).

After an import has failed (for example because the header was not recognized), uploading the same file again is allowed: as long as this customer does not have this BOM yet, a new import job is created and processed as usual. When the same file is uploaded twice for the same customer at the same time, the one that is processed first produces the BOM; the other one does not create a second copy and its job ends with the reason `相同 Hash 的 BOM 已存在` (a BOM with the same hash already exists).

## Sample files {#samples}

The two endpoints behind "Try a sample file" on the upload page. The sample files live in a directory on the server, by default the sample data pack `samples/bom` in the repository (the environment variable `AUTOBOM_SAMPLE_BOM_DIR` changes it; the sample data pack is fictional data and ships with the repository and the production image); how it is used is described under [Upload a BOM](/user-guide/bom-import#samples).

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

This is the real response for the sample data pack in the repository; all four samples are shown. The notes are the literal texts stored with the sample: `note` is Chinese and `noteEn` is English; the endpoint returns both without looking at the request language, and the page picks one by the interface language (Chinese for the Chinese interface, English for every other language). `id` is the base64url of the file's relative path and is passed back to the next endpoint unchanged; an `id` that is not in the list yields no file. The recommended samples come first (`recommended` is `true` and both notes are set), the rest are ordered by `relPath`, and `group` is the top-level folder they are in (an empty string for files at the top level). `customer` is the name of the customer a recommended sample belongs to (the upload page switches the customer drop-down to it when the sample is picked); for samples that are not recommended it and both notes are `null`. The endpoint does not return a row count: the count is only written in the manifest `samples.json`, and the upload page does not use it. In the sample data pack all four samples are recommended; three of them are preloaded into the demo data and the multi-MPN one is not. `samples` is an empty array when the sample directory holds no workbooks.

`GET /api/bom/samples/{id}/file`

Returns the file itself (`Content-Disposition: attachment`). The upload page fetches the selected sample this way and then submits it through the upload endpoint above, so import, duplicate check and audit are no different from a manual upload.

| Status code | Reason |
| --- | --- |
| `401` | Not logged in |
| `403` | The current account cannot upload BOMs |
| `404` | The `id` is not a file in the list, or this deployment has no sample directory configured |

## Reading BOM rows {#rows}

`GET /api/bom/{id}/rows`

| Query parameter | Default | Description |
| --- | --- | --- |
| `page` | `1` | Page number |
| `limit` | `20` | At most `100` per page |
| `status` | All | Filter by row status: `unprocessed`, `parsed`, `matched`, `needs_review`, `confirmed`, `rejected`, `ignored` |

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

A BOM outside your customer scope returns `403`. Auditors cannot read the data row by row (read-only auditing works through the export files and the audit logs).

## Re-parsing {#reparse}

`POST /api/bom/{id}/reparse`

Rebuilds the rows from the original file. It **creates a new import job** that reuses the arrangement, match mode and import profile of the previous job that produced this BOM.

The result is a separate BOM; the original is left unchanged. The sub-BOM references on the rows of the original are carried over to the same row (same worksheet and row number) of the new BOM after being checked again; the result is kept in the completed job's `finalStats.subBomCarryOver` (the rows carried over, and the rows that were not, with the reason).

```json
{ "success": true, "status": "queued", "importJobId": "…", "reparseOf": "<ID of the original BOM>" }
```

Returns `422` while the BOM is being parsed or matched.

## Generating the export {#export}

`POST /api/bom/{id}/export`

Generates the conversion result file from the most recent matching run (asynchronous). Accepts an optional JSON body `{ "templateId"?: "<template ID or legacy>", "locale"?: "zh" | "en" | "ja" | "fr" | "de" | "ko", "showInternalColumns"?: boolean }`: `showInternalColumns` (boolean, default `false`; a wrong type returns `422`) only governs exports that use the legacy 30-column layout - with `true` the six internal columns are written as normal columns; omitting `templateId` falls back through customer default → global default → legacy 30-column format, and passing `"legacy"` forces the legacy 30-column layout; omitting `locale` uses the interface language of the request (the Worker writes sheet names, column headers and localized values in that language and records `exportLocale` in the export stats). Returns `403` when the customer requires four-eyes approval and the BOM is not approved.

In a legacy 30-column export (`"legacy"` or a fallback that lands on it) the six internal columns - customer name, standardized performance parameters, manufacturer PN column, material code, material name (second sheet), brand/specification - are written as Excel hidden columns by default (since 2026-12-19): the data stays in the file and shows up when the columns are unhidden in Excel; the "Material code" column carries the AB code of the material library. The "Show internal columns" checkbox on the workbench export panel (unticked by default) controls whether the six columns appear as usual, and the per-layer export follows the same toggle; the "Manual review results" sheet and custom-template columns whose data source is not an internal data source are not affected, and the per-column "Hide this column" toggle of a custom template is described under [BOM detail - Custom export templates](/user-guide/bom-detail#export-templates).

```json
{ "success": true, "status": "queued", "exportJobId": "…", "matchingRunId": "…", "templateId": "…", "templateName": "ERP Clean Delivery BOM" }
```

After a re-run of the matching completes, the system also exports the result again automatically, so what you download is never a stale version.
Passing `layer` in the body (a layer number, or `"none"` for the rows without a layer) exports only the rows on that placement layer: the file is stored separately with the layer appended to its name ("-Layer 1") and does not replace the BOM's conversion result — the run statistics are not written back, and neither the completion notification nor the outbound event is sent. The response adds `layer`, and the job ID contains `-L<layer>`. A `layer` that is neither a layer number nor `"none"` returns `422`.

- `GET /api/bom/{id}/export?jobId={exportJobId}` (signed in): the page polls it for the state of a layer export. Only jobs whose ID starts with `export-<BOM ID>-` and whose initiator is the signed-in account are found; anything else is `404`. Returns `{ success: true, exportJobId, state, result, failedReason, finishedOn }`: `state` is the queue's job state (`waiting` / `active` / `completed` / `failed`, etc.); on completion `result` is `{ storedFileId, matchingRunId, layer }`, and the file is fetched with the [download](#download) endpoint; the failure reason is localized to the request language.

## Export templates {#export-templates}

| Method and path | Description | Permission |
| --- | --- | --- |
| `GET /api/export-templates` | List visible templates (global + customer scope); supports `?customerId=` and `?status=active\|archived\|all` | `bom.read` |
| `POST /api/export-templates` | Create a template (Zod-validated sheets and 40 field sources; single default per scope) | `rules.write` (global templates require `all` data scope) |
| `GET /api/export-templates/{id}` | Read one template | `bom.read` (with customer scope) |
| `PATCH /api/export-templates/{id}` | Update a template (setting default clears any earlier default in the same scope) | `rules.write` |
| `POST /api/export-templates/{id}` | Duplicate a template (new code, non-default copy) | `rules.write` |
| `DELETE /api/export-templates/{id}` | Delete a template (previously exported files remain intact) | `rules.write` |
| `POST /api/export-templates/preview` | Live preview: `{ "template": { … }, "bomFileId"?: "…", "locale"?: "zh" \| … \| "ko" }`, returning the rendered filename and first 25 rows per sheet (`locale` defaults to the interface language) | `bom.read` (checks customer scope when `bomFileId` is given) |

## Pre-upload parse preview and import profiles {#import-profiles}

| Method and path | Description | Permission |
| --- | --- | --- |
| `POST /api/bom/import/preview` | Live pre-upload parse preview (`multipart/form-data`: `file`, `arrangement?`, `customerId?`, `spec?` JSON), returning sheet probe, suggested column mappings, first 30 normalized rows, and skipped row numbers without storing files or creating jobs; `422` with a reason when the file is not an Excel workbook that can be opened | `bom.import` (checks customer scope when `customerId` is given) |
| `GET /api/import-profiles` | List import profiles in your customer scope (supports `?customerId=`) | `customers.read` |
| `POST /api/import-profiles` | Create an import profile (Zod-validated structured `spec`; single default per customer) | `rules.write` (within customer scope) |
| `GET /api/import-profiles/{id}` | Read one import profile (includes `spec` and legacy fields) | `customers.read` (within customer scope) |
| `PATCH /api/import-profiles/{id}` | Update an import profile (setting default clears previous customer default) | `rules.write` (within customer scope) |
| `POST /api/import-profiles/{id}` | Duplicate an import profile (non-default copy) | `rules.write` (within customer scope) |
| `DELETE /api/import-profiles/{id}` | Delete an import profile (previously imported BOMs remain intact) | `rules.write` (within customer scope) |

## Conversion profiles {#conversion-profiles}

`POST /api/bom/import` (`multipart/form-data`) also accepts three optional fields: `conversionProfileId`, `matchingProfileId`, and `exportTemplateId` (explicit per-step values override the profile bundle; re-parse and retry preserve them). Passing `none` as `conversionProfileId` means no profile: each step uses the value given for it. With nothing given, each step resolves its default - the import profile falls back to the customer's default profile, the matching profile resolves as "the customer's preferred matching profile → customer default → global default → system default policy", and the export template as "the customer's preferred template → customer default → global default → the traditional 30 columns". When no profile is picked and the customer has no default one, explicit per-step values apply just the same.

| Method and path | Description | Permission |
| --- | --- | --- |
| `GET /api/conversion-profiles` | List conversion profiles in your customer scope (supports `?customerId=`) | `customers.read` |
| `POST /api/conversion-profiles` | Create a conversion profile (validates ownership and active status of linked steps; single default per customer) | `rules.write` (within customer scope) |
| `GET /api/conversion-profiles/{id}` | Read one conversion profile | `customers.read` (within customer scope) |
| `PATCH /api/conversion-profiles/{id}` | Update a conversion profile (omitted links stay unchanged) | `rules.write` (within customer scope) |
| `DELETE /api/conversion-profiles/{id}` | Delete a conversion profile (already queued jobs are not affected) | `rules.write` (within customer scope) |

## Querying an export job {#export-status}

`GET /api/exports/{exportJobId}` (requires the "Export jobs: view" permission point)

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

When the job fails, `failedReason` is the reason, returned in the request's language (the same rule as error messages, see the [API overview](/api/overview#contract)); an error text without a registered translation is returned as is.

When the export has finished, the file ID is written to `stats.conversionFile` of that matching run (`GET /api/matching-runs/{id}`).

## Downloading a file {#download}

`GET /api/stored-files/{id}/download`

Returns the file as a stream, with `Content-Disposition: attachment` in the response headers. Downloadable files include the uploaded original BOM and the exported conversion result.

Allowed callers: the user who uploaded the file, staff, auditors, and users within the customer scope that the file belongs to. Other cases return `403`. Every download writes a `download_file` audit entry.

When the file library still has the record but the object is no longer in object storage, the response is `404`; the message says the file content is gone and asks to tell an administrator so that a storage reconciliation is run (such records are listed as missing objects on the data maintenance desk in the admin panel).

## Projects and customer preferences {#projects-and-preferences}

- `GET /api/projects`: Lists projects within the caller's customer scope. Supports `customerId`, `status` (`active`, `on_hold`, `archived`), and `q`, returning per-project BOM and review counts (requires `customers.read`).
- `POST /api/projects`: Creates a project (requires `customers.write` and customer scope). `code` is derived from `name` if omitted and must be unique (case-insensitive) per customer.
- `GET /api/projects/{id}`: Returns project metadata and linked BOMs (`404` when missing or outside customer scope).
- `PATCH /api/projects/{id}`: Updates a project; renaming syncs `projectName` on linked BOMs; changing `customerId` is rejected (`422`) while BOMs are linked.
- `DELETE /api/projects/{id}`: Deletes a project (`422` if BOMs are still linked).
- `GET /api/customers/{id}/preferences` and `PATCH /api/customers/{id}/preferences`: Reads or updates per-customer preferences (`preferredExportTemplateId`, `preferredMatchingProfileId`, `substitutePolicy`, `preferredManufacturers`, `reviewSlaHours`, `reviewApprovalRequired`). Cross-customer or archived references return `422`.
- `GET /api/customers/manage`: Paginates customers (`q` contains match on name, code, alias or notes; `status` is `active` / `inactive`; `page`, `limit` up to 100), returning `customers` (aliases, contact / phone / email, project and BOM counts) and `pagination`, narrowed by customer scope (requires `customers.read`).
- `POST /api/customers/manage`: Creates a customer (requires `customers.write`): `name`, `code` (derived from the name when empty), `status`, `aliases`, `contact`, `phone`, `email`, `notes`; a duplicate name (case-insensitive) returns `422`.
- `PATCH /api/customers/manage/{id}`: Updates part of a customer (`404` when missing or outside the customer scope); `DELETE /api/customers/manage/{id}`: Deletes a customer (`422` while referenced by BOMs, matching runs, projects, quotations or quotation profiles).
- `GET /api/customers/export`: Exports `.xlsx` under the current filter (`q`, `status`), using the same columns as the import (name, code, status, aliases, contact, phone, email, notes).
- `POST /api/customers/import`: Asynchronous import with `multipart/form-data` field `file` (`.xlsx` / `.xlsm`, same columns): parsed rows go to staging first, valid rows update an existing customer by code or name or create one; the same file is not run twice. Returns `{ importJobId, storedFileId, status, duplicate }`; poll `/import-jobs/{id}`; the template is at `GET /api/admin/imports/template?type=customer_import`.

`POST /api/bom/import` accepts an optional `projectId` form field (validated against `customerId`) and `autoCarryOver=on` (requires `bom.review`; after matching, unchanged rows inherit decisions from the latest completed BOM of that project). `PATCH /api/bom/{id}/review-triage` accepts `projectId` (`null` to unlink).

## Comparing revisions and carrying decisions over {#version-compare}

- `GET /api/bom/compare?base={id}&target={id}`: compares two BOMs of the same customer (requires `bom.read`; both are read under the customer scope, so out-of-scope or missing BOMs return `404`; different customers `422`; the same BOM `422`). Returns `summary` (`unchanged` / `refdesMoved` / `changed` / `added` / `removed` plus `carryEligibleUnchanged` / `carryEligibleMoved`) and per-line `rows` (`kind`, `base` / `target` with row fields, row status and latest decision, per-field `changes`, added and removed refdes, `canCarryOver` / `canCarryOverIfMoved`). The report also carries `materials`, grouped by material: `summary` (`baseMaterials` / `targetMaterials` / `added` / `removed` / `qtyIncreased` / `qtyDecreased` / `refdesChanged` / `unchanged` / `swaps`) and one `entries` item per material (`key`, `matched`, `materialCode`, `materialName`, `manufacturerPN`, `description`, `packageRaw`, `base` / `target` each with usage `qty`, refdes `refdes`, row numbers `rowNos` and source `source`, `qtyDelta`, `kind`, added and removed refdes, swaps `replaces` / `replacedBy`); the grouping rules are in [Comparing revisions and carrying decisions over](/user-guide/bom-detail#version-compare).
- `POST /api/bom/compare/export` (requires `bom.read` and `bom.export`; both BOMs must be in the customer scope): body `{ "base": "<baseline BOM id>", "target": "<target BOM id>", "locale": "en"? }`; `locale` is the export language and defaults to the request language. Queues an export job and responds with `{ success: true, status: "queued", exportJobId }`; `403` without `bom.export`, `404` for out-of-scope or missing BOMs, `422` for different customers or the same BOM.
- `GET /api/bom/compare/export?jobId={exportJobId}` (signed in): the page polls it for the job state. Only jobs whose id starts with `export-bom-compare-` and whose initiator is the caller are accepted; anything else is `404`. Responds with `{ success: true, exportJobId, state, result, failedReason, finishedOn }`: `state` is the queue state (`waiting` / `active` / `completed` / `failed` and so on); once completed, `result` is `{ storedFileId, filename, size, baseBomId, targetBomId }` and the file is fetched with the [download](#download) endpoint (its uploader is the account that requested the export); the failure reason follows the request language.
- `POST /api/bom/compare/files` (requires `bom.import`, the same rule as the upload preview): multipart `left` (the old / original file) and `right` (the new / converted file), each `.xlsx` / `.xlsm`, with the same size cap as uploads (`BOM_UPLOAD_MAX_BYTES`, 50 MB by default). Each file is first validated as a BOM (it needs a refdes column plus a description or manufacturer part number column), then the differences are computed with the same pairing as the revision compare. Responds with `{ left, right, diff }`: `left` / `right` carry the file name, sheet, header row, headers, parsed row count, rows filtered out by the spec and parser notes; `diff` is `summary` plus per-row `entries` (`kind`, the seven fields of `base` / `target`, `changes`, added and removed refdes; row ids are `L0…` on the left and `R0…` on the right). Without `save` the files are parsed for this one request only: nothing is stored and no job is created; with `save=1` in the form a compare record is created as well (the page sends it with the first decision; see [Compare records and decisions](#compare-sessions) below): both files go to the object storage, the result and every later decision are kept, and the response adds `sessionId` and `session` (the record as it is now). A failed validation is `422` (no BOM header, no data rows, unreadable file) with `side` (`left` / `right`) naming the file; when both fail the left one is reported first; `401` when signed out.
- `POST /api/bom/compare/files/export` (requires `bom.import` and `bom.export`), in two forms. **By compare record**: a JSON body `{ "sessionId": "<compare record id>" }`, the record within your data scope; the server fetches the two stored files from the object storage and merges them with the saved decisions, `422` while some differences are still undecided. **By files**: the same two files (`left`, `right`) plus the choices made on the page, `decisions` (JSON: row id → `base` keep left / `target` take right). The server parses both files again and merges them, responding with the Excel file right away (two sheets: "Merged result", where every row is marked unchanged, take right or keep left and carries the row numbers of both files; "Differences", listing only the differences that needed a choice). `422` while some differences are still undecided, `422` for invalid choice data. Sheet names, headers and labels follow the request language; each export writes an audit entry (action "Export file comparison").
- `POST /api/bom/{id}/carry-over` (`id` is the target BOM, the new revision; requires `bom.review` within the customer scope): body `{ "baseBomId": "...", "rowIds": ["..."]?, "includeRefdesMoved": false? }`. Carries the latest decisions of unchanged baseline rows (optionally including refdes-moved rows) onto the target; omit `rowIds` to carry every eligible row. Review records are append-only and existing target decisions are never overwritten; returns `422` while the target is being parsed or matched; responds with `{ carryOver: { batchId, carriedCount, skippedCount, carriedRowIds, carriedPairs, openRows, completedAt, subBomReferences } }`. A sub-BOM referenced by the carried baseline row is brought over to the same row of the target (since v2.21.0, checked the same way as on re-parse: the sub-BOM exists, same customer, no cycle, depth within the limit; a reference already set on the target row is not overwritten); the ones not brought over are listed row by row in `subBomReferences.notCarried` (baseline row and reason) and do not count as a failed carry-over.

## Compare records and decisions {#compare-sessions}

The decisions made on the three compare pages are kept as compare records (`compare-sessions`), with one append-only entry per decision (`compare-decisions`). Looking at a comparison creates nothing; the record is created with the first decision. One pair of inputs has at most one record in progress, and a finalized record is read-only. What has to be decided: on the revision compare, the differences that need a person (changed, added, removed); on the conversion compare, the rows that are open now plus the rows decided in the record; on two uploaded files, the differences that need a person. How it looks on the page is in [Compare records and decisions](/user-guide/bom-detail#compare-records).

- `POST /api/bom/compare/sessions` (requires `bom.review`): body `{ "kind": "version", "baseBomId": "…", "targetBomId": "…" }` or `{ "kind": "conversion", "bomFileId": "…" }`. Opens the in-progress record of these inputs, creating it when there is none; a version compare also returns the report as it is now (`{ session, report }`). Records of two uploaded files are created by `POST /api/bom/compare/files` with `save=1` in the form.
- `GET /api/bom/compare/sessions` (requires `bom.read`), three uses. With `?base={id}&target={id}` (or `?bomFile={id}`) it returns the in-progress record of these inputs or `null` (`{ session: null }`); without parameters, or with `page`, `kind` (`version` / `conversion` / `files`) and `status` (`open` / `finalized`), it is the list (20 per page, returning `docs`, `page`, `totalPages`, `totalDocs`). All follow the caller's data scope: an account whose scope is everything sees all, an account scoped by customers sees the records of its own customers, and the record of two uploaded files is visible to its creator only.
- `GET /api/bom/compare/sessions/{id}` (requires `bom.read`): one named record, finalized ones included. Version and conversion records recompute the rows to decide from the data as it is now and apply the stored decisions (`stale` is true when the rows or the matching run changed); a record of two files returns the stored result (`files`). Out of scope or missing is `404`.
- `POST /api/bom/compare/sessions/{id}/decisions` (`bom.review` for version and conversion records, `bom.import` for two files): body `{ "rowKey": "…", "choice": "keep", "candidateId"?, "comment"? }`; `choice` is `keep` (keep the original) or `accept` (accept the change), and `rowKey` is the row id of this difference in the report (the BOM row id on the conversion compare). Version and conversion decisions go through the existing review entry of the review module — the same thing as deciding in the review workbench: a row that needs a reason is refused as always (`422`), and on a tie `candidateId` names the candidate to confirm or the call is `422` — and the entry carries the batch id of the review decision; for two files only the entry is written. Append-only; responds with the record as it is now (`{ session }`), plus `subBomReferences` (the same as in a bulk carry-over) when "keep the original" carried the baseline decision of a row that references a sub-BOM. `422` with a reason when this difference cannot be decided now (both rows already decided, no candidate to confirm, the old row not decided yet, and so on).
- `POST /api/bom/compare/sessions/{id}/decisions/batch`: body `{ "rowKeys": ["…"], "choice": "keep", "origin": "carry", "reviewBatchId"?, "reviewAction"?, "comment"? }`; `origin` is `carry` (recorded after a bulk carry-over) or `batch` (the bulk actions of the conversion page, "the rest keeps one side" of two files). Records only, no review decision: the caller writes the decisions first through the review endpoints (or the carry-over service), and this writes the batch into the record row by row; at most 5000 rows per call.
- `POST /api/bom/compare/sessions/{id}/revert`: body `{ "decisionId": "…" }`. Undoes one decision — nothing is deleted; an undo entry is appended that points at the undone one, and only the latest entry of a row can be undone. A row-by-row decision reopens its row when the review decision it wrote belongs to that row alone; entries recorded for a carry-over or a bulk action are undone in the record only.
- `POST /api/bom/compare/sessions/{id}/revert/batch`: body `{ "reviewBatchId": "…" }`. Called by "Undo this batch" on the conversion page after reopening that batch of review decisions: every entry hanging on that review batch gets an undo entry; the review decisions are not touched.
- `POST /api/bom/compare/sessions/{id}/finalize`: finalizes. Only once everything is decided (for a conversion record, once the BOM has no open row now), otherwise `422`; a finalized record never changes again, and deciding or undoing on it is `422`.
- `POST /api/bom/compare/sessions/{id}/export` (requires `bom.import` and `bom.export`): records of two uploaded files only. Fetches the two stored files from the object storage and merges them with the saved decisions, responding with the Excel file right away (two sheets, the same as `POST /api/bom/compare/files/export`); `422` while some differences are still undecided. Each export writes an audit entry.

The same capabilities are available to scripts and integrating systems through the open API (since v2.21.0; the API key scopes are `boms:read` and `reviews:write`): the version compare, the bulk carry-over, listing and reading compare records, deciding one row, reverting and finalizing — each one described in [Open API usage specification › Version compare and decisions](/api/open-api#compare).

## Lifecycle state machine, freeze, merge and split {#lifecycle-merge-split}

- `GET /api/bom/{id}/lifecycle`: reads the derived stage (`converting` / `failed` / `pending_review` / `in_review` / `pending_approval` / `ready_to_deliver` / `delivered` / `archived`), freeze state, write-lock reason, available actions, and the latest 50 transition entries (requires `bom.read`; returns `404` outside customer scope).
- `POST /api/bom/{id}/lifecycle`: executes a lifecycle or freeze transition (requires `bom.lifecycle` within customer scope) with body `{ "action": "deliver" | "reopen_delivery" | "archive" | "unarchive" | "freeze" | "unfreeze", "note"?: "..." }`. `deliver` enforces completed matching, zero open rows, and approved four-eyes approval when required; `reopen_delivery` requires a non-empty `note`. Updates the BOM and appends to `bom-status-transitions` atomically under a row lock. While frozen, delivered, or archived, all write paths (review decisions, carry-over, queue triage/claim/assign, approval, comments, re-run, re-parse) return `422`.
- `POST /api/bom/merge`: merges 2 to 20 ready BOMs of the same customer into a new BOM (requires `bom.import` within customer scope) with body `{ "sourceBomIds": ["..."], "versionLabel": "...", "projectId"?: "...", "notes"?: "...", "runMatching"?: true }`; returns `201` with `{ bomFileId, versionLabel, customerId, rowCount, sourceBomIds, matchingQueued }`. Cross-customer merges return `422`; out-of-scope sources return `404`.
- `POST /api/bom/{id}/split`: non-destructively copies selected rows into a new BOM (requires `bom.import` within customer scope) with body `{ "rowIds": ["..."], "versionLabel": "...", "projectId"?: "...", "notes"?: "...", "runMatching"?: true }`; returns `201` with `{ bomFileId, versionLabel, customerId, rowCount, sourceBomId, matchingQueued }`. The source BOM is untouched; rows not belonging to the source return `422`.

## Multi-level BOMs {#sub-bom}

A row of a BOM can reference another BOM of the same customer as a sub-assembly (the `subBom` field of `bom-rows`; set it in the BOM row form of the admin, or in the "Sub-BOMs" bar of the BOM detail page). When a quotation is built, the row that references a sub-BOM carries the rows of that sub-BOM, and its cost is rolled up from them; see [Quotations](/api/quotations).

- `POST /api/bom/{id}/sub-bom`: sets or removes the sub-BOM of one row of this BOM (requires `data.maintain` and the BOM within the customer scope) with body `{ "rowId": "...", "subBomId"?: "..." }`; omit `subBomId` or pass `null` to remove the reference. Returns `{ rowId, subBomId, previousSubBomId, changed }`. A row that does not belong to this BOM returns `404`; when the reference did not change, `changed` is `false` and nothing is audited.
- `GET /api/bom/{id}/sub-bom?kind=rows&q=<keyword>`: the keyword search behind the two drop-downs used to set a reference (requires `data.maintain` and the BOM within the customer scope). `kind=rows` searches all rows of this BOM: reference designator, customer part number, manufacturer part number and description containing the keyword (case-insensitive and literal, so `%` and `_` are not wildcards); when the keyword is a pure number the row with that line number comes first and the rest follow by line number. Returns `{ success, kind: "rows", keyword, limit, matched, rows: [{ id, rowNo, sheet, customerPartNumber, refdes, description, subBom: { id, versionLabel } | null }] }`. `kind=targets` searches the BOMs of the same customer (version label and project name; this BOM itself is left out, only BOMs the account can read are listed, most recently uploaded first) and returns `{ success, kind: "targets", keyword, limit, matched, options: [...] }`, where each option has the same shape as the options of the bar on the detail page (`id`, `versionLabel`, `projectName`, `parseStatus`, `rowCount`). At most `limit` (50) entries are returned and `matched` carries the total; without `q` the first entries in the default order are listed, and anything beyond 120 characters is ignored. A `kind` other than these two returns `422`; not signed in returns `401`, without the permission `403`, and out of scope and not found both return `404`.
- Checks made when a reference is set (`422`): the sub-BOM does not exist; the row references the BOM it belongs to; the sub-BOM belongs to another customer; the reference would form a cycle (expanding that sub-BOM leads back to the current BOM); nesting is deeper than 10 levels; this BOM is frozen, delivered or archived. The checks live in the `beforeChange` hook of the `bom-rows` collection, so they also apply when the field is changed through the Payload REST API or the admin form.
- A BOM that rows of other BOMs reference as a sub-BOM cannot be deleted (`422`; the reason gives the number of referencing rows). An import job whose BOM is referenced this way cannot be rolled back.

## Reuse rate of one BOM {#reuse}

`GET /api/bom/{id}/reuse`, needs "BOM: view" and access to the BOM's customer (an account restricted to a customer scope gets `403` for another customer's BOM).

```json
{ "success": true, "reuse": { "bomFileId": "…", "confirmedRows": 120, "reusedRows": 34, "reuseRate": 28.3 } }
```

The definition matches the one described under [Material Search](/user-guide/materials#reuse): the numerator counts the rows with a confirmed material that use a material "already used in another (customer, project name) combination before this BOM was first imported" (judged from the add events of the usage log, mock data included), the denominator is the number of rows with a confirmed material, and the percentage keeps one decimal place. When no row has a confirmed material, `reuseRate` is `null` and callers hide it. A missing BOM answers `404`, unauthenticated `401`. The number is the same one the "Reuse rate" metric on the BOM detail page shows.
## BOM soldering {#solder-api}

The workbench's BOM soldering pages run on their own group of endpoints (the same services and field names as the [open API](/api/open-api#solder) `/api/v1/solder/…`):

- `POST /api/solder/boards`: create a board. `multipart/form-data` with `placements` (pick-and-place files; one for the top side, optionally one for the bottom), optional `bom` (soldering BOM), `outline` (ASCII DXF outline), `ibomHtml` (an InteractiveHtmlBom export page — when given, the pick-and-place files are ignored), `title` and `customerId`; 10 MB per file and 20,000 reference designators in total. Parsing happens within the request and the response is `{ id }`. Requires "BOM soldering: upload & delete".
- `GET /api/solder/boards`: the board list (`page`), scoped by the role's data scope, newest first. Requires "BOM soldering: view".
- `GET /api/solder/boards/{id}`: board details (metadata, stats, the left table's BOM rows, one's own done references, parse warnings; the pcbdata itself is not included).
- `DELETE /api/solder/boards/{id}`: delete one's own board (roles with the "all" data scope are the exception); the progress under the board is deleted with it.
- `GET /api/solder/boards/{id}/pcbdata`: the viewer's view data (pcbdata JSON), not cached.
- `GET /api/solder/boards/{id}/progress` and `PUT /api/solder/boards/{id}/progress`: the current account's own soldering progress; PUT's `done` is an array of references that replaces the whole row, intersected with the board's reference list server-side. Progress is one's own work log — reading and writing both only need "BOM soldering: view".

## Permissions at a glance {#permissions}

| API | Auditor | User |
| --- | --- | --- |
| Upload, re-parse, export | ✗ | Limited to the customer scope |
| Read rows | ✗ | Limited to the customer scope |
| Download | ✓ | The uploader, or within the customer scope |

For the page-level description see [Uploading BOMs and Import Jobs](/user-guide/bom-import).
