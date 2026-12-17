---
title: Quotation API
description: Endpoints to create, reprice, issue and decide quotations, to export them, to poll a batch run, and how price lists, exchange rates and quotation terms are read and written through Payload REST
sidebar_position: 4.6
---

Quotations are written only by the services of the `quotation` module. Every action on the page maps to one endpoint below; permissions, data scope, state checks and audit all live in the services — the endpoints only parse the request and turn errors into readable messages in the request language. **Quotations cannot be created, edited or deleted through Payload REST.**

Every endpoint requires a login (401 otherwise). Requests that carry a cookie must come from a trusted origin (see [Authentication and origin checks](/api/auth)).

## Create a quotation {#create}

`POST /api/quotations`

Either a single BOM or a batch:

| Body | Meaning |
| --- | --- |
| `bomFileId` | Create a draft quotation for this BOM. If a draft exists it is returned as is (`created: false`) |
| `bomFileIds` | Create one draft per BOM; queued and processed by the Worker one by one. Up to 200 per request |
| `rateDate` | The rate date (`YYYY-MM-DD`), today when omitted. Single BOM only |
| `notes` | Free text, up to 2000 characters. Single BOM only |

```json
// single
{ "success": true, "quotationId": "…", "created": true }
// batch
{ "success": true, "runId": "…", "total": 3, "status": "queued" }
```

