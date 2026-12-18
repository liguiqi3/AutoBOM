---
title: Public API v1 & Enterprise Integrations (Odoo / Jira / Confluence)
description: "Headless BOM conversion via Public API v1, API Keys, Odoo PLM connector, Jira issue sync, and Confluence knowledge base publishing."
sidebar_position: 12
---

AutoBOM exposes an **API-First / Headless** public interface under `/api/v1/*` with a machine-readable **OpenAPI 3.1.0** schema at `GET /api/v1/openapi.json`. External ERP, PLM (including Odoo PLM), MES, CI/CD pipelines, and Atlassian Jira / Confluence can run automated BOM standardization against AutoBOM's material library, customer truth tables and published rule versions without using the web UI.

This page is about connecting AutoBOM into your engineering chain. The usage specification — every endpoint, scopes, rate limits and quota, idempotency and dedupe, the error format — is in [Open API usage specification](/api/open-api).

## 1. API Key Authentication & Rate Limiting

Issue scoped API Keys from `/admin/integrations` (requires `roles.manage`):

- The plaintext key (`abk_live_...`) is returned once on creation; only the prefix and SHA-256 hash are stored.
- Authenticate via `Authorization: Bearer abk_live_...` or `X-API-Key: abk_live_...`.
- Each key enforces explicit scopes (`boms:read`, `boms:write`, `materials:read`, `materials:write`, `deliveries:read`, `deliveries:write`, `reports:read`, `webhooks:manage`, `reviews:write`; which permission point each one maps to is in the [Open API usage specification](/api/open-api#scopes)), customer-scope intersection, and a per-key fixed-window rate limit (`X-RateLimit-Limit`, `X-RateLimit-Remaining`, `Retry-After`).
- Each key can also carry a daily conversion quota (empty means unlimited); per-day usage is described in section 2.7.

## 2. Headless BOM Conversion Endpoints

### 2.1 Structured JSON Conversion (`POST /api/v1/convert`)

Matches BOM rows directly against the material library, customer truth tables, and published rule versions. Matching always uses what is **in the database at that moment**, not the workbook that was imported (a standard material library workbook holds 73,000+ materials, imported at deployment, and more can be imported afterwards):

- `persist: false`: stateless matching whose result is not persisted (up to 500 rows per call).
- `persist: true` with an `Idempotency-Key` header: persists the BOM, rows, matching run, and candidates idempotently so ERP retries never create duplicates.

For more than 500 rows, or when you do not want to wait for the matching run inside the request, use the asynchronous endpoints instead: JSON rows in 2.3, Excel files in 2.2.

### 2.2 Async Excel Upload (`POST /api/v1/boms/import`)

Upload raw `.xlsx` / `.xlsm` files via `multipart/form-data` with `customerCode` (or `customerId`), plus optional fields such as `versionLabel` (the version label; the file name is used when omitted). Enqueues atomically through the PostgreSQL transactional outbox and returns `202 Accepted` with `jobId`:

1. Poll `GET /api/v1/jobs/{jobId}` until `status` is `completed` (once the job completes, `bomFileId` in the response is the resulting BOM, `bomStatus` is its conversion status, and `result` is the result summary; alternatively subscribe to the outbound webhook `bom.import.completed`, see section 5). Uploading the same file again for the same customer does not create a new job; it returns `duplicate: true` with the existing `bomFileId`.
2. Download the standardized output via `GET /api/v1/boms/{bomFileId}/export?format=json|odoo_json|odoo_csv` (`odoo_csv` returns CSV text).

### 2.3 Async JSON Conversion (`POST /api/v1/convert/async`)

The synchronous endpoint is limited to 500 rows per call and has to wait for the matching run. Use this endpoint for large BOMs, or to hand conversion to the background (nightly batches, or triggering on a new PLM release). The `rows` use the same structure as the synchronous endpoint; the request can additionally carry `conversionProfileId` / `matchingProfileId` / `exportTemplateId`, the owning project `projectId`, and the base BOM for carrying decisions over `carryOverFromBomId`. Up to 10,000 rows per call; requires the `boms:write` scope. A row may carry `rowNo`, which must be unique within one request (rows without one are numbered from 1 in array order; a numbered row colliding with an explicit `rowNo` is rejected with 422).

1. AutoBOM acknowledges the request with `202 Accepted`, `jobId`, `statusUrl`, `rowCount`, and `invalidRows` (the row numbers that lack every matchable field `manufacturerPN` / `customerPartNumber` / `description`; those rows are staged only and never matched). The background worker then runs **exactly the same pipeline as an Excel upload**: staging, formal rows, matching, automatic export through the export template, the review queue, and notifications. The resulting BOM can be reviewed, compared across versions, retried, rolled back, and synced to external systems just like an uploaded BOM.
2. Poll `GET /api/v1/jobs/{jobId}`: `inputFormat` is `json`, and once the job completes `result` is the result summary (`bomFileId`, `rowCount`, `matchedRows`, `pendingRows`, `conversionFileId`). Alternatively subscribe to the outbound webhooks `bom.import.completed` / `bom.import.failed` (see section 5).
3. Fetch the result via `GET /api/v1/boms/{bomFileId}/export?format=json|odoo_json|odoo_csv`. An `externalLineId` given on a row is returned unchanged in the export, so the calling system can map each line back to its own record (this is what the Odoo addon relies on).

**Idempotency and de-duplication**: within one customer, requests carrying the same `Idempotency-Key` are accepted once (regardless of content changes); without a key the request content is used; two concurrent requests with the same key are accepted once as well. A repeated request returns `200` with `duplicate: true`, where `jobId` / `jobStatus` point at the existing job and `bomFileId` is included once that job has completed, so a network retry simply keeps polling. A request whose content is identical to an existing job (same customer, same `versionLabel`, same rows) returns that job even under a different key; to convert the same content again (for example after the material library or the rules were updated), use a different `versionLabel` or re-run matching on the resulting BOM in the workbench.

### 2.4 Batch Component Lookup (`POST /api/v1/materials/match`)

Real-time Top-K standardized component lookup for up to 100 items per request.

### 2.5 One-Call External Sync (`POST /api/v1/integrations/sync-all`)

Pushes one converted BOM to **every active** Odoo / Jira / Confluence connection of that customer in a single call and returns per-connection results (`total` / `succeeded` / `failed` / `results`). A failing connection **does not stop** the remaining ones; each failure reason is reported in `results[].error`. Everything is written to the traceability ledger and the audit log. The "Sync all" button on the BOM detail page calls this endpoint.

### 2.6 Official Client SDKs (Zero Dependencies)

The repository ships two dependency-free SDKs that wrap all of the endpoints above (API Key auth, automatic rate-limit retries, idempotency keys, job polling, and duplicate-upload detection) under `integrations/sdk/`:

- **Python** (`integrations/sdk/python/autobom/`, standard library only, Python 3.8+)
- **Node.js / TypeScript** (`integrations/sdk/node/index.ts`, built-in `fetch` only, Node 18+)

```python
from autobom import AutoBOMClient

client = AutoBOMClient("https://autobom.example.com")  # reads the AUTOBOM_API_KEY environment variable
result = client.convert(customer_code="ACME", rows=[{"refdes": "C1", "manufacturerPN": "GRM188R71C104KAALD"}])
print([row["materialCode"] for row in result["rows"] if row["matched"]])

# To sync the result to Odoo / Jira / Confluence, persist first to obtain a bomFileId (persist=True needs an idempotency key)
persisted = client.convert(customer_code="ACME", persist=True, idempotency_key="order-2026-0001",
                           rows=[{"refdes": "C1", "manufacturerPN": "GRM188R71C104KAALD"}])
summary = client.sync_all(persisted["bomFileId"])

# Large BOMs or background conversion: asynchronous (up to 10000 rows per call), wait for the job, then export
accepted = client.convert_async(customer_code="ACME", version_label="MAINBOARD-V4", idempotency_key="order-2026-0002",
                                rows=[{"refdes": "C1", "manufacturerPN": "GRM188R71C104KAALD", "externalLineId": "501"}])
job = client.wait_for_job(accepted["jobId"])   # job["result"] is the result summary; job["bomFileId"] can be exported right away

# Odoo BOM (mrp.bom): the synchronous endpoint takes at most 500 lines, larger BOMs go through the asynchronous one
odoo = client.convert_odoo_bom_async(
    {"bom_code": "MAINBOARD-V5", "lines": [{"line_id": 501, "product_code": "RAW-CAP", "manufacturer_pn": "GRM188R71C104KAALD"}]},
    customer_code="ACME")
odoo_bom = client.export_bom(client.wait_for_job(odoo["jobId"])["bomFileId"], fmt="odoo_json")
```

Uploading the same Excel twice (once a BOM has been produced from that file for that customer) does not create a new job; the SDK raises `AutoBOMDuplicateError` carrying the existing `bomFileId`, so callers never mistake it for a new job. Re-uploading while the previous job is still queued accepts another job (see [Open API usage specification](/api/open-api#bom-import)). A repeated asynchronous conversion is not an error: the returned object has `duplicate` set to `True` and its `jobId` points at the existing job. See `integrations/sdk/README.md` for full examples and exception types.

### 2.7 Usage Accounting & Daily Conversion Quota {#usage}

Every key's traffic is recorded per day (one row per key per calendar day). A "day" is the calendar day of the `API_USAGE_TIMEZONE` environment variable, `Asia/Shanghai` by default.

| Counter | Incremented when |
| --- | --- |
| Requests, requests per endpoint | A request authenticated with the key is accepted once (calls of `GET /api/v1/usage` and `GET /api/v1/usage/export` count too); an endpoint name is the method plus the path, for example `POST /api/v1/convert` |
| Rate limited | The per-minute rate limit is exceeded (429) |
| Denied | The key is revoked or expired, lacks the scope, or its owner is disabled or lacks the permission |
| Conversions, converted rows | `POST /convert`, `/convert/async`, `/boms/import`, `/integrations/odoo/convert-bom`, or `/integrations/odoo/convert-bom/async` accepts a conversion |

About conversions:

- Idempotent replays (same content, same `Idempotency-Key`, same file) and failed requests do not use up the quota.
- The quota slot is only taken once the endpoint has confirmed that the request is not a replay: after the quota is used up, a replay still returns the existing result, and only new conversions are rejected.
- Asynchronous endpoints count on acceptance; a job that fails later in the background is not refunded.
- An Excel upload is accepted before its row count is known: the conversion is counted first with 0 rows, and once the background job finishes the actually converted rows are added to the day of acceptance (a failed job adds nothing).

**Daily conversion quota**: set "daily conversion quota" when issuing the key (an integer from 1 to 1000000; leave it empty for unlimited). It can be changed later from the action column of the key table at `/admin/integrations`; who changed it, and from which value to which, is audited. Once the quota is used up, the five conversion endpoints above answer `429`:

```json
{
  "success": false,
  "message": "The daily conversion quota of this API key is used up. It resets at the next calendar day, or ask an administrator to raise it.",
  "code": "quota_exceeded",
  "details": {
    "limit": 100,
    "used": 100,
    "day": "2026-12-05",
    "timeZone": "Asia/Shanghai",
    "resetsAt": "2026-12-05T16:00:00.000Z",
    "retryAfterSec": 36000
  }
}
```

The `Retry-After` response header is the number of seconds until the quota resets. Both SDKs recognise this error by its `code` and raise `AutoBOMQuotaExceededError` **without retrying automatically**: the quota only comes back at the next calendar day, so waiting is pointless. An ordinary rate-limit 429 is still retried automatically after `Retry-After`.

**Quota alerts**: every 30 seconds the background worker looks at the active keys with a quota that were used today. When today's conversions reach an alert threshold (80% and 100% by default, see the `API_USAGE_QUOTA_ALERT_THRESHOLDS` environment variable), the account the key is bound to gets an in-app notification and an email: 80% means "almost used up", 100% means "used up". Each threshold is announced once per day for a given quota; when several thresholds are crossed at once only the highest one is announced (with a very small quota 80% and 100% may arrive together, in which case only the "used up" message is sent); after the quota is changed the same threshold is announced again. Keys whose bound account does not exist or is disabled are skipped.

**Reading usage**: `GET /api/v1/usage?days=7` (1 to 90 days, 7 by default). A key with any scope can call it and only ever sees its own usage; called from a logged-in session it returns the usage of all keys owned by that account.

```json
{
  "success": true,
  "data": {
    "timeZone": "Asia/Shanghai",
    "today": "2026-12-05",
    "quotaResetsAt": "2026-12-05T16:00:00.000Z",
    "days": 7,
    "limits": { "rateLimitPerMinute": 120, "dailyConversionQuota": 1000 },
    "todayUsage": {
      "day": "2026-12-05",
      "requests": 42,
      "conversions": 12,
      "convertedRows": 1800,
      "rateLimited": 0,
      "denied": 1,
      "endpoints": { "POST /api/v1/convert": 11, "GET /api/v1/usage": 2 }
    },
    "totals": { "requests": 210, "conversions": 70, "convertedRows": 9600, "rateLimited": 3, "denied": 2 },
    "history": [{ "day": "2026-11-29", "requests": 30, "conversions": 10, "convertedRows": 1400, "rateLimited": 0, "denied": 0, "endpoints": {} }],
    "endpoints": { "POST /api/v1/convert": 60, "GET /api/v1/jobs/:id": 80 },
    "quotaAlerts": ["80"]
  }
}
```

`history` holds one entry per day from oldest to newest (same fields as `todayUsage`), with zero-filled days without traffic; `totals` is the sum over the window; `quotaAlerts` lists the thresholds already announced today (an empty array when there was no alert). When called from a logged-in session, `data` has no `limits`, `todayUsage`, or `endpoints`; it carries `keys` instead: every key owned by the account with its `keyId`, `name`, `keyPrefix`, `isActive`, `dailyConversionQuota`, `todayUsage`, `totals`, `recordedDays` (the days with traffic inside the window), and `quotaAlerts`.

```python
usage = client.get_usage(days=7)
print(usage["todayUsage"]["conversions"], "/", usage["limits"]["dailyConversionQuota"])
try:
    client.convert(customer_code="ACME", rows=rows)
except autobom.AutoBOMQuotaExceededError as err:
    print("quota used up:", err.used, "/", err.limit, "resets at", err.resets_at)
```

**Exporting CSV**: `GET /api/v1/usage/export?days=30` exports the same numbers as CSV: UTF-8 with BOM, CRLF line breaks, so Excel opens it directly; text starting with `=`, `+`, `-`, or `@` is prefixed with a single quote so that spreadsheet programs do not treat it as a formula. With key authentication it exports the per-day usage of that key (one column per endpoint, days without traffic zero-filled); called from a logged-in session it exports all keys owned by the account (one row per day with traffic). The `Content-Disposition` response header carries the file name `autobom-api-usage-<scope>-<days>d.csv`. The SDKs return the text without the BOM:

```python
csv_text = client.export_usage(days=30)
with open("usage.csv", "w", encoding="utf-8-sig", newline="") as handle:   # add the BOM back for Excel
    handle.write(csv_text)
```

```ts
const csv = await client.exportUsage({ days: 30 })
writeFileSync('usage.csv', '\uFEFF' + csv)
```

**In the workbench**: the owner of the keys sees the quota, today's usage, and the last 7 days of every key they own under "Account security → My API usage" (`/account/api-usage`) and can export the last 7 / 30 / 90 days from there; quota alert notifications link to this page. Administrators export the last 30 days of every key from the "API usage" panel at `/admin/integrations` (endpoint `GET /api/admin/api-keys/usage/export`, needs the "Open the admin panel" permission), and the key table there has an extra "Alerted today" column.

Usage detail is kept for 400 days by default (environment variable `API_USAGE_RETENTION_DAYS`, `0` keeps it forever); rows past the retention period are deleted in batches by the background task, and every run that deletes something writes an audit entry (action `prune_api_usage`).

## 3. Odoo PLM / MRP Interoperability

1. **Installable Odoo 17/18 Addon**: copy `integrations/odoo/autobom_plm_connector/` into Odoo's `addons_path`, configure the AutoBOM URL, API Key, and customer code under Manufacturing Settings, and click **Convert with AutoBOM** on any `mrp.bom` form. A BOM with more than 500 lines is automatically handed to the asynchronous endpoint (see below): the result is written back inside the request when the job finishes in time, otherwise the job id is stored on the BOM and the result is applied by the **Apply AutoBOM Result** button or by the scheduled job that runs every 2 minutes; when a job fails, the reason is left in the Chatter. The addon's API Key needs both the `boms:write` and `boms:read` scopes. To upgrade the addon, overwrite the copy in `addons_path` with the new version, update the apps list and click **Upgrade** in Odoo, or run `odoo-bin -d <database> -u autobom_plm_connector --stop-after-init`.
2. **Direct API & JSON-RPC 2.0**:
   - `POST /api/v1/integrations/odoo/convert-bom`: accepts Odoo `mrp.bom` JSON, returns `odoo.mrp.bom.v1` (`products_to_upsert` and `bom_line_ids`), and optionally pushes back via Odoo JSON-RPC 2.0 (`pushBack: true`). It waits for matching inside the request and takes **at most 500 lines** per call; larger payloads are rejected with 413 and pointed at the asynchronous endpoint below.
   - `POST /api/v1/integrations/odoo/convert-bom/async`: same input as the synchronous endpoint, handed to the background pipeline (at most 10,000 lines per call). Returns `202` with a `jobId`; poll `GET /api/v1/jobs/{jobId}`, then fetch `GET /api/v1/boms/{bomFileId}/export?format=odoo_json`, which has the same shape as the `odooBom` returned by the synchronous endpoint, with each line's `line_id` echoed in `external_line_id`. Pass `pushBack: true` with `connectionId` (requires `deliveries:write` scope and `bom.export` permission) to automatically push the converted BOM to that Odoo connection via the transactional outbox once conversion finishes; check progress in the job's `autoSync` field. Idempotency and deduplication follow section 2.3: a repeated request returns `200` with `duplicate: true` and an `exportUrl` pointing at the odoo_json export. Requires `boms:write`; reading the job and the result additionally requires `boms:read`.
   - `POST /api/v1/integrations/odoo/push`: pushes a converted AutoBOM record into Odoo `mrp.bom`, mapped onto the real Odoo 17 / 18 model: the finished product is matched by `default_code` to a `product.template` (created with `type = consu` when missing), every component is resolved to a `product.product` before `bom_line_ids` is written, and unmatched rows are never written to Odoo. It is **idempotent** per connection and BOM: the first push calls `create`, later pushes call `write` on the `mrp.bom` id recorded in the traceability ledger and replace all lines in one batch (recreating when the record was deleted remotely); the response reports `action` as `created` or `updated`.
   - `POST /api/v1/integrations/odoo/eco-diff`: generates structured Odoo `mrp.eco` revision diff lines (`add`, `remove`, `update`, `refdes_move`).

## 4. Jira & Confluence Integration

Configure connections under `/admin/collections/integration-connections` (`secretEnvKey` stores only the environment variable name, never plaintext tokens; defaults to offline `mock` mode):

- **Jira (REST v3 + Inbound Webhook)**: `POST /api/v1/integrations/jira/issues` creates an ADF-formatted engineering ticket from unmatched/pending BOM rows with direct links back to `/review/{bomId}`. Point Jira outbound webhooks to `POST /api/v1/integrations/jira/webhook` (verified with `JIRA_WEBHOOK_SECRET` via HMAC-SHA256) to sync status transitions into `external-links`. Ticket creation is **idempotent**: when the same connection already has an open ticket for the BOM, its summary and description are updated in place (HTTP 200, `action = updated`); a new ticket is only created on the first call or after the remote ticket was closed (learned through the inbound webhook) (HTTP 201, `action = created`), so re-running sync-all never piles up duplicate tickets.
- **Confluence (REST v2)**: `POST /api/v1/integrations/confluence/publish` publishes an XSS-escaped Storage XHTML delivery & quality report page in the configured Confluence space; the first call creates the page (HTTP 201, `action = created`) and publishing the same BOM again updates that page in place with the version number incremented (HTTP 200, `action = updated`).

On the BOM detail page's external integration bar these sync buttons are only shown to accounts with the `bom.export` permission; accounts without it only see the existing traceability badges.

Every call that sends BOM content outside AutoBOM (Jira tickets and Confluence pages in this section, plus the Odoo push, `pushBack` write-back, and sync-all in section 3) requires the `deliveries:write` API key scope (and the account needs the `bom.export` permission); because `pushBack` always persists as well, it also needs `boms:write`.

### 4.1 Automatic Sync After Conversion

Turn on **Auto-sync after conversion** (`autoSyncOnComplete`, off by default) on any Odoo, Jira, or Confluence connection under `/admin/collections/integration-connections`:

- Toggling the switch from off to on automatically records `autoSyncEnabledBy` and `autoSyncEnabledAt`; editing other fields keeps the original enabler, and turning it off clears both.
- Whenever a BOM within that connection's customer scope (or any customer if unscoped) finishes converting, the worker atomically marks the import job completed and writes an `auto-sync-bom` job on `export-queue` into the transactional outbox. At execution time it checks that the authorizing account is still active, holds `bom.export`, and covers the customer; one failing connection never blocks the rest.
- Automatically synced traceability rows record `trigger: "auto"` in `external-links.metadata` (shown with an auto badge on the BOM detail sync bar), write the summary back to `autoSync` on the import job (`GET /api/v1/jobs/{jobId}` and the job detail page), log audit action `sync_external_auto`, and send `external_sync_completed` / `external_sync_failed` in-app notifications.
- **Failed-target retry & operational telemetry**: when one or more targets fail, an operator with `bom.export` can click **Retry failed connections** on the job detail page or call `POST /api/v1/jobs/{jobId}/retry-auto-sync` (requires `deliveries:write`; optional `connectionIds` retries a subset). Already-succeeded targets are preserved, failed ones run under the retrying operator's identity, and audit action `retry_external_auto_sync` is logged. `/admin/integrations` surfaces a 24-hour health overview (conversions, auto-sync, webhook delivery rate, API key activity, backed by `GET /api/admin/integrations/metrics`) and a batch **Replay failed deliveries** action (`POST /api/admin/webhook-deliveries/replay-failed`); the worker also sweeps stale `pending` webhook deliveries every minute.

## 5. Outbound Webhook Events

AutoBOM emits outbound webhooks at key milestones (subscribe under `/admin/collections/webhooks`, optionally limited to one customer; payloads are signed with HMAC-SHA256, failed deliveries are retried automatically and every attempt is recorded) so downstream MES / ERP / PLM systems can subscribe. Callers of background conversion can skip polling and fetch the result when the event arrives:

- `bom.import.completed`: a BOM conversion job finished (emitted for Excel uploads and async JSON conversion alike). `data` carries `jobId`, `bomFileId`, `versionLabel`, `inputFormat` (`excel` / `json`), `rowCount`, `matchedRows`, `pendingRows`, `openRows`, and `conversionFileId`.
- `bom.import.failed`: the job still failed after the automatic queue retries were exhausted (intermediate attempts do not emit, so callers never see "failed" followed by "completed"). `data` carries `jobId`, `reason`, and `attempt`.
- `bom.export.completed`: a result file was generated through an export template. `data` carries `bomFileId`, `storedFileId`, `filename`, `rows`, `openRows`, and `draft` (`true` while rows are still open, i.e. the file is a draft result).
- `integration.sync.completed`: one connection synced successfully (Odoo BOM / Jira issue / Confluence page); `data` carries `provider`, `bomFileId`, `trigger` (`manual` / `auto`), and the external record identifier.
- `integration.sync.failed`: emitted by the `sync-all` summary or auto-sync when a connection fails; `data` carries `trigger` and the failure details.
- `bom.review.approved` / `bom.review.rejected`: four-eyes approval passed / rejected; `bom.delivered`: a delivery package was delivered; `delivery.created`: a delivery package was generated.

### 5.1 Delivery Reliability

Outbound webhook events are recorded in the **same database transaction** as the business write they describe: `bom.import.completed`, `bom.import.failed` (only on the last attempt after the background retries are exhausted; intermediate failures do not emit, so callers never see "failed" followed by "completed"), `delivery.created`, `bom.delivered`, `bom.review.approved` / `bom.review.rejected`, and the sync results `integration.sync.completed` (same transaction as the traceability ledger row and the audit entry) and `integration.sync.failed` (same transaction as the job summary for auto-sync, and as the summary audit for sync-all). If the business transaction rolls back, the event is rolled back with it. Once the business transaction commits, the event survives a worker crash before the request goes out: the queue resumes delivery when the worker restarts, and the once-a-minute recovery sweep picks up records whose claiming worker died. When queue retries, duplicate enqueues, the recovery sweep and admin replays reach the same pending record, the subscriber receives it only once; subscribers should still treat the payload `id` as idempotent.

- Replays in the admin panel keep this guarantee: a record that is queued or freshly claimed cannot be retried by hand (the single retry responds with 409 and shows the reason next to the button), and **Replay failed deliveries** counts such records as skipped. The recovery sweep, the batch replay and the single retry claim a stale pending record the same way the queue does before sending.

- `bom.export.completed`: the export file is written to object storage outside any database transaction, so this event is recorded in its own transaction right after the export finishes. It cannot be lost once recorded, but if the process dies between writing the file and recording the event, this one event is missed (the file itself exists; call the export endpoint again to fetch it).
- For auto-sync, `integration.sync.failed` is recorded when the run finishes and the job summary is written (one per failed target), not at the moment a single target fails; a retried connection that succeeds no longer emits a failure event.
- Review events carry `customerId`, so a webhook scoped to one customer receives that customer's review results.
- Exception: the admin test push (「测试推送」) sends immediately as a testing tool, does not go through the event outbox, and goes only to the subscription being tested (see section 6).
- All of these events are delivered by the worker (`pnpm worker`). Running the app without a worker leaves events pending, and background imports and exports do not run either.

## 6. Integration Operations Endpoints {#admin-ops}

The integrations desk in the admin panel (`/admin/integrations`) runs on the endpoints below. The connections and subscriptions themselves are created and changed under `/admin/collections/integration-connections` and `/admin/collections/webhooks` (Payload REST: reading needs the "Open the admin panel" permission point, writing needs "Roles: manage").

| Endpoint | Permission point | What it does |
| --- | --- | --- |
| `GET /api/admin/integrations/metrics?hours=24` | Open the admin panel | Health dashboard data for the last N hours (1 to 720, 24 by default) |
| `POST /api/admin/integrations/connections/{id}/test` | Roles: manage | Connectivity check |
| `POST /api/admin/webhooks/{id}/test` | Roles: manage | Test push |
| `POST /api/admin/webhook-deliveries/replay-failed` | Roles: manage | Batch replay of failed deliveries |
| `POST /api/admin/webhook-deliveries/{id}/retry` | Roles: manage | Single retry |

### 6.1 Health dashboard data {#admin-metrics}

`GET /api/admin/integrations/metrics?hours=24`, read-only, writes no audit:

```json
{
  "success": true,
  "windowHours": 24,
  "generatedAt": "…",
  "conversions": { "total": 12, "completed": 11, "failed": 1, "apiJson": 5, "excel": 7 },
  "autoSync": { "totalJobs": 4, "completedJobs": 3, "partialJobs": 0, "failedJobs": 1, "queuedJobs": 0 },
  "externalLinks": { "totalInWindow": 6, "autoCount": 3, "manualCount": 3, "byProvider": { "odoo": 4, "jira": 2, "confluence": 0 } },
  "webhooks": { "total": 20, "delivered": 18, "failed": 1, "pending": 0, "stalePending": 1, "successRate": 94.7 },
  "apiKeys": { "total": 5, "active": 4, "usedInWindow": 2 },
  "connections": { "total": 3, "active": 3, "autoSyncEnabled": 1 }
}
```

`conversions` are the BOM conversion jobs inside the window (`apiJson` is asynchronous JSON conversion, `excel` is the Excel upload); `autoSync` distributes the jobs that carry an automatic sync summary by outcome; `externalLinks` are the traceability rows written inside the window (by trigger and by external system); `webhooks.stalePending` is the number of deliveries that have been queued for more than 2 minutes without going out, and `successRate` is delivered as a percentage of settled deliveries (delivered plus failed) with one decimal, `null` when nothing has settled; `connections` counts everything, not only the window.

### 6.2 Connectivity check {#admin-connection-test}

`POST /api/admin/integrations/connections/{id}/test` (no request body). Probes the connection once, by its type:

| Connection | How it is probed | `status` on success |
| --- | --- | --- |
| `mock` mode (or a URL starting with `mock://`) | No request is sent | `MOCK OK (odoo)` |
| Odoo | JSON-RPC `common.authenticate` (needs `config.db` and `config.username`) | `LIVE OK (uid=2)` |
| Jira | `GET /rest/api/3/myself` | `LIVE OK (Jira v3)` |
| Confluence | `GET /wiki/api/v2/spaces?limit=1` | `LIVE OK (Confluence v2)` |

```json
{ "success": true, "ok": true, "connectionId": "…", "type": "odoo", "mode": "live", "status": "LIVE OK (uid=2)", "testedAt": "…" }
```

The result is written back to the connection's "last tested at" and "last status". Credentials are read from environment variables only (the connection stores just the variable name, `secretEnvKey`).

| Status | When |
| --- | --- |
| `401` | Not signed in; or the Odoo authentication failed |
| `403` | Missing the "Roles: manage" permission point |
| `404` | The connection does not exist |
| `422` | The connection is disabled; live mode without a credential variable name, or that environment variable is not set; an Odoo connection without `config.db` or `config.username` |
| `502` | The upstream answered with an error (HTTP failure, or an error returned by Odoo), or did not answer (name not resolvable, connection refused, timeout). The body carries `code: upstream_error`; the reason is in `message` |

### 6.3 Test push {#admin-webhook-test}

`POST /api/admin/webhooks/{id}/test` (no request body). **Goes only to this one subscription**: one test payload built on the first event it subscribes to (`delivery.created` when it subscribes to none), signed and headed exactly like a real event, so the receiver can check its signature verification and parsing with it:

```json
{ "id": "whd_…", "event": "delivery.created", "timestamp": "…", "customerId": null, "data": { "test": true, "webhookId": "…", "triggeredBy": "…" } }
```

`data.test` being `true` marks a test payload; receivers should tell it apart from real events by it. When the subscription is limited to one customer the envelope carries that `customerId`. The endpoint finishes sending synchronously (with the subscription's maximum retries and timeout), and every result is written to the delivery log:

```json
{ "success": true, "deliveries": [{ "deliveryId": "…", "deliveryKey": "whd_…", "status": "delivered", "httpStatus": 200, "attempts": 1, "durationMs": 183 }] }
```

`status` is `delivered` or `failed`; a failure adds `error`. A subscription that does not exist is `404`; **a disabled subscription is `422` and nothing is sent** (the same rule as for business events).

### 6.4 Batch replay of failed deliveries {#admin-replay-failed}

`POST /api/admin/webhook-deliveries/replay-failed`

| Field | Type | Meaning |
| --- | --- | --- |
| `webhookId` | string | Only this subscription's deliveries; omit for every active subscription |
| `sinceHours` | integer | How far back, 1 to 720, 24 by default |
| `limit` | integer | How many deliveries to handle at most, 1 to 50, 20 by default |
| `includeStalePending` | boolean | Whether to also resend the ones "queued for more than 2 minutes without going out"; `true` by default |

```json
{ "success": true, "total": 3, "succeeded": 2, "failed": 0, "skipped": 1, "results": [{ "deliveryId": "…", "status": "delivered", "httpStatus": 200 }, { "deliveryId": "…", "status": "skipped", "httpStatus": 0 }] }
```

`skipped` counts the records that the queue or the recovery sweep is delivering at that moment, which are not taken out of their hands. An invalid request body is `422`. Writes the audit entry `replay_failed_webhook_deliveries`.

### 6.5 Single retry {#admin-retry-delivery}

`POST /api/admin/webhook-deliveries/{id}/retry` (no request body). Sends the original payload stored in the delivery log once more, unchanged (the timestamp in the signature is new):

```json
{ "success": true, "deliveryId": "…", "deliveryKey": "whd_…", "status": "delivered", "httpStatus": 200, "attempts": 1, "durationMs": 141 }
```

| Status | When |
| --- | --- |
| `401` | Not signed in |
| `403` | Missing the "Roles: manage" permission point |
| `404` | The delivery record does not exist; or its subscription was deleted |
| `409` | The delivery is queued or freshly claimed and is being handled by the queue (one that has been waiting for more than 2 minutes can be taken over) |

Writes the audit entry `retry_webhook_delivery`.
