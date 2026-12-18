---
title: Open API gateway
description: Where the /api/v1 code lives, authentication and scopes, rate limiting and usage accounting, the daily quota wrapper, public errors, how the OpenAPI document and the SDKs are maintained, and the steps for adding an endpoint
sidebar_position: 5.6
---

This page is for developers who change the open API or add endpoints to it. The rules callers have to follow are in the [Open API usage specification](/api/open-api); this page is about how those rules are implemented and what to watch when changing them.

## What a request passes through {#request-path}

```text
app/api/v1/<resource>/route.ts
  1. authenticateV1Request(payload, request, scopes)     modules/platform/services/apiKeys.ts
       extract the key -> constant-time hash comparison -> revoked / expired -> rate limit -> scope -> bound account -> intersect customer scope
       without a key it falls back to session authentication (decided by permission points)
       on success one request is counted; a rejection counts as "denied" or "rate limited"
  2. conversion endpoints add withConversionQuota          modules/platform/services/apiUsage.ts
  3. validate the input with zod -> call the business module's service (through its index.ts)
  4. jsonOk / NextResponse.json({ success: true, data }) with rateLimitHeaders
     errors all go to handleRouteError                           lib/utils/http.ts
```

Route handlers stay thin: validation, authentication, assembling the response. Business logic lives in `modules/integrations/services/` (conversion and external systems) and in the services of each business domain.

## Authentication {#auth}

`authenticateV1Request` (`modules/platform/services/apiKeys.ts`) is the single entry point for every `/api/v1/*` route:

- **Extracting the key**: `X-API-Key`, or an `Authorization: Bearer` value that starts with `abk_`. A key is `abk_live_` plus 48 hexadecimal characters and is returned once at issue time; the `api_keys` table holds only the first 16 characters as a prefix and a SHA-256 hash. The lookup fetches at most 10 rows by prefix and compares each hash with `timingSafeEqual`.
- **Exits in order**: hash mismatch 401, revoked 401, expired 401, over the rate limit 429, missing scope 403, bound account missing or not active 401, account lacking the permission point 403.
- **The scope-to-permission mapping** has a single source, `SCOPE_TO_PERMISSION` (`boms:read` → `bom.read`, `boms:write` → `bom.import`, `materials:read` / `materials:write`, `deliveries:read` → `bom.read`, `deliveries:write` → `bom.export`, `reports:read` → `bom.read`, `webhooks:manage` → `roles.manage`, `reviews:write` → `bom.review`). The set of scopes is defined in `modules/platform/collections/ApiKeys.ts`. Pass an array when several scopes are required (all of them).
- **The customer scope only ever narrows**: when allowed customers are set on the key, they are intersected with the customer scope of the bound account (the `seesEverything` / `accessibleCustomers` part of `apiKeys.ts`); when the account is narrower, the account's scope stays.
- **Session fallback**: without a key header, `payload.auth` supplies the signed-in user, limited to 240 requests per minute per account, decided by the permission point the scope maps to, with no daily quota.
- On success it returns a `V1AuthContext`: `authType` (`api_key` / `session`), `actor`, `apiKeyId`, `keyPrefix`, `rateLimit`, `dailyConversionQuota`.

Issuing, revoking and changing the quota (`createApiKey`, `revokeApiKey`, `setApiKeyDailyQuota`) all need the "Roles: manage" permission point and write the audits `create_api_key`, `revoke_api_key` and `update_api_key_quota`.

## Rate limiting {#rate-limit}

`lib/security/rateLimit.ts`: fixed-window counters. With Redis it uses `INCR` + `EXPIRE` (key `autobom:rl:<subject>:<window index>`), shared by all instances; without Redis (or in tests) it falls back to an in-process `Map` (capped at ten thousand keys). `rateLimitHeaders` puts `limit` / `remaining` / `resetAt` into the three `X-RateLimit-*` response headers and adds `Retry-After` when the request is blocked.

A key's per-minute ceiling is stored on the key itself (clamped to 10 to 10,000 at issue time, 120 by default). The same limiter serves the login endpoint (60 per minute per IP).

## Usage accounting {#usage-accounting}

The data lives in `api_usage_daily` (one row per key per day, unique on `(key, day)`) and is accumulated atomically in SQL by `modules/platform/services/apiUsage.ts`:

| Counter | Where it is incremented |
| --- | --- |
| Requests, requests per endpoint | the "authenticated" exit of `authenticateV1Request` |
| Rate limited | the same function, at the rate-limit exit |
| Denied | the same function, at the 401 / 403 exits |
| Conversions, converted rows | the five conversion endpoints through `withConversionQuota` |

Endpoint names come only from a hand-written route table, `V1_USAGE_ROUTES` (method plus path, dynamic segments written as `:id`); anything not in the table is recorded as `other` — so a key holder cannot inject arbitrary keys into the totals by making up paths. A unit test compares this table with the route files on disk, so forgetting to register a new route fails the test.