| Status | When |
| --- | --- |
| 403 | Without the **Quotations: create and price** permission; the reason names the permission |
| 404 | The BOM does not exist, or is outside the current account's customer scope |
| 422 | No BOM given, both parameters given, the BOM has not finished matching, or a currency needed on the rate date has no exchange rate (the reason names the currency and the date); a line of the BOM references a sub-BOM that cannot be quoted yet (not finished matching, not this customer's, references forming a cycle, more than 10 levels — the reason names the sub-BOM) |

Multi-level BOMs: when lines of the BOM reference sub-BOMs, the quotation covers every level at once — the items list every level parent first, and the cost of a line that references a sub-BOM is rolled up from the lines of that sub-BOM. How to use it: [Quoting multi-level BOMs](/user-guide/quotations#multi-level) in the user guide.

When the queue is unavailable (Redis or the Worker is down) a batch quotation is not rejected: the run record and the queued job are written in the same transaction and the endpoint answers as usual; the job that could not be handed over at that moment is delivered later by the Worker's periodic relay, and until a Worker is running the run stays queued. Creating a single quotation and repricing do not go through the queue.

## Read one quotation {#get}

`GET /api/quotations/{id}`

Returns the whole quotation document: header, totals, items (material, pricing result, price source, cost and selling price, savings suggestions of every line), the exchange-rate snapshot and the export history. 403 without the **Quotations: view** permission; 404 outside the scope or when missing.

```json
{
  "success": true,
  "quotation": {
    "id": "…", "quoteNo": "QT-2026-00042", "status": "draft",
    "customer": "…", "bomFile": "…", "currency": "CNY",
    "markupPct": 15, "taxRatePct": 13, "rateDate": "2026-11-30T00:00:00.000Z", "validUntil": null,
    "itemCount": 276, "openRows": 0, "noPriceCount": 26, "unmatchedCount": 0,
    "materialCost": 93170.5, "subtotal": 107145.6, "taxAmount": 13928.93, "totalAmount": 121074.53, "marginPct": 13.04,
    "summary": { "costByCategory": [], "costBySupplier": [], "costByCurrency": [], "potentialSavings": 412.8, "excludedCount": 9 },
    "items": [{ "lineNo": 1, "bomRow": "…", "refdes": "R101-R103", "qty": 9, "pricingStatus": "priced",
                "priceListCode": "SUP-LY-PASSIVE", "sourceCurrency": "CNY", "sourceUnitPrice": 0.0045, "tierQty": 1,
                "unitCost": 0.0045, "unitPrice": 0.0052, "costExtended": 0.04, "extendedPrice": 0.05,
                "flags": [], "alternatives": [], "substitutes": [] }],
    "exchangeRates": { "USD": { "rate": 7.1, "effectiveOn": "2026-11-30" } },
    "exportFile": "…", "exportHistory": [{ "file": "…", "audience": "internal", "exportedAt": "2026-11-30T08:00:00.000Z" }]
  }
}
```

`rateDate`, `validUntil` and `exchangeRates.*.effectiveOn` are date-only values: stored as midnight UTC, the first ten characters are the calendar day.

A quotation of a multi-level BOM has a few more fields on its items and totals:

- `items[]`: `level` (which level; 1 is a line of the BOM being quoted itself), `parentLine` (the line number of the parent; `null` on the top level), `totalQty` (how many one top-level BOM uses in total: the line's own quantity times the quantity of each level above) and `subBom` (the sub-BOM this line references; `null` when there is none). The items are ordered parent first, and `lineNo` is unique within the quotation.
- `itemCount` counts the lines of every level; `materialCost` adds the leaf lines of every level; `subtotal`, `noPriceCount` and `unmatchedCount` only look at the top level; `openRows` counts every level.
- `summary.costByLevel`: the number of lines and the material cost of each level (leaf lines only); `summary.levelCount` is the number of levels after expansion and `summary.subBomCount` the number of sub-BOMs in use (1 and 0 for a single-level BOM).

Quotations created before the upgrade are single-level: migration 52 fills their existing items in as top-level lines (`level` 1, `parentLine` and `subBom` empty) and sets `totalQty` to the line's own quantity. Pricing records are filled in the same way when they are read back.

## Reprice {#reprice}

`POST /api/quotations/{id}/reprice` with body `{ "rateDate"?: "YYYY-MM-DD" }`

Only a draft can be repriced: the whole quotation is recalculated from current prices and rates (or the given rate date). Needs **Quotations: create and price**. 422 when issued; 422 when a rate is missing.

Creating a quotation and every repricing keep a pricing record (see [Pricing records and comparing two pricing runs](#compare)); a repricing that fails keeps none.

## Pricing records and comparing two pricing runs {#compare}

`GET /api/quotations/{id}/revisions`

The pricing runs of this quotation, earliest first, without the line snapshots. One per calculation: creating the quotation is run 1 and every repricing adds one; a quotation created before pricing records existed gets its state at that moment backfilled as run 1 when it is first repriced (`origin` is `baseline`). Needs **Quotations: view**; 404 when outside the data scope or not found.

```json
{
  "success": true,
  "quotationId": "…",
  "revisions": [
    {
      "id": "…", "revisionNo": 1, "origin": "create",
      "pricedAt": "2026-12-13T01:17:21.163Z", "pricedBy": "…", "pricedByName": "zhang.san",
      "rateDate": "2026-12-13", "currency": "CNY", "markupPct": 15, "taxRatePct": 13,
      "totals": { "materialCost": 100, "subtotal": 115, "taxAmount": 14.95, "total": 129.95, "itemCount": 3, "noPriceCount": 2, "unmatchedCount": 0 }
    }
  ]
}
```

`GET /api/quotations/{id}/compare?from=1&to=2`

The line-by-line differences between two pricing runs. `from` and `to` are run numbers and must be positive integers (otherwise 422). With neither given it is the latest run against the one before it; with only one given, the other end is the latest run. Whichever way round they are given, the response always has the earlier run as `from` and the later one as `to`. Needs **Quotations: view**; 404 when outside the data scope or not found; 404 when that run does not exist; 422 when both ends are the same run or when the earlier end has no run before it. With fewer than two pricing runs there is no error: `from`, `to` and `diff` are `null`.

```json
{
  "success": true,
  "quotationId": "…",
  "revisions": [ { "id": "…", "revisionNo": 1, "origin": "create" } ],
  "from": { "revisionNo": 1, "origin": "create" },
  "to": { "revisionNo": 2, "origin": "reprice" },
  "diff": {
    "comparable": true,
    "before": { "revisionNo": 1 },
    "after": { "revisionNo": 2 },
    "rows": [
      {
        "key": "… (the id of the BOM row)", "lineNo": 1, "kind": "changed",
        "changes": ["status", "source", "cost", "price", "amount"],
        "before": { "lineNo": 1, "qty": 10, "pricingStatus": "priced", "priceListCode": "SUP", "unitCost": 10, "unitPrice": 11.5, "costExtended": 100, "extendedPrice": 115 },
        "after": { "lineNo": 1, "qty": 10, "pricingStatus": "customer_priced", "priceListCode": "CUS", "unitCost": 9.6, "unitPrice": 9.6, "costExtended": 96, "extendedPrice": 96 },
        "amountDelta": -1900, "costDelta": -400
      }
    ],
    "summary": {
      "unchanged": 0, "changed": 3, "added": 0, "removed": 0,
      "materialChanged": 0, "qtyChanged": 0, "statusChanged": 3, "sourceChanged": 1, "priceChanged": 1, "costChanged": 1,
      "statusMoves": [ { "from": "no_price", "to": "priced", "count": 2 }, { "from": "priced", "to": "customer_priced", "count": 1 } ],
      "priced": 2, "unpriced": 0,
      "materialCost": { "before": 100, "after": 152, "delta": 5200 },
      "subtotal": { "before": 115, "after": 160.4, "delta": 4540 },
      "taxAmount": { "before": 14.95, "after": 20.85, "delta": 590 },
      "total": { "before": 129.95, "after": 181.25, "delta": 5130 },
      "rowSum": 4540, "balanced": true
    }
  }
}
```

- `rows` are paired by BOM row (`key` is the id of the BOM row). `kind` is `unchanged`, `changed`, `added` (in the later run only) or `removed` (in the earlier run only); `changes` lists what changed: `material`, `qty`, `status`, `source`, `cost`, `price`, `amount`. A line going from "no price" to priced (or the other way) only records `status`: its price, cost, amount and price source appear from nothing, which does not count as a change.
- The differences (`amountDelta`, `costDelta` and the `delta` of each total) are the later run minus the earlier one, **integers in cents** (115 yuan is 11500); a side without an amount counts as 0.
- `balanced` is a check: the difference of the subtotal equals the sum of the line differences (`rowSum`). When the two runs use different currencies, `comparable` is `false`, every difference is `null` and no check is made.
- `lineNo` is the position of the line in the quotation, not the row number in the BOM: when some lines drop out of the quotation, the following lines move up.
- Multi-level BOMs: lines inside a sub-BOM are paired by "BOM row plus the rows above it", and `key` is that chain joined with slashes (`<BOM row of the sub-assembly line>/<BOM row of this line>`; the same BOM row under several sub-assemblies is paired separately each time). The rows on both ends carry `level`, `parentLine` and `subBom`, and `qty` is the total qty. A line whose referenced sub-BOM changed (or was removed) is recorded as `subBom`, counted in the summary as `subBomChanged`; the lines below it count as `added` and `removed` as a whole. `rowSum` and `balanced` only cover the top level.

## Issue {#issue}

`POST /api/quotations/{id}/issue` with body `{ "allowUnpriced"?: true }`

Draft → issued. Needs **Quotations: issue**.

| Status | When |
| --- | --- |
| 422 | Only a draft can be issued; matched or unmatched lines remain (the reason says how many) |
| 409 | Lines without a price: add prices and reprice, or pass `allowUnpriced: true` to confirm issuing with them |

```json
{ "success": true, "quotationId": "…", "status": "issued", "validUntil": "2026-12-30" }
```

## Decision {#status}

`POST /api/quotations/{id}/status` with body `{ "status": "accepted" | "rejected" | "voided" }`

Accept and reject only from issued; cancel from draft or issued; once decided nothing changes any more (422 otherwise). Needs **Quotations: issue**.

## Export {#export}

`POST /api/quotations/{id}/export` with body `{ "audience": "internal" | "customer", "format"?: "xlsx" | "pdf", "locale"?: "zh" | "en" | "ja" | "fr" | "de" | "ko", "compare"?: { "from": 1, "to": 2 } }`

Queued; the Worker produces the file: with `format` `xlsx` (the default) an Excel workbook (the internal version with cost and margin, the customer version with selling prices only), with `pdf` the customer version as a PDF (same content as the Excel customer version; the PDF exists for the customer version only — any other `audience` is a 422). `locale` defaults to the interface language and controls the filename, sheet names, headers and, in the PDF, the numbers and dates. The file is written back to the quotation's `exportFile` (the latest) and `exportHistory` (every export, each recording `format` and `exportLocale`). Needs **Quotations: view**. When the queue is unavailable the response is `503` with `code: "queue_unavailable"` in the body, and that export was not started.

`compare` exports the line-by-line differences between two pricing runs (two sheets, "Summary" and "Lines"); `from` and `to` are run numbers. The differences contain cost, so only the internal Excel workbook exists: 422 when `audience` is not `internal` or `format` is not `xlsx`; 422 when both ends are the same run. The file is written back to `exportFile` and `exportHistory` as well, and that entry carries `compareFrom` and `compareTo` (exports that are not differences do not have them).

For a multi-level BOM the customer versions (Excel and PDF) list the top level only, where the line number is the item's own number; the internal Excel lists every level, lines inside a sub-BOM use hierarchical numbers (`4.1`, `4.2`), and the comment of a line that references a sub-BOM says `Sub-BOM: <version label>` (`子 BOM：<版本标识>` in a Chinese export). In exported differences the line sheet uses the same numbers and the summary has one more row, the number of lines whose sub-BOM changed. Exports of a single-level BOM are unchanged.

```json
{ "success": true, "status": "queued", "exportJobId": "quote-export-…-1730246400000" }
```

`GET /api/quotations/{id}/export/status?jobId=…` returns the state of that export job. The job id embeds the quotation id, so only exports of that quotation can be queried, and only by someone allowed to view the quotation.

```json
{ "success": true, "exportJobId": "…", "state": "completed", "failedReason": null, "result": { "storedFileId": "…", "filename": "QT-2026-00042-quotation-internal.xlsx" }, "finishedOn": 1730246400000 }
```

When the job fails, `failedReason` is the reason, returned in the request's language (the same rule as error messages, see the [API overview](/api/overview#contract)); an error text without a registered translation is returned as is. For example, when the deployment lacks the fonts used to generate PDFs, the field holds the sentence saying that the font files cannot be read and that the deployment must include the `assets/fonts` directory, and the action bar of the quotation detail page shows that same sentence.

The file itself comes from the file download endpoint: `GET /api/stored-files/{id}/download`. For a quotation export, anyone with the **Quotations: view** permission whose customer scope covers the quotation may download (**Files: view** and the uploader work as usual); otherwise 403.

## Batch run progress {#run}

`GET /api/quotation-runs/{id}`

Polled by the batch panel. Needs **Quotations: create and price**; 404 when missing (or not allowed).

```json
{
  "success": true,
  "run": {
    "id": "…", "status": "completed", "total": 3, "done": 3, "failed": 1,
    "results": [
      { "bomFileId": "…", "quotationId": "…", "created": true },
      { "bomFileId": "…", "error": "This BOM has not finished matching and cannot be quoted." }
    ],
    "errorMessage": null, "startedAt": "…", "finishedAt": "…"
  }
}
```

The triggering account's permissions are checked again for every BOM while processing: if they were revoked after the run started, that BOM is recorded as failed and no quotation is created.

## Price lists, exchange rates and quotation terms {#price-data}

These four collections go through Payload REST (`/api/price-lists`, `/api/price-items`, `/api/exchange-rates`, `/api/quotation-profiles`); reading and writing follow the permissions:

| Collection | Read | Write |
| --- | --- | --- |
| Price lists, price items, exchange rates | Prices: view | Prices: edit |
| Quotation terms | Quotations: view | Prices: edit |

Date-only fields (effective from, effective to, rate date) accept `YYYY-MM-DD`; the server stores them as midnight UTC. Quotations (the Payload collection that shares the path `/api/quotations`), pricing records (`/api/quotation-revisions`, one append-only snapshot per calculation) and batch runs are read-only there: the first two need **Quotations: view** and follow the data scope, the last needs **Quotations: create and price**.
