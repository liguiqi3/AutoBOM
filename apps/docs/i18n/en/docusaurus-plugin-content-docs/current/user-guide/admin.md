---
title: Administration
description: "The administration pages in the admin panel — import jobs, users, roles and permissions, the audit log, system settings and the ops console — and the permission points and roles that decide who may do what"
sidebar_position: 10
---

import { AppLink } from '@site/src/components/AppLink';

The administration pages are for System Administrators, Material Engineers and Read-only Auditors. Regular users cannot enter, but they can follow the BOM conversion jobs they triggered from the <AppLink to="/bom-import">BOM Conversion</AppLink> page. Who may enter the admin panel and what they may do there is decided by the **permission points** on their role; see [Roles & Permissions](#roles) below.

The admin panel is the management panel. Open it from the "Administration" group in the workbench sidebar: each entry there (import jobs, users, roles, audit logs, the admin panel home page) opens its page directly, and "CMS Admin" in the page header opens the admin panel home page. Visiting any admin panel address without a session first takes you to the sign-in page, and after signing in you return to the page you asked for.

## Import jobs {#import-jobs}

<AppLink to="/admin/collections/import-jobs">Import Jobs</AppLink> (admin panel → Conversion) brings all jobs together: each job shows a status badge, the summary of its failure reason and its rollback state, and the list can be filtered by job type, status and time. The "Data Import" panel above the list is for importing **background base data**:

| Job type | File | Description |
| --- | --- | --- |
| Rule import | `.json` | The legacy rule libraries (classification, package, operators). The import results in one rule version draft |
| Material import | `.xlsx` / `.xlsm` | The material library |
| Truth import | `.xlsx` / `.xlsm` | Customer truth tables |
| Price data import | `.xlsx` / `.xlsm` | Price lists, price items and exchange rates (v0.44.0). "Download template" appears once this type is picked; the "Prices: edit" permission point is required as well. How to fill in the workbook and read the result: [Quotations (cost and quoting)](/user-guide/quotations#import) |

All imports are idempotent by file content hash, so running the same file again does not create duplicate data. Open a job to see its detail page: jobs with the status "Failed" or "Cancelled" can be **retried** under "Job actions" (administrators and Material Engineers only; a price data import also needs the "Prices: edit" permission point). For what each section of the job detail means, see [Uploading BOMs and Import Jobs](/user-guide/bom-import#job-detail).

**Rollback** undoes the data an import produced (administrators and Material Engineers only). In the admin panel, open the job and, under "Job actions", click "Roll back this import"; the confirmation dialog spells out what will be deleted, and the rollback then runs in the background. "Rolled back" appears next to the status in the list and on the detail page.

| Job | Can it be rolled back | What a rollback deletes |
| --- | --- | --- |
| BOM conversion | Yes, provided the BOM it created has no manual reviews yet — reviews mean someone has judged the results, and they must not be deleted along with the import | The BOM the import created with all of its rows, matching records and the conversion result file; the uploaded source file is kept |
| Rule import | Yes, provided the rule version it produced is still a draft | That rule version with all rules in it; once the version is published or archived it cannot be rolled back |
| Truth table and material library imports | No: the import updates existing records, which cannot be undone | — |
| Price data import | No: the import only creates and never changes, so there is nothing to undo. If the wrong file went in, delete or archive those price lists, items and rates in the back office | — |

A rollback cannot be undone itself. When it fails, nothing has been deleted, and the page states the reason.

:::tip Use the command line for large files
For a material library of tens of thousands of rows or more, the command line `pnpm import:materials:fast` is much faster than uploading on the page. Both write the same data.
:::

## Users {#users}

For System Administrators and for custom roles that hold the "Users: manage" permission point. Accounts are created, edited and deactivated under admin panel → Organization → <AppLink to="/admin/collections/users">Users</AppLink>.

### Creating an account {#create}

Click "Create New" to open the new-account form:

| Field | Description |
| --- | --- |
| Email | Used for sign-in and notifications. Must be unique |
| Password | At least 8 characters |
| Username | Optional |
| Phone | Optional. Once registered, the account can sign in and reset its password with an SMS code |
| Role | System Administrator / Material Engineer / User / Read-only Auditor, or a role created on the [Roles & Permissions](#roles) page |
| Customer scope | The customers an account may reach when the data scope of its role is "within the assigned customers" or "own records". Roles with the "all data" scope are not limited by it |

### Editing and deactivating {#edit}

Click an account in the list to open its edit page, where you can change the status, role, phone number and customer scope. An account that may enter the admin panel changes its own username, phone number and password through the account menu in the top right corner; changing the role, status or customer scope still takes the "Users: manage" permission point.

**Deletion is restricted**: once an account has business records (it has done manual reviews, triggered import jobs or uploaded files), it cannot be deleted, only deactivated. Otherwise "who confirmed this" would be lost from the history. Once deactivated, the account is immediately unable to sign in, and all its historical records are kept.

## Roles & Permissions {#roles}

What an account may do is decided by two things on its role: the **permission points** (what it may do) and the **data scope** (which data it may do it to). Four roles are preset. When another combination is needed, create a role under <AppLink to="/admin/collections/roles">Roles</AppLink> in the admin panel (admin panel → Organization), tick its permission points, choose its data scope, then assign it to accounts under Users. No code change and no restart are needed; the assignment takes effect on the next request.

:::note This guide describes the preset roles
The permission matrix below and sentences elsewhere in this guide such as "the System Administrator can …" or "regular users cannot see …" all refer to the four preset roles. Once an administrator has created a role or changed the permission points of one, the points actually ticked on the role are what counts.
:::

The table below is the permission matrix of the four preset roles ("In scope" means it applies only to data within the user's own customer scope):

| Action | System Administrator | Material Engineer | User | Read-only Auditor |
| --- | :---: | :---: | :---: | :---: |
| Open the admin panel | ✓ | ✓ | ✗ | ✓ |
| Upload BOM | ✓ | ✓ | In scope | ✗ |
| Manual review, bulk confirmation, re-parse | ✓ | ✓ | In scope | ✗ |
| Export, re-run matching | ✓ | ✓ | In scope | ✗ |
| [Review queue](/user-guide/review-queue): view | ✓ | ✓ | In scope | Read-only |
| Review queue: claim, release your own claim | ✓ | ✓ | In scope | ✗ |
| Review queue: assign, release on behalf of others, triage | ✓ | ✓ | ✗ | ✗ |
| My regex rules | All | All (can maintain for others) | Own only | ✗ |
| Truth tables, regex operators, rule versions | Read and write | Read and write | ✗ | Read-only |
| Copy, merge, publish and archive rule versions | ✓ | ✗ | ✗ | ✗ |
| Customers, materials and import profiles | Read and write | Read and write | Read-only (own customers only) | Read-only |
| Import jobs | View, retry, roll back | View, retry, roll back | Only jobs they triggered | View |
| Background data import (rules, truth tables, materials) | ✓ | ✓ | ✗ | ✗ |
| Price data import (also needs "Prices: edit") | ✓ | ✓ | ✗ | ✗ |
| Export jobs | View | View | ✗ | ✗ |
| Update or delete BOMs, matching runs, stored files and similar data | ✓ | ✓ | ✗ | ✗ |
| View accounts | ✓ | ✗ | ✗ | ✗ |
| Manage accounts | ✓ | ✗ | ✗ | ✗ |
| View roles | ✓ | ✓ | ✗ | ✓ |
| Manage roles | ✓ | ✗ | ✗ | ✗ |
| Audit log | View | View | ✗ | View |
| System settings: view / change | View, change | View | ✗ | View |
| [Ops console](#ops): view / retry failed jobs / remove jobs | All | All | ✗ | View |

Every permission point on the role page carries a one-line description to check against while ticking. There are three data scopes:

| Data scope | Meaning |
| --- | --- |
| All data | No restriction |
| Data within the assigned customers | Only data under the customers in the account's customer scope; import jobs only the ones the account triggered; nothing at all when no customer is assigned |
| Records the account created or triggered itself | Only records whose owner is the account |

A few protective rules keep anyone from escalating through roles:

- The System Administrator role always holds every permission and cannot be weakened, deactivated or deleted. The other built-in roles cannot be deleted either, and no role code can change after creation.
- When assigning a role to an account, nobody may assign a role whose permissions or data scope exceed their own. Only a System Administrator may assign the System Administrator role, and only a System Administrator may change the account of a System Administrator.
- Nobody may change their own role or deactivate themselves. An account without the "Users: manage" point cannot change its own role, account status or customer scope either — only its username, phone number and password; submitting one of those fields is refused with the reason.
- Once a role is deactivated, every account with that role can do nothing at all until it gets another role or the role is activated again.

:::note Pages follow permission points too
Entries you have no permission for do not appear in the sidebar. A regular user who reaches the admin panel by URL sees "No access to the admin panel". Someone who may enter the admin panel but may not see a collection gets "Nothing found" for it. When you open a record that is not yours by typing its URL directly, you get "Page not found". The data scope is determined on the server and does not rely on hiding things in the front end.
:::

## Integrations desk {#integrations}

The <AppLink to="/admin/integrations">integrations desk</AppLink> in the admin panel (`/admin/integrations`) gathers everything that faces outward on one page. Every account that can open the admin panel can read it; issuing and revoking keys and changing quotas requires the "Roles: manage" permission point (among the built-in roles only the System Administrator), and each of these actions is audited. The labels of the desk follow the admin language (Chinese or English); the English names on this page are the ones shown in the English admin panel.

- **API keys**: keys issued to programs that call the [public API](/api/integrations). The table shows only the prefix; the full key is displayed once, when it is issued. When issuing you set a name, the scopes, the per-minute rate limit and the daily conversion quota, and you may bind the key to another account; later the quota can be changed in place and the key revoked from the table. Endpoint details: [Admin API · API keys](/api/admin#api-keys).
- **API usage**: the daily totals of the last 7 days, the requests per endpoint, and the breakdown by key. The "Alerted today" column of the key table lists the quota thresholds the key's owner was already alerted about today (each threshold is announced once per day for a given quota). "Export last 30 days (CSV)" at the top right exports every day with traffic of every key and requires the "Open the admin panel" permission point.
- **Outbound webhook subscriptions** and **Recent deliveries**: subscriptions to events such as job completed, export ready and external sync; the status, HTTP status code, attempt count and duration of every delivery can be looked up, and failed deliveries can be replayed.
- **External system connections**: connections to Odoo PLM / Jira / Confluence. Only the names of environment variables are stored; the secrets themselves never reach the database.
- **Two-way traceability ledger**: which internal BOM corresponds to which record in an external system, and the result of every sync.

The top of the page links to the OpenAPI document, the connection and subscription collections and the [ops page](/user-guide/admin#ops), and shows a 24-hour health board of the external connections.

## System settings {#system-settings}

Admin panel → System → <AppLink to="/admin/globals/system-settings">System settings</AppLink> is the one configuration shared by the whole site. A change takes effect on the next request (worker processes see it within 15 seconds at most); no restart is needed. Every account that can open the admin panel can read it; changing it requires the "Roles: manage" permission point, which among the built-in roles only the System Administrator has. Every save writes an `update_system_settings` audit entry whose snapshots carry all settings before and after.

| Setting | Default | Where it takes effect |
| --- | --- | --- |
| Site name | `AutoBOM` | The brand name at the top of the workbench sidebar |
| Default review SLA (hours) | `0` (off) | Used for BOMs whose customer has no review time limit: entering the review queue computes a due date from it, and the due-soon and overdue reminders follow. `0` means such BOMs get no due date. Think before setting it above 0: it applies to every customer without a limit at once, and each overdue BOM is reminded about once a day |
| Read notification retention (days) | `90` | The hourly review-reminder job also deletes read notifications older than this (in-app notifications are not an audit trail; the audit log is) |
| Allow self-registration | On | When off, the registration page and `POST /api/auth/register` are closed, the login page, site header and calls to action no longer link to registration, and accounts are created by administrators only. The entry points hide themselves as well when the deployment has no working email service (the registration API answers 503 with a reason), and they come back once the service is configured; see [Code entry points follow the services](/deploy/production#code-channels) |
| Allow automatic carry-over on BOM upload | On | When off, the upload page no longer offers automatic carry-over and uploads that carry carry-over parameters are rejected (422); jobs that were already queued skip it when they run or are retried. Manual carry-over from the review workbench is unaffected |
| Enable IM webhook notifications | On | When off, business events are no longer pushed to WeCom / DingTalk / Feishu group bots; in-app notifications and email are unaffected. Connectivity tests still run, and the channel bar on the notifications page says push is turned off |
| Maintenance notice | empty | When filled in, every workbench page shows it in a banner under the header; blank hides it |
| Orphan object grace period (days) | `7` | [Data maintenance](#maintenance) never reclaims an orphan object written less than this many days ago, even when no stored file references it (uploads write the object before its record). 1 to 365 days |
| Reclaim orphan objects automatically | Off | When on, the daily maintenance run at 03:30 reclaims orphan objects past the grace period; when off it only scans and reports, and a person clicks "Reclaim orphans" on the data maintenance page |
| Dispatched job outbox retention (days) | `30` | Daily maintenance prunes job outbox rows that were dispatched to the queue; `0` keeps them forever. Pending and failed rows are never pruned |
| Delivered webhook log retention (days) | `90` | Daily maintenance prunes delivered webhook delivery log entries; `0` keeps them forever. Failed and pending entries are never pruned (they are needed for investigation and replay) |

Reads go through `lib/settings.ts`: read by slug with a 15-second in-process cache that the save hook clears. When the settings cannot be read (migration not finished yet, database unreachable) the defaults are used and pages do not fail. The grace period accepts whole days from 1 to 365 only; any other value falls back to the default of 7.

## Data maintenance {#maintenance}

"Data maintenance" in the top-right corner of the admin panel home page opens the <AppLink to="/admin/maintenance">data maintenance page</AppLink> (`/admin/maintenance`; the [ops console](#ops) has the same link in its top-right corner). Every account that can open the admin panel can open the page, but the reconciliation results, the maintenance runs and the three start buttons need the "Data: maintain" permission point (among the built-in roles: System Administrator and Material Engineer). The Read-only Auditor can open the page but sees one line of explanation only: the reconciliation results contain storage keys and are not open to everyone.

From top to bottom:

- **Storage overview**: the current storage location (S3 bucket or local directory), object count and bytes, registry record count and bytes, and the number of orphan and missing objects. The numbers come from the most recent run that carries a reconciliation result; before the first scan they show a dash.
- **Storage reconciliation**: "Scan now" starts a scan (it deletes nothing). The page shows the time of the last scan and the grace period, then object counts, bytes and orphans per file type (import, export and so on), the 20 largest orphan objects, the records whose object is missing, and the size mismatches (the last two link to the registry record). When there is something to reclaim, a "Reclaim orphans" button appears; clicking it opens a confirmation dialog that states how many objects and how many bytes will be deleted, and only confirming starts the sweep. Orphans still inside the grace period are left alone.
- **Retention**: "Prune now" starts a retention run. The table lists the retention days, the number of rows prunable right now, and notes for each of the five kinds of run logs (the days of the job outbox and the delivery log are changed in [System settings](#system-settings); maintenance runs and request error records are fixed at 90 days; login sessions are deleted once they expire and are not a system setting).
- **Maintenance runs**: the 30 most recent runs (kind, origin, status, started, finished and a one-line outcome). While runs are queued or executing the page refreshes itself every 3 seconds; "All runs" opens the `maintenance-runs` collection list.

:::note Scans and prunes run in the worker
The buttons on the page only start a run. Once accepted, the run waits in the queue and the worker executes it. With only the app running and no worker, a started run stays at "Queued".
:::

Sweeping and pruning really delete things, so each has its own safety nets:

- **The sweep only touches orphan objects**: only objects under the `raw/` prefix on the current storage location, never an object the registry references, never an object younger than the grace period, and the registry is checked once more by storage key right before deleting. Reclaiming cannot be undone, which is why it always goes through the confirmation dialog.
- **Pruning only touches run logs that have served their purpose**: dispatched job outbox rows, delivered webhook delivery log entries, maintenance runs that finished 90 days ago, request error records older than 90 days, and login sessions past their expiry (`users_sessions`). Audit logs, candidates, manual decisions, matching runs, staging rows, import jobs and the stored-file registry are the traceability record and are never pruned.
- **An audit entry is written only when something was actually deleted**: the sweep writes `sweep_storage_objects`; pruning writes `prune_job_outbox`, `prune_webhook_deliveries`, `prune_maintenance_runs`, `prune_request_errors` and `prune_expired_sessions`. A run that deleted nothing leaves no audit entry; its maintenance run still records "reclaimed 0".

A missing object (the record exists, the object does not) usually means the file has to be restored from a backup, or the record removed. A size mismatch needs a look at which side is wrong first. Data maintenance does not handle either of them for you. There is also an automatic run every day at 03:30: reconcile, sweep or not according to the system setting, prune by retention; when the worker starts and finds that today's run has not happened yet, it catches up. How it works is in [Queues and workers: data maintenance](/dev/queues#maintenance).

## Platform ops & diagnostics {#ops}

"Platform ops & diagnostics" on the admin panel home page opens the <AppLink to="/admin/ops">ops console</AppLink> (`/admin/ops`). It needs the "Open the admin panel" permission point (among the built-in roles: System Administrator, Material Engineer and Read-only Auditor); the queue table additionally needs "Import jobs: view". From top to bottom:

- **System diagnostics**: app version, number of migrations applied and the latest batch, storage used, number of active BOM job locks, and dependency health (OK only when database, Redis and object storage are all reachable).
- **Capacity and multi-instance** (since v2.36.0): the database connection limit and reserve, current connections (all / this database, with active, idle, idle in transaction and waiting on lock), the connections a process pools (Payload pool + shared query pool, tuned with `PAYLOAD_DB_POOL_MAX` / `APP_DB_POOL_MAX`), the number of processes that fit under the connection limit, login sessions (active / expired / total, plus the five accounts with the most sessions), and multi-instance readiness items (`PAYLOAD_SERVER_URL`, `REDIS_URL` and the object storage backend). See [Deployment and operations: scaling and multiple instances](/deploy/production#scale).
- **Capacity and session trend** (since v2.39.0): a daily capacity snapshot for the last 14 days (the worker checks every 5 minutes after startup and records one row on the first run of the day in the read-only collection `system-metrics-daily`, kept for 120 days): peak connection usage, peak expired sessions, alert level (from the alert thresholds in System settings — 80% is a warning and 95% critical by default) and per-day rows (current / limit connections, usage percentage, sessions total and expired, processes that fit); the panel's "Export CSV" downloads the same data. Snapshots start from the first day after upgrading to this version.
- **Self-registration prerequisites**: whether self-registration is open right now, whether "Allow self-registration" is on, whether the email and SMS channels are usable, whether an invite code is required and the terms version (`2026-12`). When the switch is on but neither channel is usable, registration stays closed and the panel says which item is missing and where to configure it (see [Code entry points follow the services](/deploy/production#code-channels)).
- **Look up a request error by tracking ID**: when an API answers that the request could not be completed, the response carries a tracking ID (the body's `requestId`, or the `x-request-id` header). Enter the tracking ID and click "Look up" to see which API it was (method and path, without the query string), when, the status code, the message and the stack, which signed-in account it happened to and the app version at the time; "All records" opens the request error records of the admin panel (System group, read-only). Below the input the latest 20 records are listed, and each tracking ID opens its record. The tracking ID is case-insensitive; a malformed ID and an unknown one each get one sentence. Common reasons why nothing is found: the record predates the upgrade to this version, it is past the 90-day retention period, or the database was unavailable when the error happened so nothing was stored — the server log still has it under the tracking ID. The message and the stack in the record are the redacted form; the request body, query string and headers are not recorded.
- **Metrics endpoint**: the address of `GET /api/metrics` and the authentication mode currently in effect. When the `METRICS_TOKEN` environment variable is configured it says the scrape token is enabled and shows a scrape config you can paste straight into Prometheus; otherwise it says only signed-in sessions are accepted. The list of metrics for your monitoring system and suggested alerts are in [Metrics](/deploy/production#metrics).
- **Queue monitor**: waiting, active, delayed, completed and failed counts for each of the six queues, followed by up to 15 recently failed jobs, newest first (queue, ID, failure reason, enqueue time). A failed job can be **retried** (needs "Import jobs: retry") or **removed** (needs "Data: maintain"): only failed jobs can be retried and active jobs cannot be removed. Each operation writes a `retry_queue_job` or `remove_queue_job` audit entry.
- **Storage usage**: the current backend (S3 or a local directory) and bucket, with file counts and bytes per file type.
- **Runtime**: Node version, platform and memory, PostgreSQL version, Redis and object storage connectivity, messaging providers (provider names only, never secrets), and the last 10 migrations.

"System settings" in the top-right corner leads to the settings page above (shown only with the "Roles: manage" permission point), and "Data maintenance" leads to the [data maintenance page](#maintenance). The same data is available over the API: [`/api/admin/queues` and `/api/admin/diagnostics`](/api/admin#queues), and [`/api/admin/request-errors`](/api/admin#request-errors).

## Audit log {#audit}

<AppLink to="/admin/collections/audit-logs">Audit Logs</AppLink> (admin panel → System) records key operations: who, when, on which object, did what, and snapshots before and after the change.

### Filters {#filters}

The list is sorted newest first; each row shows the action, module, target, actor and time. Use "Filters" above the list to add conditions on module, action, actor and time range, the same way as in the other admin panel lists.

### Action list {#actions}

| Module | Actions |
| --- | --- |
| Sign-in and security | `login`, `login_failed`, `login_blocked`, `logout` |
| Import | `upload_bom`, `retry_import`, `rollback_import`, `reparse_bom` |
| Matching | `rerun_matching`, `review_confirm_candidate`, `review_manual_bind`, `review_reject_all`, `review_mark_pending`, `review_ignore_row`, `bulk_confirm_top1` |
| Review | `review_claim`, `review_assign`, `review_release`, `review_triage` (claim, assign, release and triage in the review queue) |
| Export | `export_bom_result`, `download_file` |
| Rules | `create_draft`, `publish`, `archive`, and the create, update and delete operations on rules, truth tables and personal rules |
| BOM | `bom_deliver`, `bom_reopen_delivery`, `bom_archive`, `bom_unarchive`, `bom_freeze`, `bom_unfreeze`, `merge_boms`, `split_bom`; compare records `compare_session_create`, `compare_decide`, `compare_revert`, `compare_finalize`; sync with external systems `sync_odoo_bom`, `sync_jira_issue`, `publish_confluence_page`, `sync_external_all`, `sync_external_auto`, `retry_external_auto_sync` |
| BOM conversion | `import_profile_*`, `export_template_*`, `matching_profile_*`, `conversion_profile_*` (create, update and delete operations on import, export template, matching and conversion profiles), `create_delivery_package`, `run_scheduled_report`, `api_v1_upload_bom`, `api_v1_convert_bom`, `api_v1_convert_async` |
| System | `update_system_settings`, `retry_queue_job`, `remove_queue_job`, `flush_job_outbox`, `test_im_channel`, `create_api_key`, `revoke_api_key`, `update_api_key_quota`, `receive_jira_webhook`, `retry_webhook_delivery`, `replay_failed_webhook_deliveries` |
| Data maintenance | `sweep_storage_objects` (reclaim orphan objects), `prune_job_outbox`, `prune_webhook_deliveries`, `prune_maintenance_runs`, `prune_request_errors`, `prune_expired_sessions`, `prune_api_usage` (prune run logs and sessions; written only when something was actually deleted) |

The list shows the module and action names in the admin panel language; the codes above are what the database stores. The unit test `auditNames.test.ts` guards the mapping between codes and dictionaries: adding an audit action without a name fails the test.

### Snapshots {#snapshots}

Open an entry to see its detail page: who did what, when and to which object at the top; a field-by-field comparison of the data before and after the change in the middle (only changed fields by default, with a switch to all fields); the context and the raw record at the bottom. Snapshots are sanitized before they are written: password hashes, salts, sessions and all kinds of tokens **never** enter the audit log.

The audit log is read-only. No role can modify or delete it (apart from cleanup in automated tests).
