---
title: Observability
description: Health checks, how the Prometheus metrics are captured and isolated, the worker heartbeat, queue monitoring and the ops dashboard, the integration health dashboard, the data maintenance desk, what logs and audits each cover, where the code is, and how to extend it
sidebar_position: 5.7
---

The observability of AutoBOM has seven parts, one job each:

| Question to answer | Where to look | Code |
| --- | --- | --- |
| Is the service up, are the dependencies reachable | `GET /api/health`, `GET /api/v1/health` | `lib/health/checks.ts` |
| Request volume, error rate, latency, is the worker alive, queue backlog | `GET /api/metrics` (Prometheus) | `lib/metrics/*`, `src/instrumentation.ts` |
| What state are the queues, the outbox and the failed jobs in right now | Ops dashboard `/admin/ops` | `lib/queue/monitor.ts`, `components/admin/OpsView.tsx` |
| Which API failed unexpectedly, and why | "Look up a request error by tracking ID" on the ops dashboard `/admin/ops`, and the `request-errors` collection of the admin panel | `lib/errors/*`, `modules/platform/services/requestErrors.ts`, `components/admin/RequestErrorLookup.tsx` |
| Were the external syncs and webhooks healthy recently | The health cards on `/admin/integrations` | `modules/integrations/services/telemetry.ts` |
| Do the stored objects and the records in the database agree, were logs pruned | Data maintenance desk `/admin/maintenance` | `modules/platform/services/maintenance*.ts`, `storageMaintenance.ts`, `dataRetention.ts` |
| Who changed what, and when | Audit log (the "Audit" page in the admin panel and the "Operation audit" tab of each record) | `modules/platform/services/audit/` (`record.ts`, `sanitize.ts`, `hooks.ts`), `collections/AuditLogs.ts` |

