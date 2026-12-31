---
title: Delivery and report APIs
description: The delivery ledger and creating delivery packages (including the four-eyes approval gate), the operations statistics report, the truth-table check, and how scheduled reports are configured and run by hand — parameters, responses, permissions and status codes
sidebar_position: 8.5
---

The "Deliveries" and "Reports" pages of the workbench run on the endpoints below. All of them use the login session (for scripts see [Authentication endpoints](/api/auth#api-clients)) and take JSON bodies. The same capabilities also exist in the open API (`/api/v1/deliveries`, `/api/v1/reports/analytics`, see the [Open API usage specification](/api/open-api#deliveries)) for external systems.

## Delivery ledger {#list-deliveries}

`GET /api/deliveries?customerId=…&bomFileId=…&limit=50`, needs "BOM: view". Newest delivery first; `limit` defaults to 50, at most 200.

```json
{ "success": true, "records": [{ "id": "…", "deliveryNo": "DLV-20261205-A1B2C3", "bomFile": { "…": "…" }, "customer": { "…": "…" }, "packageFile": { "…": "…" }, "status": "delivered", "summary": { "…": "…" }, "recipient": "Purchasing", "deliveredAt": "…" }], "total": 12 }
```

`records` are delivery records (the `delivery-records` collection): delivery number, BOM, customer, project, export template, package file, status (`generated` / `delivered`), summary, who handled it, recipient, notes and the times; linked objects are expanded one level. When `customerId` is given it has to lie inside your own customer scope (otherwise `403`).

## Creating a delivery package {#create-delivery}

`POST /api/deliveries`, needs "BOM: export". Returns `201`.

```json
{ "bomFileId": "…", "templateId": null, "recipient": "Purchasing", "notes": "First batch of V4", "markDelivered": true }
```

| Field | Meaning |
| --- | --- |
| `bomFileId` | Required |
| `templateId` | The export template. When given it has to exist, be enabled and belong to that customer or be global (otherwise `404` / `422`); `legacy` stands for the traditional 30 columns of the system; when omitted it is resolved as "template preferred by the customer → default template of the customer → global default template → the system's 30 columns" |
| `recipient` | Recipient, at most 200 characters |
| `notes` | Notes, at most 1000 characters |
| `markDelivered` | With `true` the delivery record is "delivered", otherwise "generated". It only affects the delivery record and does not change the status of the BOM itself |
| `locale` | Optional export language (`zh` / `en` / `ja` / `fr` / `de` / `ko`); omitted uses the interface language of the request for sheet names, headers, filename and status labels |

```json
{ "success": true, "deliveryRecordId": "…", "deliveryNo": "DLV-20261205-A1B2C3", "packageFileId": "…", "filename": "DLV-20261205-A1B2C3-MAINBOARD-V4-delivery.xlsx", "summary": { "totalRows": 1200, "matchedRows": 1100, "unmatchedRows": 100, "reviewedRows": 300, "matchRatePct": 91.7, "templateName": "…", "ruleVersionCode": "…", "confidenceCounts": { "high": 0, "medium": 0, "low": 0 }, "unmatchedReasons": [] } }
```

The delivery package is one Excel workbook with three sheets: **delivery result** (the delivered material, confidence grade, manual decision and review remarks of every row), **match quality report** (rule version, total rows, match rate, confidence grades, each unmatched reason) and **list of unmatched items to add to the library**. The file is written to object storage and registered in the file library; the delivery record, the audit entry `create_delivery_package` and the outbound event `delivery.created` are written in the same transaction.

The gate is shared with the standard export: **when the customer has "second-person approval before delivery" switched on and this BOM has not passed the approval, the response is `403`** — a delivery package cannot be used to get around the approval. A BOM that does not exist is `404`, one outside your customer scope `403`. The file is downloaded through `GET /api/stored-files/{id}/download`, which checks the permission by file type; when the customer requires an approval, conversion results that have not passed it are also stopped at this step.

## Operations statistics report {#analytics}

`GET /api/reports/analytics?windowDays=30&customerId=…`, needs "BOM: view". `windowDays` defaults to 30, from 1 to 365.

```json
{
  "success": true,
  "report": {
    "windowDays": 30,
    "generatedAt": "…",
    "operations": { "totalBoms": 0, "completedBoms": 0, "deliveredBoms": 0, "totalRows": 0, "averageMatchRatePct": 0, "averageCycleHours": null, "slaOnTimeRatePct": null, "dailyTrend": [] },
    "quality": { "confidenceBreakdown": { "high": 0, "medium": 0, "low": 0 }, "unmatchedReasons": [], "manualOverrideCount": 0, "totalReviewedRows": 0, "manualOverrideRatePct": 0, "topUnmatchedItems": [] },
    "reviewers": []
  }
}
```

| Block | Content |
| --- | --- |
| `operations` | Number of BOMs, completed, delivered, total rows, average match rate, average review cycle (hours), on-time rate against the deadline, day-by-day trend |
| `quality` | Confidence grades, counts of unmatched reasons, number and share of manual overrides (manual bindings and rejections), the most frequent unmatched characteristics (suggestions for the library) |
| `reviewers` | For each reviewer: rows reviewed, confirmed / manually bound / rejected, overturned and the overturn rate |

Only the data inside your own customer scope is counted; an account without any customer permission gets an all-zero report. `dailyTrend` is grouped by UTC date.

`GET /api/reports/quality-export?kind=trend|replenishment|by-customer|by-rule-version&windowDays=30&customerId=…` requires `bom.read` — exports the same report data as the quality tab as CSV. `kind=trend` is the daily matching quality trend (date, BOMs, rows, matched / confirmed rows, needs review rows, manual overrides, match rate; grouped by BOM creation day in UTC); `kind=replenishment` is the restocking suggestions (part number / signature, sample description, sample package, occurrences, BOM count, main unmatched reason, last seen); `kind=by-customer` / `by-rule-version` is the matching quality broken down by customer / rule version (name, BOMs, rows, matched / confirmed rows, match rate; the rule version is the one referenced by each BOM's latest completed matching run, since v2.41.0). UTF-8 with BOM; headers follow the request's UI language (cookie `autobom-locale`).

## Truth-table check {#truth-check}

`GET /api/reports/truth-check?customerId=…&bomFileId=…&kind=…&page=1&limit=50`, needs "BOM: view". It checks matching results against the truth table (the rules are described in [Matching engine](/dev/matching-engine#truth-check)): one customer at a time, each BOM (archived ones excluded) using its latest completed match run, and it lists the rows whose refdes hits the truth table while the top candidate does not agree with what the truth record says. There is no open API version.

| Parameter | Meaning |
| --- | --- |
| `customerId` | Which customer to check. Left out, the first customer the account can reach is used (sorted by name); a customer outside your scope returns `403` |
| `bomFileId` | Check only this BOM. If it does not belong to the customer, or has no completed match yet, all BOMs are checked instead |
| `kind` | Show only one kind of mismatch: `expected_mismatch` (top pick is not the expected material), `category_conflict` (category conflict), `no_candidate` (no candidate); left out, all three are listed |
| `page` / `limit` | Paging. `limit` defaults to 50, at most 200 |

```json
{
  "success": true,
  "report": {
    "customerId": "…",
    "customerName": "…",
    "bomFileId": null,
    "versionLabel": null,
    "kind": "",
    "generatedAt": "…",
    "bomsChecked": 12,
    "limitReached": false,
    "truthTruncated": false,
    "hits": 462,
    "expected": 430,
    "withCategory": 430,
    "withExpectedMaterial": 0,
    "uncheckable": 32,
    "consistent": 380,
    "uncertain": 0,
    "counts": { "expected_mismatch": 0, "category_conflict": 13, "no_candidate": 37 },
    "totalRows": 50,
    "page": 1,
    "limit": 50,
    "totalPages": 1,
    "customers": [{ "id": "…", "name": "…", "truthRecords": 31 }],
    "boms": [{ "id": "…", "versionLabel": "…", "rowCount": 120 }],
    "rows": [
      {
        "bomFileId": "…",
        "bomRowId": "…",
        "versionLabel": "…",
        "rowNo": 19,
        "refdes": "J1, J2",
        "description": "…",
        "truthCategory": "jumper wire",
        "expectedMaterial": null,
        "top": null,
        "kind": "no_candidate"
      }
    ]
  }
}
```

The numbers above are a made-up example. `hits` is the number of rows hit by the truth table (the refdes matches); `expected` is the number of those whose truth record has a category or an expected material and can therefore be checked; the difference is the number of rows that were hit but cannot be checked (`uncheckable`). `consistent` (agreeing rows), `uncertain` (the top candidate's material has no category in the library, so it cannot be checked) and the three kinds inside `counts` add up to `expected`. `totalRows` is the total number of mismatching rows; it follows `kind` and does not depend on paging. `rows` is the current page, ordered by BOM (most recently matched first), then by severity (top pick is not the expected material, category conflict, no candidate), then by row number. `top` is the top candidate's material, category, source and score, or `null` when the row has no candidate; to open the row in the BOM detail page use `/bom/{bomFileId}?row={bomRowId}`.

`customers` lists the customers the account can reach that have truth records which can be checked, with the number of such records; `boms` lists the BOMs of the chosen customer that have match results. At most the 100 most recently matched BOMs (20,000 rows) are checked at a time; the rest are skipped and `limitReached` is `true`. For a customer with more than 1,000 truth records only the first 1,000 are checked (the same cap as in matching) and `truthTruncated` is `true`. When there is no customer to choose, everything else is zero.

## Scheduled reports {#scheduled-reports}

Statistics reports sent out on a schedule: email to the recipients, optionally pushed to the IM channel at the same time.

### Configuration {#scheduled-config}

| Endpoint | Description |
| --- | --- |
| `GET /api/reports/scheduled` | The latest 100 configurations: `{ schedules, total }` |
| `POST /api/reports/scheduled` | Creates one, returns `201` |

```json
{ "name": "Weekly operations report, Mondays", "reportType": "comprehensive", "cronExpression": "0 9 * * 1", "windowDays": 30, "customer": null, "recipients": ["ops@example.com"], "notifyIm": false }
```

| Field | Meaning |
| --- | --- |
| `name` | At most 120 characters |
| `reportType` | `operations` / `quality` / `reviewers` / `comprehensive` (the default). Today it is only a classification in the configuration: **what is sent is always the complete comprehensive report**, not trimmed by this field |
| `cronExpression` | A cron expression with five fields, default `0 9 * * 1` (Mondays at 09:00, in the time zone of the server running the worker) |
| `windowDays` | Statistics window, default 30, from 1 to 365 |
| `customer` | Count this customer only; empty means all |
| `recipients` | The list of email recipients |
| `notifyIm` | With `true` the report is also pushed to the IM channel (IM notifications also have to be switched on in the system settings) |

Both endpoints need the "Open the admin panel" permission point. On creation the request's interface language is saved into the configuration's `locale` field (used for the email and IM summary; changeable later in the admin panel). Creating, changing and deleting configurations is audited.

### Running by hand {#scheduled-run}

`POST /api/reports/scheduled/{id}/run`, needs "Open the admin panel". Runs once and sends right away instead of waiting for the schedule.

```json
{ "success": true, "report": { "…": "…" }, "runSummary": { "executedAt": "…", "windowDays": 30, "totalBoms": 12, "averageMatchRatePct": 90.2, "emailsSent": 2, "imSent": 0 } }
```

A configuration that does not exist is `404`. After the run the "last run at" time and the summary are written back to the configuration, and the audit entry `run_scheduled_report` is written. A failed email does not fail the run: `emailsSent` is the number of recipients an attempt was made for; whether it went out has to be checked in the log of the email provider (while the provider is still mock nothing really leaves, see [Email and SMS](/deploy/messaging)).

Running when due is the worker's job: every minute it checks the enabled configurations and evaluates the cron expression, and nothing is sent twice within the same minute; it counts as the system itself (not limited by the customer scope of some account). **Start only the app without the worker and scheduled reports are never sent.**

## Status codes at a glance {#status-codes}

| Status | When |
| --- | --- |
| `401` | Not signed in |
| `403` | Permission point missing; customer outside your scope; four-eyes approval not passed (creating a delivery package) |
| `404` | BOM, customer or scheduled report configuration does not exist |
| `422` | Input validation failed (fields, lengths, cron expression, email format); the referenced export template is not usable |
