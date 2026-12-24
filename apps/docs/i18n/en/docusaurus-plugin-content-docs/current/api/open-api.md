---
title: "Open API usage specification (/api/v1)"
description: "The shared conventions, authentication and scopes, rate limits and quota, idempotency and dedupe, error format, and every /api/v1 endpoint explained one by one"
sidebar_position: 11
---

This page is the usage specification of the open API (`/api/v1/*`): the conventions shared by every endpoint first, then each endpoint. It is written for integrators who connect AutoBOM to an ERP / PLM / MES / CI pipeline, or who write their own client. For the background on enterprise integration and the Odoo addon see [Public API v1 and enterprise integration](/api/integrations); for the whole API surface see the [API overview](/api/overview).

Every rule here comes from the route and service code (`apps/web/src/app/api/v1/`, `modules/platform/services/apiKeys.ts`, `apiUsage.ts`, `modules/integrations/services/`). The machine-readable specification is **OpenAPI 3.1.0**: `GET /api/v1/openapi.json` (no authentication, cached for 60 seconds). This page, that specification and the implementation were checked against each other line by line: the status codes and request bodies declared for every operation, and the success and failure columns of the [endpoint index](#index) below, are kept in step with the implementation by tests that make real requests.

## Conventions {#conventions}

| Item | Convention |
| --- | --- |
| Base URL | `https://<your-domain>/api/v1`. When `PAYLOAD_SERVER_URL` is set, `servers[0].url` of the OpenAPI document is that URL plus `/api/v1` |
| Request body | `Content-Type: application/json` (UTF-8); file uploads use `multipart/form-data` |
| Identifiers | Resource IDs are strings (UUIDs), including `{id}` in paths |
| Time | ISO 8601 in UTC, for example `2026-12-05T16:00:00.000Z` |
| Success | `{ "success": true, "data": … }`; list endpoints add `pagination: { page, limit, totalDocs, totalPages }` |
| Failure | `{ "success": false, "message": "…", "details": {…} }`, see [Error format](#errors) |
| Error text | `message` is for humans (one of the six languages, following the language of the request). **Branch on the HTTP status and the `code`, never parse the text** |
| Stable contract | The fields of `data` are the public contract. `stagingStats` and `finalStats` in `GET /api/v1/jobs/{id}` are internal statistics whose fields change between versions — do not depend on them |
| Liveness | `GET /api/v1/health` needs no authentication: database, Redis and object storage are probed in parallel with a 2-second timeout each; 200 when all pass, otherwise 503, with each probe's result in the body (ok or not, plus a `reason` category; never the driver's own message — see [Observability › Health check](/dev/observability#health)). When the probe code itself fails unexpectedly the response is a 500 with a tracking ID, as for every other endpoint |

## Authentication {#auth}

### With an API key {#api-key}

Issue keys in the admin panel's integration desk (`/admin/integrations`, needs the "Roles: manage" permission point). The full key is shown once, in the issue response: `abk_live_` followed by 48 hexadecimal characters. Only the first 16 characters (the prefix) and a SHA-256 hash are stored. Send it in one of two request headers:

```http
Authorization: Bearer abk_live_0123456789abcdef…
```

```http
X-API-Key: abk_live_0123456789abcdef…
```

A value in the `Authorization` header counts as an API key only when it starts with `abk_` (otherwise it is treated as a sign-in session token); `X-API-Key` wins when both are present. Revoke a leaked key in the integration desk; it stops working immediately.

A key is **bound to an account** and may be limited to certain customers:

- The scopes decide which endpoints the key may call (next section). Whether a call succeeds also depends on the bound account having the matching permission points — the two are intersected.
- When "allowed customers" are set on the key, they are intersected with the customer scope of the bound account: the key **only ever narrows, never widens**.
- When the bound account is disabled or deleted, the key stops working (401). Create a dedicated account for each integration and give its role only the permission points it needs.

### With a sign-in session {#session}

When no API key is present, the endpoints accept the session cookie of a signed-in user and decide by that account's permission points. This is for pages inside the browser calling their own API; scripts have to send `Origin` and the same-site marker as well (see [Authentication endpoints](/api/auth#api-clients)). Session authentication allows 240 requests per minute per account and has no daily quota.

### Status codes when authentication fails {#auth-errors}

| Status | `message` | When |
| --- | --- | --- |
| 401 | `请提供有效的 API 密钥或先登录。` | No key and no session |
| 401 | `API 密钥无效。` | The key does not exist or was copied wrongly |
| 401 | `API 密钥已吊销。` | The key was revoked |
| 401 | `API 密钥已过期。` | Past the expiry set when it was issued |
| 401 | `API 密钥绑定的账号不可用或已停用。` | The bound account was disabled or deleted |
| 403 | `该 API 密钥缺少「boms:write」作用域。` | The key lacks a scope this endpoint requires |
| 403 | `当前账号没有「BOM：导出」权限。` | The bound (or signed-in) account lacks the matching permission point |
| 403 | `当前账号或 API 密钥无权访问该客户。` | The customer of the request is outside the scope of the key or the account |

Rejected requests are counted as "denied" on the key's usage for the day, visible on the usage panel of the integration desk.

## Scopes {#scopes}

Pick at least one scope when issuing a key. A scope corresponds to a permission point of the account: a key with a scope whose bound account lacks the permission point still gets 403.

| Scope | Permission point | Endpoints it allows |
| --- | --- | --- |
| `boms:read` | BOM: view | Read the BOM list and details, export results, read jobs and usage; synchronous conversion with `persist: false`; the Odoo ECO diff; the version compare and the list and details of compare records |
| `boms:write` | BOM: upload and convert | Asynchronous conversion (JSON and Odoo), Excel import; synchronous conversion with `persist: true` |
| `materials:read` | Materials: view | Search materials, batch matching |
| `libraries:read` | Materials: view | List and view material libraries (`GET /material-libraries`, `GET /material-libraries/{id}`) (since v2.33.0); member list, revision history and export (since v2.34.0) |
| `libraries:write` | Material libraries: manage own | Create, rename and delete your own material libraries, import material sheets into a library, manage members and restore revisions (since v2.33.0; members and restore since v2.34.0) |
| `customers:read` | Customers: view | Customer list and customer details (since v2.33.0) |
| `customers:write` | Customers: edit | Create and update customers (since v2.34.0) |
| `projects:read` | Customers: view | List projects within the customer scope (since v2.34.0) |
| `projects:write` | Customers: edit | Create projects (since v2.34.0) |
| `materials:write` | Materials: edit | (Reserved) no endpoint requires only this today |
| `deliveries:read` | BOM: view | Read the delivery ledger |
| `deliveries:write` | BOM: export | Create delivery packages; every call that writes BOM content out of AutoBOM: sync-all, Odoo push, `pushBack`, Jira issues, Confluence pages, retry of the automatic sync |
| `reports:read` | BOM: view | The operations report |
| `reviews:write` | BOM: manual review | Carrying the baseline's review decisions over in the version compare, creating compare records, deciding, reverting and finalizing (since v2.21.0); revoking a whole review batch of compare decisions |
| `files:write` | Data: maintain | Deleting records from the file library (listing, viewing and downloading go with `boms:read`) |
| `webhooks:manage` | Roles: manage | (Reserved) no endpoint requires only this today |
| `files:write` | Data: maintenance | Deleting records of the file library (since v2.28.0); viewing and downloading the file library goes with `boms:read` |
| `solder:read` | BOM soldering: view | Solder board list, details and view data; reading and writing one's own soldering progress; issuing embed tokens (since v2.28.0) |
| `solder:write` | BOM soldering: upload and delete | Creating solder boards (multipart upload); deleting solder boards (since v2.28.0) |
| any scope | — | `GET /api/v1/usage`, `GET /api/v1/usage/export` |

## Rate limit, quota and usage {#limits}

### Per-minute rate limit {#rate-limit}

- Counted **per key**, fixed window of 60 seconds. "Requests per minute" is set when the key is issued: 120 by default, 10 to 10,000.
- Every response carries `X-RateLimit-Limit` (the ceiling), `X-RateLimit-Remaining` (left in this window) and `X-RateLimit-Reset` (Unix seconds when the window ends); a blocked response also carries `Retry-After` (seconds to wait).
- Over the limit the response is `429` with `code` `rate_limited` (see [Error format](#errors). The counters live in Redis and are shared by all instances; when Redis is unavailable the count falls back to the process memory.
- Beyond requests per minute, each request has row and size limits — see [Size and row limits](#size-limits).

### Daily conversion quota {#quota}

- A key may have a "daily conversion quota" (1 to 1,000,000; empty means unlimited). Each accepted new conversion counts once on the five conversion endpoints: `POST /convert` (with `persist: true`), `POST /convert/async`, `POST /boms/import`, and the Odoo `convert-bom` (with `persist` or `pushBack`) and `convert-bom/async`.
- **Idempotent replays and failed requests do not use the quota**; the slot is taken only after the endpoint has confirmed "this is not a replay", so a replay still returns the existing result once the quota is exhausted. Asynchronous endpoints count on acceptance and are not refunded when the job fails later.
- A "day" is the calendar day of the `API_USAGE_TIMEZONE` environment variable (`Asia/Shanghai` by default).
- With the quota exhausted the response is `429` with `code` `quota_exceeded`; the `Retry-After` header is the number of seconds until the quota resets. When usage reaches an alert threshold (80% and 100% by default) the account bound to the key gets an in-app notification and an email.

### Reading usage {#usage}

`GET /api/v1/usage?days=7` (1 to 90 days) and `GET /api/v1/usage/export?days=30` (CSV): with a key you see that key's own numbers, signed in you see all of your own keys. The fields and the CSV format are in [Usage accounting and daily conversion quota](/api/integrations#usage).

## Idempotency and dedupe {#idempotency}

Retrying after a network timeout is normal, so every endpoint that creates data defines what a repeated request does. **Give every conversion an `Idempotency-Key` request header (at most 200 characters) and retry with the same key after a timeout.**

| Endpoint | Dedupe key | Response to a repeated request |
| --- | --- | --- |
| `POST /convert` (`persist: true`) | The same `Idempotency-Key` for the same customer (content does not matter) | `200`, `idempotentReplay: true`, `bomFileId` of the existing BOM |
| `POST /convert` (`persist: false`) | Not deduplicated — computed every time | — |
| `POST /convert/async` | The same `Idempotency-Key` for the same customer; **or** identical content (customer, `versionLabel` and rows all the same, even with a new key) | `200`, `duplicate: true`, `jobId` of the existing job; `bomFileId` and `exportUrl` too once that job has completed |
| `POST /boms/import` | The SHA-256 of the file and the customer (**not** `Idempotency-Key`, **not** `versionLabel`) | `200`, `duplicate: true`, `bomFileId` of the existing BOM |
| Odoo `convert-bom` / `convert-bom/async` | Same as the synchronous and asynchronous endpoints above | Same |
| `POST /integrations/odoo/push` | The traceability ledger of this connection for this BOM | `200`, `action: updated` (updated in place, nothing created) |
| `POST /integrations/jira/issues` | Whether an open issue exists for this BOM on this connection | `200`, `action: updated` (`201`, `action: created` when the remote issue is closed) |
| `POST /integrations/confluence/publish` | Whether a page was published for this BOM on this connection | `200`, `action: updated` (page version incremented) |
| `POST /boms/compare/sessions` | One open record per pair of versions | `200`, the open record is returned and nothing is created |
| `POST /boms/{id}/carry-over` | Rows of the target that already have a decision are skipped | `200`; on a replay `carriedCount` counts only the rows not carried over yet, decisions are not written twice |
| `POST /boms/compare/sessions/{id}/decisions` | Append-only: deciding the same row the same way again only records one more entry, decisions are not written twice | `200` |

A few points to keep in mind:

- **To convert the same content again** (after the material library or the rules changed): for asynchronous JSON use a new `versionLabel`; for Excel change the file (even one cell) — the same file for the same customer is converted exactly once; or "re-run matching" on the resulting BOM in the workbench.
- Synchronous conversion with `persist: true` and **no** `Idempotency-Key` is not deduplicated: repeating the same content creates another BOM.
- "Dedupe and create the job" is serialized per customer and dedupe key, so two identical requests arriving at once are accepted once. In a rare case where the wait for the lock exceeds 5 seconds the call continues without the lock and that one request may be accepted twice — another reason to use idempotency keys on your side.
- When deduplicating asynchronous jobs, a job that **completed but whose BOM was rolled back or deleted** does not count as a duplicate and is accepted again.

## Size and row limits {#size-limits}

| Item | Limit | When exceeded |
| --- | --- | --- |
| Rows of the synchronous `POST /convert` and the Odoo `convert-bom` | 500 rows (fixed) | `413`, the message points to the asynchronous endpoints |
| Rows of the asynchronous `POST /convert/async` and the Odoo `convert-bom/async` | 10,000 rows (environment variable `ASYNC_CONVERT_MAX_ROWS`) | `413` |
| Request body of the asynchronous endpoints | 50 MB (environment variable `BOM_UPLOAD_MAX_BYTES`) | `413` |
| File of the Excel upload `POST /boms/import` | 50 MB (same variable); `.xlsx` and `.xlsm` only | `413` / `422` |
| Each file of the two-file compare `POST /boms/compare/files` | 50 MB (same variable); `.xlsx` and `.xlsm` only | `413` / `422` |
| Batch matching `POST /materials/match` | 100 items per call | `413` |
| Single file of the solder board upload `POST /solder/boards` (pick-and-place, BOM, outline and ibom page each counted on its own) | 10 MB | `413` |
| Reference designators of a solder board (pick-and-place boards; boards built from an ibom page are not checked against this) | 20,000 | `413` |
| Request body of the four version-compare and decision endpoints that take one (create a compare record, decide, carry over, revoke a batch) and of the embed-token issue | 64 KB | `413` |
| `limit` of list endpoints | 100 for `/boms` and `/materials`; 200 for `/boms/{id}` and `/deliveries`; 100 for `/boms/compare/sessions`, `/files` and `/solder/boards` | Clamped to the maximum, no error; above 100 on `/boms/compare/sessions` and `/files` answers `422` |

The synchronous conversion endpoint has no separate body limit, but the 500-row ceiling bounds it.

## Asynchronous jobs {#jobs}

The Excel import and both asynchronous conversion endpoints follow "accept → run in the background → fetch the result":

1. **Accept**: the response is `202` with `jobId` and `statusUrl` (`/api/v1/jobs/{jobId}`). Everything that can be validated is validated at acceptance (customer, profiles, templates, project, row numbers), so a `202` is never followed by a parameter error.
2. **Poll**: `GET /api/v1/jobs/{jobId}` (needs `boms:read`). `status` is one of `queued`, `running`, `completed`, `failed`, `cancelled`, `skipped`. Poll every 2 to 5 seconds with an overall timeout (the SDKs default to 600 seconds).
3. **Fetch**: once the job is completed, `result` and `bomFileId` are set; read the standardized result with `GET /api/v1/boms/{bomFileId}/export?format=json`.
4. **Or wait for the event** (optional): subscribe to the outbound webhooks `bom.import.completed` / `bom.import.failed` and skip polling. The failure event is sent only after the background retries are exhausted.

A background job is attempted at most 3 times automatically (exponential backoff starting at 3 seconds). During the intermediate failures the job already shows `failed`, yet the queue will retry — **treat "finally failed" as having received the `bom.import.failed` event, or the status staying `failed`.** After a final failure someone with the "Import jobs: retry" permission retries in the workbench (the open API has no endpoint to retry or cancel jobs).

## Error format {#errors}

Every endpoint returns errors in the same shape:

```json
{
  "success": false,
  "message": "请求参数不合法",
  "details": { "fieldErrors": { "rows": ["Required"] } }
}
```

| Status | When | What to do |
| --- | --- | --- |
| 400 | The body of an asynchronous endpoint, of "retry the automatic sync", of the three version-compare endpoints that take a body or of the embed-token issue is not valid JSON; a business precondition is not met | Fix the request; do not retry. When a synchronous endpoint cannot read the body as JSON it answers 422 "invalid parameters" |
| 401 | Authentication failed, see [above](#auth-errors); when pushing or writing back to Odoo it can also mean Odoo refused the connection's credentials | Check the key; revoke it if it leaked |
| 403 | A scope is missing, the account lacks a permission point, or the customer is out of scope; when creating a delivery package, the customer requires four-eyes approval before delivery and the BOM has not passed it | Add the scope or permission as the message says; do not retry |
| 404 | The customer, BOM, job or connection does not exist; **also 404 when you may not access it** (it does not reveal whether the resource exists) | Check the ID and the customer scope |
| 409 | Another background job is running on this BOM (only when retrying the automatic sync, after a 15-second wait for the lock) | Retry later |
| 413 | Rows, items or size over the limit | Split the request or use an asynchronous endpoint |
| 422 | Validation failed (`details` has the per-field errors); a referenced conversion profile, matching profile, export template or project does not exist or is unavailable; the connection is disabled or of the wrong type; the Excel import's body is not a form, lacks a field or has the wrong file extension; the `status` of the BOM list is not a parse status; the synchronous Odoo conversion sets `pushBack` without a `connectionId`; a precondition of the version compare or of a decision is not met (the two BOMs are not of the same customer, the row needs no decision, the record is finalized, a record with undecided rows cannot be finalized, the baseline row has no decision when keeping the baseline, the batch to revoke holds no revocable decision); deleting a file-library record that is still referenced by a BOM or a compare record | Fix the request; `details` has the per-field errors |
| 429 | Per-minute rate limit (`code: rate_limited`) or the daily quota is exhausted (`code: quota_exceeded`) | Rate limit: wait for `Retry-After`, then retry. Quota: wait for the next day or ask an administrator to raise it |
| 502 | The external system (Odoo / Jira / Confluence) call failed, or the system did not answer (name not resolvable, connection refused, timeout); `code: upstream_error` | The reason is in `message`: check that system and the connection settings; safe to retry later (these endpoints are idempotent) |
| 500 | Any other unexpected failure; `code: internal_error` | `message` is a generic text carrying the tracking ID `requestId` (the `x-request-id` response header holds the same value); the internal server-side reason is not returned. Contact the administrator with the tracking ID; on the ops dashboard the administrator finds which API failed, when and why from it; retrying a creating endpoint with an idempotency key is safe |

Both kinds of `429` carry machine-readable details, and the SDKs branch on `code`:

```json
{ "success": false, "message": "请求过于频繁，请在 27 秒后重试。", "code": "rate_limited", "details": { "limit": 120, "windowSec": 60 } }
```

```json
{
  "success": false,
  "message": "这把 API 密钥今天的转化额度已用完，等到下个自然日恢复，或请管理员调整额度。",
  "code": "quota_exceeded",
  "details": { "limit": 100, "used": 100, "day": "2026-12-05", "timeZone": "Asia/Shanghai", "resetsAt": "2026-12-05T16:00:00.000Z", "retryAfterSec": 36000 }
}
```

The `502` and `500` bodies also carry a `code` (`upstream_error`, `internal_error`); the SDKs do not branch on those and raise the generic `AutoBOMError`. An unexpected failure looks like this — `requestId` is the tracking ID to give the administrator when reporting it (the message is in Chinese because the request carried no `autobom-locale` cookie):

```json
{ "success": false, "message": "服务处理失败，请稍后重试。如果一直失败，请把追踪号告诉管理员：A1B2C3D4E5F6", "code": "internal_error", "requestId": "A1B2C3D4E5F6" }
```

## Endpoint index {#index}

| Method and path | Scope | Success | Failure | Purpose |
| --- | --- | --- | --- | --- |
| `GET /health` | none | 200 | 503, 500 | Liveness |
| `GET /openapi.json` | none | 200 | 500 | OpenAPI 3.1.0 |
| `POST /convert` | `boms:read`; `boms:write` with `persist: true` | 200; 201 on the first persisted call | 401, 403, 404, 413, 422, 429, 500 | Synchronous conversion of structured JSON |
| `POST /convert/async` | `boms:write` | 202; 200 for a duplicate | 400, 401, 403, 404, 413, 422, 429, 500 | Asynchronous conversion of structured JSON |
| `POST /boms/import` | `boms:write` | 202; 200 for a duplicate | 401, 403, 404, 413, 422, 429, 500 | Asynchronous Excel import |
| `GET /jobs/{id}` | `boms:read` | 200 | 401, 403, 404, 429, 500 | Job status and result |
| `POST /jobs/{id}/retry-auto-sync` | `deliveries:write` | 200 | 400, 401, 403, 404, 409, 422, 429, 500 | Retry the failed targets of the automatic sync |
| `GET /boms` | `boms:read` | 200 | 401, 403, 422, 429, 500 | BOM list |
| `GET /boms/{id}` | `boms:read` | 200 | 401, 403, 404, 422, 429, 500 | BOM details with paged rows; `layer` filters by placement layer |
| `GET /boms/{id}/export` | `boms:read` | 200 | 401, 403, 404, 429, 500 | Export the standardized result |
| `GET /boms/compare` | `boms:read` | 200 | 401, 403, 404, 422, 429, 500 | Version compare: the five kinds of differences and the rows whose decisions can be carried over |
| `GET /boms/compare/sessions` | `boms:read` | 200 | 401, 403, 422, 429, 500 | List of compare records |
| `POST /boms/compare/sessions` | `reviews:write` | 200 | 400, 401, 403, 404, 413, 422, 429, 500 | Create a compare record (the open one is returned when it already exists) |
| `GET /boms/compare/sessions/{id}` | `boms:read` | 200 | 401, 403, 404, 429, 500 | One compare record |
| `POST /boms/compare/sessions/{id}/decisions` | `reviews:write` | 200 | 400, 401, 403, 404, 413, 422, 429, 500 | Decide one row |
| `DELETE /boms/compare/sessions/{id}/decisions/{decisionId}` | `reviews:write` | 200 | 401, 403, 404, 422, 429, 500 | Revert one decision |
| `POST /boms/compare/sessions/{id}/finalize` | `reviews:write` | 200 | 401, 403, 404, 422, 429, 500 | Finalize a compare record |
| `POST /boms/{id}/carry-over` | `reviews:write` | 200 | 400, 401, 403, 404, 413, 422, 429, 500 | Carry the baseline's review decisions over in bulk |
| `POST /boms/compare/files` | `boms:write`; plus `deliveries:write` for the Excel | 200 | 401, 403, 413, 422, 429, 500 | Direct compare of two uploaded files (JSON or merged Excel) |
| `GET /boms/compare/sessions/{id}/export` | `boms:read` plus `deliveries:write` | 200 | 401, 403, 404, 422, 429, 500 | Excel export of a compare record |
| `POST /boms/compare/sessions/{id}/decisions/revoke-batch` | `reviews:write` | 200 | 400, 401, 403, 404, 413, 422, 429, 500 | Revoke a whole review batch of decisions |
| `GET /files` | `boms:read` | 200 | 401, 403, 422, 429, 500 | File library list (within the caller's visibility) |
| `GET /files/{id}` | `boms:read` | 200 | 401, 403, 404, 429, 500 | Metadata of one file |
| `GET /files/{id}/download` | `boms:read` | 200 | 401, 403, 404, 429, 500 | Download the original file |
| `DELETE /files/{id}` | `files:write` | 200 | 401, 403, 404, 422, 429, 500 | Delete a file-library record (refused while referenced) |
| `GET /materials` | `materials:read` | 200 | 401, 403, 422, 429, 500 | Search materials (pass `libraryId` to list one library only) |
| `GET /material-libraries` | `libraries:read` | 200 | 401, 403, 429, 500 | Usable material libraries (the system library and your own private ones); since v2.33.0 |
| `POST /material-libraries` | `libraries:write` | 201 | 401, 403, 422, 429, 500 | Create your own private material library |
| `GET /material-libraries/{id}` | `libraries:read` | 200 | 401, 403, 404, 429, 500 | One material library |
| `PATCH /material-libraries/{id}` | `libraries:write` | 200 | 401, 403, 422, 429, 500 | Rename or change the description |
| `DELETE /material-libraries/{id}` | `libraries:write` | 200 | 401, 403, 422, 429, 500 | Delete your own private library (refused while referenced) |
| `POST /material-libraries/{id}/import` | `libraries:write` | 202; duplicate 200 | 401, 403, 413, 422, 429, 500 | Import a material sheet into a library (Excel, async via queue and worker) |
| `GET /material-libraries/{id}/members` | `libraries:read` | 200 | 401, 403, 422, 429, 500 | Members of a material library; since v2.34.0 |
| `POST /material-libraries/{id}/members` | `libraries:write` | 200 | 401, 403, 422, 429, 500 | Add a member or change a member's role |
| `DELETE /material-libraries/{id}/members` | `libraries:write` | 200 | 401, 403, 422, 429, 500 | Remove a member from a material library |
| `GET /material-libraries/{id}/revisions` | `libraries:read` | 200 | 401, 403, 422, 429, 500 | Revision history of a material library (with diff summary) |
| `POST /material-libraries/{id}/revisions` | `libraries:write` | 200 | 401, 403, 422, 429, 500 | Restore a material library to a revision (recorded as a new revision) |
| `GET /material-libraries/{id}/export` | `libraries:read` | 200 | 401, 403, 422, 429, 500 | Export a material library as an Excel workbook |
| `GET /customers` | `customers:read` | 200 | 401, 403, 422, 429, 500 | Customer list (within the customer scope) |
| `POST /customers` | `customers:write` | 201 | 401, 403, 422, 429, 500 | Create a customer |
| `GET /customers/{id}` | `customers:read` | 200 | 401, 403, 404, 429, 500 | One customer |
| `PATCH /customers/{id}` | `customers:write` | 200 | 401, 403, 404, 422, 429, 500 | Update a customer |
| `GET /projects` | `projects:read` | 200 | 401, 403, 429, 500 | Projects within the customer scope |
| `POST /projects` | `projects:write` | 201 | 401, 403, 422, 429, 500 | Create a project |
| `GET /materials/{id}/usage` | `materials:read` | 200 | 401, 403, 404, 429, 500 | Usage records of one material (reuse statistics) |
| `POST /materials/match` | `materials:read` | 200 | 401, 403, 413, 422, 429, 500 | Batch matching |
| `GET /deliveries` | `deliveries:read` | 200 | 401, 403, 429, 500 | Delivery ledger |
| `POST /deliveries` | `deliveries:write` | 201 | 401, 403, 404, 422, 429, 500 | Create a delivery package |
| `GET /reports/analytics` | `reports:read` | 200 | 401, 403, 429, 500 | Operations report |
| `GET /usage`, `GET /usage/export` | any | 200 | 401, 429, 500 | Usage report and CSV |
| `POST /integrations/odoo/convert-bom` | `boms:read`; `boms:write` with `persist`; plus `deliveries:write` with `pushBack` | 200 | 401, 403, 404, 413, 422, 429, 500, 502 | Synchronous conversion of an Odoo BOM |
| `POST /integrations/odoo/convert-bom/async` | `boms:write`; plus `deliveries:write` with `pushBack` | 202; 200 for a duplicate | 400, 401, 403, 404, 413, 422, 429, 500 | Asynchronous conversion of an Odoo BOM |
| `POST /integrations/odoo/push` | `deliveries:write` | 200 | 401, 403, 404, 422, 429, 500, 502 | Push a converted BOM to Odoo |
| `POST /integrations/odoo/eco-diff` | `boms:read` | 200 | 401, 403, 404, 422, 429, 500 | Engineering change diff of two BOM versions |
| `POST /integrations/jira/issues` | `deliveries:write` | 201 created / 200 updated | 401, 403, 404, 422, 429, 500, 502 | Create or update the Jira issue of a BOM |
| `POST /integrations/jira/webhook` | none (signed) | 200 | 400, 401, 500 | Receive status changes from Jira |
| `POST /integrations/confluence/publish` | `deliveries:write` | 201 created / 200 updated | 401, 403, 404, 422, 429, 500, 502 | Publish the conversion report to Confluence |
| `POST /integrations/sync-all` | `deliveries:write` | 200 | 401, 403, 404, 422, 429, 500 | Sync to every connection of the customer |
| `GET /files` | `boms:read` | 200 | 401, 403, 422, 429, 500 | File library list (since v2.28.0) |
| `GET /files/{id}` | `boms:read` | 200 | 401, 403, 404, 429, 500 | One file's metadata and reference status |
| `GET /files/{id}/download` | `boms:read` | 200 | 401, 403, 404, 429, 500 | Download the original file |
| `DELETE /files/{id}` | `files:write` | 200 | 401, 403, 404, 422, 429, 500 | Delete an unreferenced file library record |
| `POST /boms/compare/files` | `boms:write`; the Excel also needs `deliveries:write` | 200 | 401, 403, 413, 422, 429, 500 | Direct compare of two uploaded files |
| `GET /boms/compare/sessions/{id}/export` | `boms:read` + `deliveries:write` | 200 | 401, 403, 404, 422, 429, 500 | Excel export of a compare record |
| `POST /boms/compare/sessions/{id}/decisions/revoke-batch` | `reviews:write` | 200 | 400, 401, 403, 404, 413, 422, 429, 500 | Revert a whole review batch |
| `GET /solder/boards` | `solder:read` | 200 | 401, 403, 422, 429, 500 | Solder board list (since v2.28.0) |
| `POST /solder/boards` | `solder:write` | 201 | 401, 403, 404, 413, 422, 429, 500 | Create a solder board (multipart upload) |
| `GET /solder/boards/{id}` | `solder:read` | 200 | 401, 403, 404, 429, 500 | Solder board details |
| `DELETE /solder/boards/{id}` | `solder:write` | 200 | 401, 403, 404, 429, 500 | Delete a solder board (only one's own) |
| `GET /solder/boards/{id}/pcbdata` | `solder:read` | 200 | 401, 403, 404, 429, 500 | View data (pcbdata) |
| `GET /solder/boards/{id}/progress` | `solder:read` | 200 | 401, 403, 404, 429, 500 | One's own soldering progress |
| `PUT /solder/boards/{id}/progress` | `solder:read` | 200 | 401, 403, 404, 422, 429, 500 | Overwrite one's own soldering progress |
| `POST /solder/boards/{id}/embed-token` | `solder:read` | 200 | 400, 401, 403, 404, 413, 422, 429, 500 | Issue an embed token (embed the viewer elsewhere) |

The failure column lists every failure status the endpoint can answer with; it matches the responses declared for each operation in `openapi.json`. 401, 429 and 500 are possible on every endpoint that needs authentication, and 403 on every endpoint that requires a scope; when each of them happens is in [Error format](#errors) and in the description of each operation in `openapi.json`.

## Conversion and jobs {#conversion}

### `POST /convert`: synchronous conversion of structured JSON {#convert}

Matching runs inside the request; at most 500 rows per call. `persist: false` is a stateless real-time match (nothing is stored); `persist: true` stores the BOM with a complete matching run and candidates, after which it can be reviewed, exported and synced to external systems in the workbench.

```json
{
  "customerCode": "ACME",
  "versionLabel": "MAINBOARD-V4",
  "matchingProfileId": null,
  "topK": 3,
  "persist": true,
  "rows": [
    { "rowNo": 1, "refdes": "C1", "manufacturerPN": "GRM188R71C104KAALD", "customerPartNumber": "", "description": "100nF 0402", "packageRaw": "0402", "qty": 4, "externalLineId": "501" }
  ]
}
```

| Field | Required | Meaning |
| --- | --- | --- |
| `customerId` / `customerCode` | one of the two | The customer |
| `rows` | yes | 1 to 500 rows |
| `persist` | no | `false` by default |
| `versionLabel` | no | Version label, at most 200 characters; defaults to `API-BOM-<date>` |
| `matchingProfileId` | no | Matching profile; when omitted: the customer's preferred matching profile (a customer preference), then customer default, then global default, then system default - the same order as upload and re-run |
| `materialLibraryId` | no | Which material library to look materials up in (libraries are described in [Materials and material governance APIs](/api/materials#libraries)); the system library when omitted. `422` when the library does not exist, `403` when the current account cannot use it |
| `topK` | no | Candidates returned per row, 1 to 10, default 3 |
| Header `Idempotency-Key` | always send it with `persist: true` | At most 200 characters; used for dedupe only with `persist: true` |

Row fields (all optional, but at least one of `manufacturerPN`, `customerPartNumber`, `description`, otherwise the row has nothing to match on): `rowNo` (a positive integer, unique within the request; rows without one are numbered from 1 in order), `refdes`, `customerPartNumber`, `manufacturerPN`, `description`, `packageRaw`, `qty` (default 1), `layer`, `externalLineId` (your own reference to the row, returned unchanged in exports).

The response `data`: `persisted`, `idempotentReplay`, `bomFileId` (`null` when not persisted), `customerId`, `customerCode`, `customerName`, `versionLabel`, `ruleVersion`, `matchingProfile`, `summary` (`totalRows`, `matchedRows`, `unmatchedRows`, `matchRatePct`, `confidenceCounts`) and `rows[]`. Each row: the input fields plus `matched`, `materialCode`, `normalizedName`, `manufacturer`, `resolvedManufacturerPN`, `resolvedPackage`, `category`, `lifecycleStatus`, `score`, `confidence` (`high` / `medium` / `low` / `unmatched`), `unmatchedReason` and `candidates[]` (ranked, with the score, source and reasoning). An idempotent replay has no `ruleVersion` and `matchingProfile`.

### `POST /convert/async`: asynchronous conversion of structured JSON {#convert-async}

A JSON body whose rows have the same structure as the synchronous endpoint, plus the conversion profile and the project:

| Field | Required | Meaning |
| --- | --- | --- |
| `customerId` / `customerCode` | one of the two | The customer |
| `rows` | yes | 1 to 10,000 rows; same structure as the [synchronous endpoint](#convert) |
| `versionLabel` | no | At most 200 characters; part of the content dedupe |
| `conversionProfileId`, `matchingProfileId`, `exportTemplateId` | no | The conversion profile; 422 when one does not exist |
| `materialLibraryId` | no | Which material library to match against; the system library when omitted. `422` when the library does not exist, `403` when the current account cannot use it |
| `projectId` | no | Must exist and belong to the customer |
| `carryOverFromBomId` | no | The base BOM whose manual decisions to carry over; needs the "manual review" permission and the auto carry-over switch in the system settings |
| Header `Idempotency-Key` | always send it | At most 200 characters |

Rows with none of the three matchable fields go to staging only and are not matched; their row numbers come back in `invalidRows`; when every row is invalid the response is 422. After acceptance the background runs **exactly the same pipeline as an Excel upload**.

```json
{ "jobId": "…", "storedFileId": "…", "sha256": "…", "rowCount": 1200, "invalidRows": [4, 7], "maxRows": 10000, "status": "queued", "statusUrl": "/api/v1/jobs/…" }
```

### `POST /boms/import`: asynchronous Excel import {#bom-import}

`multipart/form-data`:

| Field | Required | Meaning |
| --- | --- | --- |
| `file` | yes | `.xlsx` or `.xlsm`, at most 50 MB |
| `customerId` / `customerCode` | one of the two | The customer |
| `versionLabel` | no | Version label, at most 200 characters; the original file name when omitted. **Not part of the dedupe** |
| `conversionProfileId`, `importProfileId`, `matchingProfileId`, `exportTemplateId`, `projectId` | no | Conversion profile, import profile, matching profile, export template, project |
| `arrangement` | no | Layout for the import profile: `列` (columns; the default), `行` (rows) or `列，有合并` (columns with merged cells). Send the Chinese value as is |
| `matchMode` | no | `性能优先` (performance first; the default) or `MPN优先` (MPN first). Send the Chinese value as is |
| `needGearQuery` | no | `true` / `on` |

```json
{ "jobId": "…", "storedFileId": "…", "sha256": "…", "status": "queued", "statusUrl": "/api/v1/jobs/…", "exportUrlTemplate": "/api/v1/boms/{bomFileId}/export?format=odoo_json" }
```

The body must be `multipart/form-data`: a JSON body answers 422 with a message telling you to upload a form. Uploading the same file for the same customer again, once a BOM has been produced from it, returns `200` with `duplicate: true`, `bomFileId`, `exportUrl` and `odooExportUrl`. The dedupe check looks at BOMs that already exist: re-uploading while the previous job is still queued accepts another job (`202`), and that job ends in failure when it finds the BOM with the same hash already there, so nothing is created twice. The import flow and import profiles are described in [BOM endpoints](/api/bom#import-profiles).

### `GET /jobs/{id}`: job status and result {#job}

```json
{
  "id": "…", "jobType": "bom_import", "status": "completed",
  "bomFileId": "…", "bomStatus": "completed",
  "inputFormat": "json", "versionLabel": "MAINBOARD-V4",
  "result": { "bomFileId": "…", "rowCount": 1200, "matchedRows": 1100, "pendingRows": 100, "conversionFileId": "…", "conversionFilename": "…" },
  "autoSync": null
}
```

`bomFileId`, `result` (only once completed), `inputFormat` (`excel` / `json`), `versionLabel` and `autoSync` (the summary of the automatic sync or `pushBack` when one ran, otherwise `null`) are the public contract; `bomStatus` is the status of the resulting BOM (`uploaded` / `parsing` / `parsed` / `matching` / `completed` / `failed`). A job that does not exist and a job you may not see are both 404.

### `POST /jobs/{id}/retry-auto-sync`: retry the failed automatic sync {#retry-auto-sync}

When the automatic sync that ran after a job completed left failed connections behind, this retries only the failed targets; the ones that succeeded are not pushed again. The body is optional: `{ "connectionIds": ["…"] }` (at most 50, to retry a subset). The response `data`: `importJobId`, `bomFileId`, `retriedCount` and `summary` (`status`, `total`, `succeeded`, `failed` and the result per connection). Only a completed job that really has failed records can be retried (otherwise 422).

## BOMs and export {#boms}

### `GET /boms`: BOM list {#list-boms}

Query parameters: `customerId`, `status` (the parse status of the BOM: `uploaded`, `parsing`, `parsed`, `matching`, `completed` or `failed`; any other value answers 422 and `details` lists the allowed ones), `page` (default 1), `limit` (default 20, at most 100), newest first. Each item: `id`, `versionLabel`, `customerId`, `customerName`, `parseStatus`, `lifecycleStatus` (`active` / `delivered` / `archived`), `rowCount`, `createdAt`. Only BOMs inside the customer scope of the key (or account) are returned.

### `GET /boms/{id}`: BOM details {#get-bom}

`page` (default 1), `limit` (default 50, at most 200). The query parameter `layer` returns the rows of one [placement layer](#bom-layer). `data`: `id`, `versionLabel`, `parseStatus`, `lifecycleStatus`, `rowCount`, `createdAt` and `rows[]` sorted by row number (`id`, `rowNo`, `refdes`, `customerPartNumber`, `manufacturerPN`, `description`, `packageRaw`, `qty`, `currentStatus`, plus the placement layer fields `layer` and `layerNos`).

#### Rows of one placement layer {#bom-layer}

Every row carries two fields (since v2.22.0): `layer` is the original text of the row's layer column, `layerNos` the derived layer numbers (an array of integers, ascending; `[]` when the row has no layer). Numbers come from the wording: `Top`-style text is layer 1, `Bottom`-style text is layer 2, plain numbers are taken as written (layer numbers of up to four digits), and a row placed on both sides has two numbers; empty cells, explicit "not placed", package-type wording (`SMD`, `插件`) and unrecognized text all give `[]`. The page's layer filter, grouping and export use the same rule — see [BOM details - Placement layers](/user-guide/bom-detail#placement-layers).

Query parameter `layer`: a layer number (`1`, `2`, `3`, …) returns only that layer's rows, `none` returns only the rows without a layer; `page`, `limit` and the returned `pagination` all count the filtered rows. Example: `GET /boms/{id}?layer=1&limit=200` fetches the components of layer 1. A `layer` that is not recognized (`top`, `0`, `1.5`, an empty string) returns 422. Layer numbers are not stored but derived when read: for a layer filter the server first reads every row's layer text of this BOM, then filters and pages. There is no open endpoint for the per-layer Excel export (the page's "Export scope" can).

### `GET /boms/{id}/export`: export the standardized result {#export}

The query parameter `format`:

| `format` | Returns | Use |
| --- | --- | --- |
| `json` (default; unknown values are treated as `json`) | JSON: `bomFileId`, `versionLabel`, `customerId`, `customerCode`, `customerName`, `summary`, `lines[]` | Reading back into your own system |
| `odoo_json` | JSON: an `odoo.mrp.bom.v1` payload — the BOM header, `products_to_upsert[]` (products to create or update) and `bom_line_ids[]` (the lines) | Writing into an Odoo `mrp.bom` |
| `odoo_csv` | A CSV file (UTF-8 with BOM, importable into Odoo) | Importing into Odoo by hand |

Each `json` line: the input fields, `externalLineId` (only when it was given), `matched`, `materialCode`, `normalizedName`, `manufacturer`, `resolvedManufacturerPN`, `resolvedPackage`, `category`, `lifecycleStatus`, `score`, `confidence`, `unmatchedReason`. A row's decision takes the manual review first (confirmed candidate, manual binding), otherwise the top candidate of the latest matching run; `score` 90 and above is `high`, 75 and above `medium`, else `low`. `materialCode` is the AB code of the material library (`AB` followed by digits, since 2026-12-19).

## Version compare and decisions {#compare}

Compare two revisions of a BOM of the same customer (baseline and target), then bring the baseline's manual review decisions over to the target: carry the unchanged rows over in bulk, decide the remaining differing rows one by one, and keep the decisions as a compare record. The workbench's [version compare](/api/bom#version-compare) and [compare records](/api/bom#compare-sessions) pages run on the same services; this is the entry point for scripts and integrating systems (since v2.21.0). Reading needs `boms:read`; carrying over, creating records, deciding, reverting and finalizing need `reviews:write`. The direct compare of two uploaded files, the Excel export of a compare record and revoking a whole review batch have open endpoints too (three sections below).

The usual order of calls:

1. `GET /boms/compare` returns the report; note each row's `rowKey`.
2. `POST /boms/{id}/carry-over` carries the decisions of the unchanged rows (baseline has a decision, the target row does not yet) over to the target; the same call creates the compare record for this pair of versions.
3. The differing rows in the report (added, changed, refdes moved, removed) are decided one by one with `POST /boms/compare/sessions/{id}/decisions`.
4. Once every row is decided, `POST /boms/compare/sessions/{id}/finalize` finalizes the record.

### `GET /boms/compare`: version compare {#compare-versions}

Query parameters `baseBomId` (baseline) and `targetBomId` (target); the two BOMs must belong to the same customer. Read-only, no compare record is created. `data`:

- `base`, `target`: summaries of the two BOMs (`id`, `versionLabel`, `customerId`, `customerName`, `projectId`, `projectName`, `parseStatus`, `rowCount`, `createdAt`).
- `summary`: `baseRowCount`, `targetRowCount`, `unchanged`, `refdesMoved`, `changed`, `added`, `removed`, `carryEligibleUnchanged` (unchanged rows whose decisions can be carried over directly) and `carryEligibleMoved` (refdes-moved rows that can be carried over too when `includeRefdesMoved` is given).
- `rows[]`: one entry per difference. `rowKey` is what identifies "which row" when deciding later — the target row ID for rows the target has, the baseline row ID for removed rows; `kind` is one of `unchanged`, `refdes_moved`, `changed`, `added`, `removed`; `base` and `target` are the row on each side (`null` when that side has no row), each with `rowId`, `rowNo`, `refdes`, `customerPartNumber`, `manufacturerPN`, `description`, `packageRaw`, `qty`, `layer`, its current `currentStatus` and its latest manual decision `review` (`action`, the selected material, the comment, the time; `null` when there is no decision); `changes[]` lists the fields that changed (`field`, `before`, `after`), `addedRefdes` and `removedRefdes` the designators a refdes-moved row gained or lost; `canCarryOver` and `canCarryOverIfMoved` say whether the decision of this row can be carried over; `layerNos` are the placement layer numbers (since v2.22.0): the layers either revision places this row on, ascending — a refdes moved from the top to the bottom side appears under both, and a row with no layer text on either side gives `[]`.
- `materials`: the per-material comparison of the two revisions (`summary` holds the counts per kind of material, `entries` has one entry per material: quantities, designators and swaps across the two revisions).

### `POST /boms/{id}/carry-over`: carry the baseline's decisions over in bulk {#carry-over}

`{id}` in the path is the target. Body `{ "baseBomId": "…", "includeRefdesMoved": false }`: without `includeRefdesMoved` only the unchanged rows are carried over; with `true` the refdes-moved rows are carried over as well (baseline has a decision, target does not yet).

Among the unchanged rows, each row where the baseline has a decision and the target row does not yet is carried over; the decisions written by one carry-over share one review batch (`batchId`). Rows that cannot be carried over are only counted, not carried. A sub-BOM referenced by the baseline row is brought over to the same row of the target: every reference is checked again before it is written (the sub-BOM exists, same customer, no cycle, depth within the limit), and a reference already set on the target row is not overwritten. The carried rows are also recorded in the compare record of this pair of versions (created when there is none; when the record cannot be written the decisions already carried over are unaffected).

Response `data`: `carryOver` (`batchId`, `baseBomId`, `targetBomId`, `carriedCount`, `skippedCount`, `carriedRowIds`, `carriedPairs`, `openRows`, `completedAt`, `subBomReferences`) and `session` (the compare record of this pair of versions, described under creating a compare record below; `null` when it could not be created). `subBomReferences`: `carried[]` are the references brought over to the target (target rows), `notCarried[]` those not brought over (baseline rows with a `reason`: `alreadySet` the target row already references another sub-BOM, `locked` the target is frozen, delivered or archived, `missing` the sub-BOM no longer exists, `customer` a sub-BOM of another customer, `cycle` bringing it over would create a cycle, `tooDeep` the depth limit would be exceeded); `failed` being `true` means the step that brings the references over failed unexpectedly — the decisions were carried over all the same, set the references on the target by hand; the reason is in the server log.

The answer is 422 when the target has no matching run yet or is being parsed or matched.

### `GET /boms/compare/sessions`: list of compare records {#list-compare-sessions}

Query parameters: `page` (default 1), `limit` (default 20, at most 100), `kind` (`version`, `conversion`, `files`), `status` (`open`, `finalized`), `baseBomId`, `targetBomId` (only the records with this BOM as baseline or as target). Newest first; only records within the caller's data scope. Each item of `data[]`: `id`, `title`, `kind`, `status`, `createdAt`, `createdByName`, `finalizedAt`, `toDecide`, `decided`, `customerId`, `customerName`, `baseBomId`, `targetBomId`, `bomFileId`; plus `pagination`.

### `POST /boms/compare/sessions`: create a compare record {#create-compare-session}

Body `{ "baseBomId": "…", "targetBomId": "…" }`. There is only one open record per pair of versions: when it exists, that one is returned and nothing is created. Response `data`: `session` (the record) and `report` (the compare report at this moment, rows carrying `rowKey`, the same as `GET /boms/compare`).

`session`: `id`, `title`, `kind`, `status` (`open` / `finalized`), `createdAt`, `createdByName`, `finalizedAt`, `finalizedByName`, `customerId`, `customerName`, `baseBomId`, `targetBomId`, `bomFileId`, `summary` (the counts when the record was created), `keys` (the rows to decide at this moment), `toDecide`, `decided`, `openRows`, `stale` (rows or the matching run changed after the record was created), `missing` (a referenced BOM no longer exists, view only), `canDecide`, `decisions` (the latest decision of each row, keyed by row key) and `history` (every decision, newest first). Each decision: `id`, `rowKey`, `rowKind`, `choice` (`keep` / `accept` / `revert`), `origin` (`manual` decided row by row, `carry` recorded after a bulk carry-over, `batch` batch handling), `comment`, `reviewBatchId` and `reviewAction` (the review decision this entry wrote; empty strings when none was written), `createdByName`, `createdAt`, `reverts` (the decision being reverted, on a revert).

### `GET /boms/compare/sessions/{id}`: one compare record {#get-compare-session}

A version compare is recomputed on the current data with the saved decisions applied; when rows or the matching run changed after the record was created, `stale` is `true` (it can be viewed; decisions follow the current data). 404 when the record does not exist or may not be accessed.

### `POST /boms/compare/sessions/{id}/decisions`: decide one row {#compare-decision}

Body `{ "rowKey": "…", "choice": "keep", "comment": "…" }` (`comment` at most 1000 characters). What a decision does to the row of the report:

| This row | `keep` (keep the baseline) | `accept` (accept the change) |
| --- | --- | --- |
| Unchanged | Needs no decision (422) | Needs no decision (422) |
| Refdes moved, changed | Carries the baseline decision of this row over; a sub-BOM referenced by the baseline row is brought over too | The target row follows the new revision: when it already has a manual decision only one entry is recorded; otherwise its top-ranked candidate is confirmed (pass `candidateId` to choose; 422 when the top is tied or there is no candidate) |
| Added | The row is dropped from the target (treated as ignored) | Same as above |
| Removed | Only records one entry | Only records one entry |

Decisions are written through the same entry point as manual review (the same thing as deciding on the review page, visible in the audit log), and the record keeps the review batch ID of the decision written; entries are only appended — changing your mind is another entry. Response `data` is the record as it is after the decision; when "keep the baseline" carried the baseline decision over and the baseline row referenced a sub-BOM, `subBomReferences` is included as well (the same as in the bulk carry-over).

### `DELETE /boms/compare/sessions/{id}/decisions/{decisionId}`: revert one decision {#compare-revert}

This does not delete anything: a "revert" entry is appended that points at the reverted one. Only the latest decision of a row can be reverted (422 when a newer decision exists), and nothing can be reverted on a finalized record. When the review decision written by the row-by-row decision belongs to this row only, that row is reopened as well; entries recorded after a bulk carry-over only remove the record entries and leave the decisions alone (the batch still holds other rows). Response `data` is the record as it is after the revert.

### `POST /boms/compare/sessions/{id}/finalize`: finalize {#compare-finalize}

No request body. Succeeds only once every row that needs a decision is decided; otherwise 422 (the message says how many are left). A finalized record is never changed again, and the same pair of versions can be recorded again.

### `POST /boms/compare/files`: direct compare of two uploaded files {#compare-files}

`multipart/form-data` with `left` (old / original) and `right` (new / converted), two Excel files (`.xlsx` / `.xlsm`, 50 MB each, 413 over the limit). By default the response is the row-by-row result as JSON, the same structure the application endpoint returns: the `left` / `right` metadata plus `diff`, statistics in `diff.summary`, and each difference keyed by `target.rowId` or `base.rowId` (use it when deciding). When one side does not look like a BOM, has no comparable data rows or cannot be opened, the answer is 422 and `details.side` says which side. With `save=1` a compare record is created as well (both files go into object storage and are registered in the [file library](#files); the result and later decisions are kept), and the response carries `sessionId` and `session`; keep working on it through the record endpoints in the sections above.

For the Excel result pass `format=xlsx` as a query parameter (or send an Accept header with a spreadsheet MIME; this additionally needs `deliveries:write`) and include `decisions` in the body — a JSON string holding an object keyed by the row identifier of a difference, with only `base` (keep the left side) / `target` (take the right side) as values; 422 while differences are still undecided. A body that is not a form, missing `left` / `right`, a wrong file extension or an empty file all answer 422.

### `GET /boms/compare/sessions/{id}/export`: Excel export of a compare record {#compare-export}

Needs `boms:read` and `deliveries:write` (the same two permission points as starting a compare export in the workbench); the export is audited. A version compare returns the "difference summary / material summary / row-by-row differences" workbook (computed on the current data, the same service as the workbench export); a record of two uploaded files returns the result merged from the saved decisions — 422 while differences are still undecided or a referenced file is no longer in object storage; a conversion compare record has no Excel export (422).

### `POST /boms/compare/sessions/{id}/decisions/revoke-batch`: revoke a whole review batch {#compare-revoke-batch}

Body `{ "reviewBatchId": "…" }`. The batch ID is the `reviewBatchId` on the decisions: decisions written by a bulk carry-over (`carry`) or by batch handling (`batch`) share one batch ID; row-by-row decisions get one batch each — to revert a single one, use the [revert one decision](#compare-revert) endpoint. The semantics are the same as the workbench's "revoke this batch": a "revert" entry is appended for each decision of the batch — append-only, history untouched, decisions untouched — the review decisions that batch wrote are reopened by the caller through the review module first. 422 when the batch holds no revocable decision (the batch ID does not exist, or the batch was already revoked). Response `data`: the record after the revoke and `revokedCount` (how many entries were revoked).

The scope is `reviews:write`; note that the permission point the session authentication requires depends on the kind of record: version and conversion compare records need "BOM: manual review", records of two uploaded files need "BOM: upload and convert" — a key with only `reviews:write` whose bound account lacks "BOM: upload and convert" gets a 403 naming "BOM: upload and convert" when it revokes a batch on a record of two uploaded files.

## File library {#files}

The file library (`stored-files`) is the registry of BOM originals and uploaded compare files in object storage. The four endpoints here cover two kinds of files only: the original files of BOMs (including ones uploaded without a BOM referencing them yet) and the left and right files of compare records over two uploaded files; conversion results and export files are not here (they are fetched through the [job](#jobs) and [export](#export) endpoints). Three visibility paths, any one of which is enough: the file was uploaded by the account this key belongs to, it is the original file of a BOM visible within the data scope, or it is a file of a visible compare record; anything invisible answers 404 (existence is not revealed). `kind` is `bom` / `compare`, judged by the references the caller can see.

### `GET /files`: file library list {#list-files}

Query parameters: `kind` (`bom` / `compare`), `customerId` (only BOM files of this customer; uploaded compare files carry no customer and cannot be filtered this way), `from` / `to` (storage time, inclusive), `q` (substring match on the file name, at most 200 characters), `page` (default 1), `limit` (default 20, at most 100; above that answers 422). Newest first; each item carries: the ID, the `kind`, the file name, the MIME type, the size, the SHA-256, the customer (empty for uploaded compare files), the upload time, `uploadedBySelf` (whether the caller uploaded it), the records referencing it (which BOMs, which compare records) and the reference `status` (`referenced` still referenced — deleting will be refused; `unreferenced` deletable).

### `GET /files/{id}`: metadata of one file {#get-file}

The path parameter is the ID of the file-library record; not existing and not visible both answer 404. Response `data` has the same shape as one item of the list, with the referencing BOMs and compare records carrying their IDs.

### `GET /files/{id}/download`: download the original file {#download-file}

The same visibility check runs first, then the content is read from object storage. The `Content-Disposition` header carries the original file name (UTF-8), `Content-Type` is the registered MIME, and the body holds the original bytes. When the object is gone (storage was cleaned up while the record remains) the answer is 404 with a readable message (suggesting a storage reconciliation). Downloads are audited.

### `DELETE /files/{id}`: delete a file-library record {#delete-file}

Needs the `files:write` scope (session authentication requires the "Data: maintain" permission point, the same as deleting from the file library in the workbench). The deletion rules match the workbench: a record still referenced by a BOM or a compare record is refused (422, the message says which kind of record and how many), preserving traceability; only unreferenced records can be deleted. What is deleted is the record; the object stays in storage and is reclaimed by the storage reconciliation and orphan cleanup of data maintenance. Success is audited; deleting the same ID again answers 404.
## BOM soldering {#solder}

The soldering aid (upload pick-and-place files with an optional BOM and outline, or an InteractiveHtmlBom export page, and get a board one can click through and mark progress on) is open over the API (since v2.28.0): create boards, read metadata and view data, read and write one's own soldering progress, delete boards, and issue short-lived tokens that embed the viewer into other systems. Reading, progress and tokens need `solder:read`, creating and deleting boards need `solder:write`; request and response field names match the workbench endpoints (success wrapped in `{ success: true, data }`).

The usual order: `POST /solder/boards` creates the board → `GET /solder/boards/{id}` reads stats and the reference list → `PUT /solder/boards/{id}/progress` marks progress → `POST /solder/boards/{id}/embed-token` issues a token when the page should be embedded.

### `POST /solder/boards`: create a solder board {#create-solder-board}

`multipart/form-data`:

| Field | Required | Description |
| --- | --- | --- |
| `placements` | yes (optional with `ibomHtml`) | Pick-and-place files, the field may repeat (one for the top side, optionally one for the bottom): CSV / TXT exports of KiCad / Altium etc.; the header must have a `Designator` column plus X and Y |
| `bom` | no | The soldering BOM (`.csv` / `.txt` / `.xlsx`) with a reference designator column |
| `outline` | no | The board outline (ASCII DXF) |
| `ibomHtml` | no | A page exported by InteractiveHtmlBom (when given, the pick-and-place files are ignored; the export must not use compression) |
| `title` | no | The title; defaults to the pick-and-place file name (the page title for the ibom source) |
| `customerId` | no | The owning customer; 403 when outside the key's (account's) customer scope, 404 when the customer does not exist. Without it only the creator can see the board |

The limits match the page: 10 MB per file (`413`); 20,000 reference designators in total for pick-and-place boards (`413` — boards built from an ibom page are not checked against this). Parsing happens within the request: an unrecognized pick-and-place file, one without any reference, or a board with neither components nor an outline answers 422 with a readable reason. The creator is the key's account; a created board answers `201` with `{ "id": "…" }`.

### `GET /solder/boards`: solder board list {#list-solder-boards}

Query parameters: `q` (substring match on the title, at most 200), `page` (default 1), `limit` (default 20, maximum 100), newest first. Only boards within the caller's data scope are listed. Each item: `id`, `title`, `source` (`pick-place+bom` / `pick-place` / `ibom`), `createdAt`, `customerId` / `customerName`, `components`, `top`, `bottom`, `groups`, `createdBy`. Plus `pagination`.

### `GET /solder/boards/{id}`: solder board details {#get-solder-board}

`data.board` carries `id`, `title`, `source`, `createdAt`, `customerId` / `customerName` plus `stats` (`components`, `top`, `bottom`, `groups`, `withPads` — the counts shown in the list summary live here), `bbox` (the outline in millimeters), `rows[]` (the left table's BOM rows: `key`, `value`, `footprint`, `refs[]`, `qty`, `layer` (`F` / `B`), `ids[]` (indices for viewer highlights) and a `virtual` row explaining BOM-only references), `refs[]` (all references), `doneRefs[]` (the caller's own done references) and `warnings[]` (notes from upload and parsing). The pcbdata itself is not included (use the [next endpoint](#get-solder-pcbdata)). Invisible boards answer 404.

### `GET /solder/boards/{id}/pcbdata`: view data {#get-solder-pcbdata}

The full JSON the viewer consumes (shaped like InteractiveHtmlBom's pcbdata, plus the fixed `bom.fields` column order): draw it yourself or feed another viewer. The response is not cached. 404 with `code` `solder_pcbdata_missing` when the pcbdata object is gone from storage (reclaimed).

### `GET / PUT /solder/boards/{id}/progress`: soldering progress {#solder-progress}

Progress is one row per account per board: `done` is the array of references the caller (the key's account) has soldered; nobody else's progress is visible. GET answers `{ "done": ["R1", …] }`; PUT has the same shape as the workbench endpoint — `done` replaces the whole array, un-marking a reference means removing it from the array (progress is not a business voucher; no history is appended). Submitted references are intersected with the board's reference list before saving: unknown and duplicate ones are dropped, and the saved list comes back. Reading and writing need `solder:read`.

### `DELETE /solder/boards/{id}`: delete a solder board {#delete-solder-board}

Only boards one created oneself can be deleted (roles with the "all" data scope are the exception, the same ownership rule as in the app); 403 otherwise. The board and all progress under it are deleted together; the original files and the pcbdata object stay in the storage for the storage reconciliation to reclaim. Deletion is audited.

### `POST /solder/boards/{id}/embed-token`: issue an embed token {#solder-embed-token}

Issues a short-lived token for one board, so the viewer (a page with nothing but the viewer, no workbench shell) can be embedded into other systems. The optional body `{ "hours": 24 }` (1 to 168; default 12 hours; above 168 clamped to 7 days) answers `{ "token": "…", "url": "…", "expiresAt": "…" }`: `token` is a signed string bound to this board's ID and the issuing account (HMAC, not stored, never returned again); `url` is the embed page address `/embed/solder/{id}?token=…` (an absolute URL when `PAYLOAD_SERVER_URL` is configured); `expiresAt` is the expiry moment. A token has no revocation of its own: the ways to invalidate one are letting it expire, disabling the issuing account or removing its view permission, or rotating the application secret (which invalidates every token at once) — so when in doubt, ask for a smaller `hours`.

Other systems embed `url` in an iframe: the page is `noindex`, sends no referrer and allows other origins. A browser without a sign-in session opens the page with a valid token; an invalid or expired token, a deleted board, a disabled issuing account or one that lost the view permission all answer 404 (never revealing whether the board exists). Progress written in the embed page (`/api/solder/boards/{id}/progress?token=…`) is recorded under the token's account, the same rule as for a signed-in account. Issuing checks the board's visible scope first: an invisible board answers 404.

Embedders should also know: the highlight messages between the parent page and the viewer only travel between same origins — when the embed page runs under another domain, the parent receives no clicks from the viewer and cannot drive the viewer's highlights (so viewer data never leaves to another origin either).

## Materials {#materials}

### `GET /materials`: search materials {#list-materials}

Query parameters: `q` (contains, on material code, normalized name, manufacturer PN and brand), `category` (exact), `page` (default 1), `limit` (default 20, at most 100), sorted by material code. Each item: `id`, `materialCode`, `normalizedName`, `category`, `manufacturer`, `manufacturerPN`, `defaultPackage`, `lifecycleStatus`, `isActive`.

Since 2026-12-24 (v2.33.0) the query also accepts `libraryId` (list only the materials of that library; 403 when you cannot use it, 422 when it does not exist), and each item carries `libraryId` (the library the material belongs to).

The `materialCode` here and in the candidates of [batch matching](#match-materials) is the AB code of the material library (`AB` followed by digits, since 2026-12-19); the code from before the conversion is the internal field of the material record (`legacyCode`) and does not appear in the responses of the open API.

### `POST /materials/match`: batch matching {#match-materials}

For part-request forms in EDA / PLM tools: real-time candidates by part number, description and package; nothing is stored.

```json
{ "topK": 3, "items": [{ "refdes": "R1", "manufacturerPN": "RC0402FR-0710KL", "description": "10K 1%", "packageRaw": "0402" }] }
```

`items` holds 1 to 100 entries with the optional fields `refdes`, `manufacturerPN`, `customerPartNumber`, `description`, `packageRaw`; `topK` is 1 to 10. The body also accepts the optional `materialLibraryId`: which material library to look materials up in (libraries are described in [Materials and material governance APIs](/api/materials#libraries)), the system library when omitted; `422` when the library does not exist, `403` when the current account cannot use it. The response `data[]`: `index`, `input`, `unmatchedReason` and `candidates[]` (`rank`, `materialId`, `materialCode`, `manufacturer`, `manufacturerPN`, `package`, `category`, `lifecycleStatus`, `score`, `confidence`, `matchSource`, `reasonSummary`).

### `GET /materials/{id}/usage`: usage records of one material {#material-usage}

The data source of the reuse statistics (checklist section 196): once a row's manual review confirms a material, "this BOM used this material". Query parameters: `page` (default 1), `limit` (default 20, at most 100), newest first.

The response `data` is the usage summary: `bomCount` (how many BOMs used it — the reuse count), `projectCount` (distinct customer + project name), `firstUsedAt`, `lastUsedAt`; each entry of `items[]` is one use or undo: `kind` (`add` records a use, `remove` the row was reopened or rebound), `source` (`sync` periodic derivation, `backfill` first full pass, `mock` demo data), `projectName`, `customerName`, `bomFileId`, `bomLabel`, `quantity`, `refdesCount`, `occurredAt` (when the decision was written or undone). Returns 404 when the material does not exist.

## Material libraries and customers {#libraries-endpoints}

The screen, concepts and permissions of material libraries are described in [Materials and material governance APIs](/api/materials#libraries). The endpoints here let external systems keep their own material libraries (including members, revision history, restore and export) and read and write customers and projects; each needs its scope (see [Scopes](#scopes)), the account bound to the key needs the matching permission point, and library ownership and customer scope are checked too. A private library belongs to the account that created it and can be shared with members (viewer is read-only, importer can import and restore, manager can also rename and manage members); an invisible library returns 404 on `GET`, while `PATCH` and `DELETE` return 422 or 403. Reading libraries (list, detail, members, revisions, export) uses the `libraries:read` scope (mapped to "Materials: view"); maintaining your own libraries, managing members and restoring revisions uses `libraries:write` (mapped to "Material libraries: manage own").

### `GET /material-libraries`: usable material libraries {#list-material-libraries}

Returns the system library plus your own private libraries (all libraries for accounts whose data scope is "all"), the system library first and private libraries ordered by latest change. Each item of `data`:

```json
{ "id": "…", "name": "系统物料库", "description": "", "kind": "system", "revision": 1, "materialCount": 837, "updatedAt": "2026-12-24T03:00:00.000Z" }
```

`kind` is `system` or `private`; `revision` increases by one after each successful import; `materialCount` is the number of materials in the library.

### `POST /material-libraries`: create your own private library {#create-material-library}

Body: `name` (required, 1–60 characters, unique within the account) and `description` (optional, at most 500 characters). Returns 201 with the created library (`revision` is 1, `materialCount` is 0). Each account can have at most 20 libraries; beyond that is 422.

### `GET /material-libraries/{id}`: one material library {#get-material-library}

Returns the current information of one library; a missing library or one outside your read scope returns 404 (it does not reveal whether it exists).

### `PATCH /material-libraries/{id}`: rename or change the description {#update-material-library}

The body may carry `name` and `description` (fields you leave out stay unchanged). A missing library returns 422, no permission is 403, a duplicate name or an overlong name is 422; the system library can only be changed by accounts with data scope "all" and "Materials: edit".

### `DELETE /material-libraries/{id}`: delete your own private library {#delete-material-library}

Deletes the library together with its materials, parameters and aliases and returns `{ id, name, materials }` (the number of deleted materials). The system library cannot be deleted (422); a library whose materials are still referenced by matching candidates, review decisions, material usage, prices, quotations, truth records or change requests cannot be deleted (422) — rename it or create another library and import there.

### `POST /material-libraries/{id}/import`: import a material sheet into a library {#import-material-library}

`multipart/form-data` with the field `file` (`.xlsx` / `.xlsm`, with at least a material code and a material name column). It runs the same import job as the app (queue and worker): materials are updated by material code within that library and the revision increases by one; a private library keeps the workbook's own material codes, the system library converts them to AB codes. Returns 202 with `{ jobId, storedFileId, status, duplicate }`; poll `GET /jobs/{jobId}` for progress and results. Submitting the same file again while the job is still in the queue returns 200 (`duplicate: true`) with the previous job. Accounts with only "Material libraries: manage own" may import into their own private libraries only; accounts with "Data import" (administrators, material engineers) may import into any library. Files above the size limit return 413.

### `GET /customers`: customer list {#list-customers}

Lists customers within the customer scope of the key's (account's) customer scope, sorted by name. Query parameters: `q` (contains match on name, code or alias), `page`, `limit`. Each item of `data`:

```json
{ "id": "…", "name": "ExampleWorks", "code": "DEMO-EXAMPLEWORKS", "status": "active", "aliases": [], "updatedAt": "2026-12-24T03:00:00.000Z" }
```

### `POST /material-libraries/{id}/members`: add a member or change a role {#set-material-library-member}

Scope `libraries:write`. Body: `role` (required, `viewer` / `importer` / `manager`) and at least one of `email` (matched by email or username) or `userId` (account ID). A person has one role per library; an existing member's role is updated. Returns 200 with `{ userId, email, username, role, addedAt }`. Only the owner, a manager member, or an account with data scope "all" and "Materials: edit" can manage members; the system library is not shared (422); the owner, deactivated or missing accounts cannot be added, and a library holds at most 50 members (all 422). Remove a member with `DELETE /material-libraries/{id}/members` (body `{ userId }`); the account immediately loses read and match access to the library.

### `GET /material-libraries/{id}/revisions`: revision history {#list-material-library-revisions}

Scope `libraries:read`. Lists every import and restore from newest to oldest: `revision`, `kind` (`import` / `restore`), `restoredFrom`, `sourceHash`, `sourceFilename`, `summary` (`total`, `added`, `changed`, `unchanged`, `removed`, the `deactivated` count, sample codes in `changes.added` / `changes.changed` / `changes.removed` at most 100 each, `truncated: true` when cut), `createdByLabel` and `createdAt`. Snapshot bodies are not returned.

### `POST /material-libraries/{id}/revisions`: restore a revision {#restore-material-library-revision}

Scope `libraries:write`. Body `{ revision }`: restores the materials, parameters and aliases of that revision and records it as a new revision (number plus one, `kind` is `restore`, `restoredFrom` is the target), keeping history. Returns `{ revision, restoredFrom, summary }`. Materials that exist only in the latest revision are deleted when no matching candidate, review decision, usage record, price, quotation, truth record or change request references them; referenced ones are deactivated (inactive, lifecycle `eol`, counted in `summary.deactivated`). Only the owner, an importer / manager member, or an account with data scope "all" (the system library needs "Materials: edit") can restore; restoring the current revision or an unknown revision returns 422.

### `GET /material-libraries/{id}/export`: export a library {#export-material-library}

Scope `libraries:read`. Returns an `.xlsx` attachment (`Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`) whose columns match the material sheet import format and can be imported back into the same library.

### `POST /customers`: create a customer {#create-customer}

Scope `customers:write` (mapped to the "Customers: edit" permission point). Body: `name` (required), `code` (optional, derived from the name when omitted), `status` (`active` / `inactive`, default `active`), `aliases` (string array), `contactInfo` (object), `notes`. Returns 201 with the created customer. A name duplicating an existing customer case-insensitively or a duplicate customer code returns 422.

### `PATCH /customers/{id}`: update a customer {#update-customer}

Scope `customers:write`. Body fields as for creation (all optional, omitted fields stay unchanged); only customers within the customer scope can be updated, others return 404. Returns 200 with the updated customer.

### `GET /projects`: project list {#list-projects}

Scope `projects:read` (mapped to the "Customers: view" permission point). Lists projects within the customer scope, at most 200, most recently changed first. Query parameters: `customerId`, `status` (`active` / `on_hold` / `archived`; unrecognized values are ignored), `q` (contains match on name or code). Each item of `data`: `id`, `name`, `code`, `customerId`, `customerName`, `status`, `notes`, `updatedAt`.

### `POST /projects`: create a project {#create-project}

Scope `projects:write` (mapped to the "Customers: edit" permission point). Body: `name` (required, at most 100 characters), `customerId` (required, within the account's customer scope), `code` (optional, derived from the name when omitted, unique per customer case-insensitively), `status` (default `active`), `notes`. Returns 201 with the created project; a customer outside the scope returns 403, a missing customer, duplicate code or invalid body returns 422.

### `GET /customers/{id}`: one customer {#get-customer}

Returns one customer (`id`, name, code, status, aliases, updated time); customers outside the scope and missing ones both return 404.

## Deliveries and reports {#deliveries}

### `GET /deliveries`: delivery ledger {#list-deliveries}

Query parameters: `customerId`, `bomFileId`, `limit` (default 50, at most 200), newest delivery first. `data` holds the `delivery-records` documents (delivery number, BOM, customer, project, export template, package file, status, summary, handler, recipient, notes, time) with related objects expanded one level; `total` is included as well.

### `POST /deliveries`: create a delivery package {#create-delivery}

```json
{ "bomFileId": "…", "templateId": null, "recipient": "Purchasing", "notes": "V4 first batch", "markDelivered": true }
```

Generates the three-page delivery package (conversion result, matching quality report, unmatched list) and writes a delivery record; the response is `201`. When the customer requires four-eyes approval before delivery and the BOM has not passed it yet, the response is 403. With `markDelivered: true` the BOM is marked delivered as well.

### `GET /reports/analytics`: operations report {#analytics}

Query parameters: `days` (default 30, 1 to 365), `customerId` (403 when the customer is outside the customer scope of the key or the account; a malformed value that is not a UUID returns zero statistics). `data`: `generatedAt`, the window and `operations` (BOM counts, completed, delivered, total rows, average match rate, average cycle time, on-time rate, daily trend), `quality` (confidence breakdown, unmatched reasons, manual overrides) and `reviewers` (the workload per reviewer).

## Usage {#usage-endpoints}

`GET /usage?days=7` and `GET /usage/export?days=30`: any scope works, and you only ever see your own numbers. The fields, the CSV format and the quota alert rules are in [Usage accounting and daily conversion quota](/api/integrations#usage).

## Enterprise integrations {#enterprise}

These endpoints need an "external connection" created beforehand (`/admin/collections/integration-connections`, needs the "Roles: manage" permission point). A connection stores only the name of an environment variable (`secretEnvKey`); the secret itself lives in the process environment of the app and the worker. With `mode` set to `mock` nothing leaves the machine — use it for offline drills.

### Odoo {#odoo}

| Endpoint | Body | Response `data` |
| --- | --- | --- |
| `POST /integrations/odoo/convert-bom` | `customerId` / `customerCode`, `persist`, `pushBack`, `connectionId`, `matchingProfileId`, `bom` (the BOM, at most 500 lines). With `pushBack: true` the `connectionId` is required, otherwise 422 (same as the asynchronous endpoint) | `bomFileId`, `idempotentReplay`, `customerId`, `odooBom` (same shape as the `odoo_json` export), `pushResult` (the push result when `pushBack`, otherwise `null`) |
| `POST /integrations/odoo/convert-bom/async` | Same (at most 10,000 lines; `connectionId` is required with `pushBack: true`) | `202` on acceptance or `200` for a duplicate (with `exportUrl` pointing at the `odoo_json` export), same as [asynchronous conversion](#convert-async) |
| `POST /integrations/odoo/push` | `connectionId`, `bomFileId` | `externalLinkId`, `externalBomId`, `externalUrl`, `syncedProducts`, `action` (`created` / `updated`), `odooPayload` |
| `POST /integrations/odoo/eco-diff` | `baseBomId`, `targetBomId` | `baseBom`, `targetBom`, `summary`, `ecoChangeLines[]` (`add` / `remove` / `update` / `refdes_move`) |

The structure of `bom` (an Odoo `mrp.bom`): `bom_code`, `product_code`, `product_name`, `version`, `type` (`normal` / `phantom`), `product_qty`, `eco_id` and `lines[]`; each line has `line_id`, `product_code`, `manufacturer_pn`, `description`, `package`, `product_qty`, `refdes`, `uom`, `layer` (everything optional except that `lines` must not be empty). `line_id` comes back as `external_line_id` in the `odoo_json` export; the Odoo addon uses it to map results back onto its own lines.

The push goes through Odoo's JSON-RPC 2.0: the finished product is matched by `default_code` (created when missing), components are ensured to exist before the lines are written, and **unmatched lines are never written to Odoo**. Failed Odoo authentication returns 401; a failed call returns 502.

### Jira and Confluence {#jira-confluence}

| Endpoint | Body | Response `data` |
| --- | --- | --- |
| `POST /integrations/jira/issues` | `connectionId`, `bomFileId` | `externalLinkId`, `issueKey`, `issueUrl`, `action` (`created` / `updated`), `jiraPayload` |
| `POST /integrations/confluence/publish` | `connectionId`, `bomFileId`, `compareBaseBomId` (optional, adds the ECO diff), `title` (optional, at most 255 characters) | `externalLinkId`, `pageId`, `pageVersion`, `pageUrl`, `title`, `storageHtml`, `action` |
| `POST /integrations/sync-all` | `bomFileId` | `bomFileId`, `customerId`, `total`, `succeeded`, `failed`, `results[]` (`ok` and `error` per connection), `finishedAt` |

`sync-all` syncs to **every enabled** connection of the customer in turn; one failing connection does not stop the others — so as long as the BOM exists the overall response is 200, and you have to look at `results[].ok` one by one.

### `POST /integrations/jira/webhook`: receive status changes from Jira {#jira-webhook}

For the outbound webhook you configure in Jira; no API key:

- When the environment variable `JIRA_WEBHOOK_SECRET` is set the request is verified: either the header `X-Hub-Signature: sha256=<HMAC-SHA256(secret, raw request body)>`, or the header `X-Jira-Webhook-Token` equal to the secret itself; a mismatch returns 401. **When the variable is not set nothing is verified** — always set it on an installation reachable from the internet.
- The payload must contain `issue.key`. The matching traceability records are marked "updated remotely" and the remote status is recorded.
- There is no timestamp or replay protection: Jira sending the same payload twice is processed twice with the same result (idempotent).

## Outbound webhooks {#webhooks}

Subscribe to events in the admin panel at `/admin/collections/webhooks` (needs the "Roles: manage" permission point): URL, signing secret, the list of events, an optional customer filter, the maximum number of retries (0 to 5, default 3) and the timeout (1 to 30 seconds, default 8).

### What arrives at your end {#webhook-request}

A `POST` with `Content-Type: application/json; charset=utf-8`, `User-Agent: AutoBOM-Webhook/1.0` and three custom headers:

| Header | Content |
| --- | --- |
| `X-AutoBOM-Event` | The event type, for example `bom.import.completed` |
| `X-AutoBOM-Delivery` | The delivery ID, the same as `id` in the body |
| `X-AutoBOM-Signature` | `t=<Unix seconds>,v1=<hex HMAC>` |

```json
{ "id": "whd_1733700000000_ab12cd34", "event": "bom.import.completed", "timestamp": "2026-12-05T08:00:00.000Z", "customerId": "…", "data": { "jobId": "…", "bomFileId": "…", "versionLabel": "MAINBOARD-V4", "inputFormat": "json", "rowCount": 1200, "matchedRows": 1100, "pendingRows": 100, "openRows": 100, "conversionFileId": "…" } }
```

The signature is `HMAC-SHA256(signing secret, "<t>.<raw request body>")`. **Verify against the raw request body; do not parse and re-serialize first**:

```js
import { createHmac, timingSafeEqual } from 'node:crypto'

const verify = (signatureHeader, rawBody, secret, toleranceSec = 300) => {
  const fields = Object.fromEntries(signatureHeader.split(',').map((part) => part.split('=')))
  const timestamp = Number(fields.t)
  if (!Number.isFinite(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > toleranceSec) return false
  const expected = Buffer.from(createHmac('sha256', secret).update(fields.t + '.' + rawBody).digest('hex'), 'hex')
  const received = Buffer.from(fields.v1 ?? '', 'hex')
  return expected.length === received.length && timingSafeEqual(expected, received)
}
```

### Event list {#webhook-events}

| Event | `data` |
| --- | --- |
| `bom.import.completed` | `jobId`, `bomFileId`, `versionLabel`, `source`, `inputFormat` (`excel` / `json`), `rowCount`, `matchedRows`, `pendingRows`, `openRows`, `conversionFileId`, `conversionFilename` |
| `bom.import.failed` | `jobId`, `bomFileId`, `reason`, `attempt`. Sent only after the background retries are exhausted |
| `bom.export.completed` | `bomFileId`, `matchingRunId`, `storedFileId`, `filename`, `rows`, `openRows`, `draft` (`true` while rows are still open), `exportTemplateId`, `exportTemplateName` |
| `bom.review.approved` / `bom.review.rejected` | `bomFileId`, `label`, `customer`, `decidedBy`, `note` |
| `bom.delivered` | `bomFileId`, `actorId`, `note` |
| `delivery.created` | `deliveryRecordId`, `deliveryNo`, `bomFileId`, `packageFileId`, `filename`, `summary` |
| `integration.sync.completed` | `provider` (`odoo` / `jira` / `confluence`), `externalType`, `connectionId`, `connectionName`, `bomFileId`, the key and URL of the external record, `action`, `mode`, `trigger` (`manual` / `auto`) |
| `integration.sync.failed` | sync-all: `total`, `succeeded`, `failed`, `failures[]`; automatic sync: one per failed target with `connectionId`, `error`, `trigger: auto` |

### What your end has to do {#webhook-receiver}

- **Answer 2xx quickly**: a timeout (8 seconds by default) counts as a failure. Do slow work asynchronously after acknowledging the event.
- **Be idempotent on `id`**: delivery is "at least once". AutoBOM guarantees that one delivery record is not sent twice because of a queue retry, a duplicate enqueue or a replay from the admin panel — the remaining case is your endpoint crashing before it answered 2xx while AutoBOM had already counted the attempt as successful.
- Verify the signature and check the timestamp (a tolerance of 5 minutes is sensible); reject stale requests.
- Failures are retried: at most 1 + "maximum retries" attempts per delivery (backoff starting at 0.3 seconds, doubling, capped at 4 seconds); when all fail the delivery is recorded as failed and can be replayed in bulk from the admin panel. Records left behind when the process restarts mid-delivery are picked up by a once-a-minute sweep.
- Events are registered in the same database transaction as the business write they describe (`bom.export.completed` excepted); when the business transaction rolls back, the event is withdrawn too. Outbound webhooks are delivered by the worker: **with only the app running and no worker, nothing is sent**.
- The URL must be `https://` (`mock://` is allowed for offline drills) and must not point at a private or loopback address (SSRF protection). Use the environment variables `WEBHOOK_ALLOW_HTTP` and `WEBHOOK_ALLOW_PRIVATE_URLS` when you really need to lift this.

## Official SDKs {#sdk}

The repository ships two dependency-free SDKs that wrap every endpoint above: Python (`integrations/sdk/python/autobom/`, standard library only, Python 3.8+) and Node.js / TypeScript (`integrations/sdk/node/index.ts`, built-in `fetch` only, Node 18+). The key is read from the `AUTOBOM_API_KEY` environment variable, and the methods correspond one to one:

| Python | Node | Endpoint |
| --- | --- | --- |
| `convert` | `convert` | `POST /convert` |
| `convert_async` | `convertAsync` | `POST /convert/async` |
| `import_excel` | `importExcel` | `POST /boms/import` |
| `get_job`, `wait_for_job` | `getJob`, `waitForJob` | `GET /jobs/{id}` |
| `retry_auto_sync` | `retryAutoSync` | `POST /jobs/{id}/retry-auto-sync` |
| `export_bom` | `exportBom` | `GET /boms/{id}/export` |
| `match_materials` | `matchMaterials` | `POST /materials/match` |
| `sync_all` | `syncAll` | `POST /integrations/sync-all` |
| `push_to_odoo` | `pushToOdoo` | `POST /integrations/odoo/push` |
| `convert_odoo_bom`, `convert_odoo_bom_async` | `convertOdooBom`, `convertOdooBomAsync` | the two Odoo conversion endpoints |
| `eco_diff` | `ecoDiff` | `POST /integrations/odoo/eco-diff` |
| `create_jira_issue`, `publish_to_confluence` | `createJiraIssue`, `publishToConfluence` | Jira and Confluence |
| `get_usage`, `export_usage` | `getUsage`, `exportUsage` | usage |
| `compare_bom_versions`, `carry_over_reviews`, `list_compare_sessions`, `create_compare_session`, `get_compare_session`, `decide_compare_row`, `revert_compare_decision`, `finalize_compare_session` | `compareBomVersions`, `carryOverReviews`, `listCompareSessions`, `createCompareSession`, `getCompareSession`, `decideCompareRow`, `revertCompareDecision`, `finalizeCompareSession` | the [version compare and decisions](#compare) (since v2.21.0) |
| `compare_files`, `export_compare_session`, `revoke_compare_decision_batch` | `compareBomFiles`, `exportCompareSession`, `revokeCompareDecisionBatch` | the direct compare of two files and the [export and batch revoke of compare records](#compare) |
| `list_files`, `get_file`, `download_file`, `delete_file` | `listFiles`, `getStoredFile`, `downloadStoredFile`, `deleteStoredFile` | the [file library](#files) |
| `create_solder_board`, `list_solder_boards`, `get_solder_board`, `get_solder_board_pcbdata`, `get_solder_progress`, `put_solder_progress`, `delete_solder_board`, `create_solder_embed_token` | `createSolderBoard`, `listSolderBoards`, `getSolderBoard`, `getSolderBoardPcbdata`, `getSolderProgress`, `putSolderProgress`, `deleteSolderBoard`, `createSolderEmbedToken` | [BOM soldering](#solder) (since v2.28.0) |
| `openapi` | `openapi` | `GET /openapi.json` |

What the SDKs do for you:

- **Automatic retries only for the per-minute `429`**, waiting for `Retry-After`, at most 3 times by default; a `429` for an exhausted quota is not retried (it raises `AutoBOMQuotaExceededError`); other errors and network failures are raised at once.
- Exception types: `AutoBOMAuthError` (401 / 403), `AutoBOMRateLimitError` (rate limit), `AutoBOMQuotaExceededError` (quota, with `limit`, `used`, `resetsAt`), `AutoBOMDuplicateError` (duplicate Excel import, with the existing `bomFileId`), `AutoBOMError` (anything else, with `status` and the response body).
- A repeated asynchronous conversion does not raise: the returned object has `duplicate` set and points at the existing job.
- For a synchronous conversion with `persist=True` the Python SDK generates an idempotency key when you do not pass one (the Node SDK sends one only when you pass it); pass the key yourself for the asynchronous endpoints.
- `wait_for_job` / `waitForJob` polls every 2 seconds for at most 600 seconds by default.

Full examples are in `integrations/sdk/README.md` in the repository.

## Recommendations {#best-practices}

1. **One idempotency key per conversion** (for example your own order number) and retry with the same key after a timeout — a retry is then always safe.
2. When the row count is uncertain go straight to the asynchronous endpoints; keep the synchronous one for 500 rows or fewer when you need the result right away.
3. Poll with backoff (from 2 seconds up to 10 seconds) and an overall timeout; or subscribe to the webhooks and treat the event as primary and polling as the fallback.
4. Branch on the HTTP status and the `code`, never on the text. On `429` honour `Retry-After`; never retry `quota_exceeded`.
5. Keep the `bomFileId`: export, push, Jira issue, delivery package and ECO diff all need nothing else.
6. Give each integration its own account and key: only the scopes it needs, a customer scope where possible, a daily quota — and a leaked key only ever means revoking that one key.
7. Reconcile with `GET /api/v1/usage`: request counts, conversions, "denied" and "rate limited" tell you early when a scope or the quota is misconfigured.

## Troubleshooting {#troubleshooting}

| Symptom | What to check first |
| --- | --- |
| Always 401 | Does the key start with `abk_live_`, without stray quotes or line breaks; is the `Authorization` header `Bearer ` plus the key; has the key been revoked or expired |
| 403 about a missing scope | The scopes of this key in the integration desk; every endpoint that writes BOM content out of AutoBOM needs `deliveries:write` |
| 403 about the account's permissions | Does the role of the bound account have the permission point (the scope is only the first gate) |
| 404 although the ID exists | Customer scope: a customer the key or the account cannot see is always 404 |
| Jobs stay queued | Is the worker process running (`pnpm worker`); does `GET /api/v1/health` show Redis as reachable |
| Webhooks never arrive | Is the URL a public `https://` address; did the endpoint answer 2xx within the timeout; check the status and response snippet of the delivery records at `/admin/collections/webhook-deliveries` in the admin panel |
| Request count in usage stays 0 | Make sure the calls use a key (sessions are not counted); check that you are looking at the right key and the right time-zone day boundary |