The scrape configuration and alerting suggestions are in [Production · Metrics](/deploy/production#metrics).

## Health checks {#health}

`runHealthChecks()` (`lib/health/checks.ts`) probes three things in parallel with a 2-second timeout each: the database (a fresh short connection running `SELECT 1`), Redis (`PING`) and object storage (`HeadBucket`; when the three S3 variables are not configured it counts as passing, because the app has fallen back to the local directory). All passing returns 200, otherwise 503, with `{ ok }` for each probe in the body, or `{ ok: false, reason }` for one that failed — `reason` is a category (`timeout` for a probe that hit the 2-second limit, `unreachable` when the connection was refused, reset or timed out, `dns` when the name does not resolve, `tls` for certificate problems, `auth` when authentication or authorization fails, `misconfigured` when an environment variable is missing, the database in the connection string does not exist or the bucket is wrong, `unknown` otherwise); the driver's own message is not returned, because it can contain internal addresses and account names. The category comes from the driver's error code and message first, then from the HTTP status of the object storage when those say nothing; the Redis error is taken from its event, because the connect step itself only says "Connection is closed.". Neither endpoint needs authentication; the original messages are in the admin overview and the diagnostics export (both need a login); `/api/v1/health` adds `apiVersion`.

A health check only answers "is it reachable" and carries no business information, so it can serve as the probe of a load balancer or a container orchestrator.

## The metrics endpoint {#metrics}

`GET /api/metrics`, Prometheus text format by default (`text/plain; version=0.0.4`), `?format=json` for the same content, `Cache-Control: no-store`.

**One of two ways in** (`lib/metrics/token.ts`): the header `Authorization: Bearer <METRICS_TOKEN>` (at least 16 characters, environment variable only; both sides are SHA-256 hashed first and then compared with `timingSafeEqual`, so the timing does not depend on the length), or a signed-in session with the "Open the admin panel" permission point. No credentials 401, not enough permission 403. When the token is not valid and the session is checked next, the `authorization` header has to be removed first — this version of Payload prefers to verify a Bearer header as a session token and refuses to look at the cookie while a wrong scrape token is present. When `METRICS_TOKEN` is not set or shorter than 16 characters the token path is switched off entirely (shorter than 16 warns at startup).

### HTTP capture happens at the server level {#http-capture}

`lib/metrics/http.ts` subscribes to the Node `diagnostics_channel` events `http.server.request.start` / `http.server.response.finish` (both the old and the new field names), without going through the route code — pages, API routes and the admin panel all count. Paths are normalised into route templates (UUID → `:id`, numbers → `:n`, long hex → `:hash`, `_next` collapsed), with a cap of 300 templates and anything beyond it folded into `other` — otherwise made-up paths would blow up the label cardinality. A request whose connection is cut never finishes; the `close` event of the response is the fallback: the in-flight gauge falls back through it and the request counts as 499.

The subscription lives in `register()` of `src/instrumentation.ts`. Two problems that only showed up on a real server (measured during v0.40.0):

- **In production mode the endpoint had no HTTP metrics at all**: Turbopack bundles the instrumentation entry and each route entry separately, so one registry existed twice in one process. The capture state and the registry now hang off `globalThis` (the same approach as `getDbPool`), with the unit test "two copies share one state after the module is reloaded".
- **In development mode the service did not start**: Next compiles `instrumentation.ts` once per runtime (Node and Edge), and `register()` must check `NEXT_RUNTIME` (`!== 'edge'`), otherwise the Edge copy tries to bundle `node:diagnostics_channel` and the health check answers 500. There is a structural guard test.

### Every collector is isolated {#collectors}

`runCollector` in `lib/metrics/collect.ts` runs each collector in parallel with a 3-second timeout: a failure only sets `autobom_metrics_collector_ok{collector}` to 0 and puts the reason into `errors` of the JSON, and the endpoint still answers 200 (Prometheus treats a non-200 as a failed scrape and would drop the whole batch of metrics).

| Collector | Metrics |
| --- | --- |
| Process | Memory (RSS, heap), start time and uptime, event loop lag (P99 and maximum), `autobom_build_info` |
| HTTP | `autobom_http_requests_total{method,route,status}`, `autobom_http_request_duration_seconds` (histogram), `autobom_http_requests_in_flight` |
| Database | `autobom_db_pool_connections` (total / idle / waiting of the one shared pool behind `getDbPool()`; not Payload's own Drizzle pool) |
| Queues | Per-queue state counts of the six queues, held BOM locks, the three states of the transactional outbox |
| Worker | `autobom_workers_alive`, `autobom_jobs_processed_total`, `autobom_job_duration_seconds_sum` / `_count` (by queue and job name) |
| Business | The 24-hour aggregates of integrations and the open API: conversion jobs, automatic syncs, external links, webhook deliveries, active keys, connections — converted into samples by `telemetry.ts` of the integrations module and passed in through `extra`; `lib` imports no business module |

### The worker side {#worker}

`lib/metrics/workerStats.ts`: `createWorker(queueName, processor, concurrency)` creates a queue's worker and wraps each job with timing and counters (success counts as completed, an error counts as failed and is re-thrown); the results are `HINCRBY`-ed into Redis; `startWorkerHeartbeat` writes the heartbeat key at once (`autobom:metrics:worker:heartbeat:<instance>`, expiring after 90 seconds), renews it every 30 seconds and deletes its own key on exit. Reads and writes have timeouts (the connection uses `maxRetriesPerRequest: null`, so a command would queue forever when Redis is unreachable), and a failed write is swallowed — statistics must never take a job down.

The HTTP and process metrics belong to a single web process and start from 0 after a restart (`rate()` handles the reset); with several instances every instance is one scrape target. `next start` runs as a single process in this project.

## Queue monitoring and the ops dashboard {#ops}

The ops dashboard `/admin/ops` (needs the "Open the admin panel" permission point) puts what day-to-day operations need on one page: queue monitoring (waiting, active, completed, failed and delayed counts per queue, and the rate and duration per job name), the transactional outbox (pending dispatch / dispatch failed / dispatched, with a "resend outbox jobs" action), the latest failed jobs (the newest 15, retry or remove) and the metrics endpoint panel (with the scrape token configured it shows a scrape configuration ready to paste into Prometheus). The data comes from `GET /api/admin/queues`; the actions (retry, remove, resend outbox) go through `POST /api/admin/queues`, each behind its own permission point (such as "Import jobs: retry"); reading writes no audit, actions do.

"The latest failed jobs" is sorted by failure time, newest first — it used to return the oldest 15, so once more than 15 jobs had failed the newly failed ones were never visible (it had been that way since the dashboard shipped; fixed in v0.44.0).

## Request error records {#request-errors}

When an API answers 500, the response carries a tracking ID (body `requestId`, header `x-request-id`). Besides going into the server log, the error is stored in the `request_errors` table, so an administrator can look it up without having the log.

- **Writing** (`lib/errors/record.ts`, called by `handleRouteError`; the record is stored only when the route passes the request object in, and the guard test `routeCalls.test.ts` scans every route handler file): only the method, the path (without the query string), the status code, the error name / message / code / stack and the app version are taken, plus the signed-in account — the account is resolved only when the request headers carry a `payload-token` cookie; calls of the open API with a key record no account. The request body, query string and headers are not taken.
- **Redaction** (`redactSecrets` in `lib/errors/summarize.ts`): `user:password@` in connection strings, `password=…`, `"password": "…"` in JSON, `Authorization` headers and Bearer tokens have their value replaced with `***`; the message is clipped to 1,000 characters, the stack to 4,000 and the path to 200. When redaction fails the record is not stored (better to store nothing than to write a secret into the database); it only reaches the log.
- **It never slows the response**: at most 0.4 seconds to resolve the account, 0.6 to get a connection and 0.8 to write (the INSERT itself carries a 2-second statement timeout). If it cannot finish in time the response goes out first and the write continues in the background; when no connection can be obtained (pool full) only the log is written. No failure of storing affects the response.
- **It cannot flood the database** (`lib/errors/budget.ts`): each process has its own budget — 20 tokens to start with, then one more every 5 seconds, at most 1,000 records per UTC day; anything beyond that only reaches the server log, and the log line says that nothing was stored. With several instances each one counts on its own.
- **Reading**: the `request-errors` collection of the admin panel (System group) can be read only with the "Open the admin panel" permission point, and create, update and delete are all closed; `GET /api/admin/request-errors?requestId=<tracking ID>` (same permission point) finds one record by tracking ID, case-insensitively, and returns `record: null` for a malformed or unknown ID. On the ops dashboard `/admin/ops` there is the lookup form and a list of the latest 20, each tracking ID linking to the record in the collection.
- **Retention** is fixed at 90 days (not a system setting); the daily maintenance prunes them and writes a `prune_request_errors` audit entry only when it deleted something; the "Retention" table of the data maintenance page lists this category.

Three cases are not stored: Payload's own endpoints, which do not go through `handleRouteError`; records beyond the per-process budget; and no database connection (see [Backend architecture · Known limitations](/dev/backend#limitations)).

## Integration health dashboard {#integration-health}

The four health cards at the top of `/admin/integrations`: BOM conversions of the last 24 hours (API JSON and Excel), the state distribution of automatic syncs, external links (automatic / manual, by system), the webhook success rate and the number of stale pending deliveries, plus the number of active API keys and of connections with automatic sync switched on. The data comes from `GET /api/admin/integrations/metrics` (needs "Open the admin panel"); the page is fixed to 24 hours today.

## Data maintenance desk {#maintenance}

`/admin/maintenance` (needs the "Data: maintain" permission point): storage reconciliation (objects against the file library, sorted into matched / orphan objects / missing objects / size mismatch), orphan object sweeps (report only by default; four safeguards), retention periods and what can be pruned right now (five kinds: job outbox, webhook delivery log, maintenance runs, request error records and expired login sessions), and the latest 30 maintenance runs. The implementation is in [Queues and workers · Data maintenance](/dev/queues#maintenance).

The "Capacity and multi-instance" panel on the ops console (`/admin/ops`) (`lib/capacity.ts`) is read-only: database connection limit and counts by state, per-process pools and the estimated number of processes, login sessions and multi-instance readiness; the same data is in `loadSystemDiagnostics().capacity` and `GET /api/admin/diagnostics`. The "Capacity and session trend" panel (`lib/capacityTrend.ts`, `lib/capacityTrendStore.ts`, since v2.39.0) shows the daily capacity snapshots of the last 14 days and the alert thresholds (80% / 95% by default, changed in System settings): the worker checks every 5 minutes and records one row on the first run of the day in the read-only collection `system-metrics-daily` (serialized across workers by an advisory lock, kept 120 days); the same data is in `diagnostics.capacityTrend`, and `GET /api/admin/diagnostics/capacity-trend` exports it as CSV.

## Logs and audits {#logs-audit}

- **Logs** use `console.*`; no logging library. The environment validation at startup starts with `[env]`; the messaging exit starts with `[messaging]` / `[messaging:mock]`; every timer of the worker prints one JSON line per round (`level`, `message` and the counts of the round, for example `job outbox relay tick`, `webhook stale recovery tick`, `api usage maintenance tick`), and a finished job prints a line such as `import job completed` with the job id. An unexpected error of an API is one line, `[api] internal error <tracking ID>`, followed by the full original error (the database only keeps the redacted summary); when storing did not succeed there is one more line, `[api] request error <tracking ID> not recorded (<reason>)`. Logs are for humans; when something has to be on record, the audit is what counts.
- **Audits** are the record at the business level: who, when, on which record, did what, with the before and after snapshots (sanitised by `sanitizeAuditSnapshot`). Writes have to join the current transaction (the project goes through `recordAudit` with `req`); see [Permissions, access control and auditing](/dev/access-control#audit). The names of audit actions live in the dictionaries (six languages), and a unit test keeps "every module and action written into an audit from source code has a name in Chinese and English".
- **Reading writes no audit** (consistent with `/api/admin/queues` and `/api/metrics`): the metrics and monitoring endpoints are read-only and add no audit noise.

## Adding a piece of observability {#adding}

- A new collector: register it in `lib/metrics/collect.ts` and return `{ name, collect }`; it automatically gets the 3-second timeout and `autobom_metrics_collector_ok`. Never import business modules inside `lib` for business numbers — pass them in through `extra`.
- A new queue job: build the worker with `createWorker` and throughput and duration come for free; when a job wants its own metrics, use the counters / gauges / histograms of `lib/metrics/registry.ts` (state on `globalThis`, label order does not matter, `NaN` is dropped).
- A new background maintenance task: print one summary log line at the end of each round; write an audit when it has to be on record (the cleanups of the maintenance desk all follow "an audit only when something was actually deleted").
- After changing `instrumentation.ts`, try both development mode and production mode for real: only a real start in development mode shows the Edge compilation problem, and only a real server in production mode shows the duplicated module state.