A few things to keep in mind:

- **Type the untyped parameter positions**: PostgreSQL cannot infer the type of `jsonb_build_object($4, …)`, `ARRAY[$4]` or `-> $4` (error 42P18) and the whole statement fails. Write `$4::text`.
- **Wherever a failed write is swallowed, log a warning**: a failed usage write must not affect the request itself, but it has to leave a line in the log, otherwise it shows up as "everything else works and the request count stays 0".
- A "day" boundary is the calendar day of `API_USAGE_TIMEZONE` (`lib/utils/datetime.ts`, found by bisection; the 23- or 25-hour daylight-saving days come out right). The variable name is defined in one place (`USAGE_TIME_ZONE_ENV_KEY`) and shared by the startup check and the service.
- `numeric` columns come back as strings through the `pg` driver; convert before counting.

## The daily quota wrapper `withConversionQuota` {#quota-wrapper}

```ts
await withConversionQuota({
  auth,
  now,
  isReplay: (outcome) => outcome.idempotentReplay,   // a replay does not take a slot
  rowsOf: (outcome) => outcome.rowCount,             // rows recorded once accepted
  run: async (reserve) => {
    const existing = await findReplay()
    if (existing) return existing
    await reserve()                                    // take the slot only once "not a replay" is confirmed
    return accept()
  },
})
```

- It applies to key authentication only; sessions run directly and are not counted.
- `reserve()` may be called more than once and takes one slot: the slot is taken atomically with one `INSERT … ON CONFLICT (key_id, day) DO UPDATE … RETURNING`; over the limit the increment is rolled back and `ApiQuotaExceededError` is thrown; a request that fails after taking a slot gives it back.
- **Call `reserve` after the dedupe check.** The first version in v0.41.0 took the slot at the entry of the wrapper, and once the quota was exhausted idempotent replays were rejected with 429 — the production-mode end-to-end test caught it, and the three acceptance points (persisted synchronous, asynchronous JSON, Excel import) each got an integration test afterwards.
- When the conversion logic forgets `reserve`, the wrapper records one conversion as if unlimited and logs a warning; a unit test checks route by route that every wrapped route passes `reserve`.

## Public errors {#public-errors}

`handleRouteError` in `lib/utils/http.ts` is the single exit for the routes the application writes itself (a route never builds a 5xx on its own), and it sorts errors into three kinds:

