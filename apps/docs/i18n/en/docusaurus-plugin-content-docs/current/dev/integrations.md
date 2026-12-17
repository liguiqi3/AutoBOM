---
title: Integrations
description: External connections and credentials, the protocols and idempotency of the Odoo / Jira / Confluence connectors, the automatic sync after a conversion, the traceability ledger and health dashboard, the structure and two-version compatibility of the Odoo addon, and how it is all verified
sidebar_position: 5.5
---

The code that writes BOM content out to external systems (Odoo, Jira, Confluence) lives in `modules/integrations`. How callers use it is in [Public API v1 and enterprise integration](/api/integrations); this page is about the implementation, a few invariants and the verification. The module imports `platform`, `notify`, `bom`, `matching` and `conversion`.

## Where the code is {#code}

| File | Contents |
| --- | --- |
| `collections/IntegrationConnections.ts` | External connections: type, mode, base URL, the name of the environment variable holding the credential, non-secret parameters, customer, enabled state, the automatic sync switch and who switched it on |
| `collections/ExternalLinks.ts` | The traceability ledger: the mapping between local entities (BOMs, delivery records, material change requests) and external objects (Odoo BOMs and engineering changes, Jira issues, Confluence pages), sync status, last sync time and summary |
| `services/connectors.ts` | The three connectors, sync-all, the inbound Jira webhook, connection loading and credential reading |
| `services/headlessConvert.ts` | Synchronous conversion of structured JSON (persisted and stateless), the structured export, assembling the Odoo payload |
| `services/asyncConvert.ts` | Asynchronous conversion: validation, dedupe (advisory lock), creating the job, enqueuing through the transactional outbox |
| `services/odooPayloadSchema.ts` | The zod schema of the Odoo `mrp.bom` payload |
| `services/autoSync.ts` | The automatic sync after a conversion and the retry of failed targets |
| `services/telemetry.ts` | The aggregates of the health dashboard and the integration metrics handed to the metrics endpoint |

## Connections and credentials {#connections}

A connection is a record in the admin panel (`/admin/collections/integration-connections`; reading needs "Open the admin panel", creating, changing and deleting need "Roles: manage"):

- `type`: `odoo` / `jira` / `confluence` / `generic_erp`; `mode`: `mock` (offline simulation, the default) or `live` (the real system); `baseUrl` (`mock://odoo` is allowed in `mock` mode).
- **Credentials never enter the database**: `secretEnvKey` holds only the name of an environment variable; the secret itself lives in the process environment of the app and the worker. When it cannot be read there are two explicit errors: live mode without a variable name (422) and a variable name whose variable is not set (422).
- `config` holds the non-secret parameters: for Odoo `db` and `username`; for Jira `email` / `projectKey` / `issueType`; for Confluence `email` / `spaceId` / `parentPageId`.
- An empty `customer` means the connection applies to every customer. Once `isActive` is off, calls return 422.

`loadConnection` is the shared entry of all connectors: not found 404, disabled 422, wrong type 422.

## The three connectors {#connectors}

What the connectors have in common:

- **A replaceable transport**: every HTTP call goes through a passed-in `fn` (the default is `fetch`); in `mock` mode nothing leaves the machine. Integration tests use stand-ins that can let calls through or fail by event, which turns concurrency into a deterministic order.
- **Idempotency through the traceability ledger**: a second call for the same BOM on the same connection is an "update", not a "create", decided by the external object key recorded in `external-links` (the Odoo `mrp.bom` id, the Jira issue key, the Confluence page id). When the remote object is gone it is created again.
- **A successful write, the ledger, the audit and the completion event share one transaction** (`commitSyncSuccess`): when the event cannot be registered the ledger is rolled back too and the call reports failure. For "the remote write succeeded but the local transaction rolled back", a rerun relies on the idempotency above.
- A failed external call returns 502; failed authentication returns 401. Every call that writes BOM content out of AutoBOM needs the `deliveries:write` scope (for sessions, the `bom.export` permission point).

| Connector | Protocol | What it does |
| --- | --- | --- |
| Odoo | JSON-RPC 2.0 (`/jsonrpc`): `common.authenticate` for the uid, `object.execute_kw` to read and write models | The finished product is found or created by `default_code` as a `product.template` (type `consu`); components are ensured to exist as `product.product`; the `mrp.bom` is created once and afterwards written in place by the id in the ledger, replacing all lines. **Unmatched lines are never written to Odoo** |
| Jira | REST v3 (`/rest/api/3/issue`) with an ADF rich-text body | Turns the unmatched and to-be-added list into an issue; when an open issue exists for the BOM it is updated in place (`action: updated`), a new one is created only when the remote issue is closed (`action: created`). The inbound webhook flows the issue status back into the ledger |
| Confluence | REST v2 (`/wiki/api/v2/pages`) | Publishes the conversion quality report and the unmatched list (optionally with the ECO diff); publishing the same BOM again increments the version and updates in place |

Facts checked against the Odoo source (17.0 and 18.0): `mrp.bom.product_tmpl_id` is required, `type` is only `normal` / `phantom`, `code` has no unique constraint; `product.template.type` is only `consu` / `service` (the old `product` value is invalid) and `product.product` proxies `type` through `_inherits`; `default_code` can be read and written on the template; the `kwargs` of `execute_kw` is the seventh argument.

## The automatic sync after a conversion {#auto-sync}

With "sync automatically after conversion" switched on for a connection (`autoSyncOnComplete`, off by default), every BOM of that customer (of every customer when the connection is not bound to one) is synced when its conversion finishes:

