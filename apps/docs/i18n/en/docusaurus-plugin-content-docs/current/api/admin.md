---
title: Administration and system APIs
description: "User management (including viewing and revoking the sessions of another account), background data import, retrying and rolling back import jobs, creating customers, export job status, the queue monitor and resending the job outbox, data maintenance, system diagnostics, looking up a request error by tracking ID, the health check, metrics and public API keys"
sidebar_position: 8
---

This page covers the "administrative" endpoints shared by the workbench and the admin panel. Open API keys, outbound webhooks and external system connections are described in full in [Public API v1 and enterprise integrations](/api/integrations) (sections 1 and 6); only the three key endpoints are listed here. Material master data (categories, manufacturers, change requests, merges) is in [Materials and material governance APIs](/api/materials).

## User management {#users}

Accounts holding the "Users: manage" permission point (among the preset roles, only the System Administrator). The APIs run with the acting user and do not bypass access control: which role may be assigned and whether an account may be touched is decided by the hooks of the users collection, the same rules as the admin form — nobody may assign a role whose permissions or data scope exceed their own; only a System Administrator may assign the System Administrator role or change the account of a System Administrator.

### Creating a user {#create-user}

`POST /api/admin/users`

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `email` | string | Yes | A valid email address |
| `password` | string | Yes | At least 8 characters |
| `role` | string | No | The code of a role (the presets are `admin`, `engineer`, `user` and `auditor`; roles created in the admin panel work too). Defaults to `user`. The database stores the ID of the role record; this API takes the code |
| `accessibleCustomerIds` | string[] | No | Customer scope. Defaults to empty |
| `username` | string | No | |
| `phone` | string | No | A mainland China mobile number. Must be unique |

Returns `{ "success": true, "userId": "…" }`.

### Editing a user {#update-user}

`PATCH /api/admin/users/{id}` (all of the following fields are optional)

| Field | Description |
| --- | --- |
| `status` | `active`, `pending_verification`, `disabled` or `locked` |
| `role` | The code of a role |
| `phone` | Mobile number. Passing an empty string clears it |
| `accessibleCustomerIds` | Customer scope |

Returns `{ "success": true, "userId": "…" }`. Every change is audited (`admin_create_user`, `admin_update_user`), one record per operation; the snapshots contain neither passwords nor tokens, and the role is recorded as its code.

Status codes of the two APIs:

| Status code | Reason |
| --- | --- |
| `401` | Not signed in |
| `403` | The "Users: manage" point is missing; the System Administrator role was to be assigned; the account of a system administrator was to be changed |
| `422` | Email or phone number already in use; role not found; a role with permissions or a data scope beyond your own was to be assigned; editing your own account through this API (to avoid locking yourself out); no updatable field |
| `404` | User not found (editing only) |

A refusal for a missing permission names the point ("当前账号没有「用户：管理」权限。") and is answered in the request language.