- **Public errors** (the object has `expose === true` and a string `code`; recognised by duck typing, never with `instanceof` in a route — the same class may exist in several copies in the server bundle): the message, status, `code`, details and `Retry-After` are returned as they are.
- **Other 4xx** (including errors thrown by Payload): the message is returned with the status; a message containing "not found" always becomes 404 "Resource not found".
- **Unexpected errors** (no status, or a 5xx without `expose`): the original text is not returned (it may contain SQL or internal paths); the response is 500 with a generic message and a tracking ID — `code: "internal_error"` and `requestId` in the body, the same value in the `x-request-id` response header, and one log line on the server keyed by the tracking ID (`[api] internal error <tracking ID>`). When the route passes the request object in the error is stored as well (method, path without the query string, status code, redacted message and stack, signed-in account, app version), and an administrator finds it on the ops dashboard by the tracking ID; see [Observability · Request error records](/dev/observability#request-errors).

The body is `{ success, message, details? }`; a `ZodError` becomes 422 with the field errors as details; errors that carry a `code` add that `code`.

A reason meant for the caller is thrown from a service as a `PublicError` (`lib/utils/errors.ts`; it imports neither Next nor the dictionaries, so Workers and scripts can use it too): a 4xx returns the message only, and carries `code` and details only when a `code` was given; a 5xx returns the message only when a `code` was given (an external system being unavailable is the typical case — the administrator needs the reason to know what to fix). The importers package cannot import the application's lib, so its "the input itself is wrong" errors carry `status: 422` in the agreed shape (`packages/importers/src/shared/inputError.ts`).

Nine kinds carry a `code` today: `rate_limited` (`ApiRateLimitedError`; the SDKs raise `AutoBOMRateLimitError`), `quota_exceeded` (`ApiQuotaExceededError`; the SDKs raise `AutoBOMQuotaExceededError` and do not retry), `upstream_error` (a connector call to Odoo / Jira / Confluence failed or was not answered, 502), `queue_unavailable` (queuing a quotation export failed, 503), `im_provider_error` (the instant messaging channel refused a test message, 502), `im_not_configured` (a real instant messaging channel is chosen but not fully configured, so the test message cannot be sent, 503), `internal_error` (an unexpected failure, 500), and `email_unavailable` and `sms_unavailable` (the reason given by the sign-in-related endpoints when a code channel cannot be used, 503; not part of the open API). The SDKs branch on the first two codes only and never parse the text.

## The OpenAPI document {#openapi}

`lib/openapi/spec.ts` builds the OpenAPI 3.1.0 document in code, served by `GET /api/v1/openapi.json` (no authentication, cached for 60 seconds; `servers[0].url` is `PAYLOAD_SERVER_URL`, or the relative `/api/v1` when it is not set).

Every operation states three things in full: its request body and parameters, its success status codes, and the failure status codes it can answer with. Among the failures, 401 / 403 / 429 / 500 are possible on every endpoint that needs authentication, and 404, 409, 413, 422 and 502 are the endpoint's own; every response says when it happens, and the body is always `ErrorResponse`. All three ways to authenticate are listed in `securitySchemes` (the two request header spellings of the API key, and the session cookie `payload-token`).

Three test files keep it in place:

- `spec.test.ts` (document, routes and documentation): every method of every `/api/v1` route on disk is in the document, and the document has no path that no longer exists; the failure codes declared for an operation are exactly "the common ones derived from the route's source, plus a table that registers the endpoint's own failures" — a route that calls `handleRouteError` has 500, one that calls `authenticateV1Request` has 401 and 429 (and 403 when the required scope is not an empty array), a zod `parse` gives 422, and reading the body through `readJsonBody` gives 400 and 413; the `status` enum of `/boms` matches the collection config; every operation is named in both the Chinese and the English `api/open-api.md`, and the success and failure columns of the endpoint index match the declared responses of each operation.
- `app/api/routeDocs.test.ts` (routes and documentation): every route the application writes itself under `src/app/api` is named as "method + path" in the `api/` pages of the documentation site, the same set in Chinese and in English. Only four kinds are left out, each for a stated reason: `/api/v1` (covered by the previous item), the three forwards that hand reads back to Payload (`restRead`), CORS preflight routes that only export `OPTIONS`, and the forwards Payload generates in the `(payload)` directory.
- `tests/int/openApiContract.int.spec.ts` (document and real requests): the list of calls made without credentials is taken from the secured operations of the document itself, and each answers 401; one success code and one of the endpoint's own failure codes are checked for every operation.

Do not put ceilings such as row or item counts into a route's zod schema (`max`): with a ceiling in the schema an over-limit request answers 422, while the convention and the service's message say 413. The line-by-line check on 2026-12-11 found two such places, the synchronous conversion and batch matching; both are fixed.

## SDKs {#sdk}

`integrations/sdk/python/autobom/__init__.py` and `integrations/sdk/node/index.ts`, both dependency-free, with methods that correspond one to one. Both keep the same conventions: unwrap `{ success, data }`, raise the matching exception class by `code`, retry only the rate-limit `429` following `Retry-After`, send the idempotency key in the `Idempotency-Key` header, and omit optional parameters that are empty (the optional fields on the server do not accept `null`).

The offline SDK tests use a stand-in server and **cannot catch contract problems** (key names in the request body, optional parameters sent as `null`, the encoding of text responses). When adding or changing an endpoint: compare against the route's zod schema first, then call every method for real against the running app in an end-to-end test. A problem that did happen: both SDKs offered `version_label` for the Excel import while the route never read the field — found and fixed while writing the API documentation and comparing the SDK parameters with the routes one by one (commit `dcef4e8`, after v0.44.0).

## Adding a `/api/v1` endpoint {#adding-an-endpoint}

1. The route file `app/api/v1/<resource>/route.ts`: `export const runtime = 'nodejs'` and `dynamic = 'force-dynamic'`; `authenticateV1Request(payload, request, scopes)`; zod validation (ceilings such as row or item counts stay out of it, see the previous section); read the body with `readJsonBody` (size limit); hand errors to `handleRouteError`.
2. An endpoint that creates a conversion gets `withConversionQuota`, and calls `reserve` after the dedupe check.
3. Register method and path in `V1_USAGE_ROUTES` (a unit test compares it with the routes on disk).
4. Add the path and components to `lib/openapi/spec.ts`: request body, success codes and the endpoint's own failure codes; register its own failure codes in the table in `spec.test.ts`; add a row to the endpoint index of both the Chinese and the English `api/open-api.md` (guarded by a test).
5. Add the method and an offline test to both SDKs; key names, optionality and error types match the route.
6. An integration test (`tests/int/`) and an end-to-end test (`tests/e2e/`, real calls against the running app); add the call without credentials to the list in `tests/int/openApiContract.int.spec.ts` (a secured operation of the document that is missing there fails the test); at least one reverse verification (break the authentication or the quota on purpose and confirm a test fails).
7. Documentation: `apps/docs/docs/api/open-api.md` and its English counterpart stay in step; for enterprise integration also update `api/integrations.md` and the SDK README.

## Related pages {#next}

- [Open API usage specification](/api/open-api)
- [Integrations](/dev/integrations)
- [Permissions, access control and auditing](/dev/access-control)
- [Security design](/dev/security)