1. When the conversion finishes, the import worker marks the job completed and writes the `auto-sync-bom` job for the `export-queue` to the transactional outbox in the same transaction; a planning error never affects the import itself.
2. The job runs connection by connection: every connection that is enabled, switched on and either unbound or bound to the BOM's customer, deduplicated against the `pushBack` of the request. One failing connection does not stop the others.
3. **Authorization is checked again at run time**: switching the switch on records who did it and when; at run time that account (or the submitter) must still be active, have `bom.export` and a customer scope covering the BOM — otherwise that one target is recorded as failed and the rest continue. Without this check a disabled administrator could still write data out — a reverse verification confirmed it.
4. The result goes to `finalStats.autoSync` of the job (`autoSync` in `GET /api/v1/jobs/{id}`), audited as `sync_external_auto`; failed targets register the `integration.sync.failed` event when the summary is stored, and the person who switched it on (or the submitter) gets an in-app notification (external sync completed / failed).
5. Failed connections can be retried in one call (`POST /api/v1/jobs/{id}/retry-auto-sync`, needs `deliveries:write`): only the failed targets are retried, the ones that succeeded are not pushed again; the BOM is locked, and a 15-second wait for the lock returns 409.

The "switched on by" field is maintained by the `beforeChange` hook of the collection: recorded when the switch turns on, kept when other settings of the connection change later, cleared when it turns off.

## Traceability ledger and health dashboard {#telemetry}

Every successful sync leaves one record in `external-links`: the connection, the provider, the type and key of the external object, its URL, the local entity, the sync status, the summary (including the trigger, `manual` / `auto`) and the last sync time. The external sync bar on the BOM detail page reads exactly this.

`GET /api/admin/integrations/metrics?hours=24` aggregates conversions, automatic syncs, external links, webhook deliveries, active keys and connections with automatic sync inside the time window; the same aggregates are handed to the metrics endpoint through `integrationMetricSamples` (`lib/metrics` imports no business module; the module converts its numbers into samples and passes them in).

## The Odoo addon {#odoo-addon}

`integrations/odoo/autobom_plm_connector/`, for Odoo 17 and 18, depends on `mrp`:

| File | Contents |
| --- | --- |
| `__manifest__.py` | Version (`x.y.z`, accepted by both), licence, install hook |
| `models/mrp_bom.py` | The fields on BOMs and BOM lines, the **Convert with AutoBOM** and **Apply AutoBOM Result** actions, the cron handler |
| `models/res_config_settings.py` | The settings page: server URL, API key, default customer code, whether to create standardized products automatically |
| `views/mrp_bom_views.xml` | The buttons and fields on the BOM form and list (the xpath matches both the `<tree>` of 17 and the `<list>` of 18) |
| `data/ir_cron.xml` | The once-every-2-minutes cron that writes pending results back |
| `hooks.py` | The install hook: on 17 only, it sets `numbercall` / `doall` on `ir.cron` (18 has removed both fields) |

What happens after the button is clicked: the BOM lines are turned into a conversion request (line id, source product code, the part number the engineer typed, description, quantity, reference designators); up to 500 lines go through the synchronous endpoint and are written back at once; above that the asynchronous endpoint is used (the request waits up to 45 seconds, and when the job is not done the job id is recorded on the BOM and the button or the cron writes the result back); writing back replaces the product of each line with the standardized material and records the source product and the confidence. The idempotency key is built from the BOM id, the line count and a **hash of the line content**, which the conversion does not change (it swaps the product of the line): clicking again hits the same conversion.

Pitfalls hit on the two versions (each is now covered by an offline test or a static check):

- The version in the manifest must be `x.y.z`: a value with Odoo's major version prefix is an `invalid manifest` on the other version.
- `numbercall` / `doall` of `ir.cron` are gone in 18: the data file only writes fields both versions have. A static check against the source did not find this; it surfaced only when the addon was really installed.
- The `license` in the manifest must be one Odoo accepts: it is not checked on install, **only on upgrade**, and a wrong value made the addon impossible to upgrade from its very first version. The repository is Apache-2.0, which maps to `Other OSI approved licence`.
- The persisted result is rebuilt from `bom_rows`; the `external_line_id` from the raw row data has to be carried along explicitly, otherwise the addon cannot match a single line.

## How it is verified {#verification}

| Layer | How |
| --- | --- |
| Unit and integration | `tests/int/headlessAndIntegrations`, `asyncConvert`, `autoSync`, `integrationResilience`, the `eventOutbox` series and `apiV1AndWebhooks`. External systems are always stand-ins (`mock` mode, zero external network); every round includes reverse verification (break one guard on purpose and confirm a test fails) |
| Addon offline tests | `integrations/odoo/tests/test_connector_payload.py`: no Odoo, no network, run from the repository root with `python -I` |
| End-to-end | `enterpriseIntegrations`, `asyncConvert`, `autoSync` (production mode, real worker, stand-in connections); `odooInterop` against real Odoo 17 / 18 (skipped when not configured) |
| Real Odoo | Source-built 17.0 and 18.0 on the local machine: install the addon, run the 4 interoperability end-to-end tests, upgrade once (the `odoo` job of the pipeline uses the official images) |

Not done: a check of Jira / Confluence against the real systems (it needs an Atlassian development environment); today there are stand-ins and comparisons against the source only.

## Related pages {#next}

- [Open API gateway](/dev/open-api)
- [Queues and workers](/dev/queues)
- [Observability](/dev/observability)
- [Security design](/dev/security)