An account that holds the "Users: manage" permission point can also view and revoke the sessions of other accounts: `GET /api/admin/users/{id}/sessions` and `DELETE /api/admin/users/{id}/sessions`. Parameters and responses are in [Authentication APIs · Sessions](/api/auth#sessions).

:::note Why there is no API for deleting users
An account that has business records cannot be deleted at the data layer; it can only be disabled. Otherwise "who confirmed this row" would be lost. To deactivate an account, set `status` to `disabled`.
:::

## Background data import {#imports}

`POST /api/admin/imports` (`multipart/form-data`; requires the "Data import" permission point — among the preset roles the System Administrator and the Material Engineer hold it. Price data imports also require the "Prices: edit" permission point)

| Field | Description |
| --- | --- |
| `jobType` | `rule_import`, `material_import`, `truth_import` or `price_import` |
| `file` | Rule imports accept `.json` only. The other types accept `.xlsx` and `.xlsm`. Maximum size 200 MB |
| `materialLibraryId` | Optional for a material import (`jobType=material_import`): which material library to import into; the system library when omitted. The account must be able to use that library |

Target library and permissions of a material import (see [My material libraries](/api/materials#libraries)): an account with "Material libraries: manage own" but without "Data import" can still start a material import, but the target must be its own private library — pointing at the system library or somebody else's returns `403`. Importing into a private library keeps the material codes of the workbook as they are; they are not renumbered into AB codes (the system library keeps renumbering).

```json
{ "success": true, "importJobId": "…", "storedFileId": "…", "status": "queued", "duplicate": false }
```

The ID of the queue job is built from the import type and the file hash, so submitting the same file again while it is still retained in the queue executes it only once: while the earlier queue job still exists, no new job record is created and that earlier job is returned (`duplicate: true`, with its current state in `status`).

How to fill in the workbook for a price data import and how to read the result is described in [Quotations (cost and quoting)](/user-guide/quotations#import).

### Downloading an import template {#import-template}

`GET /api/admin/imports/template?type=price_import` (requires the "Data import" permission point)

Returns an `.xlsx` attachment generated on the fly from the headers and example rows the importer recognises (three sheets — price lists, price items, exchange rates — plus a notes sheet; the example rows are made up and must be deleted before importing). The template carries no business data, so "Prices: edit" is not required for it. Only the price data import has a template today; other types get a `404`.

| Status code | Reason |
| --- | --- |
| `401` | Not logged in |
| `403` | The "Data import" permission point is missing |
| `404` | This import type has no template |

## Retrying an import job {#retry}

`POST /api/import-jobs/{id}/retry` (no request body; requires the "Import jobs: retry" permission point — among the preset roles the System Administrator and the Material Engineer hold it)

Only jobs whose status is **failed** or **cancelled** can be retried. The retry reuses the source file and all parameters of the original job (customer, import profile, arrangement, match mode), and it cleans up the half-finished data left behind by the previous attempt before it starts, so it is safe to call repeatedly.

```json
{ "success": true, "status": "queued" }
```

A retry increases the `retryCount` of the job by one and writes a `retry_import` audit entry.

| Status code | Reason |
| --- | --- |
| `403` | The "Import jobs: retry" permission point is missing, the job belongs to a customer outside the account's data scope, or a price data import is retried without the "Prices: edit" permission point |
| `404` | Import job not found |
| `422` | The job is neither failed nor cancelled, or it has no source file |

## Rolling back an import job {#rollback}

`POST /api/import-jobs/{id}/rollback` (no request body; requires the "Import jobs: rollback" permission point — among the preset roles the System Administrator and the Material Engineer hold it)

Undoes the data an import produced. Which jobs can be rolled back, and what a rollback deletes:

| Job | Can be rolled back when | A rollback deletes |
| --- | --- | --- |
| BOM conversion (including re-parse) | The job has completed and the BOM it created has no manual reviews yet | The BOM created by this import with all of its rows, matching runs, candidates and the conversion result file; the source file and the staging records are kept |
| Rule import | The import created a draft rule version and that version is still a draft | That rule version with all rules in it |
| Truth table and material library imports | Never: they update existing records by business key, and no snapshot of the previous state exists | — |

The rollback runs in the queue; the API accepts it and returns "rolling back" at once. While it runs, `rollbackStatus` on `GET /api/import-jobs/{id}` goes from `rolling_back` to `rolled_back`; on failure it is `failed`, with the reason in `rollbackError`. The work runs inside one database transaction: when it fails, nothing is deleted, and it can be requested again once the cause is dealt with. One `rollback_import` audit entry is written when the rollback is accepted and one when it completes.

```json
{ "success": true, "status": "rolling_back" }
```

| Status code | Reason |
| --- | --- |
| `401` | Not signed in |
| `403` | The "Import jobs: rollback" permission point is missing, or the job belongs to a customer outside the account's data scope |
| `404` | Import job not found |
| `422` | The job cannot be rolled back: unsupported type, not completed, already rolling back, already rolled back, the BOM already has manual reviews (the reason gives the count), the rule version has been published or archived, or the data it created no longer exists |

Job records cannot be edited through the admin panel or Payload REST (`PATCH /api/import-jobs/{id}` answers 403): status, statistics, retry and rollback fields are written only by the upload, retry and rollback entry points.

## Creating a customer {#customers}

`POST /api/customers` (requires the "Customers: edit" permission point; Payload REST. "The name must be unique" and "the code is generated" live in the hooks of the customers collection)

| Field | Type | Description |
| --- | --- | --- |
| `name` | string | Customer name. Required, at most 120 characters, unique (case-insensitive) |
| `code` | string | Customer code, may be left empty: a purely English name is used in upper case; a Chinese name gets a generated code of the form `CUST-XXXX` |
| `aliases` | array | Other names for the customer, each one `{ "value": "…" }` |
| `notes` | string | Notes |

```json
{ "message": "…", "doc": { "id": "…", "name": "示例电器", "code": "CUST-0042" } }
```

The `name` in the example is sample data ("Example Appliances"). When the name already exists the API returns `422`; when the code clashes with another customer it returns `400`. The reason is in `errors[].message`. Reading, updating and deleting customers is Payload REST as well.

## Material search suggestions {#material-search}

`GET /api/materials/search?q=<keyword>` (logged in)

Matches by substring against the material code, the normalized name and the manufacturer PN, and returns at most 10 results for the input suggestions of manual binding. Parameters and responses are in [Materials and material governance APIs · Search suggestions](/api/materials#search); categories, manufacturers, change requests and merges are on that page too.

## Export job status {#exports}

`GET /api/exports/{exportJobId}` (requires the "Export jobs: view" permission point). See [BOM conversion APIs](/api/bom#export-status).

## Queue monitor {#queues}

`GET /api/admin/queues` (requires the "Open the admin panel" and "Import jobs: view" permission points)

```json
{
  "success": true,
  "monitor": {
    "available": true,
    "activeBomLocks": 0,
    "outbox": { "pending": 0, "failed": 0, "dispatchedLast24h": 12 },
    "queues": [
      {
        "name": "import-queue",
        "waiting": 0,
        "active": 0,
        "completed": 12,
        "failed": 1,
        "delayed": 0,
        "paused": 0,
        "recentFailed": [
          {
            "id": "bom-import-…",
            "name": "bom-import",
            "queue": "import-queue",
            "state": "failed",
            "attemptsMade": 3,
            "timestamp": "2026-12-03T02:00:00.000Z",
            "failedReason": "…",
            "stacktrace": "…",
            "dataSummary": { "importJobId": "…", "bomFileId": "…" }
          }
        ],
        "recentActive": []
      }
    ]
  }
}
```

Waiting, active, completed, failed, delayed and paused counts for each of the six queues (`import-queue`, `matching-queue`, `export-queue`, `notification-queue`, `quotation-queue`, `maintenance-queue`), plus up to 15 recently failed jobs (newest first) and 10 active jobs. Job data only carries the few displayable fields (job ID, BOM, customer and so on), never the whole payload. `outbox` holds the three numbers of the job outbox: pending dispatch, dispatch failed and dispatched in the last 24 hours. When Redis is unreachable `available` is `false` and `error` says why.

### Retrying or removing a job {#queue-actions}

`POST /api/admin/queues` — three actions, each with its own permission point:

| `action` | Also pass | Permission point | What it does |
| --- | --- | --- | --- |
| `retry` | `queue`, `jobId` | Import jobs: retry | Puts one failed job back into the queue |
| `remove` | `queue`, `jobId` | Data: maintain | Removes one job from the queue |
| `flush_outbox` | nothing | Open the admin panel + Import jobs: retry | Resets up to 100 dispatch-failed records of the job outbox to pending and dispatches them again right away |

```json
{ "success": true, "queue": "import-queue", "jobId": "…", "action": "retry" }
{ "success": true, "ok": true, "action": "flush_outbox", "reset": 3, "dispatched": 3, "failed": 0 }
```

`reset` is how many records were reset this time, `dispatched` how many were dispatched successfully and `failed` how many still fail.

| Status | Reason |
| --- | --- |
| `401` | Not signed in |
| `403` | Missing "Open the admin panel", or missing the permission point of the action; the reason names the permission point |
| `404` | The job does not exist or has already been cleaned up |
| `422` | Unknown queue, missing job ID, unknown `action`; retrying a job that is not failed; removing an active job |

Each operation writes one audit entry: `retry_queue_job`, `remove_queue_job` or `flush_job_outbox`.

## Data maintenance {#maintenance}

Both endpoints need the "Data: maintain" permission point (among the built-in roles: System Administrator and Material Engineer). The data maintenance page in the admin panel (`/admin/maintenance`) uses them. The scan, the sweep and the prune themselves run in the worker; the endpoints only accept the request.

### Read the reconciliation result and the runs {#read-maintenance}

`GET /api/admin/maintenance`

Returns `{ "success": true, "desk": { … } }`. The `desk` object:

| Field | Description |
| --- | --- |
| `storage` | The current storage location: `{ "backend": "s3" \| "local", "bucket": "…" }` |
| `settings` | The settings in effect: `orphanObjectGraceDays`, `autoReclaimOrphanObjects`, `jobOutboxRetentionDays`, `webhookDeliveryRetentionDays` |
| `active` | Queued and running runs `{ "queued", "running" }` (the page refreshes itself while either is above zero) |
| `lastStorage` | The most recent run that carries a reconciliation result: `{ "runId", "kind", "origin", "finishedAt", "scan", "sweep" }`. `scan` is the reconciliation report; `sweep` is the outcome of that run's sweep (`null` for a scan-only run). `null` until the first run |
| `lastRetention` | The most recent retention run `{ "runId", "finishedAt", "report" }`; `null` until the first one |
| `retentionCandidates` | How many rows of each kind of run log are prunable right now: `{ "jobOutbox", "webhookDeliveries", "maintenanceRuns", "requestErrors" }` |
| `samples` | Samples of the most recent reconciliation: the 20 largest orphan objects, the records whose object is missing, the size mismatches, and the keys reclaimed most recently |
| `runs` | The 30 most recent runs (`id`, `kind`, `origin`, `status`, `requestedBy`, `startedAt`, `finishedAt`, `summary`, `samples`, `error`, `createdAt`) |

An excerpt of the `scan` report:

```json
{
  "backend": "s3", "bucket": "autobom", "scannedAt": "2026-12-05T03:30:02.000Z",
  "truncated": false, "maxObjects": 200000,
  "objects": 1272, "objectBytes": 68157440, "records": 310, "recordBytes": 23068672, "otherBucketRecords": 0,
  "orphanObjects": 962, "orphanBytes": 45088768, "graceDays": 7,
  "reclaimableObjects": 955, "reclaimableBytes": 44700000,
  "missingObjects": 0, "sizeMismatch": 0,
  "byType": [{ "type": "export", "objects": 800, "bytes": 50000000, "orphanObjects": 600, "orphanBytes": 30000000 }]
}
```

`truncated` being `true` means there are more than `maxObjects` objects and this run checked only the first `maxObjects` of them. `otherBucketRecords` counts registry records that live in another storage location; they take no part in the reconciliation.

### Start a run {#run-maintenance}

`POST /api/admin/maintenance/runs`

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `kind` | string | Yes | `storage_scan` (scan only), `storage_sweep` (reconcile and reclaim orphan objects past the grace period) or `retention` (prune run logs by retention) |
| `confirm` | boolean | Required for a sweep | Reclaiming cannot be undone: with `kind` = `storage_sweep` the request must carry `confirm: true` |

```json
{ "runId": "…", "status": "queued" }
```

| Status | Reason |
| --- | --- |
| `202` | Accepted: one "queued" maintenance run was created and the worker will execute it |
| `401` | Not signed in |
| `403` | Missing the "Data: maintain" permission point |
| `422` | `kind` is not one of the three; a sweep without `confirm: true` (`code` is `confirm_required`) |

Follow progress by `runId` in the `runs` array of `GET /api/admin/maintenance` (`queued` → `running` → `completed` / `failed`). A given run is executed at most once. A failed run is not retried automatically; start a new one once the cause is handled.

### Maintenance runs {#maintenance-runs}

Every run appends one `maintenance-runs` record (kind, origin, status, who started it, started and finished time, the result summary, samples and the error). The collection is read-only over the API and reading it also needs the "Data: maintain" permission point. Records are written by the service only: no role can create, change or delete them over the API.

```bash
GET /api/maintenance-runs?limit=20&sort=-createdAt
```

The safeguards on sweeping and pruning (the `raw/` prefix only, the grace period, the check before deleting, and pruning only dispatched / delivered / finished rows and rows older than 90 days) and what the retention days mean are in [Queues and workers: data maintenance](/dev/queues#maintenance).

## Triggering a material usage sync {#usage-sync}

`POST /api/admin/materials/usage/sync`, needs "Data: maintain". It runs the same service as the worker's per-minute schedule: material usage state and the usage log are derived from the current review decisions, and the reuse rate definition is described under [Material Search](/user-guide/materials#reuse). The first round is a full backfill and can take a while. When a round is already running the endpoint answers `409` (a database-level lock makes the latecomer skip; it can simply wait for the next round). Unauthenticated `401`, without the permission point `403`.

```json
{ "success": true, "summary": { "mode": "sync", "batchId": "…", "reviewsScanned": 12, "rowsConsidered": 9, "added": 3, "removed": 1, "updated": 2, "watermark": "…", "durationMs": 240 } }
```

`mode` is `backfill` (first run, no watermark yet) / `sync` (incremental) / `skipped` (a round was already running; it never appears in a successful response); `watermark` is the watermark after this round (the moment the round started).

## System diagnostics {#diagnostics}

`GET /api/admin/diagnostics/capacity-trend` (requires the "Open the admin panel" permission point; `?days=` 1–90, default 14) — exports the capacity and session trend as CSV (one row per day: connection limit and current connections, usage percentage, connections by state, sessions active / expired / total, processes that fit; days without a snapshot have `recorded=0`). Same data as `diagnostics.capacityTrend`; the "Export CSV" link in the ops console's capacity trend panel points to it.

`GET /api/admin/diagnostics` (requires the "Open the admin panel" permission point) — the same data as the ops console: app version, Node and platform, uptime and memory, PostgreSQL version, migration count / latest batch / last 10 migrations, active BOM job locks, dependency health, messaging channel status (provider names and missing items only, never secrets), storage usage (per file type, plus the 20 largest files), capacity and multi-instance (`capacity`) and the capacity trend of the last 14 days (`capacityTrend`). Excerpt:

```json
{
  "success": true,
  "diagnostics": {
    "appVersion": "0.27.0",
    "nodeVersion": "v24.23.0",
    "platform": "linux/x64",
    "uptimeSeconds": 812,
    "memoryRssMb": 214,
    "postgresVersion": "17.2",
    "migrationsCount": 28,
    "latestBatch": 17,
    "activeBomLocks": 0,
    "health": { "ok": true },
    "messaging": { "ok": true },
    "storage": { "backend": "s3", "bucket": "autobom", "totalFiles": 12, "totalBytes": 204800 }
  }
}
```

## Look up a request error by tracking ID {#request-errors}

`GET /api/admin/request-errors?requestId=<tracking ID>` (needs the "Open the admin panel" permission point). When an API answers 500 the response carries a tracking ID (body `requestId`, header `x-request-id`); use it to find the stored record. The tracking ID is case-insensitive and surrounding whitespace is ignored; a malformed ID (not 12 upper-case letters and digits) or an unknown one returns `record: null` instead of an error.

```json
{
  "success": true,
  "record": {
    "id": "3f1c…",
    "requestId": "A1B2C3D4E5F6",
    "method": "POST",
    "path": "/api/rule-versions",
    "status": 500,
    "errorName": "Error",
    "errorMessage": "…",
    "errorCode": "23505",
    "stack": "…",
    "userId": "0cbe…",
    "appVersion": "2.0.0",
    "createdAt": "2026-12-11T02:18:30.000Z"
  },
  "accountLabel": "admin@example.com"
}
```

| Field | Meaning |
| --- | --- |
| `record` | The record. `method`, `path`, `errorCode`, `stack`, `userId` and `appVersion` may be `null`: no request object when the error happened, no code on the error, no signed-in session |
| `accountLabel` | The account's email address, for display; `null` when the record has no account |

| Status | Reason |
| --- | --- |
| `401` | Not signed in |
| `403` | Missing the "Open the admin panel" permission point |

The message and the stack are the redacted form from before storing (passwords in connection strings, `password=` style key-value pairs and `Authorization` headers are removed); they are for administrators only. Every record is in the `request-errors` collection of the admin panel (System group, read-only); what is not stored and how long records are kept is in [Observability · Request error records](/dev/observability#request-errors).

## Health check {#health}

`GET /api/health` (public)

```json
{
  "success": true,
  "status": "ok",
  "checks": { "database": { "ok": true }, "redis": { "ok": true }, "objectStorage": { "ok": true } },
  "timestamp": "2026-11-25T02:00:00.000Z"
}
```

When any check fails, it returns **HTTP 503** with `status` set to `degraded`, and the failing check carries a `message` that explains why. When object storage is not configured, that check is skipped. The endpoint is suitable as a health probe for a load balancer and for monitoring.

## Metrics {#metrics}

`GET /api/metrics` (authenticated, see below)

By default it returns the Prometheus text format (`text/plain; version=0.0.4`); add `?format=json` for the same content as JSON:

```json
{
  "success": true,
  "generatedAt": "2026-12-04T08:00:00.000Z",
  "samples": [{ "name": "autobom_workers_alive", "type": "gauge", "labels": {}, "value": 1 }],
  "errors": []
}
```

Authentication is one of two methods: the request header `Authorization: Bearer <METRICS_TOKEN>` (the `METRICS_TOKEN` environment variable, at least 16 characters; this path is switched off when it is not set), or a signed-in session that holds the "Open the admin panel" permission point. Without credentials it returns 401; without that permission point, 403.

When a collector fails the endpoint still returns 200: `errors` names the collector and the reason, and in the text format the matching `autobom_metrics_collector_ok{collector="…"}` becomes 0 while every other metric is exposed as usual. The list of metrics, the scrape config and suggested alerts are in [Production deployment · Metrics](/deploy/production#metrics).

## Public API keys {#api-keys}

Requires the "Roles: manage" permission point (among the built-in roles only the system administrator has it). Issuing, revoking and changing the quota at `/admin/integrations` call these three endpoints, and all of them are audited. There is also a read-only list endpoint that only needs the "Open the admin panel" permission point.

### Listing {#list-api-keys}

`GET /api/admin/api-keys`: the 100 most recent keys, returning `{ "success": true, "keys": […], "total": 12 }`. Each key has the fields of the issuing response, but **never the complete key** (only the prefix and the hash are stored). An account with a limited data scope only sees keys inside its scope.

### Issuing {#issue-api-key}

`POST /api/admin/api-keys`

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `name` | string | yes | Name, up to 120 characters |
| `scopes` | string[] | yes | At least one scope: `boms:read`, `boms:write`, `materials:read`, `materials:write`, `deliveries:read`, `deliveries:write`, `reports:read`, `webhooks:manage`, `reviews:write` |
| `ownerId` | string | no | Owning account, defaults to the caller |
| `allowedCustomers` | string[] | no | Additional customer restriction, intersected with the owner's scope |
| `rateLimitPerMinute` | integer | no | Per-minute rate limit, 10 to 10000, 120 by default |
| `dailyConversionQuota` | integer \| null | no | Daily conversion quota, 1 to 1000000; omitted or `null` means unlimited |
| `expiresAt` | string | no | Expiry time (ISO 8601) |

Returns `201` with `{ "id", "name", "keyPrefix", "scopes", "ownerId", "rateLimitPerMinute", "dailyConversionQuota", "expiresAt", "plainTextKey" }`; `plainTextKey` is the complete key and appears in this one response only.

### Revoking {#revoke-api-key}

`DELETE /api/admin/api-keys/{id}` deactivates the key and returns `{ "id", "isActive": false }`. The key record and its usage history are kept.

### Changing the daily conversion quota {#update-api-key-quota}

`PATCH /api/admin/api-keys/{id}` with the body `{ "dailyConversionQuota": 500 }`; `null` means unlimited. Returns `{ "id", "dailyConversionQuota" }`; the audit record states from which value to which. The new quota applies to the very next conversion request; when it is set below what the key has already used today, every conversion request of this key is rejected for the rest of the day.

Status codes of the three endpoints:

| Status | Reason |
| --- | --- |
| `401` | Not signed in |
| `403` | Missing the "Roles: manage" permission point |
| `404` | The key (revoke, change quota) or the owning account (issue) does not exist |
| `422` | Invalid fields: empty name, no scope, quota or rate limit out of range |

### Exporting the usage of every key {#export-api-usage}

`GET /api/admin/api-keys/usage/export?days=30`: requires the "Open the admin panel" permission point, not "Roles: manage". It exports every day with traffic of every key from the last N days (1 to 90, 7 by default) as CSV (UTF-8 with BOM, CRLF line breaks) with the columns `key_prefix`, `key_name`, `owner_email`, `is_active`, `daily_conversion_quota`, `day`, `requests`, `conversions`, `converted_rows`, `rate_limited`, `denied`, in that order. Deleted keys are included (only the prefix remains, the other columns are empty). The `Content-Disposition` response header carries the file name; not signed in answers `401`, a missing permission point `403`. "Export last 30 days (CSV)" on the usage panel at `/admin/integrations` calls it.

## Reading import jobs and users {#reads}

These two kinds of resources are read directly with the Payload REST API, with the scope decided by the collection access control:

```bash
GET /api/import-jobs?limit=20&sort=-createdAt        # Administrators, engineers and auditors see everything; regular users only see the BOM conversion jobs they triggered themselves
GET /api/import-jobs/{id}?depth=0                   # Returns 404 when out of scope
GET /api/users/me                                   # The current user
```
