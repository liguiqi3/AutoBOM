---
title: Queues and workers
description: The six queues and their consumers, retries and idempotency, the transactional job outbox, reporting failures back, the scheduled review reminders and data maintenance, and how to add a new background job
sidebar_position: 5
---

Time-consuming work is not done inside the HTTP request. Parsing a BOM of a few hundred rows takes a dozen seconds or so, and matching takes longer. All of that is handed over to BullMQ queues and a separate worker process.

## The six queues {#queues}

They are defined in `src/lib/queue/queues.ts`, and the consumers are in `src/worker/index.ts`.

| Queue | Job name | Consumer function | Retries | Description |
| --- | --- | --- | --- | --- |
| `import-queue` | `bom-import` | `worker/importWorker.ts` → `processBomImport` | 3 times, exponential backoff starting at 3 s | BOM upload, re-parse, retry |
| | `rule-import`, `material-import`, `truth-import`, `price-import` | `modules/conversion/services/imports/*` | Same as above | Background data import; the price data import (`price-import`) only creates and never changes, so re-running it is safe, and an advisory lock is held while it writes |
| | `rollback-import` | `modules/conversion/services/jobs/rollback.ts` → `performRollback` | No retries | [Import rollback](#rollback) |
| `matching-queue` | `rerun-matching` | `worker/matchingWorker.ts` → `processMatchingJob` | 3 times, starting at 5 s | Re-run matching |
| | `rule-simulation` | `worker/index.ts` → `runRuleSimulation` in `modules/rules/services/simulations/simulation.ts` | No retries (the reason is recorded on the simulation record; to run it again, start another one) | [Pre-publish simulation](#simulation): a read-only matching computation whose result is written back to the simulation record |
| `export-queue` | `export-bom-result` | `worker/exportWorker.ts` → `processExportJob` | 2 times, starting at 5 s | Generate the conversion result file |
| | `auto-sync-bom` | `worker/exportWorker.ts` → `processAutoSyncJob` | 3 times, starting at 5 s | Automatic sync after conversion (section 4.1 of the API docs), locked per BOM |
| `notification-queue` | `review-reminders` | `worker/notificationWorker.ts` → `processReviewReminders` | 3 times, starting at 3 s | [Review reminders](#review-reminders), on the hour |
| | `webhook-deliver` | `worker/notificationWorker.ts` → `processWebhookDeliveryJob` | 3 times, starting at 3 s | Outbound webhook delivery from the [transactional job outbox](#outbox); the request is sent only after the record is claimed, so duplicate dispatches send once |
| `quotation-queue` | `quote-batch` | `modules/quotation/services/batch.ts` → `processQuotationRun` | No retries (the run's own results record the outcome of every BOM) | [Batch quoting](#quotation) |
| | `quote-export` | `modules/quotation/services/batch.ts` → `processQuotationExport` | 2 times, starting at 5 s | [Quotation export](#quotation) |
| `maintenance-queue` | `maintenance-daily` | `worker/maintenanceWorker.ts` → `runScheduledMaintenance` | No retries (every run is an idempotent scan and prune; a failed one waits for the next) | [Data maintenance](#maintenance), daily at 03:30, plus a catch-up run when the worker starts |
| | `maintenance-run` | `worker/maintenanceWorker.ts` → `processMaintenanceRunJob` | No retries (a run is claimed once; a failed one is started again by hand) | Storage scan, orphan sweep or retention prune started from the admin panel |

Each queue keeps the most recent 500 completed jobs and 1000 failed jobs.

## Transactional job outbox {#outbox}

Every path that writes business state and enqueues a job (BOM upload, re-parse, retry, import rollback, admin data import, re-run matching, merge/split matching, batch quoting, automatic sync after conversion, outbound webhook events, maintenance runs started by hand, and pre-publish simulations) goes through the transactional outbox (`job-outbox` collection + `src/lib/queue/outbox.ts`):

1. **Same database transaction**: The business record (`import-jobs`, `matching-runs`, `quotation-runs`, `bom-files`, `webhook-deliveries`, etc.) and the `pending` row in `job_outbox` are written inside the same PostgreSQL transaction (`runInTransaction` or raw `pg` transaction). If the transaction rolls back, the outbox row rolls back with it — no phantom jobs in Redis. Among outbound webhooks, `bom.import.completed`, `bom.import.failed` (only on the last attempt after the background retries are exhausted, in the same transaction as marking the job failed), `delivery.created`, `bom.delivered`, `bom.review.approved` / `bom.review.rejected`, `integration.sync.completed` (same transaction as the traceability ledger row and the audit entry) and `integration.sync.failed` (same transaction as the job summary for auto-sync) are recorded in the same transaction as the business write; `bom.export.completed` is recorded in its own transaction right after the export, because the export file is written to object storage outside any transaction.
2. **Immediate flush + worker relay**: Immediately after commit, `flushOutboxById` claims the row with `FOR UPDATE SKIP LOCKED`, enqueues it to BullMQ, and marks it `dispatched`. If Redis is briefly unavailable or the web process crashes right after commit, the worker process runs `flushPendingOutboxJobs` every second to deliver pending rows safely across multiple replicas (with BullMQ deduplicating on the deterministic `jobId`). Rows that fail 10 consecutive attempts transition to `failed` and can be replayed from `/admin/ops` ("Flush outbox") or `POST /api/admin/queues` with `{"action":"flush_outbox"}`.
3. **Database-level BOM mutex**: The import, matching, export workers and import rollback all acquire a per-BOM advisory lock (`src/lib/db/bomMutex.ts`, `pg_try_advisory_xact_lock`) so two background jobs never mutate the same BOM concurrently.

## The job ID is the idempotency key {#idempotency}

The `jobId` is given explicitly when a job is enqueued, and BullMQ enqueues a given ID only once during the retention period:

| Job | `jobId` |
| --- | --- |
| BOM upload (workbench and open API) | `bom-import-{import job ID}` (the ID follows this import job; see below) |
| Asynchronous conversion of the open API | `bom-import-convert-{import job ID}` |
| Background data import | `{type}-{file SHA-256}` (the only content-based ID: the queue is checked first, and while a job for the same file is still in the retention period no new job record is created — the existing one is returned) |
| Retry of a background data import | `{type}-retry-{import job ID}-{timestamp}` |
| Re-run matching | `rerun-matching-{BOM ID}-{timestamp}` |
| Matching after merge / split | `merge-matching-{BOM ID}-{timestamp}`, `split-matching-{BOM ID}-{timestamp}` |
| Re-parse | `bom-import-reparse-{BOM ID}-{timestamp}` |
| Retry of a BOM import | `bom-import-retry-{import job ID}-{timestamp}` |
| Export (started from a page) | `export-{BOM ID}-{run ID}-{timestamp}` |
| Export (enqueued automatically after matching) | `export-{BOM ID}-{run ID}` |
| Import rollback | `rollback-import-{import job ID}-{timestamp}` |
| Batch quoting | `quote-batch-{run ID}` (a run is enqueued once) |
| Quotation export | `quote-export-{quotation ID}-{timestamp}` (the job id embeds the quotation id: only exports of your own quotation can be polled) |
| Automatic sync | `auto-sync-{BOM ID}` (a BOM gets one auto-sync job) |
| Outbound webhook delivery | `webhook-deliver-{delivery ID}` (one job per delivery record; when a job is dispatched twice, the worker's atomic claim keeps it to one request) |
| Maintenance started by hand | `maintenance-run-{maintenance run ID}` (one job per run; when a job is dispatched twice, the worker's claim keeps it to one execution) |
| Pre-publish simulation | `rule-simulation-{simulation record ID}` (one job per record; the record and the outbox row are written in the same transaction) |
| Start-up catch-up of daily maintenance | `maintenance-daily-catchup-{UTC date}` (one catch-up per day; the regular 03:30 run is dispatched by BullMQ's job scheduler) |
| Review reminders at worker start-up | `review-reminders-startup-{timestamp}` (each worker that starts up runs one catch-up; whether a reminder was sent is recorded on the BOM, so nothing is sent twice) |

**The ID follows this particular piece of work.** Every ID above carries the import job, run, record or timestamp of one particular job: dispatching the same work twice enqueues it once, and different jobs never collide. The only content-based ID is the background data import — "the same file is imported once within the retention period" is exactly the semantics it wants, which is why it checks the queue for a job with that ID before enqueueing.

Do not build an ID from content. Before v2.5.0 the upload ID was "file hash + customer": while the previous job was still within the retention period (it had failed, or it had completed and the BOM was deleted or the import rolled back), uploading the same file again made `queue.add()` return a job object and the outbox row was marked as dispatched, but the job in Redis was unchanged and the new job in the database stayed queued forever. When a job never leaves "queued", first look for an old job with the same ID in the queue.

Rollback is not made idempotent by the queue ID but by the state on the job: accepting a rollback is a compare-and-set that turns the job into "rolling back", and a job that is already rolling back or already rolled back cannot be changed, so two people clicking at once still enqueue it only once.

## Idempotency on the execution side {#execution}

Queue-level deduplication is not enough on its own, because a job may fail and be retried. So the worker first **cleans up the half-finished data left by the previous attempt** (staging rows, the BOM and rows it created, runs and candidates) and then executes from the start. Running the same job any number of times therefore always gives the same result. The cleanup calls the public removal services of each module and deletes in batches of IDs.

## Import rollback {#rollback}

Undoes the data an import produced (PRD §10.5.2). The API `POST /api/import-jobs/{id}/rollback` only accepts the request; the worker does the deleting:

1. **Accepting** (`requestRollback`): checks the `jobs.rollback` permission point and the data scope, checks whether the job can be rolled back right now, turns the job into "rolling back", enqueues it and writes a `rollback_import` audit entry.
2. **Executing** (`performRollback`): puts the following steps into **one database transaction**, so that a failure in any of them rolls everything back and never leaves a half-deleted BOM behind.
   - **Re-check inside the transaction** — between accepting and executing, someone may have reviewed the BOM or published the rule version;
   - delete the data the import produced: each module deletes its own records (the matching module the candidates and runs, the BOM module the rows and the BOM, the rules module the draft version); the rollback service only orchestrates;
   - turn the job into "rolled back" and write the completing `rollback_import` audit entry **in the same transaction**: whenever a job shows "rolled back", the audit entry is there. When the audit entry cannot be written, the whole transaction rolls back and nothing is deleted (pass `req` to `recordAudit` to write the entry into the caller's transaction).
3. **After the commit**, delete the conversion result file from object storage: if that fails it only leaves an unreferenced object behind and must not fail the whole rollback.

The cases that block a rollback are checked once when accepting and once when executing (`assessRollback`): no rollback permission, the job outside the data scope, the job not completed, already rolling back or rolled back, review records already on the BOM, the rule version published or archived, and **a quotation on the BOM** — a quotation is what was sent to the customer and cannot be deleted together with its source.

A rollback is not retried automatically: when it fails nothing has been deleted, the reason is recorded in the job's `rollbackError`, and a person requests it again after dealing with the cause. Duplicate delivery is safe — when the job is not "rolling back", the execution function does nothing.

:::tip Delete many documents inside a transaction one at a time
All queries inside a transaction go through the same database connection. When Payload deletes by condition it starts the deletion of every document at once, and concurrent queries on one connection are a deprecated use of `pg`. `deleteWhere` in `lib/payload/bulk.ts` switches to deleting by ID one at a time when it is inside a transaction; the dependents guard that runs before a delete (`requireNoDependents`) also runs its count inside the same transaction, otherwise it cannot see the child records deleted earlier in the transaction and wrongly reports that references remain.
:::

## Entering the review queue {#review-queue}

After a BOM conversion finishes (`processBomImport`) and after a re-run of matching finishes (`processMatchingJob`), the worker calls `enterReviewQueue` from the review module: a BOM that still has no due date gets one from the customer's review time limit (or from the system-wide default review SLA when the customer has none; it is off by default), and then "review completed" is synced from the number of open rows — a BOM with no open rows counts as completed right away and never shows up in the queue. This step is only bookkeeping for the queue; a failure is logged and does not mark the already successful job as failed: BOMs with open rows are in the queue anyway, and the due date is set by triage.

Row status changes in only three places — matching finishes, single-row review, bulk review — and the latter two call `syncReviewProgress` from the route. The sync counts the rows and writes the result inside a transaction that locks the BOM: when two people finish the last two rows almost at the same time, the second one sees the first one's decision and does not clear the completion time just recorded. Claim, assign, release and triage likewise lock the BOM first, then decide, then write.

## Review reminders {#review-reminders}

`review-reminders` on `notification-queue` (platform blueprint 9.6). On startup the worker registers "on the hour" with BullMQ's job scheduler; the schedule lives in Redis, so a restart does not register it twice. Twenty seconds after startup one more run is enqueued, so a BOM that became overdue during downtime does not wait for the next full hour. The logic is `runReviewReminders` in `modules/review/services/reminders.ts`:

- **Which BOMs are checked**: matching finished, review not complete, a due time set, the due time within 24 hours or already past, and open rows remaining.
- **When it reminds**: once when the due time is within 24 hours ("due soon", in-app only); when the due time has passed, the first reminder ("overdue", in-app plus email) and then once a day. The pure function `decideReminder` decides and has unit tests.
- **Whether a reminder was sent is recorded on the BOM** (`review_due_soon_notified_at`, `review_overdue_notified_at`), so a job that runs again, or several workers running the catch-up at the same time, never remind twice. Triage clears both times when the due time changes, and the reminders start over.
- **Record first, send afterwards**: inside the transaction that locks the BOM the decision is re-evaluated on fresh data and "reminded" is recorded; only after the commit are notifications written and email sent. A failed send is preferred over nagging twice.
- **Notifications are written one recipient at a time**: the list of recipients is compiled first, and by the time the rows are written one of them may be gone (the account was deleted). That one is only logged, and everybody else still gets the notification (`notifyRecipients`).
- **Who is notified**: the assignee; when there is no assignee, or the assignee's account is disabled, the people who run the queue - active accounts holding both the manual review and the assign permission points, excluding System Administrators (`listQueueManagers`).
- **Email** is only sent for overdue reviews, written in each recipient's "Notification language" (the system default, Chinese, when none is set; when several people are notified at once each gets their own language), with links to `PAYLOAD_SERVER_URL`. Without an SMTP server it is skipped silently; a failed send is only logged (`notifyRecipients` in `modules/notify`).

Each run also deletes read notifications past the retention period (`pruneReadNotifications`; the number of days comes from the "Read notification retention (days)" system setting, 90 by default). One `review reminders done` log line carries the summary of the run (how many BOMs were checked, how many due soon, how many overdue, how many notifications and emails were sent).

## Quota alerts and usage retention {#api-usage}

The worker runs this once right at startup and then every 30 seconds (an in-process timer, not a queue: a run is a handful of queries and has nothing to retry). The logic lives in `runApiUsageMaintenance` in `worker/apiUsageWorker.ts`. Deciding and claiming is done in `modules/platform/services/apiUsageAlerts.ts`, sending the notifications in the worker: platform is the leaf module and does not import the notification module.

- **Which keys are checked**: active keys with a daily conversion quota that were used today, together with the status of the owner's account.
- **When to alert**: when the number of accepted conversions reaches an alert threshold (environment variable `API_USAGE_QUOTA_ALERT_THRESHOLDS`, 80 and 100 by default). The count a threshold stands for is the quota times the percentage, rounded up, at least 1. The pure function `decideQuotaAlert` decides and has unit tests.
- **Alerted or not is recorded on the usage row** (`api_usage_daily.quota_alerts`, shaped like `{ "80": 10 }` where the value is the quota at the time of the alert): each threshold is announced once per day for a given quota; after the quota is changed the count that threshold stands for changes, so it is announced again; when several thresholds are crossed at once only the highest one is announced.
- **Claim first, send afterwards**: claiming is a compare-and-set `UPDATE` (`quota_alerts IS NOT DISTINCT FROM` the value that was read), so when several workers run at the same time, or the same run is repeated, a given alert is claimed exactly once; only a claimed alert is written as a notification and emailed. A failed send is not retried: it is better to miss one alert than to pester twice.
- **Who is told**: the account the key is bound to, by in-app notification and email (once the quota is used up API calls fail, so a bell alone is not enough; the email is written in the key owner's "Notification language"); the notification links to `/account/api-usage`. Keys whose account does not exist or is disabled are skipped and do not use up the threshold.
- **Retention**: at the end of the same run the usage rows older than `API_USAGE_RETENTION_DAYS` (400 by default, `0` disables pruning) are deleted: first the IDs are selected, then they are deleted by ID in batches (1000 rows each), and one `prune_api_usage` audit entry records how many rows were deleted.

When a run sent alerts, failed to send some, or pruned rows, one `api usage maintenance tick` log line carries the summary (how many keys were scanned, how many alerts and emails were sent, how many rows were pruned).

## Data maintenance {#maintenance}

Daily maintenance on `maintenance-queue` (platform blueprint 4.10): storage reconciliation, reclaiming orphan objects, and pruning run logs by retention. Reconciliation and the sweep live in `modules/platform/services/storageMaintenance.ts`, the classification is a pure function in `lib/storage/reconciliation.ts` (covered by unit tests), retention is in `modules/platform/services/dataRetention.ts`, and every run appends one `maintenance-runs` record (append-only and read-only over the API).

- **When it runs**: on start-up the worker registers "daily at 03:30" (the worker server's time zone) with BullMQ's job scheduler. Sixty seconds after start-up, if no daily maintenance has run in the last 24 hours, it enqueues one catch-up run, so a run missed during downtime does not wait until the next day.
- **What reconciliation compares**: only the objects under the `raw/` prefix on the one currently configured storage location (the S3 bucket, or the local fallback directory) against the records of the stored-file registry (`stored-files`). Everything falls into four classes: matched, orphan objects (the object exists, no record does), missing objects (the record exists, the object does not), and size mismatches. The last two are reported only; maintenance does not decide for you what to do about them. With more than 200,000 objects a run checks only the first 200,000 and says so in its report.
- **Four safeguards on the sweep** (any one of them missing could delete a file still in use):
  1. Only the `raw/` prefix where AutoBOM writes its own objects, and only the one configured storage location; the prefix is checked again at the point of deletion.
  2. List the objects first, read the records afterwards, so a record registered after the listing is always among the records read.
  3. A grace period: an object is never reclaimed within N days of being written (the "Orphan object grace period (days)" system setting, 7 by default). Uploads write the object before its record, so a file being uploaded has no record yet.
  4. Before deleting, the registry is checked again by storage key: a key registered after the records were read is kept.
- **Whether daily maintenance sweeps** follows the "Reclaim orphan objects automatically" system setting (off by default: scan and report only, and a person clicks "Reclaim orphans" on the [data maintenance page](/user-guide/admin#maintenance)). One run deletes at most 10,000 objects; the rest wait for the next run. A `sweep_storage_objects` audit entry is written only when something was actually deleted, and it targets that maintenance run.
- **Freshly registered records are not reported as missing**: a record registered less than 10 minutes ago is left out of the "missing objects" check, because its object may have been written after the listing started.
- **Retention** covers five kinds of run logs. Rows are always selected by ID first, then deleted by ID inside a transaction, and an audit entry is written only when something was actually deleted:

  | Category | What is pruned | Retention |
  | --- | --- | --- |
  | Job outbox (`job_outbox`) | Dispatched rows; pending and failed rows stay (the relay and manual replay still need them) | "Dispatched job outbox retention (days)" system setting, 30 by default |
  | Webhook delivery log | Delivered entries; failed and pending entries stay for investigation and replay | "Delivered webhook log retention (days)" system setting, 90 by default |
  | Maintenance runs | Finished runs (queued and running ones stay) | Fixed at 90 days |
  | Request error records (`request_errors`) | Every record, by creation time; there is no status | Fixed at 90 days (not a system setting) |
  | Expired sessions (`users_sessions`) | Login sessions past `expires_at`; still-valid ones stay | Cleared at expiry (fixed, not a system setting; the `id` column is varchar and is deleted as a text array) |

  A retention of `0` keeps everything in that category (the last three are not configurable; expired sessions use a zero-day grace and always run). **Never pruned**: audit logs, candidates, manual decisions, matching runs, staging rows, import jobs and the stored-file registry. They are the traceability record and are append-only.

- **Started by hand**: the admin page calls `POST /api/admin/maintenance/runs`. The server creates one "queued" run in the same transaction as its outbox row; the worker claims it (queued → running, compare-and-set) and executes it by kind. A given run is executed at most once. When a step fails, the reason is recorded on the run and it ends as failed; it is not retried automatically.

All of this needs the worker to run: with only the app running, a maintenance run started from the page stays at "queued" and the daily maintenance never runs.

## Exporting the conversion result {#bom-export}

`export-bom-result` on `export-queue` (`worker/exportWorker.ts` → `processExportJob`); the file is rendered by the export template engine (`modules/bom/services/conversionExport.ts`):

- **Full export**: reads the rows, candidates and manual decisions of the matching run — rows and candidates are paged through completely (500 per page) — and writes the file to object storage, registered as `stored-files`. The export details are written back to the statistics of the matching run (file, export time, open rows, template and language); "Download result" on the detail page serves this file. When it is done the triggering user gets an in-app notification and a `bom.export.completed` outbound event is staged (`draft` is true while rows are still open).
- **Per-layer export** (since v2.22.0, see [BOM details - Placement layers](/user-guide/bom-detail#placement-layers)): when the job data carries a `layer` (a layer number or `none`) only that layer's rows are exported and the file name carries the layer. It does not replace the full conversion result: the export statistics of the matching run are left alone, and no notification or outbound event is produced; the audit log records which layer was exported.
- Both kinds write one audit entry (module `export`, action `export_bom_result`). After clicking export, the page polls the job status by job ID; the polling endpoint only accepts jobs whose ID carries this BOM. The page waits up to two minutes for a per-layer export.

Without a running worker the export job stays in the queue.

## Batch quoting and quotation export {#quotation}

`quotation-queue` (platform blueprint 4.11, stage 9); the logic is in `modules/quotation/services/batch.ts`:

- **`quote-batch`** (`processQuotationRun`): calls `createQuotation` for every BOM in the run's scope — the same function the page uses for a single quotation (a BOM that already has a draft is skipped). One failure does not affect the others: the reason goes into the run's `results`, the progress (`done` / `failed`) is written back after each BOM, and the batch panel on the page polls the run by its id. While processing, **the triggering account's permissions and customer scope are checked again for every BOM**: when they were revoked after the run started, that BOM is recorded as failed and no quotation is created. No retries — the outcome of every BOM is already in the results.
- **`quote-export`** (`processQuotationExport`): produces the file from the quotation's items: when the job data has `format` `pdf`, the customer version as a PDF (`modules/quotation/services/exportPdf.ts`; the generic pieces for fonts, line breaking, tables and pagination live in `lib/pdf`); otherwise an Excel workbook (the internal version with cost and margin, the customer version with selling prices only; `exportExcel.ts`). When the job data carries `compare` (which two runs are compared), the file is not the whole quotation but the differences between two pricing runs: two sheets, "Summary" and "Lines", internal version only (`compare.ts` reads the two pricing records, `versionDiff.ts` computes the differences, `exportDiff.ts` builds the workbook). The file is stored in object storage as a `stored-files` record and written back to the quotation's `exportFile` (the latest) and `exportHistory` (every export, each recording its format and language; a difference export also records which two runs were compared). The quotation is read again right before the update instead of using the snapshot taken when the job started, so a concurrent export is not displaced. After clicking export, the page polls the BullMQ job state by job id, and the polling endpoint only accepts job ids that embed the ID of the quotation being polled.

Both need the Worker to run: with only the app running, the batch panel stays at "processing" and an export reports a timeout after about 90 seconds.

## Pre-publish simulation {#simulation}

`rule-simulation` on `matching-queue` (the logic is in `modules/rules/services/simulations/`):

- **Start** (both the endpoint `POST /api/rule-versions/{id}/simulate` and the simulation dialog in the admin panel call `createRuleSimulation`): checks the permission and the samples, creates a simulation record in status "queued" and, in the same transaction as the record, enqueues the job, then returns the record's ID immediately.
- **Run** (`runRuleSimulation`): only processes records that are still queued — sets the record to running, loads the rows of the sample BOMs in full (at most 5,000 rows), runs matching once with the draft's rule bundle and once with the baseline's, writes the result back to the record, and inserts the per-row records (rows whose result differs between the two versions, and rows that do not agree with the truth table) in batches (one statement per 500 rows). It only reads: no matching run, no candidates, no changes to BOM rows, so it takes no per-BOM job lock and needs no "clean up the previous attempt's leftovers" step.
- **No automatic retry**: one attempt when enqueued. The known reasons it cannot run (the draft is no longer a draft, the sample BOMs are gone) are recorded as codes, other reasons go to the error message on the record; to run it again, start another simulation, and old and new records coexist.
- **Reporting failures back**: when the job fails, the processor first sets the record to failed and then rethrows so the queue marks the job failed; the Worker's `failed` event adds a fallback (`failUnfinishedRuleSimulation`) — when the Worker crashes mid-run and the queue later declares the job stalled, the record would stay at "running", and this step sets it to failed. Records that already finished are left alone.
- **The decision at publish time is not in the Worker**: when a draft is published, the rule-version collection hook computes it on the spot (it reads the latest completed simulation, the draft's current rules fingerprint, the version in use right now and the system settings), see [Data model · Rule version](/dev/data-model#rule-version).

With only the app running and no Worker, simulation records stay at "queued": the rule version page in the admin panel shows no result, and a database with the simulation gate switched on cannot publish drafts (it says there is no simulation that counts).

## Reporting failures back {#failure}

Three layers of safety nets make sure a job never disappears silently:

1. **Inside the job**: `processBomImport` catches exceptions, marks the job as failed, appends the error to `errorDetails` and marks the BOM as failed.
2. **At the queue layer**: the `failed` event listener of the worker catches it once more. If the first layer itself failed (for example because Payload was not initialized), the jobs that are still queued or running are marked as failed here.
3. **In the interface**: the job details page shows the reason for failure prominently and offers a retry button.

Errors are recorded as `{ message, name, stack, stage, at }`, and repeated failures are appended one by one.

## Locks and concurrency {#concurrency}

- One BOM must never be processed by two jobs at the same time. The re-run and re-parse APIs check `bom-files.parseStatus` before enqueuing and return `422` while it is being parsed or matched.
- **A database-level job lock** (`lib/db/bomMutex.ts`): re-running matching, exports and import rollbacks take a PostgreSQL session-level advisory lock on the BOM while they run (`pg_try_advisory_lock(classid, hashtext(bomFileId))`), which works across processes and containers — with several worker instances, or an API and a worker acting at once, only one job at a time writes to a given BOM. When the lock is taken the job polls for its own maximum wait (re-run 5 s, export 15 s, rollback 3 s) and then fails with `409` "Another background job is running on this BOM"; the re-run API probes first (`isBomJobLocked`) and refuses right away while the BOM is busy. When a process crashes and its connection drops, PostgreSQL releases the lock by itself, so nothing has to be cleaned up by hand.
- The ops console in the admin panel (`/admin/ops`) and `GET /api/admin/queues` read the live counts of these six queues; see [Administration](/user-guide/admin#ops).
- Writes on the review queue (claim, assign, release, triage, progress sync) run inside a transaction that locks the BOM with `SELECT … FOR UPDATE`; requests acting on the same BOM at the same time queue up, and the later one decides from the result the earlier one committed.
- Staging writes for large tables keep at most 8 writes in flight (sized against the connection pool), so the connection pool is never exhausted.
- The default concurrency of each queue's worker is 1 (the BullMQ default). Pass `{ concurrency: n }` as the third argument of `createWorker` when you need parallelism.

## Logging {#logging}

The worker writes structured logs, one JSON line per event: job started, finished or failed, with the `jobId`, `bomFileId`, `matchingRunId` and the elapsed time. When troubleshooting, follow the whole chain through the logs by these IDs.

## Observability {#metrics}

The worker is a process separate from the web app, and the metrics endpoint lives in the web app, so the worker hands two things to it through Redis:

- **Heartbeat**: on startup it writes a key at once (`autobom:metrics:worker:heartbeat:<instance>`, expiring after 90 seconds), renews it every 30 seconds and deletes its own key on exit. The metrics endpoint counts the processes that still have a heartbeat as `autobom_workers_alive` — three missed renewals in a row count as offline.
- **Job statistics**: after each job it adds the completed or failed count and the elapsed time to `autobom:metrics:jobs` (`autobom_jobs_processed_total`, `autobom_job_duration_seconds`, by queue and job name).

Both are best effort: when Redis is briefly unreachable the write is swallowed and never affects the job's own result. The web app and the worker must use the same Redis for the worker to show up on the endpoint. With several workers sharing one Redis, heartbeats are counted per process and statistics are added together. Authentication of the endpoint, the list of metrics and suggested alerts are in [Production deployment · Metrics](/deploy/production#metrics).

## Adding a new background job {#adding-a-job}

1. Add a `getXxxQueue` function in `queues.ts` (or reuse an existing queue) and set the number of retries and the backoff.
2. Write the processing function in the `services/` folder of the business module it belongs to (the worker only orchestrates and holds no business rules). **Clean up leftovers from the previous attempt first**, write the status back yourself when it fails, and then rethrow so that the queue retries.
3. Register the consumer in `worker/index.ts` with `createWorker(queueName, processingFunction)` and dispatch by `job.name`; reach business modules through their public entry points. `createWorker` records the finished count and elapsed time automatically, so the processing function does not need to; job names are limited to the short names hard-coded in the dispatch table and everything else is grouped under `other`.
4. In the API, only validate and enqueue, then return `{ status: 'queued', ... }` immediately. Keep the checks, the enqueueing and the audit in a module service so that the route stays thin.
5. Define a rule for the `jobId` that expresses the idempotency semantics, and document it on this page.

:::tip Do not put time-consuming work into Payload hooks
Collection hooks (such as `afterChange`) are right for lightweight things like auditing and derived fields. Writing to the database synchronously inside them can also cause lock waits in transactional scenarios such as login. Anything long-running or in need of retries belongs in a queue.
:::
