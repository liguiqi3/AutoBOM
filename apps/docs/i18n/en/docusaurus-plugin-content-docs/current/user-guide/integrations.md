---
title: External system sync
description: Syncing conversion results to Odoo, Jira and Confluence — configuring connections, the sync bar on the BOM detail page, automatic sync after conversion and retrying failures, the Odoo addon, and subscribing to and verifying outbound webhooks
sidebar_position: 5.95
---

import { AppLink } from '@site/src/components/AppLink';

Conversion results do not have to be copied into other systems by hand. AutoBOM can write a converted BOM to three places and records the mapping of every sync in a traceability ledger:

| External system | What is written | Idempotency |
| --- | --- | --- |
| **Odoo** (`mrp.bom`) | The finished product is matched by its code to a `product.template` (created when missing); the components are written line by line into `bom_line_ids`; unmatched rows are not written | One connection keeps exactly one `mrp.bom` per BOM: created the first time, updated in place with all lines replaced afterwards |
| **Jira** | The unmatched rows and the rows to add to the library become one issue (with priority and a link straight to the review workbench) | While this connection already has an open issue for the BOM it is updated; a new one is created only after the issue was closed |
| **Confluence** | A page with the conversion quality report and the list of items to add to the library (optionally the engineering change diff) | The first publish creates the page; publishing the same BOM again increments the version on that page |

## Preparing a connection {#connections}

Connections are configured by administrators: <AppLink to="/admin/collections/integration-connections">External system connections</AppLink> in the admin panel, or "Configure Odoo / Jira / Confluence connections" at the top of the [integrations desk](/user-guide/admin#integrations). Creating and changing them needs the "Roles: manage" permission point.

| Field | Meaning |
| --- | --- |
| Name, type | The type is one of Odoo / Jira / Confluence |
| Mode | `mock` is a dry run that sends no request at all; `live` really connects to the external system. A new connection starts as `mock` |
| Base URL | The root address of the external system (the base of Odoo, the site address of Jira or Confluence) |
| Config | For Odoo the database name and the user name; for Jira / Confluence the email when Basic authentication is used |
| Name of the credential environment variable | **Only the variable name** (such as `ODOO_API_KEY`); the secret itself lives in the server environment and never enters the database |
| Customer | Empty means every customer |
| Auto-sync after conversion | See [Automatic sync after conversion](#auto-sync) below |
| Active | A disabled connection does not appear on the sync bar and takes no part in the automatic sync |

Once configured, click "Test connectivity" in the connections table of the [integrations desk](/user-guide/admin#integrations): in `mock` mode it answers `MOCK OK` right away; in `live` mode it really authenticates once, answering `LIVE OK` on success and naming the problem — credentials, address or network — on failure. Both the integrations desk and the sync bar follow the interface language (all six languages).

:::caution The secret must be readable in every process
A manual sync sends its request from the app process; the automatic sync runs in the worker process. The environment variable holding the credential has to be set in **both the app and the worker process**, otherwise the manual sync succeeds while the automatic sync reports "environment variable not set".
:::

## The sync bar on the BOM detail page {#sync-bar}

When the customer has an active connection, or this BOM was synced before, the detail page shows an "External system integration" bar. The labels on this bar follow the interface language; the English names below are the ones shown in the English interface:

- One button per connection: "Push to Odoo", "Sync Jira", "Publish Confluence".
- **"Odoo CSV"**: downloads the result as an Odoo CSV. It is a read-only endpoint and works with the "BOM: view" permission point.
- **"Sync all"** (shown when more than one connection is active): syncs to every active connection of that customer in order and reports the totals in one message — how many succeeded, how many failed. One failing connection does not stop the others; every failure reason is listed.
- After a sync a **traceability badge** appears: a link to the external record (the Jira issue, the Confluence page, the Odoo BOM) that also says whether this time it was "created" or "updated"; records written by the automatic sync carry an "auto" badge.

These buttons are only shown to accounts with the "BOM: export" permission point; an account without it only sees the traceability badges that already exist. A sync writes BOM content out of AutoBOM, so its permission is the same as exporting.

## Automatic sync after conversion {#auto-sync}

Once "Auto-sync after conversion" is switched on for a connection, the worker syncs the result to that connection whenever a BOM of that customer (of any customer when the connection is not limited to one) finishes converting:

- Switching it from off to on records **who enabled it** and when. At execution time the permission and the customer scope of that person are checked: when the enabler has been disabled since, no longer holds "BOM: export", or no longer covers the customer, that target fails.
- The traceability record is marked "auto", the result summary is written back to the import job (the sync panel on the job detail page), and the enabler gets an in-app notification: one when everything succeeded, one when a target failed.
- Nothing is triggered while only the app is running: the job waits in the queue and the worker picks it up once it runs.

**Retrying failures**: the sync panel on the job detail page lists the result of every target, and "Retry failed connections" appears when something failed. The retry only runs the connections that failed and leaves the succeeded ones as they are; it runs as the person clicking the button (who needs "BOM: export" too) and is audited.

## Starting from the Odoo side {#odoo-addon}

Besides pushing AutoBOM's results over, you can click **Convert with AutoBOM** on an `mrp.bom` form in Odoo: the Odoo 17 / 18 addon shipped with the repository calls AutoBOM and writes the result back — rows that matched are switched to the standard material, and confidence, score and resolved part number are written on every row. A BOM with more than 500 lines automatically goes through the asynchronous endpoint, and the result is written back by the button or by the scheduled job. Installation and configuration are in the addon's `README.md` (`integrations/odoo/autobom_plm_connector/`).

## Outbound webhooks {#webhooks}

Systems developed in-house, such as MES or ERP, are better served by subscribing to events: create a subscription under <AppLink to="/admin/collections/webhooks">Outbound webhooks</AppLink> in the admin panel (needs the "Roles: manage" permission point) with the callback URL (it has to be `https://` and must not be a private address), the signing secret and the events to subscribe to; it can be limited to one customer.

Events include job completed and failed, export completed, four-eyes approval granted and rejected, delivery, and external sync completed and failed. The payload carries an HMAC-SHA256 signature (header `X-AutoBOM-Signature`) with which the receiver confirms that the request really comes from your AutoBOM. The fields and a code snippet for verifying the signature are in [Open API usage specification · Outbound webhooks](/api/open-api#webhooks).

- A failed delivery is retried automatically (attempts and timeout follow the subscription's settings); every delivery is in "Recent deliveries" of the [integrations desk](/user-guide/admin#integrations), and failed ones can be replayed one by one or in a batch.
- "Test push" sends one test payload with `data.test` set to `true` to this subscription only, for checking the signature verification and the parsing; it is refused while the subscription is disabled.
- Events are delivered by the worker: with only the app running they stay pending.

On the Jira side an outbound webhook can point at `POST /api/v1/integrations/jira/webhook` to flow issue status changes back into the traceability ledger (verified once `JIRA_WEBHOOK_SECRET` is set at deployment); see [Public API v1 and enterprise integrations](/api/integrations).

## FAQ {#faq}

- **No sync bar?** Two reasons: the customer has no active connection and this BOM was never synced; or the account lacks the "BOM: export" permission point (then only the traceability badges show).
- **The sync fails saying the connection is disabled or the credential is not configured?** Click "Test connectivity" in the integrations desk; then check that the environment variable is set in both the app and the worker process.
- **"Sync all" finished but there is no new issue in Jira?** When an open issue for this BOM already exists it is updated, not created; look at the issue the traceability badge points at.
- **The automatic sync did not trigger?** Make sure the switch is on for the connection, the connection is active and the worker is running; the result is on the sync panel of the job detail page.
