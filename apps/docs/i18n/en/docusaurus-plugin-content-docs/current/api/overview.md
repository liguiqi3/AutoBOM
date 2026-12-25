---
title: API overview and layering
description: Where the APIs come from, how they are layered, how authentication and permissions are checked, the shared response and error formats, status codes, asynchronous APIs, and a list of all APIs
sidebar_position: 1
---

This page explains how the AutoBOM APIs are organized and wrapped, and the conventions that all of them share. The request parameters and responses of each module are described on the pages that follow. For the implementation conventions in the code, see [System architecture](/dev/architecture).

## The four sources of APIs {#sources}

The HTTP APIs that AutoBOM exposes consist of four parts:

| Source | Path | Provided by | Used for |
| --- | --- | --- | --- |
| **Business APIs** | `/api/auth/*`, `/api/bom/*`, `/api/bom-rows/*`, `/api/matching-runs/*`, `/api/rule-versions/*`, `/api/materials/*`, `/api/material-libraries/*`, `/api/deliveries`, `/api/reports/*`, `/api/quotations/*`, etc. | Next.js route handlers that we write ourselves (`apps/web/src/app/api`) | Operations that involve a business workflow: login, upload, confirm, re-run, approve, deliver |
| **Payload REST** | `/api/<collection name>`, for example `/api/materials`, `/api/customers`, `/api/regex-patterns` and `/api/truth-records` | Generated automatically by Payload CMS; business rules live in the hooks of each collection and are shared by the admin form and the API | Create, read, update and delete on data, paginated queries, and authentication endpoints such as `/api/users/me` and `/api/users/logout` (signing in goes through the app's own `/api/auth/login`) |
| **Same paths, taken over** | `/api/rule-versions`, `/api/user-regex-rules` | Our write methods + Payload's read methods | Writes that need a dedicated workflow: copying / merging a draft, personal rules |
| **Open API** | `/api/v1/*` | Our own routes behind the API key gateway (authentication, scopes, rate limit, quota, usage) | Calls from external systems and from server to server: convert, import, fetch results, sync with Odoo / Jira / Confluence, inbound webhooks |

The third kind is the most confusing one, so it is explained separately: these paths are the **same** as the REST paths of the Payload collections. Our routes take over only `POST` (creating has a dedicated workflow there) and do the validation inside it; every other method is handed over to Payload as it is (`app/api/_shared/payloadRest.ts`). So, from a caller's point of view, a collection still has only one set of addresses. Customers, regex operators and truth tables used to belong to this kind as well. Now that their business rules live in collection hooks, their create, read, update and delete have all gone back to Payload REST.

The fourth kind has a usage specification of its own ([Open API usage specification](/api/open-api)): its authentication, the `code` in its error format, its rate limit and daily quota are that page's business. The conventions on this page apply to the first three kinds only.

```mermaid
flowchart LR
  C["Browser / client"] -->|fetch| R{ /api/* }
  R -->|business APIs| H["Custom routes in app/api<br/>parameter validation · permissions · audit"]
  R -->|Payload REST| P["Payload REST<br/>collection access control"]
  R -->|/api/v1| G["API key gateway<br/>authentication · scopes · rate limit · quota"]
  G --> H
  H --> L["services of the business modules<br/>and the platform infrastructure in src/lib"]
  H --> Q["BullMQ queue"]
  P --> PA["Payload Local API<br/>collections · fields · hooks"]
  Q --> W[Worker]
  W --> L
  L --> PA
  PA --> D[(PostgreSQL)]
```

## Layers and responsibilities {#layers}

| Layer | Location | Responsibility |
| --- | --- | --- |
| Route handlers | `apps/web/src/app/api/**/route.ts` | **Keep them thin**: validate input, check permissions and assemble the result into a response. No business rules here |
| Business logic | `apps/web/src/modules/<domain>/services/**` | Reusable domain logic: conversion, matching, rule versions, review, quotations, integrations. Another module may only reach it through that module's `index.ts` |
| Platform infrastructure | `apps/web/src/lib/**` | Infrastructure with no business in it: database, queue, storage, environment, permissions, i18n, metrics. It imports no business module (an architecture guard test watches this) |
| Queue and worker | `apps/web/src/lib/queue`, `src/worker` | Time-consuming work (parsing, matching, export, delivery, maintenance) is not done inside the request; it goes into the queue and is executed by the worker |
| Collections and hooks | `apps/web/src/modules/<domain>/collections/**` | Data model, field validation, access control (access), audit and business hooks (hooks) |
| Importers | `packages/importers` | Pure-function parsing pipeline: `probe → parse → normalize → validate → summarize` |

**Two ways of reading and writing data**: pages, routes and the worker read and write business data through Payload's Local API, so collection hooks, access control and audit cannot be bypassed. Aggregate statistics, reconciliation, metrics collection, queues and the job outbox, and rate limiting — queries that serve operations — use SQL directly, kept inside the `services` of each module and `src/lib`. Routes assemble no SQL.

## Authentication {#auth}

Two kinds of credentials, chosen by who is calling:

| Caller | Credential | Notes |
| --- | --- | --- |
| Pages in the browser | Login session (`payload-token` cookie) | `HttpOnly`, `SameSite=Lax`, plus `Secure` in production; the session lives on the server and can be revoked at any time |
| Scripts, external systems, server to server | An open API key (`X-API-Key` or `Authorization: Bearer abk_…`) | Scopes, customer scope, rate limit and daily quota are set per key; see the [Open API usage specification](/api/open-api). It works for `/api/v1/*` only |
| Scripts calling workbench APIs | Login session (`Authorization: JWT <token>` header) | There is no API key equivalent: workbench APIs accept the login session only. A request that carries a cookie must come from a trusted origin, see below |

- Inside routes, `payload.auth({ headers })` is used throughout to get the current user; a request that is not logged in returns `401`.
- **A cookie alone is not enough**: a request that carries a cookie must come from a trusted origin (protection against cross-site request forgery). Add `Origin: <public address of the app>` to the request headers, or use an `Authorization: JWT <token>` header instead. For the reason and examples, see [Authentication APIs › Calling the APIs from scripts or other systems](/api/auth#api-clients).

```bash
BASE=https://autobom.example.com
# Log in and save the cookie
curl -s -c cookies.txt -X POST $BASE/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"identifier":"admin@example.com","password":"…","rememberMe":true}'
# Response header: Set-Cookie: payload-token=...

# Later requests: send Origin together with the cookie
curl -s -b cookies.txt -H "Origin: $BASE" $BASE/api/users/me

# External systems: the open API takes an API key, no login needed
curl -s -H "X-API-Key: $AUTOBOM_API_KEY" "$BASE/api/v1/boms?limit=5"
```

## Permissions {#permissions}

Every route **explicitly** performs three checks, in a fixed order:

1. **Login state**: `auth.user` is empty → `401`
2. **Permission point**: for example, only an account holding `rules.publish` may publish rules → `403`. Permission is checked before the record is loaded
3. **Customer scope**: regular users can only operate on data within their own customer scope → `403`, or, for records that are read by ID, `404` is returned directly (so that whether the record exists is not revealed)

The complete set of permission points (44) is in `src/lib/access/permissions.ts`, and `src/lib/access/policy.ts` is the single entry point for checks. For the four preset roles and the full permission matrix, see [Roles and permissions](/user-guide/admin#roles); for how it is done, see [Permissions, access control and auditing](/dev/access-control). The scopes of the open API and the permission points are two different things: the scopes of a key decide which endpoints it may call, and the permission points and customer scope of the account it is bound to apply at the same time — the two are intersected.

## Requests and responses {#contract}

| Item | Convention |
| --- | --- |
| Request body | JSON (`Content-Type: application/json`); file uploads use `multipart/form-data` |
| Success | HTTP 200 (`201` for anything created, `202` when an asynchronous job is accepted), `{ "success": true, ...data }` |
| Failure | 4xx / 5xx, `{ "success": false, "message": "human-readable reason", "details": {...} }`. `details` is present when parameter validation fails and on errors that carry a `code`; such errors (rate limit, quota, external system unavailable, unexpected failure) put `code` at the top level of the body, so a script can branch on it instead of parsing the message |
| Payload REST | Success is `{ "docs": [...], "totalDocs": ... }` or `{ "message", "doc" }`; failure is `{ "errors": [{ "message" }] }` without a `success` field (see [Payload REST](/api/payload-rest)) |
| Language of error messages | Chosen by the request language (`payload-lng` cookie first, then `autobom-locale`, defaulting to Chinese); all six languages (Chinese, English, Japanese, French, German and Korean) are supported |
| Time | ISO 8601 string (UTC) |
| ID | UUID string |

### Status codes {#status-codes}

| Status code | Meaning |
| --- | --- |
| `200` | Success |
| `201` | Created |
| `202` | Asynchronous job accepted |
| `401` | Not logged in (open API: the key is missing, invalid, revoked or expired) |
| `403` | Logged in, but the permission point or customer scope is not sufficient |
| `404` | The resource does not exist, **or** it is outside your customer scope; on a file download, when the file library still has the record but the object is no longer in object storage |
| `409` | Conflicts with an operation in progress, for example replaying a webhook delivery that the queue is delivering right now |
| `413` | The file exceeds the size limit |
| `422` | Invalid input, or rejected by a business rule (for example the publication gate is not met, a regex has severe backtracking, or the state does not allow this action) |
| `429` | The per-minute rate limit or the daily conversion quota of the open API is used up; the response carries `Retry-After` and a `code` (`rate_limited` / `quota_exceeded`) |
| `500` | An unexpected failure (database, a dependency, a code defect). `message` is a generic text; the body also carries `code: "internal_error"` and a tracking ID `requestId` (the `x-request-id` response header holds the same value). The internal reason is never returned to the caller — the full text is in the server log, the redacted summary is in the request error records of the admin panel, and an administrator finds which API, when and why from the tracking ID on the ops dashboard |
| `502` | An external system (Odoo / Jira / Confluence) did not answer or refused (`code: "upstream_error"`); the instant messaging channel refused a test message (`code: "im_provider_error"`). The reason is in `message` |
| `503` | The health check found a dependency unreachable (only `GET /api/health`); the queue is unavailable when a quotation export is requested (`code: "queue_unavailable"`); the sign-in-related endpoints when a code channel cannot be used, namely registration and password recovery with an email address while no email service works (`code: "email_unavailable"`) and sending a code (SMS), SMS code login and password recovery with a phone number while no SMS service works (`code: "sms_unavailable"`). The reason is in `message`; see [Code entry points follow the services](/deploy/production#code-channels); the test message cannot be sent while a real instant messaging channel is chosen but not fully configured (`code: "im_not_configured"`), with what is missing in `message` |

## Asynchronous APIs {#async}

Time-consuming operations (upload, re-run, re-parse, export, retry, rollback, batch quotations) all **return an enqueue acknowledgement immediately**; the actual work is executed by the worker:

```json
{ "success": true, "status": "queued", "importJobId": "…" }
```

The caller then **polls** the status of the corresponding resource (or subscribes to outbound webhooks, see section 5 of [Public API v1 and enterprise integrations](/api/integrations)):

| Operation | Returned on enqueue | What to poll | Final states |
| --- | --- | --- | --- |
| Upload BOM, re-parse | `importJobId` | `GET /api/import-jobs/{id}` | `completed` / `failed` / `cancelled` |
| Re-run matching | `bomFileId` | `GET /api/matching-runs?where[bomFile][equals]=…`, take the latest one | `completed` / `failed` |
| Export | `exportJobId` | `GET /api/exports/{exportJobId}` | `completed` / `failed` |
| Retry, roll back an import | `status` | `GET /api/import-jobs/{id}` (`rollbackStatus` for a rollback) | Same as upload |
| Batch quotations | `runId` | `GET /api/quotation-runs/{id}` | See [Quotation APIs](/api/quotations#run) |
| Data maintenance (scan, sweep, prune) | `runId` | `runs` in `GET /api/admin/maintenance` | `completed` / `failed` |
| Asynchronous conversion and Excel import of the open API | `jobId` | `GET /api/v1/jobs/{jobId}` | `completed` / `failed` / `cancelled` |

**Start the app without the worker and none of these jobs run**; they stay queued.

**Idempotency**: a repeated upload is de-duplicated by hash before anything is written (the check looks at BOMs that already exist) and returns `{ "duplicate": true, "bomFileId": "…" }` without creating a new job; re-uploading before the previous job has produced its BOM accepts another job, which ends in failure when it finds the BOM with the same hash already there, so nothing is created twice. Queue job IDs follow the import job they belong to, so a retained old job never blocks a new one (the rules are in [Queues and workers](/dev/queues)). Background data imports are keyed by "type + file hash", so the same file runs only once within the queue retention period.

## API list {#index}

The "Permission" column names permission points (the full set is in [Permissions, access control and auditing](/dev/access-control#permissions)): what an account may do depends only on whether its role holds the point, no longer on "which role it is". Which points each of the four preset roles holds is listed in [Roles and permissions](/user-guide/admin#roles) in the user guide; a request without the point gets a 403 whose message names the point that is missing. "Scope" means the account's customer data scope is checked as well.

### Authentication and accounts {#index-auth}

Details in [Authentication APIs](/api/auth).

| Method | Path | Purpose | Permission |
| --- | --- | --- | --- |
| `POST` | `/api/auth/register` | Register | Public |
| `POST` | `/api/auth/verify-email` | Verify the email code | Public |
| `POST` | `/api/auth/send-code` | Send an email / SMS verification code | Public |
| `POST` | `/api/auth/verify-code` | Validate and consume a verification code (registration flow) | Public |
| `POST` | `/api/auth/login` | Password login (email or phone number; with two-factor authentication on, send `totpCode` too) | Public |
| `POST` | `/api/auth/login-code` | SMS code login | Public |
| `POST` | `/api/auth/forgot-password` | Start password recovery | Public |
| `POST` | `/api/auth/reset-password` | Reset the password with a token or a code | Public |
| `GET` | `/api/auth/oidc/status`, `/api/auth/oidc/login`, `/api/auth/oidc/callback` | Single sign-on (OIDC) | Public |
| `POST` | `/api/auth/2fa/setup`, `/api/auth/2fa/enable` | Two-factor authentication: generate a secret, confirm it with a code | Own account |
| `POST` | `/api/auth/2fa/disable` | Turn two-factor authentication off | Own account (needs a code); or `users.manage` (for somebody else) |
| `GET` / `DELETE` | `/api/auth/sessions`, `/api/auth/sessions/{sid}` | View and revoke your own sessions | Own account |
| `POST` | `/api/users/logout` | Log out (Payload endpoint) | Logged in |

### BOM conversion {#index-bom}

Details in [BOM conversion APIs](/api/bom).

| Method | Path | Purpose | Permission |
| --- | --- | --- | --- |
| `POST` | `/api/bom/import` | Upload a BOM and enqueue it (optional `materialLibraryId`: which material library to match against; the system library when omitted) | Requires `bom.import`; scope |
| `POST` | `/api/bom/import/preview` | Parse preview before upload (nothing is stored, no job is created) | Requires `bom.import`; scope |
| `GET` | `/api/bom/{id}/rows` | Read BOM rows with pagination | Requires `bom.read`; scope |
| `POST` | `/api/bom/{id}/reparse` | Re-parse | Requires `bom.reparse`; scope |
| `POST` | `/api/bom/{id}/export` | Generate an export | Requires `bom.export`; scope |
| `GET` | `/api/exports/{id}` | Query an export job | Requires `exports.read` |
| `GET` | `/api/stored-files/{id}/download` | Download a file | The uploader; or `files.read`; or data within the customer scope |
| `GET` | `/api/bom/compare` | Compare two versions | Requires `bom.read`; scope |
| `POST` | `/api/bom/compare/files`, `/api/bom/compare/files/export` | Validate and compare two uploaded files (nothing is stored); with `save=1` save the comparison as a compare record and both files go to the object storage; export the merged result from the two files and decisions saved with the record (no job is created) | Comparing requires `bom.import`; exporting also `bom.export` |
| `POST` / `GET` | `/api/bom/compare/sessions`, `/api/bom/compare/sessions/{id}` | Compare records: create one (one open record per pair of inputs), read the open one or the list, read a named record (finalized ones too) | Creating: `bom.review` for version and conversion compares; reading `bom.read`; scope |
| `POST` | `/api/bom/compare/sessions/{id}/decisions`, `/decisions/batch`, `/revert`, `/revert/batch`, `/finalize`, `/export` | Decide one difference (keep original / accept change), record a batch, undo one decision or a batch, finalize, export the merged result of a two-files record | `bom.review` for version and conversion compares, `bom.import` for two uploaded files; exporting also `bom.export` |
| `POST` | `/api/bom/{id}/carry-over` | Carry the decisions of a baseline version over to the new one | Requires `bom.review`; scope |
| `GET` / `POST` | `/api/bom/{id}/lifecycle` | Read the state machine; deliver, reopen a delivery, archive, freeze | Reading `bom.read`; writing `bom.lifecycle`; scope |
| `POST` | `/api/bom/merge`, `/api/bom/{id}/split` | Merge several BOMs; split rows off into a new BOM | Requires `bom.import`; scope |
| `POST` | `/api/bom/{id}/sub-bom` | Set or remove the sub-BOM of one row (multi-level BOMs) | Requires `data.maintain`; scope |
| `GET` | `/api/bom/{id}/sub-bom` | Keyword search behind the drop-downs that set a sub-BOM reference (multi-level BOMs) | Requires `data.maintain`; scope |
| `GET` / `POST` / `PATCH` / `DELETE` | `/api/import-profiles`, `/api/export-templates`, `/api/conversion-profiles` (and `/{id}`) | Import profiles, export templates and conversion profiles; `/api/export-templates/preview` renders a live preview | Reading `customers.read` or `bom.read`; writing `rules.write`; scope |
| `GET` / `PATCH` | `/api/import-jobs/{id}`, `/api/matching-runs/{id}` | Details of a job and of a matching run (Payload REST) | Collection access control |

The nine compare-record endpoints, named one by one: `POST /api/bom/compare/sessions` (create an open record; the body is `{ kind: version, baseBomId, targetBomId }` or `{ kind: conversion, bomFileId }`), `GET /api/bom/compare/sessions` (with `base` and `target`, or `bomFile`, it returns the open record or `null`; without parameters, or with `page`, `kind` and `status`, it lists records), `GET /api/bom/compare/sessions/{id}` (read a named record, finalized ones included), `POST /api/bom/compare/sessions/{id}/decisions` (decide one difference: `{ rowKey, choice }`, where `choice` is `keep` for keep original or `accept` for accept change), `POST /api/bom/compare/sessions/{id}/decisions/batch` (record a batch: `{ rowKeys, choice, origin }`), `POST /api/bom/compare/sessions/{id}/revert` (undo one decision: `{ decisionId }`), `POST /api/bom/compare/sessions/{id}/revert/batch` (undo the decisions recorded for one review batch), `POST /api/bom/compare/sessions/{id}/finalize` (finalize) and `POST /api/bom/compare/sessions/{id}/export` (export the merged result of a record of two uploaded files). Decisions are append-only; on version and conversion compares they write review decisions through the review module, on two uploaded files they are only recorded. Finalizing with something undecided and changing a finalized record are both refused with 422 and a reason; a record that does not exist or is outside your data scope is always 404.

### Solder view {#index-solder}

Details in [Solder view API](/api/solder).

| Method | Path | Purpose | Permission |
| --- | --- | --- | --- |
| `POST` | `/api/solder/boards` | Create a solder board (multipart: repeatable pick-and-place files, optional BOM and outline; or an ibom export page; parsing is synchronous) | `solder.upload` |
| `GET` | `/api/solder/boards` | The board list (paged, by data scope) | `solder.read` |
| `GET` / `DELETE` | `/api/solder/boards/{id}` | Board detail (BOM rows, import notes and your own progress); delete the board and everyone's progress on it (only your own boards) | Reading `solder.read`; deleting `solder.upload` |
| `GET` | `/api/solder/boards/{id}/pcbdata` | The board data for the viewer (not cached) | `solder.read` |
| `GET` / `PUT` | `/api/solder/boards/{id}/progress` | Your own soldering progress (whole-row update, intersected with the board's references) | `solder.read` |

### Review, comments and approval {#index-review}

Details in [Manual review APIs](/api/review).

| Method | Path | Purpose | Permission |
| --- | --- | --- | --- |
| `POST` | `/api/bom-rows/{id}/review` | Manual review of a single row | Requires `bom.review`; scope |
| `POST` | `/api/bom/{id}/review-bulk` | Bulk-confirm top candidates | Requires `bom.review`; scope |
| `POST` | `/api/bom/{id}/review-batch` | Review workbench: apply one decision to the checked rows, or undo an earlier batch | Requires `bom.review`; scope |
| `POST` | `/api/bom/{id}/review-claim` | Claim, release, assign | Claim / release `review.claim`; assign `review.assign`; scope |
| `PATCH` | `/api/bom/{id}/review-triage` | Triage (priority, due date, project) | Requires `review.triage`; scope |
| `GET` | `/api/review/queue` | Review queue data | Requires `bom.read`; scope |
| `GET` | `/api/review/assignees` | Assignee candidates for assigning | Requires `review.assign` |
| `POST` | `/api/bom-rows/{id}/comments` | Comment on a row (internal note or question to the customer) | Requires `bom.review`; an internal note also needs `review.note`; scope |
| `GET` | `/api/bom/{id}/comments` | All comments of a BOM | Requires `bom.read`; scope |
| `POST` | `/api/bom-row-comments/{id}/resolve` | Mark a question as resolved | Requires `bom.review`; scope |
| `POST` | `/api/bom/{id}/review-approval` | Four-eyes approval: request, approve, reject | Requesting `bom.review`; approving / rejecting `review.approve`; scope |

### Notifications {#index-notifications}

Details in [Notification APIs](/api/notifications).

| Method | Path | Purpose | Permission |
| --- | --- | --- | --- |
| `GET` | `/api/notifications` | In-app notification list | Own account |
| `GET` | `/api/notifications/unread-count` | Unread count | Own account |
| `POST` | `/api/notifications/read` | Mark as read | Own account |
| `GET` | `/api/notifications/channels` | Status of the email, SMS and instant messaging channels | Logged in |
| `POST` | `/api/notifications/test-im` | Send an instant messaging test message | Requires `admin.access` |

### Matching {#index-matching}

Details in [Matching APIs](/api/matching).

| Method | Path | Purpose | Permission |
| --- | --- | --- | --- |
| `POST` | `/api/matching-runs/{id}/rerun` | Re-run matching, using the previous run as the baseline (optional `materialLibraryId`: the library recorded on the BOM when omitted) | Requires `runs.rerun`; scope |
| `GET` / `POST` / `PATCH` / `DELETE` | `/api/matching-profiles` (and `/{id}`) | Create, read, update, delete and copy matching profiles | Reading `bom.read`; writing `rules.write`; scope |
| `POST` | `/api/matching-profiles/trial` | Trial run comparing two policies (read-only) | Requires `bom.read`; scope |
| `GET` | `/api/matching-runs`, `/api/matching-candidates` | Query runs and candidates (Payload REST) | Collection access control |

### Rules {#index-rules}

Details in [Rule APIs](/api/rules) and [Personal regex rule APIs](/api/personal-rules).

| Method | Path | Purpose | Permission |
| --- | --- | --- | --- |
| `POST` | `/api/rule-versions` | Create a new draft by copying / merging existing versions | Requires `rules.publish` |
| `POST` | `/api/rule-versions/{id}/transition` | Status transition: publish, archive | Requires `rules.publish` |
| `POST` | `/api/rule-versions/{id}/simulate` | Start a pre-publish simulation: creates a simulation record and enqueues the job, and the Worker fills in the result when it finishes (read-only: no candidates are written and no existing run is changed) | Requires `rules.publish` |
| `GET` | `/api/rule-simulations` and `/{id}`, `/api/rule-simulation-rows` and `/{id}` | Simulation records and row diffs (Payload REST; they cannot be created or changed through the API, only deleted) | Requires `rules.publish` |
| `GET` | `/api/rules/effectiveness` | Rule effectiveness: hits, confirmations and overrides per rule | Requires `rules.read` |
| `POST` / `PATCH` / `DELETE` | `/api/regex-patterns`, `/api/classification-rules`, `/api/package-rules` and `/{id}` | Maintain regex operators, classification rules and package rules (Payload REST; compile and backtracking checks, one operator per name and pattern within a version, and similar rules live in collection hooks) | Writing requires `rules.write`; only rules in a draft version can be changed |
| `POST` / `PATCH` / `DELETE` | `/api/truth-records` and `/{id}` | Maintain truth tables (Payload REST; the input signature is generated by the server) | Writing requires `rules.write` |
| `POST` / `PATCH` / `DELETE` | `/api/user-regex-rules` and `/{id}` | Personal regex rules | The owner (requires `rules.personal`); anyone with `rules.write` may maintain them for others |

### Materials and master data {#index-materials}

Details in [Materials and material governance APIs](/api/materials).

| Method | Path | Purpose | Permission |
| --- | --- | --- | --- |
| `GET` | `/api/materials/search` | Search suggestions (for dropdowns, at most 10) | Logged in |
| `GET` | `/api/materials/quality` | Data quality report and duplicate detection | Requires `materials.read` |
| `GET` / `POST` | `/api/materials/categories`, `/api/materials/manufacturers` | Read the category tree and the manufacturers; create entries | Reading `materials.read`; writing `materials.write` |
| `GET` / `POST` | `/api/materials/change-requests` | Material change requests: list, submit | Requires `materials.read` |
| `POST` | `/api/materials/change-requests/{id}/decide` | Decide a change request | Requires `materials.write`; you cannot decide your own request |
| `POST` | `/api/materials/merge` | Merge duplicate materials | Requires `materials.write` |
| `GET` / `POST` | `/api/material-libraries` | List the material libraries the account can use (system library, own private ones and those shared with it); create a private library of its own | Reading `materials.read` or `libraries.own`; creating `libraries.own` |
| `PATCH` / `DELETE` | `/api/material-libraries/{id}` | Rename and change the description; delete a private library (its materials, parameters, aliases and favorites go with it) | The owner, a manager member, or `materials.write` with the data scope "all"; deleting needs the owner or scope "all" |
| `GET` / `POST` | `/api/material-libraries/backup` | Export a JSON backup of your own private material libraries / restore from a backup as new private libraries | `libraries.own` |
| `GET` / `POST` / `DELETE` | `/api/material-libraries/{id}/members` | Member list; add a member or change a role (viewer / importer / manager); remove a member | Reading any readable library; managing needs the owner, a manager member or `materials.write` with scope "all" |
| `POST` | `/api/material-libraries/{id}/preview` | Preview an import (compare with the library, nothing written) | Same as importing (owner, importer / manager member, `jobs.import`, etc.) |
| `GET` / `POST` | `/api/material-libraries/{id}/revisions` | Revision history (with diff summary); restore a revision (recorded as a new revision) | Reading; restoring needs the owner, an importer / manager member or scope "all" |
| `GET` | `/api/material-libraries/{id}/export` | Export the library as an Excel workbook (columns match the import format) | Any readable library |
| `GET` | `/api/material-libraries/template` | Download the sample material workbook (`samples/materials.xlsx`) | `libraries.own` or `jobs.import` |
| Payload REST | `/api/materials`, `/api/material-aliases`, `/api/material-parameters`, etc. | Material master data | Collection access control |

### Projects, customers, deliveries and reports {#index-deliveries}

Details in [BOM conversion APIs · Projects and customer preferences](/api/bom#projects-and-preferences) and in [Delivery and report APIs](/api/deliveries-reports).

| Method | Path | Purpose | Permission |
| --- | --- | --- | --- |
| `GET` / `POST` | `/api/projects`, and `GET` / `PATCH` / `DELETE` `/api/projects/{id}` | Create, read, update and delete projects | Reading `customers.read`; writing `customers.write`; scope |
| `POST` | `/api/customers` | Create a customer (Payload REST; the code is derived from the name when left empty) | Requires `customers.write` |
| `GET` / `POST` | `/api/customers/manage`, and `PATCH` / `DELETE` `/api/customers/manage/{id}` | List / create / update / delete customers; `GET /api/customers/export` exports and `POST /api/customers/import` imports | Reading `customers.read`; writing / importing `customers.write` (import also needs `jobs.import`); scope |
| `GET` / `PATCH` | `/api/customers/{id}/preferences` | Customer preferences: preferred export template, preferred matching profile, substitute policy, review SLA, approval required | `customers.read` / `customers.write`; scope |
| `GET` / `POST` | `/api/deliveries` | Delivery ledger / create a delivery package | `bom.read` / `bom.export`; scope |
| `GET` | `/api/reports/analytics` | Operations statistics report | Requires `bom.read`; scope |
| `GET` | `/api/reports/truth-check` | Truth-table check (matching results checked against the truth table) | Requires `bom.read`; scope |
| `GET` / `POST` | `/api/reports/scheduled`, and `POST` `/api/reports/scheduled/{id}/run` | Configure scheduled reports and run one by hand | Requires `admin.access` |

### Quotations {#index-quotations}

Details in [Quotation API](/api/quotations).

| Method | Path | Purpose | Permission |
| --- | --- | --- | --- |
| `POST` | `/api/quotations` | Create a quotation (one, or a batch that is queued) | Requires `quotes.create` |
| `GET` | `/api/quotations/{id}`, `/api/quotation-runs/{id}` | Read a quotation, the progress of a batch | Requires `quotes.read` |
| `GET` | `/api/quotations/{id}/revisions`, `/api/quotations/{id}/compare` | The pricing runs; the line-by-line differences between two of them | Requires `quotes.read` |
| `POST` | `/api/quotations/{id}/reprice` | Reprice | Requires `quotes.create` |
| `POST` | `/api/quotations/{id}/issue`, `/api/quotations/{id}/status` | Issue; accept or reject | Requires `quotes.issue` |
| `POST` | `/api/quotations/{id}/export`, and `GET` `/api/quotations/{id}/export/status` | Export a quotation (Excel, the customer PDF, or the differences between two pricing runs) | Requires `quotes.read` |
| Payload REST | `/api/price-lists`, `/api/price-items`, `/api/exchange-rates`, `/api/quotation-profiles`, `/api/quotation-revisions` | Price lists, price items, exchange rates, quotation terms; pricing records | Reading `prices.read` (`quotes.read` for terms and pricing records); writing `prices.manage` (pricing records are read-only) |

### Integrations and webhooks {#index-integrations}

Details in [Public API v1 and enterprise integrations](/api/integrations) (sections 3 to 6). Rows marked ★ belong to the open API and use an API key.

| Method | Path | Purpose | Permission |
| --- | --- | --- | --- |
| ★ `POST` | `/api/v1/integrations/odoo/convert-bom`, `…/convert-bom/async` | Convert an Odoo BOM (optionally writing back with `pushBack`) | `boms:read`; persisting or asynchronous needs `boms:write`; `pushBack` adds `deliveries:write` |
| ★ `POST` | `/api/v1/integrations/odoo/push` | Push a converted BOM to Odoo `mrp.bom` | `deliveries:write` |
| ★ `POST` | `/api/v1/integrations/odoo/eco-diff` | Engineering change diff of two BOM versions | `boms:read` |
| ★ `POST` | `/api/v1/integrations/jira/issues` | Create Jira issues from the unmatched list | `deliveries:write` |
| ★ `POST` | `/api/v1/integrations/confluence/publish` | Publish the quality report to Confluence | `deliveries:write` |
| ★ `POST` | `/api/v1/integrations/sync-all` | Sync to every active connection of that customer in one call | `deliveries:write` |
| ★ `POST` | `/api/v1/integrations/jira/webhook` | Jira issue status flowing back (inbound webhook, signature verified) | `JIRA_WEBHOOK_SECRET` |
| `GET` | `/api/admin/integrations/metrics` | Health dashboard data for the last N hours | Requires `admin.access` |
| `POST` | `/api/admin/integrations/connections/{id}/test` | Connectivity check of a connection | Requires `roles.manage` |
| `POST` | `/api/admin/webhooks/{id}/test` | Test push (only to this one subscription) | Requires `roles.manage` |
| `POST` | `/api/admin/webhook-deliveries/replay-failed`, `…/{id}/retry` | Batch replay and single retry of failed deliveries | Requires `roles.manage` |
| Payload REST | `/api/webhooks`, `/api/webhook-deliveries`, `/api/integration-connections`, `/api/external-links` | Subscriptions, delivery log, connections, traceability ledger | Reading `admin.access`; writing `roles.manage` (the log and the ledger are read-only) |

### Administration and system {#index-admin}

Details in [Administration and system APIs](/api/admin).

| Method | Path | Purpose | Permission |
| --- | --- | --- | --- |
| `POST` | `/api/admin/users`, and `PATCH` `/api/admin/users/{id}` | Create a user; edit status, role, phone number and customer scope | Requires `users.manage` |
| `GET` / `DELETE` | `/api/admin/users/{id}/sessions` | View the sessions of an account; force them offline | Requires `users.manage` |
| `POST` | `/api/admin/imports`, and `GET` `/api/admin/imports/template` | Import rules / materials / truth data / price data in the admin panel; download an import template (a material import can carry `materialLibraryId` for the target library) | Requires `jobs.import` (price data also needs `prices.manage`; accounts with only their own libraries see [Material library endpoints](/api/materials#libraries)) |
| `POST` | `/api/import-jobs/{id}/retry` | Retry an import job | Requires `jobs.retry` |
| `POST` | `/api/import-jobs/{id}/rollback` | Roll back an import job | Requires `jobs.rollback` |
| `GET` / `POST` | `/api/admin/queues` | Queue monitor; retry or remove a job, resend the job outbox | Reading `admin.access` + `jobs.read`; the actions are listed on that page |
| `GET` | `/api/admin/maintenance`, and `POST` `/api/admin/maintenance/runs` | Reconciliation results of the data maintenance desk; start a run | Requires `data.maintain` |
| `GET` | `/api/admin/diagnostics` | System diagnostics | Requires `admin.access` |
| `GET` | `/api/metrics` | Metrics (Prometheus / JSON) | The scrape token, or `admin.access` |
| `GET` / `POST` | `/api/admin/api-keys`, and `PATCH` / `DELETE` `/api/admin/api-keys/{id}` | Open API keys: list, issue, change the quota, revoke | Listing `admin.access`; the rest `roles.manage` |
| `GET` | `/api/admin/api-keys/usage/export` | Export the usage of every key (CSV) | Requires `admin.access` |
| `GET` | `/api/health` | Health check | Public |

### Open API (`/api/v1`) {#index-open-api}

The parameters, responses and status codes of every endpoint are in the [Open API usage specification](/api/open-api#index). The "Scope" is the one on the API key; the account it is bound to must also hold the matching permission point.

| Method | Path | Purpose | Scope |
| --- | --- | --- | --- |
| `POST` | `/api/v1/convert` | Structured JSON conversion (synchronous, at most 500 rows, may leave nothing stored; optional `materialLibraryId` to look materials up in a given library) | `boms:read`; with `persist: true` `boms:write` |
| `POST` | `/api/v1/convert/async` | Structured JSON conversion (asynchronous, at most 10,000 rows; optional `materialLibraryId`) | `boms:write` |
| `POST` | `/api/v1/boms/import` | Asynchronous Excel import (at most 50 MB) | `boms:write` |
| `GET` | `/api/v1/jobs/{id}` | Query an asynchronous job | `boms:read` |
| `POST` | `/api/v1/jobs/{id}/retry-auto-sync` | Retry the connections that failed in the automatic sync | `deliveries:write` |
| `GET` | `/api/v1/boms`, `/api/v1/boms/{id}` | List BOMs; read a BOM with its rows | `boms:read` |
| `GET` | `/api/v1/boms/{id}/export` | Fetch the converted result (`json` / `odoo_json` / `odoo_csv`) | `boms:read` |
| `GET` | `/api/v1/boms/compare` | Version compare: the five kinds of differences and the rows whose decisions can be carried over (each row carries `rowKey`) | `boms:read` |
| `POST` | `/api/v1/boms/{id}/carry-over` | Carry the baseline's manual review decisions over to the target in bulk, sub-BOM references included | `reviews:write` |
| `GET` / `POST` | `/api/v1/boms/compare/sessions` | List compare records / create a record | `boms:read` / `reviews:write` |
| `GET` | `/api/v1/boms/compare/sessions/{id}` | One compare record | `boms:read` |
| `POST` / `DELETE` | `/api/v1/boms/compare/sessions/{id}/decisions`, `…/decisions/{decisionId}`, `…/finalize` | Decide one row, revert, finalize | `reviews:write` |
| `GET` | `/api/v1/materials` | Page through materials (optional `libraryId` for one library); each item carries `libraryId` | `materials:read` |
| `POST` | `/api/v1/materials/match` | Batch material match suggestions (optional `materialLibraryId` to look materials up in a given library) | `materials:read` |
| `GET` / `POST` | `/api/v1/material-libraries` | Usable material libraries / create your own private library | `libraries:read` / `libraries:write` |
| `GET` / `PATCH` / `DELETE` | `/api/v1/material-libraries/{id}` | One library / rename or change the description / delete a private library | `libraries:read` / `libraries:write` |
| `POST` | `/api/v1/material-libraries/{id}/import` | Import a material sheet into a library (Excel, async via queue and worker) | `libraries:write` |
| `GET` / `POST` / `DELETE` | `/api/v1/material-libraries/{id}/members` | Member list / add a member or change a role / remove a member | `libraries:read` / `libraries:write` |
| `GET` / `POST` | `/api/v1/material-libraries/{id}/revisions` | Revision history / restore a revision (recorded as a new revision) | `libraries:read` / `libraries:write` |
| `GET` | `/api/v1/material-libraries/{id}/export` | Export the library as an Excel workbook | `libraries:read` |
| `GET` / `POST` | `/api/v1/customers` | Customer list (within the customer scope) / create a customer | `customers:read` / `customers:write` |
| `GET` / `PATCH` | `/api/v1/customers/{id}` | One customer / update a customer | `customers:read` / `customers:write` |
| `GET` / `POST` | `/api/v1/projects` | Projects within the customer scope / create a project | `projects:read` / `projects:write` |
| `GET` / `POST` | `/api/v1/deliveries` | Delivery ledger / create a delivery package | `deliveries:read` / `deliveries:write` |
| `GET` | `/api/v1/reports/analytics` | Operations statistics report | `reports:read` |
| `GET` | `/api/v1/usage`, `/api/v1/usage/export` | Usage of this key (JSON / CSV) | Any scope |
| `GET` | `/api/v1/openapi.json` | OpenAPI 3.1 specification | Public |
| `GET` | `/api/v1/health` | Health check (adds `apiVersion`) | Public |

## A complete call flow {#walkthrough}

```bash
BASE=https://autobom.example.com
J='-H Content-Type:application/json'
O="-H Origin:$BASE"     # Requests that carry a cookie must send the origin too; see the "Authentication" section above

# 1. Log in and save the cookie
curl -s -c cookies.txt -X POST $BASE/api/auth/login $J \
  -d '{"identifier":"admin@example.com","password":"…"}'

# 2. Upload (multipart)
curl -s -b cookies.txt $O -F customerId=<customerId> -F "file=@bom.xlsx" $BASE/api/bom/import
# → {"success":true,"importJobId":"…","status":"queued",...}

# 3. Poll the job
curl -s -b cookies.txt $O "$BASE/api/import-jobs/<importJobId>?depth=0"
# → status: "completed"; finalStats contains bomFile, matchingRun, matchedRows and pendingRows

# 4. Read the rows that await review, then confirm the top candidate of the first row
curl -s -b cookies.txt $O "$BASE/api/bom/<bomFileId>/rows?status=matched&limit=20"
curl -s -b cookies.txt $O -X POST $BASE/api/bom-rows/<rowId>/review $J \
  -d '{"action":"confirm_candidate","candidateId":"<candidateId>"}'

# 5. Export
curl -s -b cookies.txt $O -X POST $BASE/api/bom/<bomFileId>/export
curl -s -b cookies.txt $O "$BASE/api/exports/<exportJobId>"
```

For the detailed fields of each step, see [Authentication](/api/auth), [BOM conversion](/api/bom), [Manual review APIs](/api/review), [Notifications](/api/notifications), [Matching APIs](/api/matching), [Delivery and reports](/api/deliveries-reports), [Quotations](/api/quotations) and the [Open API usage specification](/api/open-api).
